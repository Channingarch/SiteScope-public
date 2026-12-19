import { gunzipSync } from 'node:zlib';
import { SaxesParser } from 'saxes';
import type { AuditResult } from '../shared/audit.ts';
import type { SitemapDocument, SitemapEvidence } from '../shared/indexability.ts';
import type { CrawlAuditContext } from './run.ts';
import { indexFinding } from './indexability.ts';
import { isRedirect, userAgent, validateDestination } from './transport.ts';
import type { ReadResource } from './transport.ts';

const maxDocuments = 12;
const maxEntries = 1000;
const maxBytes = 2 * 1024 * 1024;
const namespace = 'http://www.sitemaps.org/schemas/sitemap/0.9';
export const sitemapAccept = 'application/xml,text/xml,application/gzip,application/octet-stream';

function safeUrl(value: string) {
  if (value.length > 2048 || !/^https?:\/\//i.test(value) || /\s/.test(value)) return;
  try {
    const url = new URL(value);
    if (!url.username && !url.password && !url.hash && !url.port && url.href.length <= 2048) return url;
  } catch { /* Invalid loc. */ }
}

export function parseSitemap(input: Buffer, origin: string) {
  const buffer = input[0] === 0x1f && input[1] === 0x8b ? gunzipSync(input, { maxOutputLength: maxBytes }) : input;
  if (buffer.length > maxBytes) throw new Error('XML size limit exceeded.');
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  const parser = new SaxesParser({ xmlns: true });
  let kind: SitemapDocument['kind'];
  let depth = 0;
  let entry = false;
  let location = false;
  let invalidLocation = false;
  let count = 0;
  let value = '';
  let entries = 0;
  let invalid = 0;
  const urls: string[] = [];
  parser.on('doctype', () => { throw new Error('Document types are unsupported.'); });
  parser.on('opentag', tag => {
    depth++;
    const supported = tag.uri === namespace || !tag.uri;
    if (depth === 1) {
      if (!supported || (tag.local !== 'urlset' && tag.local !== 'sitemapindex')) throw new Error('Unsupported sitemap root.');
      kind = tag.local;
    } else if (depth === 2) {
      entry = supported && tag.local === (kind === 'urlset' ? 'url' : 'sitemap');
      count = 0;
      value = '';
      invalidLocation = false;
    } else if (depth === 3 && entry && supported && tag.local === 'loc') {
      location = true;
      count++;
    } else if (location) invalidLocation = true;
  });
  function collect(text: string) { if (location) value = (value + text).slice(0, 2050); }
  parser.on('text', collect);
  parser.on('cdata', collect);
  parser.on('closetag', () => {
    if (depth === 2 && entry) {
      entries++;
      const target = count === 1 && !invalidLocation ? safeUrl(value.trim()) : undefined;
      if (target?.origin !== origin) invalid++;
      else if (urls.length < maxEntries) urls.push(target.href);
    }
    if (depth === 3) location = false;
    depth--;
  });
  parser.write(xml).close();
  if (!kind) throw new Error('Missing sitemap root.');
  return { kind, entries, invalid, urls, limited: entries - invalid > urls.length };
}

export async function discoverSitemaps(
  context: CrawlAuditContext, read: ReadResource, checkpoint: () => Promise<void>,
) {
  const policy = await context.robots.get(context.origin)?.catch(() => undefined);
  if (!policy || context.signal.aborted) return;
  const documents: SitemapDocument[] = [];
  const locations = new Set<string>();
  const pending = [...policy.getSitemaps().slice(0, maxDocuments), new URL('/sitemap.xml', context.origin).href];
  const seen = new Set<string>();
  let requests = 0;
  let limited = policy.getSitemaps().length > maxDocuments;
  while (pending.length && documents.length < maxDocuments && requests < maxDocuments && !context.signal.aborted) {
    const value = pending.shift()!;
    const initial = safeUrl(value);
    const key = initial?.href ?? value;
    if (seen.has(key)) continue;
    seen.add(key);
    const document: SitemapDocument = { url: key.slice(0, 2048), status: null, entries: 0, invalid: 0 };
    documents.push(document);
    let target = initial;
    try {
      while (target?.origin === context.origin && requests < maxDocuments) {
        await checkpoint();
        context.signal.throwIfAborted();
        validateDestination(target);
        if (policy.isAllowed(target.href, userAgent) !== true) {
          document.note = 'Blocked by robots.txt';
          limited = true;
          break;
        }
        requests++;
        const signal = AbortSignal.any([context.signal, AbortSignal.timeout(12_000)]);
        const resource = await read(target, maxBytes, signal, sitemapAccept);
        document.status = resource.status;
        if (isRedirect(resource.status)) {
          const location = resource.headers.location;
          if (!location || location.length > 2048) break;
          if (requests >= maxDocuments) { limited = true; break; }
          target = safeUrl(new URL(location, target).href);
          if (!target || seen.has(target.href)) break;
          seen.add(target.href);
          continue;
        }
        if ([429, 503].includes(resource.status)) {
          limited = true;
          pending.length = 0;
        }
        if (resource.status !== 200) {
          if (![404, 410].includes(resource.status) || value !== new URL('/sitemap.xml', context.origin).href) limited = true;
          break;
        }
        const parsed = parseSitemap(resource.body, context.origin);
        Object.assign(document, { kind: parsed.kind, entries: parsed.entries, invalid: parsed.invalid });
        limited ||= parsed.limited;
        if (parsed.kind === 'sitemapindex') {
          const unseen = [...new Set(parsed.urls)].filter(url => !seen.has(url) && !pending.includes(url));
          if (unseen.length > maxDocuments - pending.length) limited = true;
          pending.push(...unseen.slice(0, Math.max(0, maxDocuments - pending.length)));
        } else {
          for (const url of parsed.urls) {
            if (locations.size < maxEntries) locations.add(url);
            else if (!locations.has(url)) limited = true;
          }
        }
        break;
      }
      if (!document.kind && !document.note) document.note = !target || target.origin !== context.origin
        ? 'Invalid or out-of-origin sitemap URL' : `Sitemap XML was unavailable (HTTP ${document.status ?? 'unknown'}).`;
    } catch {
      limited = true;
      document.note = context.signal.aborted ? 'Sitemap inspection cancelled' : 'Fetch failed or XML was invalid, unsupported, or oversized.';
    }
  }
  return { documents, locations, limited: limited || pending.length > 0 || context.signal.aborted };
}

export function compareSitemaps(
  inventory: NonNullable<Awaited<ReturnType<typeof discoverSitemaps>>>, audits: AuditResult[],
): SitemapEvidence {
  const { locations, documents, limited } = inventory;
  const byUrl = new Map<string, AuditResult>();
  for (const audit of audits) {
    if (!byUrl.has(audit.url)) byUrl.set(audit.url, audit);
    if (audit.status !== null && !audit.redirects.some(hop => hop.url === audit.finalUrl)) byUrl.set(audit.finalUrl, audit);
    for (const hop of audit.redirects) if (!byUrl.has(hop.url)) byUrl.set(hop.url, audit);
  }
  const unverified: string[] = [];
  for (const url of locations) {
    const observed = byUrl.get(url);
    const status = observed?.status ?? 0;
    const inaccessible = [401, 403, 429].includes(status) || status >= 500;
    if (!observed || inaccessible || (!observed.page && observed.status === null && !observed.redirects.length)) {
      unverified.push(url);
      continue;
    }
    const inconsistent = observed.redirects.some(hop => hop.url === url)
      || observed.resourceKind === 'Asset'
      || observed.indexability?.state === 'Noindex observed'
      || observed.indexability?.state === 'Canonical points elsewhere'
      || [404, 410].includes(observed.status ?? 0);
    if (inconsistent) observed.findings.push({
      ...indexFinding(url, 'sitemap-inconsistent', 'Sitemap URL has conflicting signals',
        `Sitemap lists ${url}. Crawl evidence: HTTP ${observed.status ?? 'unavailable'} · ${observed.indexability?.state ?? 'not assessed'}${observed.redirects.length ? ' · redirect observed' : ''}.`,
        'List the final, intended canonical URLs that you want search engines to discover.'),
      reference: 'https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap',
    });
  }
  return { documents, discovered: locations.size, matched: locations.size - unverified.length, unverified, limited };
}
