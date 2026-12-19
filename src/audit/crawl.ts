import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import type { AuditResult } from '../shared/audit.ts';
import { isIssue, technicalRuleset } from '../shared/audit.ts';
import { crawlCoverage, crawlRequestLimit, isEmailProtectionUrl } from '../shared/crawl.ts';
import type { CrawledPage, CrawlEvidence, CrawlOptions, CrawlProgress } from '../shared/crawl.ts';
import { inspectStructuredRelationships } from './structured.ts';
import { inspectRelationships } from './indexability.ts';
import { inspectCrawlLinks } from './link-findings.ts';
import { compareSitemaps, discoverSitemaps } from './sitemaps.ts';
import { readRobots, runAudit } from './run.ts';
import type { CrawlAuditContext } from './run.ts';
import { readPublicResource } from './transport.ts';
import type { ReadResource } from './transport.ts';

import type { CrawlCheckpoint, QueueEntry } from './checkpoint.ts';

interface Recovery {
  checkpoint?: CrawlCheckpoint;
  save: (checkpoint: CrawlCheckpoint) => void;
  activeLimitMs?: number;
}

const activeLimit = 30 * 60_000;
const maxQueryVariants = 20;

export class CrawlJob {
  readonly id: string;
  private readonly startedAt: string;
  private readonly abort = new AbortController();
  private readonly pages: CrawledPage[] = [];
  private readonly queue: QueueEntry[];
  private readonly seen: Set<string>;
  private readonly requested = new Set<string>();
  private finalUrl: string;
  private throttled = false;
  private elapsedMs = 0;
  private inventory?: CrawlCheckpoint['inventory'];
  private activeSince?: number;
  private timer?: ReturnType<typeof setTimeout>;
  private stopReason: 'Cancelled' | 'Interrupted' | 'Time limit' = 'Cancelled';
  private readonly recovery?: Recovery;
  private readonly url: string;
  private readonly projectId: string | null;
  private readonly options: CrawlOptions;
  private readonly pacedRead: ReadResource;
  private nextRequest = 0;
  private requestGate: Promise<void> = Promise.resolve();
  private readonly depthExcluded = new Set<string>();
  private readonly frontierExcluded = new Set<string>();
  private readonly queryExcluded: Set<string>;
  private readonly queryVariants = new Map<string, number>();
  private analysed = 0;
  private urlLimited = false;
  private active = 0;
  private phase: CrawlProgress['phase'] = 'Pages';
  private state: CrawlProgress['state'] = 'Running';
  private resumeWait?: () => void;
  readonly done: Promise<AuditResult>;

  constructor(
    url: string,
    projectId: string | null,
    options: CrawlOptions,
    read: ReadResource = readPublicResource, recovery?: Recovery,
  ) {
    this.url = url;
    this.projectId = projectId;
    this.options = options;
    this.recovery = recovery;
    const saved = recovery?.checkpoint;
    this.id = saved?.id ?? randomUUID();
    this.startedAt = saved?.startedAt ?? new Date().toISOString();
    this.finalUrl = saved?.finalUrl ?? url;
    this.queue = saved?.queue.slice() ?? [{ url, depth: 0 }];
    this.seen = new Set(saved?.seen ?? [url]);
    this.requested = new Set(saved?.requested);
    this.pages = saved?.pages.slice() ?? [];
    this.analysed = this.pages.reduce((total, { audit }) => total + audit.pagesAnalysed, 0);
    this.depthExcluded = new Set(saved?.depthExcluded);
    this.frontierExcluded = new Set(saved?.frontierExcluded);
    this.queryExcluded = new Set(saved?.queryExcluded);
    for (const address of this.seen) {
      const target = new URL(address);
      if (target.search) this.countQueryVariant(target);
    }
    this.elapsedMs = saved?.elapsedMs ?? 0;
    this.inventory = saved?.inventory;
    this.urlLimited = saved?.urlLimited ?? false;
    this.throttled = saved?.throttled ?? false;
    this.pacedRead = async (address, bytes, signal, accept) => {
      const turn = this.requestGate.then(async () => {
        const delay = this.nextRequest - performance.now();
        if (delay > 0) await wait(Math.ceil(delay), undefined, { signal });
        signal.throwIfAborted();
        this.nextRequest = performance.now() + options.delayMs;
      });
      this.requestGate = turn.catch(() => {});
      await turn;
      return read(address, bytes, signal, accept);
    };
    if (!saved) this.persist();
    this.done = Promise.resolve().then(() => this.run()).finally(() => this.stopClock());
  }

