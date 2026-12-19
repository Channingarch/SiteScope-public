import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectHtml } from '../src/audit/analysis.ts';
import { CrawlJob } from '../src/audit/crawl.ts';
import { runAudit } from '../src/audit/run.ts';
import { defaultCrawlOptions } from '../src/shared/crawl.ts';
import { findingsCsv } from '../src/shared/report.ts';

const origin = 'https://example.com';
const missing = { status: 404, headers: {}, body: Buffer.alloc(0) };
const html = (body: string) => ({ status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from(body) });

test('extracts bounded JSON-LD entities, relationships, syntax errors and other markup types', () => {
  const page = inspectHtml(Buffer.from(`
    <script type="application/ld+json">{"@graph":[
      {"@type":"Organization","@id":"#org","name":"Fixture"},
      {"@type":"WebPage","@id":"#page","publisher":{"@id":"#org"},"mainEntity":{"@id":"#missing"}},
      {"@type":"BreadcrumbList"}]}</script>
    <script type="application/ld+json">{broken}</script>
    <script type="application/ld+json">42</script>
    <div itemscope itemtype="https://schema.org/Person"></div>
    <div typeof="schema:WebSite"></div>`), 'text/html', '', origin + '/');
  const { evidence, findings } = page.structured();
  assert.deepEqual(evidence.jsonLd, { blocks: 3, parsed: 1, invalid: [2], unexpected: [3] });
  assert.deepEqual(evidence.entities.find(entity => entity.id?.endsWith('#page'))?.references, [origin + '/#org', origin + '/#missing']);
  assert.deepEqual(evidence.microdata, ['https://schema.org/Person']);
  assert.deepEqual(evidence.rdfa, ['schema:WebSite']);
  assert.equal(findings.find(finding => finding.code === 'schema-invalid-json')?.kind, 'Confirmed error');
  assert.match(findings.find(finding => finding.code === 'schema-unresolved-id')?.evidence ?? '', /#missing/);
  assert.ok(!findings.find(finding => finding.code === 'schema-unresolved-id')?.evidence.includes('#org'));
  assert.ok(findings.some(finding => finding.code === 'schema-breadcrumb-items'));
});

test('compares conflicting identifiers between pages and keeps the recommendations in CSV', async () => {
  const crawl = await new CrawlJob(origin + '/', null, { ...defaultCrawlOptions, inspectSitemaps: false, delayMs: 0 }, async url => {
    if (url.pathname === '/robots.txt') return missing;
    const name = url.pathname === '/' ? 'One' : 'Two';
    return html(`<title>${name}</title><h1>${name}</h1><a href="/next">Next</a><script type="application/ld+json">{"@id":"/#entity","name":"${name}"}</script>`);
  }).done;
  assert.equal(crawl.crawl?.pages.length, 2);
  const finding = crawl.crawl?.pages[0].audit.findings.find(entry => entry.code === 'schema-entity-name-conflict');
  assert.deepEqual(finding?.affectedTargets, [origin + '/', origin + '/next']);
  assert.equal(finding?.kind, 'Manual review');
  assert.match(findingsCsv(crawl), /schema-entity-name-conflict/);
  finding!.evidence = '=1+1';
  assert.ok(findingsCsv(crawl).includes('"\'=1+1"'));
});

test('technical checks and Chromium remain independently selectable', async () => {
  let renders = 0;
  const read = async (url: URL) => url.pathname === '/robots.txt' ? missing
    : html('<title>Test</title><h1>First</h1><h1>Second</h1><script type="application/ld+json">{broken}</script>');
  const renderer = async ({ raw }: Parameters<NonNullable<Parameters<typeof runAudit>[4]>>[0]) => {
    renders++;
    return { raw, outcome: 'Unavailable' as const, consoleErrors: [], blockedRequests: [], failedRequests: [] };
  };
  const raw = await runAudit(origin + '/', null, read);
  assert.equal(renders, 0);
  assert.ok(raw.findings.some(finding => finding.code === 'h1-multiple'));
  const standalone = await runAudit(origin + '/', null, read, undefined, renderer, false);
  assert.equal(renders, 1);
  assert.deepEqual(standalone.modules, ['rendering']);
  assert.equal(standalone.structured, undefined);
  assert.deepEqual(standalone.findings.map(finding => finding.code), ['render-coverage']);
  const combined = await runAudit(origin + '/', null, read, undefined, renderer);
  assert.deepEqual(combined.modules, ['technical', 'rendering']);
  assert.equal(combined.outcome, 'Complete');
  assert.ok(combined.findings.some(finding => finding.code === 'schema-invalid-json'));
});

test('caps URL query variants without removing the base URL or unrelated paths', async () => {
  const attempted: string[] = [];
  const result = await new CrawlJob(origin + '/', null, { ...defaultCrawlOptions, maxPages: 50, inspectSitemaps: false, delayMs: 0 }, async url => {
    if (url.pathname === '/robots.txt') return missing;
    attempted.push(url.pathname + url.search);
    return html(url.pathname === '/' ? Array.from({ length: 25 }, (_, index) => `<a href="/search?q=${index}">Item</a>`).join('') +
      '<a href="/search">Base</a><a href="/other?q=1">Other</a>' : '<title>Fixture</title>');
  }).done;
  assert.equal(attempted.filter(value => value.startsWith('/search?')).length, 20);
  assert.ok(attempted.includes('/search') && attempted.includes('/other?q=1'));
  assert.equal(result.crawl?.budget?.queryExcluded, 5);
  assert.equal(result.outcome, 'Limited');
});

test('technical HTML checks flag malformed canonicals and duplicate locale destinations', () => {
  const page = inspectHtml(Buffer.from(`
    <link rel="canonical" href="https://example.com/#fragment">
    <link rel="alternate" hreflang="en-AU" href="https://example.com/au">
    <link rel="alternate" hreflang="en-au" href="https://example.com/two">
    <link rel="alternate" hreflang="x-default" href="https://example.com/">
    <link rel="alternate" hreflang="en_GB" href="/relative">
  `), 'text/html', '', origin + '/');
  assert.ok(page.findings.some(finding => finding.code === 'canonical-invalid'));
  assert.equal(page.findings.find(finding => finding.code === 'hreflang-conflict')?.evidence, 'en-AU');
  assert.match(page.findings.find(finding => finding.code === 'hreflang-invalid')?.evidence ?? '', /en_GB/);
});
