import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectHtml } from '../src/audit/analysis.ts';
import { CrawlJob } from '../src/audit/crawl.ts';
import { defaultCrawlOptions } from '../src/shared/crawl.ts';
import { graphForAudit } from '../src/shared/links.ts';
import { auditMarkdown } from '../src/shared/report.ts';

const origin = 'https://example.com';
const html = (markup: string) => ({
  status: 200, headers: { 'content-type': 'text/html' },
  body: Buffer.from(`<html lang="en"><head><title>Fixture</title></head><body>${markup}</body></html>`),
});

test('captures repeated link labels, placements, rel and exclusions without changing the discovered URLs', () => {
  const page = html(`<header><nav><a href="/example#top">Web<span>site</span> design</a></nav></header>
    <main><a href="/example" rel="nofollow Sponsored"><img src="/logo.png" alt="Service icon"></a>
    <a href="/example"></a><a href="https://outside.example.org/" aria-label="External resource"></a>
    <a href="/cdn-cgi/l/email-protection#cipher">Email</a><a href="mailto:ops@example.com">Mail</a></main>
    <footer><a href="/example#footer">See<br>service</a></footer>`);
  const links = inspectHtml(page.body, 'text/html', '', origin).discoverLinks(origin);
  assert.deepEqual(links.internal, [origin + '/example']);
  assert.deepEqual(links.excluded, [origin + '/cdn-cgi/l/email-protection']);
  const detail = links.details?.find(item => item.target === origin + '/example');
  assert.deepEqual(detail, {
    target: origin + '/example', count: 4, anchors: ['Website design', 'Service icon', 'See service'],
    placements: ['Navigation', 'Contextual', 'Footer'], rel: ['nofollow', 'sponsored'], nofollow: 1, emptyLabels: 1,
  });
  assert.deepEqual(links.details?.find(item => item.target === 'https://outside.example.org/')?.anchors, ['External resource']);
  const compact = inspectHtml(page.body, 'text/html', '', origin).discoverLinks(origin, false);
  assert.equal(compact.details, undefined);
  assert.deepEqual(compact.internal, links.internal);
});

test('retains bounded link evidence and marks clipped extraction', () => {
  const page = html('<a href="/same">One</a>'.repeat(4001) + '<a href="/omitted">Missed</a>');
  const links = inspectHtml(page.body, 'text/html', '', origin).discoverLinks(origin);
  assert.equal(links.truncated, true);
  assert.equal(links.details?.[0].count, 4000);
  assert.ok(!links.internal.includes(origin + '/omitted'));
});

test('uses exact inbound edges, records redirects and flags sitemap-only evidence for review', async () => {
  const calls: string[] = [];
  const result = await new CrawlJob(origin + '/', null, {
    ...defaultCrawlOptions, delayMs: 0, auditSitemapOnly: true,
  }, async url => {
    calls.push(url.href);
    switch (url.pathname) {
      case '/': return html('<nav><a href="/alias">Navigation label</a><a href="/">Home</a><a href="/broken">Broken</a><a href="https://outside.example.org/">External</a></nav>');
      case '/alias': return { status: 301, headers: { location: '/actual' }, body: Buffer.alloc(0) };
      case '/actual': return html('<a href="/broken">Another source</a>');
      case '/sitemap.xml': return {
        status: 200, headers: { 'content-type': 'application/xml' },
        body: Buffer.from(`<urlset><url><loc>${origin}/actual</loc></url><url><loc>${origin}/inventory</loc></url></urlset>`),
      };
      case '/inventory': return html('<h1>Sitemap URL</h1>');
      default: return { status: 404, headers: {}, body: Buffer.alloc(0) };
    }
  }).done;
  const crawl = result.crawl!;
  const graph = graphForAudit(result);
  assert.equal(graph.sources, 3);
  assert.equal(graph.incoming.get(origin + '/')?.length ?? 0, 0);
  assert.equal(graph.incoming.get(origin + '/actual')?.length ?? 0, 0);
  assert.equal(graph.incoming.get(origin + '/alias')?.[0].from, origin + '/');
  assert.equal(graph.incoming.get(origin + '/broken')?.length, 2);
  assert.equal(graph.observed.get(origin + '/alias')?.redirectTo, origin + '/actual');
  assert.equal(graph.observed.get(origin + '/broken')?.status, 404);
  assert.ok(!calls.some(url => url.startsWith('https://outside.')));
  assert.deepEqual(crawl.sitemaps?.listedUrls, [origin + '/actual', origin + '/inventory']);
  const seed = crawl.pages[0].audit;
  assert.deepEqual(seed.findings.find(finding => finding.code === 'internal-links-to-redirects')?.affectedTargets, [origin + '/alias']);
  assert.equal(crawl.pages.find(page => page.source === 'Sitemap only')?.audit.findings
    .find(finding => finding.code === 'sitemap-no-observed-inlinks')?.kind, 'Manual review');
  assert.match(auditMarkdown(result), /Link inventory covers 3 inspected source pages/);

  const old = structuredClone(result);
  for (const { audit } of old.crawl!.pages) if (audit.links) delete audit.links.details;
  const legacy = graphForAudit(old);
  assert.equal(legacy.incoming.get(origin + '/broken')?.length, 2);
  assert.equal(legacy.incoming.get(origin + '/alias')?.[0].detail, undefined);
});