  progress(): CrawlProgress {
    return {
      id: this.id, url: this.url, options: this.options, state: this.state, phase: this.phase,
      queued: this.queue.length, active: this.active, processed: this.pages.length,
      analysed: this.analysed, requests: this.requested.size, requestLimit: crawlRequestLimit(this.options.maxPages),
    };
  }

  saveInterrupted() {
    if (!this.control('cancel')) return false;
    this.stopReason = 'Interrupted';
    return true;
  }

  control(action: 'pause' | 'resume' | 'cancel'): boolean {
    if (action === 'pause' && this.state === 'Running') {
      this.state = 'Pausing';
    } else if (action === 'resume' && (this.state === 'Paused' || this.state === 'Pausing')) {
      this.state = 'Running';
      this.resumeWait?.();
    } else if (action === 'cancel' && ['Running', 'Pausing', 'Paused'].includes(this.state)) {
      this.state = 'Cancelling';
      this.abort.abort();
      this.resumeWait?.();
    } else return false;
    return true;
  }

  private async run(): Promise<AuditResult> {
    this.startClock();
    const context: CrawlAuditContext = {
      origin: new URL(this.finalUrl).origin, signal: this.abort.signal, robots: new Map(),
      requested: this.requested, requestLimit: crawlRequestLimit(this.options.maxPages),
    };
    let sitemapOnlyRemaining = 0;
    let sitemapOnly: string[] = [];
    let reconciliation: string[] = [];
    let interrupted = 0;
    while (this.queue.length && !this.abort.signal.aborted && !this.throttled && this.analysed < this.options.maxPages) {
      await this.checkpoint();
      if (this.abort.signal.aborted) break;
      const depth = this.queue[0].depth;
      const batch: QueueEntry[] = [];
      while (batch.length < Math.min(this.options.concurrency, this.options.maxPages - this.analysed) && this.queue[0]?.depth === depth) {
        batch.push(this.queue.shift()!);
      }
      this.active = batch.length;
      const results = await Promise.all(batch.map(async (entry): Promise<CrawledPage> => ({
        depth: entry.depth,
        source: entry.depth === 0 ? 'Seed' : 'Internal link',
        audit: await runAudit(entry.url, this.projectId, this.pacedRead,
          entry.depth === 0 ? { ...context, resolveSeedOrigin: true } : context),
      })));
      this.active = 0;
      for (const page of results) {
        // A cancelled request can produce an unavailable result. Preserve successful work and
        // evidence already observed before cancellation.
        if (this.abort.signal.aborted && page.audit.status === null && !page.audit.redirects.length) {
          interrupted++;
          continue;
        }
        if (page.audit.findings.some(finding => finding.code === 'crawl-request-limit')) this.urlLimited = true;
        if ([429, 503].includes(page.audit.status ?? 0)) this.throttled = true;
        if (page.source === 'Seed') {
          this.finalUrl = page.audit.finalUrl;
          context.origin = new URL(this.finalUrl).origin;
        }
        this.pages.push(page);
        this.analysed += page.audit.pagesAnalysed;
        this.enqueueLinks(page);
      }
      if (!this.abort.signal.aborted) this.persist();
      if (this.throttled || this.requested.size >= context.requestLimit && this.queue.length) break;
    }
    this.phase = 'Sitemaps';
    if (!this.inventory && this.recovery?.checkpoint && this.options.inspectSitemaps && !this.throttled
      && !this.abort.signal.aborted && !context.robots.has(context.origin) && this.pages.some(page => page.audit.page)) {
      await this.checkpoint();
      if (!this.abort.signal.aborted) {
        const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(20_000)]);
        context.robots.set(context.origin, readRobots(context.origin, signal, this.pacedRead));
      }
    }
    if (!this.inventory && this.options.inspectSitemaps && !this.throttled && !this.abort.signal.aborted) {
      const discovered = await discoverSitemaps(context, this.pacedRead, () => this.checkpoint());
      if (discovered) {
        this.inventory = { ...discovered, locations: [...discovered.locations] };
        if (!this.abort.signal.aborted) this.persist();
      }
    }
    const inventory = this.inventory && { ...this.inventory, locations: new Set(this.inventory.locations) };
    if (inventory) {
      const linked = new Set(this.pages.flatMap(page => page.audit.links?.internal ?? []));
      const prior = this.pages.filter(page => page.source === 'Sitemap only').map(page => page.audit.url);
      const checked = new Set(this.pages.flatMap(({ audit }) => [audit.url, audit.finalUrl, ...audit.redirects.map(hop => hop.url)]));
      const queued = new Set(this.queue.map(entry => entry.url));
      const eligible = [...inventory.locations].filter(url => !checked.has(url) && !queued.has(url)
        && !this.requested.has(url) && !isEmailProtectionUrl(new URL(url)));
      const exclusive = eligible.filter(url => !linked.has(url));
      sitemapOnly = [...new Set([...prior, ...exclusive])];
      reconciliation = [...exclusive, ...eligible.filter(url => linked.has(url))];
      sitemapOnlyRemaining = reconciliation.length;
    }
    if (this.options.auditSitemapOnly && reconciliation.length) {
      this.phase = 'Sitemap URLs';
      const exclusive = new Set(sitemapOnly);
      for (const url of reconciliation) {
        await this.checkpoint();
        if (this.abort.signal.aborted || this.throttled) break;
        if (this.analysed >= this.options.maxPages) break;
        if (this.requested.size >= context.requestLimit) {
          this.urlLimited = true;
          break;
        }
        if (!this.acceptQueryVariant(url)) { sitemapOnlyRemaining--; continue; }
        this.seen.add(url);
        this.active = 1;
        const audit = await runAudit(url, this.projectId, this.pacedRead, context);
        this.active = 0;
        if (this.abort.signal.aborted && audit.status === null && !audit.redirects.length) break;
        sitemapOnlyRemaining--;
        this.pages.push({ depth: null, source: exclusive.has(url) ? 'Sitemap only' : 'Sitemap reconciliation', audit });
        this.analysed += audit.pagesAnalysed;
        if ([429, 503].includes(audit.status ?? 0)) this.throttled = true;
        if (audit.findings.some(finding => finding.code === 'crawl-request-limit')) this.urlLimited = true;
        if (!this.abort.signal.aborted) this.persist();
      }
    }
    const audits = this.pages.map(page => page.audit);
    inspectRelationships(audits);
    inspectStructuredRelationships(audits);
    const sitemaps = inventory && {
      ...compareSitemaps(inventory, audits), sitemapOnly, listedUrls: [...inventory.locations],
      independentlyAudited: this.pages.filter(page => page.source === 'Sitemap only' || page.source === 'Sitemap reconciliation').length,
    };
    inspectCrawlLinks(this.pages);
    if (inventory && !inventory.limited && inventory.locations.size
      && inventory.documents.some(document => document.kind === 'urlset')
      && !inventory.documents.some(document => document.invalid > 0)) {
      const missing = this.pages.filter(({ audit, source }) => source === 'Internal link'
        && audit.indexability?.state === 'Potentially indexable' && !inventory.locations.has(audit.finalUrl));
      if (missing.length) missing[0].audit.findings.push({
        code: 'internal-pages-not-in-sitemap', title: 'Internally linked pages absent from checked sitemaps',
        category: 'Technical SEO', kind: 'Manual review', severity: 'Low', confidence: 'Medium',
        url: missing[0].audit.finalUrl, affectedPages: missing.map(({ audit }) => audit.finalUrl),
        evidence: `${missing.length} potentially indexable HTML pages absent from the sitemap inventory.`,
        explanation: 'This check compares inspected internal pages with the sitemap files fetched for this audit.',
        impact: 'Omitted URLs receive no discovery signal from the inspected sitemaps.',
        remediation: 'Review which pages belong in the published sitemap. Intentional omissions can be valid.',
        reference: 'https://developers.google.com/search/docs/crawling-indexing/sitemaps/overview',
      });
    }

    for (const audit of audits) audit.issueCount = audit.findings.filter(isIssue).length;
    const progress = this.progress();
    const remaining = this.queue.length + interrupted + (this.options.auditSitemapOnly ? sitemapOnlyRemaining : 0);
    const end: CrawlEvidence['end'] = this.abort.signal.aborted ? this.stopReason
      : this.throttled ? 'Stopped by server'
      : this.analysed >= this.options.maxPages && remaining ? 'HTML page limit'
      : this.urlLimited || this.requested.size >= context.requestLimit && remaining ? 'URL limit'
      : progress.analysed === 0 ? 'No HTML analysed' : 'Queue exhausted';
    const coverage = crawlCoverage(this.pages);
    const incompleteReasons: string[] = [];
    if (end !== 'Queue exhausted') incompleteReasons.push(end);
    if (progress.analysed === 0 && end !== 'No HTML analysed') incompleteReasons.push('No HTML analysed');
    if ([...this.frontierExcluded].some(url => !this.requested.has(url))) incompleteReasons.push('Frontier limit excluded discovered URLs');
    if (this.queryExcluded.size) incompleteReasons.push('Query variant limit excluded discovered URLs');
    if (this.depthExcluded.size) incompleteReasons.push('Depth limit excluded discovered URLs');
    if (coverage.unavailable || audits.some(audit => (audit.status ?? 0) >= 500
      || audit.findings.some(finding => ['request', 'robots-unavailable'].includes(finding.code)))) {
      incompleteReasons.push('Some page checks could not be completed');
    }
    if (audits.some(audit => audit.links?.truncated)) incompleteReasons.push('Link extraction limit reached');
    if (sitemaps?.limited) incompleteReasons.push('Sitemap inspection was limited');
    if (sitemaps?.unverified.length) incompleteReasons.push(`${sitemaps.unverified.length} sitemap destinations remain unverified`);
    if (this.stopReason === 'Interrupted' && this.options.inspectSitemaps && !inventory) incompleteReasons.push('Remaining sitemap work could not be inventoried after restart');
    this.state = end === 'Cancelled' || end === 'Interrupted' ? 'Cancelled' : 'Finished';
    return {
      id: this.id, kind: 'crawl', projectId: this.projectId,
      technicalRuleset: audits.every(audit => !audit.page || audit.technicalRuleset === technicalRuleset) ? technicalRuleset : undefined, url: this.url, finalUrl: this.finalUrl,
      createdAt: this.startedAt,
      durationMs: Math.round(this.elapsed()),
      outcome: incompleteReasons.length ? 'Limited' : 'Complete',
      status: null, pagesAnalysed: progress.analysed,
      issueCount: this.pages.reduce((count, page) => count + page.audit.issueCount, 0),
      page: null, contentType: '', redirects: [], findings: [],
      crawl: { options: this.options, end, pages: this.pages, depthLimited: this.depthExcluded.size > 0, remaining, sitemaps, coverage, incompleteReasons,
        budget: { requests: this.requested.size, requestLimit: context.requestLimit,
          depthExcluded: this.depthExcluded.size, frontierExcluded: this.frontierExcluded.size, queryExcluded: this.queryExcluded.size } },
    };
  }

  private elapsed() {
    return this.elapsedMs + (this.activeSince === undefined ? 0 : performance.now() - this.activeSince);
  }

  private startClock() {
    if (this.abort.signal.aborted) return;
    this.activeSince = performance.now();
    const expire = () => {
      if (this.abort.signal.aborted) return;
      this.stopReason = 'Time limit';
      this.abort.abort();
    };
    const remaining = (this.recovery?.activeLimitMs ?? activeLimit) - this.elapsedMs;
    if (remaining <= 0) expire();
    else this.timer = setTimeout(expire, remaining);
  }

  private stopClock() {
    clearTimeout(this.timer);
    this.elapsedMs = this.elapsed();
    this.activeSince = undefined;
  }

  private persist() {
    if (!this.recovery) return;
    this.recovery.save({
      id: this.id, startedAt: this.startedAt, url: this.url, finalUrl: this.finalUrl, projectId: this.projectId,
      options: this.options, queue: this.queue, pages: this.pages,
      seen: [...this.seen], requested: [...this.requested], depthExcluded: [...this.depthExcluded],
      frontierExcluded: [...this.frontierExcluded], queryExcluded: [...this.queryExcluded], elapsedMs: this.elapsed(), analysed: this.analysed, inventory: this.inventory, urlLimited: this.urlLimited,
      throttled: this.throttled,
    });
  }

  private async checkpoint() {
    while (this.state === 'Pausing') {
      this.stopClock();
      this.persist();
      this.state = 'Paused';
      await new Promise<void>(resolve => { this.resumeWait = resolve; });
      this.resumeWait = undefined;
    }
    if (this.activeSince === undefined) this.startClock();
  }

  private countQueryVariant(target: URL) {
    const key = target.origin + target.pathname;
    this.queryVariants.set(key, (this.queryVariants.get(key) ?? 0) + 1);
  }

  private acceptQueryVariant(url: string) {
    const target = new URL(url);
    if (!target.search) return true;
    if ((this.queryVariants.get(target.origin + target.pathname) ?? 0) < maxQueryVariants) {
      this.countQueryVariant(target);
      return true;
    }
    this.queryExcluded.add(url);
    return false;
  }

  private enqueueLinks({ depth, audit }: CrawledPage) {
    if (this.abort.signal.aborted) return;
    if (depth === null) return;
    for (const url of audit.links?.internal ?? []) {
      if (this.seen.has(url) || this.requested.has(url)) continue;
      if (depth >= this.options.maxDepth) {
        this.depthExcluded.add(url);
      } else if (this.seen.size >= crawlRequestLimit(this.options.maxPages)) {
        this.urlLimited = true;
        this.frontierExcluded.add(url);
      } else if (this.acceptQueryVariant(url)) {
        this.depthExcluded.delete(url);
        this.seen.add(url);
        this.queue.push({ url, depth: depth + 1 });
      }
    }
  }
}
