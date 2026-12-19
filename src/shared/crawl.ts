import type { LinkDetail } from './links.ts';
import type { SitemapEvidence } from './indexability.ts';
import type { AuditResult } from './audit.ts';
import { ValidationError } from './workspace.ts';

export const crawlFields = [
  { key: 'maxPages', label: 'HTML page limit', min: 1, max: 100, initial: 25 },
  { key: 'maxDepth', label: 'Maximum depth', min: 0, max: 10, initial: 3 },
  { key: 'concurrency', label: 'Concurrent pages', min: 1, max: 4, initial: 2 },
  { key: 'delayMs', label: 'Request spacing (ms)', min: 200, max: 2000, initial: 500 },
] as const;

export type CrawlOptions = Record<typeof crawlFields[number]['key'], number> & { inspectSitemaps?: boolean; auditSitemapOnly?: boolean };
export const defaultCrawlOptions: CrawlOptions = { maxPages: 25, maxDepth: 3, concurrency: 2, delayMs: 500, inspectSitemaps: true };

export function validateCrawlOptions(input: unknown): CrawlOptions {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ValidationError('Provide crawl limits.');
  const result = { ...defaultCrawlOptions };
  for (const { key, label, min, max } of crawlFields) {
    const value = (input as Record<string, unknown>)[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      throw new ValidationError(`${label} must be a whole number from ${min} to ${max}.`);
    }
    result[key] = value;
  }
  const sitemaps = (input as Record<string, unknown>).inspectSitemaps;
  if (sitemaps !== undefined && typeof sitemaps !== 'boolean') throw new ValidationError('Sitemap inspection must be enabled or disabled.');
  result.inspectSitemaps = sitemaps ?? true;
  const auditSitemapOnly = (input as Record<string, unknown>).auditSitemapOnly;
  if (auditSitemapOnly !== undefined && typeof auditSitemapOnly !== 'boolean') {
    throw new ValidationError('Sitemap-only auditing must be enabled or disabled.');
  }
  if (auditSitemapOnly && !result.inspectSitemaps) throw new ValidationError('Enable sitemap inspection first.');
  result.auditSitemapOnly = auditSitemapOnly ?? result.inspectSitemaps;
  return result;
}

export interface DiscoveredLinks {
  internal: string[];
  external: string[];
  truncated: boolean;
  excluded?: string[];
  details?: LinkDetail[];
}

export interface CrawledPage {
  depth: number | null;
  source?: 'Seed' | 'Internal link' | 'Sitemap only' | 'Sitemap reconciliation';
  audit: AuditResult;
}

export interface CrawlEvidence {
  options: CrawlOptions;
  end: 'Queue exhausted' | 'No HTML analysed' | 'URL limit' | 'HTML page limit' | 'Cancelled' | 'Interrupted' | 'Time limit' | 'Stopped by server';
  depthLimited: boolean;
  pages: CrawledPage[];
  remaining: number;
  sitemaps?: SitemapEvidence;
  coverage?: CrawlCoverage;
  incompleteReasons?: string[];
  budget?: { requests: number; requestLimit: number; depthExcluded: number; frontierExcluded: number; queryExcluded?: number };
}

export interface CrawlProgress {
  id: string;
  url: string;
  options: CrawlOptions;
  state: 'Running' | 'Pausing' | 'Paused' | 'Interrupted' | 'Cancelling' | 'Cancelled' | 'Finished' | 'Failed';
  queued: number;
  active: number;
  processed: number;
  analysed: number;
  error?: string;
  requests?: number;
  requestLimit?: number;
  reportReady?: boolean;
  phase?: 'Pages' | 'Sitemaps' | 'Sitemap URLs';
}


export function crawlRequestLimit(maxPages: number) {
  return maxPages * 4;
}

export function isEmailProtectionUrl(url: URL) {
  return /^\/cdn-cgi\/(?:l\/)?email-protection\/?$/i.test(url.pathname);
}

export function crawlCoverage(pages: CrawledPage[]) {
  const counts = { html: 0, assets: 0, redirects: 0, failed: 0, excluded: 0, sitemapOnly: 0, unavailable: 0 };
  const redirects = new Set<string>();
  const excluded = new Set<string>();
  for (const { audit, source } of pages) {
    const codes = new Set(audit.findings.map(finding => finding.code));
    const mediaType = audit.contentType.split(';')[0].trim().toLowerCase();
    for (const hop of audit.redirects) redirects.add(hop.url);
    for (const url of audit.links?.excluded ?? []) excluded.add(url);
    if (source === 'Sitemap only') counts.sitemapOnly++;
    if (audit.pagesAnalysed) counts.html++;
    else if (audit.resourceKind === 'Asset') counts.assets++;
    else if (codes.has('http-error') || codes.has('request') || codes.has('robots-unavailable')) counts.failed++;
    else if (['robots-denied', 'destination', 'email-protection'].some(code => codes.has(code))) excluded.add(audit.finalUrl);
    else if (codes.has('out-of-scope-redirect') && audit.redirects.length) excluded.add(audit.redirects.at(-1)!.to);
    else if (codes.has('non-html') && audit.status !== null && audit.status >= 200 && audit.status < 300 && ![204, 206].includes(audit.status) && mediaType && !['text/html', 'application/xhtml+xml'].includes(mediaType)) counts.assets++;
    else if (!codes.has('already-requested')) counts.unavailable++;
  }
  counts.redirects = redirects.size;
  counts.excluded = excluded.size;
  return counts;
}

export type CrawlCoverage = ReturnType<typeof crawlCoverage>;
