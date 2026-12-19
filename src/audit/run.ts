import { randomUUID } from 'node:crypto';
import robotsParser from 'robots-parser';
import type { PerformanceProfile } from '../shared/diagnostics.ts';
import type { AuditResult, Finding, Redirect } from '../shared/audit.ts';
import { isEmailProtectionUrl } from '../shared/crawl.ts';
import { isIssue, technicalRuleset } from '../shared/audit.ts';
import { assessIndexability, indexFinding } from './indexability.ts';
import { findMissingFragments } from './fragments.ts';
import { inspectSecurity } from './security.ts';
import { renderingFindings } from './render-findings.ts';
import type { renderPage } from './render.ts';
import { inspectHtml } from './analysis.ts';
import { AuditFailure, isRedirect, readPublicResource, userAgent, validateDestination } from './transport.ts';
import type { ReadResource, Resource } from './transport.ts';

const maxRedirects = 5;
const pageLimit = 2 * 1024 * 1024;
const robotsLimit = 500 * 1024;
const robotsDocs = 'https://www.rfc-editor.org/rfc/rfc9309.html';

function nextUrl(location: string | undefined, current: URL) {
  if (!location || location.length > 2048) throw new AuditFailure('A redirect had a missing or oversized Location header.');
  try {
    const url = new URL(location, current);
    url.hash = '';
    if (url.href.length > 2048 || url.username || url.password || !['http:', 'https:'].includes(url.protocol)) throw new Error();
    return url;
  } catch {
    throw new AuditFailure('A redirect had an invalid Location header.');
  }
}

function requestError(error: unknown) {
  if (error instanceof AuditFailure) return error.message;
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return 'The audit exceeded its 20-second time limit.';
  }
  return 'DNS lookup, connection, TLS verification or response transfer failed.';
}

function limitedFinding(url: string, code: string, title: string, evidence: string, reference?: string): Finding {
  return {
    code, title, url, severity: 'Not tested', kind: 'Check', confidence: 'High', evidence, reference,
    explanation: 'The audit could not inspect the page HTML under the configured fetch policy.',
    impact: 'HTML and indexing directive coverage is incomplete for this audit.',
    remediation: 'Review the evidence and retry after addressing the condition.',
  };
}

export async function readRobots(origin: string, signal: AbortSignal, read: ReadResource) {
  const robotsUrl = new URL('/robots.txt', origin);
  let url = robotsUrl;
  const seen = new Set<string>();
  for (let hop = 0; hop <= maxRedirects; hop++) {
    validateDestination(url);
    if (seen.has(url.href)) throw new AuditFailure('robots.txt redirected in a loop.');
    seen.add(url.href);
    const response = await read(url, robotsLimit, signal, 'text/plain');
    if (isRedirect(response.status)) {
      url = nextUrl(response.headers.location, url);
      continue;
    }
    if ([404, 410].includes(response.status)) return robotsParser(robotsUrl.href, '');
    if (response.status >= 200 && response.status < 300 && response.status !== 206) {
      const type = response.headers['content-type']?.split(';')[0].trim().toLowerCase();
      if (response.body.length && type && type !== 'text/plain') {
        throw new AuditFailure('robots.txt returned a non-plain-text response.');
      }
      return robotsParser(robotsUrl.href, response.body.toString('utf8'));
    }
    throw new AuditFailure(`robots.txt returned HTTP ${response.status}.`);
  }
  throw new AuditFailure('robots.txt exceeded the redirect limit.');
}

type RobotsCache = Map<string, ReturnType<typeof readRobots>>;

export interface CrawlAuditContext {
  origin: string;
  signal: AbortSignal;
  robots: RobotsCache;
  requested: Set<string>;
  requestLimit: number;
  resolveSeedOrigin?: boolean;
}

interface DiagnosticOptions {
  performanceProfile?: PerformanceProfile;
  security?: boolean;
  compareRendering?: boolean;
}

