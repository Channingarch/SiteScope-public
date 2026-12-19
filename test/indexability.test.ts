import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { CrawlJob } from '../src/audit/crawl.ts';
import { runAudit } from '../src/audit/run.ts';
import { parseSitemap } from '../src/audit/sitemaps.ts';
import type { ReadResource, Resource } from '../src/audit/transport.ts';
import { defaultCrawlOptions } from '../src/shared/crawl.ts';

const origin = 'https://example.com';
const xml = (text: string): Resource => ({ status: 200, headers: { 'content-type': 'application/xml' }, body: Buffer.from(text) });
const html = (head: string, body = ''): Resource => ({
  status: 200, headers: { 'content-type': 'text/html' },
  body: Buffer.from(`<html lang="en"><head>${head}</head><body>${body}</body></html>`),
});
const absent = { status: 404, headers: {}, body: Buffer.alloc(0) };

function fixture(resources: Record<string, Resource>, calls: string[] = []): ReadResource {
  return async url => {
    calls.push(url.href);
    assert.equal(url.origin, origin);
    return resources[url.pathname] ?? absent;
  };
}

test('validates namespaced sitemap XML, location syntax, origin and document types', () => {
  const contents = Buffer.from(`<s:urlset xmlns:s="http://www.sitemaps.org/schemas/sitemap/0.9">
    <s:url><s:loc>${origin}/a?x=1&amp;y=2</s:loc></s:url>
    <s:url><s:loc>/relative</s:loc></s:url>
    <s:url><s:loc>https://other.example.org/a</s:loc></s:url>
    <s:url><s:loc>${origin}/#fragment</s:loc></s:url>
    <s:url><s:loc>${origin}/a</s:loc><s:loc>${origin}/b</s:loc></s:url>
  </s:urlset>`);
  assert.deepEqual(parseSitemap(gzipSync(contents), origin), {
    kind: 'urlset', entries: 5, invalid: 4, urls: [origin + '/a?x=1&y=2'], limited: false,
  });
  for (const value of ['<!DOCTYPE urlset><urlset/>', '<urlset><url></urlset>', '<html/>', '<urlset/><urlset/>']) {
    assert.throws(() => parseSitemap(Buffer.from(value), origin));
  }
  assert.throws(() => parseSitemap(gzipSync(Buffer.alloc(2 * 1024 * 1024 + 1)), origin));
});

test('resolves canonicals, honours applicable directives, and exposes social metadata', async () => {
  const page = html('<title>Fixture</title><base href="/base/"><link rel="canonical" href="page"><meta name="googlebot" content="index"><meta property="og:title" content="Preview"><meta name="twitter:card" content="summary">');
  const result = await runAudit(origin + '/', null, fixture({ '/': { ...page, headers: { ...page.headers, 'x-robots-tag': 'otherbot: nofollow, googlebot: noindex' } } }));
  assert.equal(result.indexability?.state, 'Noindex observed');
  assert.equal(result.indexability?.canonical, origin + '/base/page');
  assert.ok(result.findings.some(finding => finding.code === 'index-conflict'));
  assert.deepEqual(result.page?.openGraph, ['og:title = Preview']);
  assert.deepEqual(result.page?.twitterCards, ['twitter:card = summary']);
  const limited = await runAudit(origin + '/404', null, fixture({}));
  assert.equal(limited.indexability?.state, 'HTTP error');
});

test('compares sitemap index URLs with crawl evidence without requesting unlinked sitemap URLs', async () => {
  const calls: string[] = [];
  const result = await new CrawlJob(origin + '/', null, { ...defaultCrawlOptions, delayMs: 0 }, fixture({
    '/robots.txt': { ...xml(`User-agent: *\nDisallow: /private.xml\nSitemap: ${origin}/index.xml\n`), headers: { 'content-type': 'text/plain' } },
    '/': html('<title>Home</title>', '<a href="/gone">Missing</a><a href="/excluded">Excluded</a>'),
    '/excluded': html('<title>Excluded</title><meta name="robots" content="noindex">'),
    '/index.xml': xml(`<sitemapindex><sitemap><loc>${origin}/pages.xml</loc></sitemap><sitemap><loc>${origin}/private.xml</loc></sitemap></sitemapindex>`),
    '/pages.xml': xml(`<urlset><url><loc>${origin}/gone</loc></url><url><loc>${origin}/excluded</loc></url><url><loc>${origin}/unlinked</loc></url></urlset>`),
  }, calls)).done;
  const coverage = result.crawl?.sitemaps;
  assert.equal(coverage?.discovered, 3);
  assert.equal(coverage?.matched, 2);
  assert.deepEqual(coverage?.unverified, [origin + '/unlinked']);
  assert.equal(coverage?.documents.find(document => document.url.endsWith('/private.xml'))?.note, 'Blocked by robots.txt');
  assert.ok(!calls.includes(origin + '/unlinked'));
  assert.ok(!calls.includes(origin + '/private.xml'));
  assert.equal(result.crawl?.pages.flatMap(page => page.audit.findings).filter(finding => finding.code === 'sitemap-inconsistent').length, 2);
});

test('separates observed canonical loops, duplicate signals and soft 404 candidates', async () => {
  const body = '<main><p>' + 'Meaningful content that is identical across these audited URLs. '.repeat(5) + '</p></main>';
  const result = await new CrawlJob(origin + '/', null, { ...defaultCrawlOptions, delayMs: 0, inspectSitemaps: false }, fixture({
    '/': html('<title>Home</title>', '<a href="/a">A</a><a href="/b">B</a><a href="/soft">Soft</a>'),
    '/a': html('<title>Duplicate title</title><link rel="canonical" href="/b">', body),
    '/b': html('<title>Duplicate title</title><link rel="canonical" href="/a">', body),
    '/soft': html('<title>Page not found</title>'),
  })).done;
  const findings = result.crawl?.pages.flatMap(page => page.audit.findings) ?? [];
  assert.equal(findings.filter(finding => finding.code === 'canonical-loop').length, 2);
  for (const code of ['duplicate-text', 'duplicate-title', 'soft-404']) {
    assert.equal(findings.find(finding => finding.code === code)?.kind, 'Manual review');
  }
});