export async function runAudit(
  url: string, projectId: string | null, read = readPublicResource, crawl?: CrawlAuditContext, render?: typeof renderPage, technical = true,
  diagnostics: DiagnosticOptions = {},
): Promise<AuditResult> {
  const started = performance.now();
  const timeout = AbortSignal.timeout(20_000);
  const signal = crawl ? AbortSignal.any([timeout, crawl.signal]) : timeout;
  const audit: AuditResult = {
    id: randomUUID(), projectId, url, finalUrl: url, createdAt: new Date().toISOString(),
    outcome: 'Limited', status: null, contentType: '', page: null, redirects: [], findings: [],
    pagesAnalysed: 0, issueCount: 0,
  };
  if (technical) audit.technicalRuleset = technicalRuleset;
  const compare = diagnostics.compareRendering ?? Boolean(render);
  const { performanceProfile, security } = diagnostics;
  if (compare || performanceProfile || security) {
    audit.modules = [];
    if (technical) audit.modules.push('technical');
    if (compare) audit.modules.push('rendering');
    if (performanceProfile) audit.modules.push('performance');
    if (security) audit.modules.push('security');
  }
  const robots = crawl?.robots ?? new Map<string, ReturnType<typeof readRobots>>();
  const seen = new Set<string>();
  let current = new URL(url);
  const comparableHost = (target: URL) => target.hostname.replace(/^www\.|\.$/g, '');
  const seedHost = comparableHost(current);

  function limit(code: string, title: string, evidence: string, reference?: string) {
    audit.findings.push(limitedFinding(audit.finalUrl, code, title, evidence, reference));
  }

  for (let hop = 0; hop <= maxRedirects; hop++) {
    audit.finalUrl = current.href;
    audit.status = null;
    audit.contentType = '';
    if (seen.has(current.href)) {
      httpIssue(audit, 'redirect-loop', 'Redirect loop', 'The redirect chain returned to a previously requested URL.', 'Break the loop and redirect to the intended final page.');
      break;
    }
    seen.add(current.href);
    if (crawl && isEmailProtectionUrl(current)) {
      limit('email-protection', 'Email protection helper excluded', 'Cloudflare uses this URL to decode an email link in the browser.');
      break;
    }
    try {
      validateDestination(current);
    } catch (error) {
      limit('destination', 'Destination blocked', requestError(error));
      break;
    }
    let policy: Awaited<ReturnType<typeof readRobots>>;
    try {
      const policyRequest = robots.get(current.origin) ?? readRobots(current.origin, signal, read);
      robots.set(current.origin, policyRequest);
      policy = await policyRequest;
      if (policy.isAllowed(current.href, userAgent) !== true) {
        limit('robots-denied', 'Page blocked by robots.txt', 'The SiteScope crawler is disallowed for this URL.', robotsDocs);
        break;
      }
    } catch (error) {
      limit('robots-unavailable', 'Could not verify robots.txt', requestError(error), robotsDocs);
      break;
    }
    if (crawl?.requested.has(current.href)) {
      limit('already-requested', 'URL already requested in this crawl', 'The crawl has a separate request for this URL.');
      break;
    }
    if (crawl && crawl.requested.size >= crawl.requestLimit) {
      limit('crawl-request-limit', 'Crawl URL limit reached', 'The network request budget includes asset requests and redirect hops.');
      break;
    }
    crawl?.requested.add(current.href);
    let resource: Resource;
    const requestStarted = performance.now();
    try {
      resource = await read(current, pageLimit, signal);
    } catch (error) {
      limit('request', 'Page request unavailable', requestError(error));
      break;
    }
    audit.status = resource.status;
    audit.contentType = resource.headers['content-type']?.slice(0, 500) ?? '';
    if (isRedirect(resource.status)) {
      try {
        const next = nextUrl(resource.headers.location, current);
        const redirect: Redirect = { url: current.href, status: resource.status, to: next.href };
        audit.redirects.push(redirect);
        const allowedSeedAlias = crawl?.resolveSeedOrigin && !next.port
          && comparableHost(next) === seedHost
          && !(current.protocol === 'https:' && next.protocol === 'http:');
        const scopedOrigin = crawl?.resolveSeedOrigin ? current.origin : crawl?.origin;
        if (crawl && next.origin !== scopedOrigin && !allowedSeedAlias) {
          limit('out-of-scope-redirect', 'Redirect leaves the crawl origin', next.href);
          break;
        }
        current = next;
        if (hop === maxRedirects) limit('redirect-limit', 'Redirect limit reached', 'Stopped after observing a sixth redirect response.');
      } catch (error) {
        httpIssue(audit, 'redirect-location', 'Invalid redirect location', requestError(error), 'Set a valid Location header pointing to the intended page.');
      }
      if (audit.findings.length) break;
      continue;
    }
    const mediaType = audit.contentType.split(';')[0].trim().toLowerCase();
    const isHtml = ['text/html', 'application/xhtml+xml'].includes(mediaType);
    const htmlAvailable = isHtml && resource.status >= 200 && resource.status < 300
      && ![204, 206].includes(resource.status) && Boolean(resource.body.length);
    if (performanceProfile) audit.performance = {
      profile: performanceProfile, outcome: 'Unavailable',
      documentRequestMs: Math.round(performance.now() - requestStarted),
      documentBytes: htmlAvailable ? resource.body.length : undefined,
      cacheControl: resource.headers['cache-control']?.slice(0, 500),
      contentEncoding: resource.headers['content-encoding']?.slice(0, 100),
    };
    if (security) {
      const result = inspectSecurity(current, resource, audit.redirects, htmlAvailable);
      audit.security = result.evidence;
      audit.findings.push(...result.findings);
    }
    if (resource.status >= 400) {
      httpIssue(audit, 'http-error', `HTTP ${resource.status} returned`, `The page returned HTTP ${resource.status} in this audit.`, 'If this URL should be available, check its routing, access controls and server logs.');
    } else if (resource.status >= 200 && resource.status < 300 && ![204, 206].includes(resource.status)
      && mediaType && !isHtml) {
      audit.resourceKind = 'Asset';
      audit.outcome = 'Complete';
    } else if (resource.status < 200 || resource.status >= 300 || [204, 206].includes(resource.status)
      || !isHtml
      || !resource.body.length) {
      limit('non-html', 'No complete HTML response to inspect', `HTTP ${resource.status}, Content-Type ${audit.contentType || 'unspecified'}, ${resource.body.length} body bytes read.`);
    } else {
      try {
        const evidence = inspectHtml(resource.body, audit.contentType, [resource.headers['x-robots-tag']].flat().filter(Boolean).join(', ').slice(0, 4000), current.href);
        audit.page = evidence.page;
        audit.links = evidence.discoverLinks(crawl && !crawl.resolveSeedOrigin ? crawl.origin : current.origin);
        if (crawl && technical) Object.assign(audit.page, evidence.primaryContent());
        const missingPageLabel = /^(?:404(?: error)?|page not found|404[ :–—-]+page not found|page not found[ :–—-]+404)[.!]?$/i;
        const missingTitle = audit.page.title.find(title => missingPageLabel.test(title));
        const mainHeading = audit.page.headings.find(heading => heading.level === 1)?.text ?? '';
        if (technical && resource.status === 200 && (missingTitle || missingPageLabel.test(mainHeading))) {
          audit.findings.push(indexFinding(current.href, 'soft-404', 'Possible soft 404',
            `HTTP 200 · ${missingTitle ? 'Title: ' + missingTitle : 'H1: ' + mainHeading}`,
            'Verify whether the page represents a missing resource and should return 404 or 410.', true));
        }
        if (technical) {
          audit.page.ruleEvaluations = evidence.ruleEvaluations;
          audit.fragments = evidence.fragments();
          const fragmentFinding = findMissingFragments(audit, new Map([[current.href, audit.fragments]]), true);
          if (fragmentFinding) audit.findings.push(fragmentFinding);
          const structured = evidence.structured();
          audit.structured = structured.evidence;
          audit.findings.push(...evidence.findings, ...structured.findings);
        }
        audit.pagesAnalysed = 1;
        audit.outcome = 'Complete';
        if (render) {
          const raw = evidence.renderSnapshot();
          try {
            const { performance: captured, ...comparison } = await render({
              url: current, resource, raw, read, isAllowed: target => policy.isAllowed(target, userAgent) === true,
              performanceProfile, compareRendering: compare,
            });
            if (compare) audit.rendering = comparison;
            if (captured && audit.performance) Object.assign(audit.performance, captured);
          } catch {
            if (compare) audit.rendering = {
              outcome: 'Unavailable', raw, note: 'The browser could not capture a snapshot.',
              consoleErrors: [], failedRequests: [], blockedRequests: [],
            };
          }
          if (audit.rendering) audit.findings.push(...renderingFindings(audit.rendering, current.href));
        }
      } catch {
        limit('parse', 'HTML could not be parsed', 'The HTML parser did not return page evidence.');
      }
    }
    break;
  }
  if (compare && !audit.rendering) {
    if (audit.resourceKind === 'Asset') audit.findings.push({
      ...limitedFinding(audit.finalUrl, 'render-asset', 'Document rendering does not apply',
        `The response returned ${audit.contentType}.`),
      severity: 'Not applicable', remediation: 'Select an HTML page to compare its browser rendering.',
    });
    else limit('render-not-started', 'Rendering could not start', 'A complete HTML response is required to start rendering.');
  }
  if (performanceProfile) {
    audit.performance ??= { profile: performanceProfile, outcome: 'Unavailable' };
    if (audit.resourceKind === 'Asset') {
      audit.performance.outcome = 'Not applicable';
      audit.performance.note = 'Performance metrics require an HTML document.';
    } else if (audit.performance.outcome === 'Unavailable') {
      audit.performance.note ??= audit.page ? 'Chromium performance entries could not be collected.'
        : 'A complete HTML response is required for Chromium performance measurements.';
    }
  }
  if (security && !audit.security) audit.security = {
    outcome: 'Unavailable', note: 'No final response was available under the configured request policy.', headers: [], cookies: [],
  };
  if (technical) audit.indexability = assessIndexability(audit);
  else {
    const diagnosticOutcomes = [audit.rendering?.outcome, audit.performance?.outcome, audit.security?.outcome];
    audit.outcome = diagnosticOutcomes.includes('Captured') ? 'Complete' : 'Limited';
  }
  audit.issueCount = audit.findings.filter(isIssue).length;
  audit.durationMs = Math.round(performance.now() - started);
  return audit;
}

function httpIssue(audit: AuditResult, code: string, title: string, evidence: string, remediation: string) {
  audit.findings.push({
    code, title, url: audit.finalUrl, kind: 'Confirmed error', confidence: 'High',
    severity: code === 'http-error' && [401, 403, 429].includes(audit.status ?? 0) ? 'Medium' : 'High',
    explanation: 'The HTTP response prevented HTML inspection in this audit.',
    evidence, remediation,
    impact: 'A crawler receiving this response may be unable to retrieve the intended document.',
    reference: 'https://developers.google.com/search/docs/crawling-indexing/http-network-errors',
  });
}
