import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { CrawlJob } from '../src/audit/crawl.ts';
import { defaultCrawlOptions, validateCrawlOptions } from '../src/shared/crawl.ts';
import type { ReadResource, Resource } from '../src/audit/transport.ts';

const origin = 'https://example.com';
const html = (body: string): Resource => ({
  status: 200, headers: { 'content-type': 'text/html' },
  body: Buffer.from(`<html lang="en"><head><title>Fixture</title></head><body>${body}</body></html>`),
});
const status = (code: number, location?: string): Resource => ({
  status: code, headers: location ? { location } : {}, body: Buffer.alloc(0),
});
const seed = html('<a href="/missing#first">Broken</a><a href="/missing#second">Duplicate</a><a href="/ok">OK</a><a href="/redirect">Redirect</a><a href="https://outside.example.org/">Outside</a>');
const options = { ...defaultCrawlOptions, delayMs: 0, inspectSitemaps: false };

function fixture(entries: Record<string, Resource>, calls: string[] = []): ReadResource {
  return async url => {
    calls.push(url.href);
    const entry = entries[url.pathname + url.search];
    assert.ok(entry, `Unexpected network request ${url.href}`);
    return entry;
  };
}

test('validates all crawl options and rejects fractional and string values', () => {
  assert.deepEqual(validateCrawlOptions(defaultCrawlOptions), { ...defaultCrawlOptions, auditSitemapOnly: true });
  for (const invalid of [{ maxPages: 101 }, { maxDepth: -1 }, { concurrency: 2.5 }, { delayMs: '500' }]) {
    assert.throws(() => validateCrawlOptions({ ...defaultCrawlOptions, ...invalid }));
  }
});

test('crawls breadth-first, deduplicates fragments, records external links, and verifies broken internal links', async () => {
  const calls: string[] = [];
  const result = await new CrawlJob(origin + '/', null, options, fixture({
    '/robots.txt': status(404), '/': seed, '/missing': status(404),
    '/ok': html('<a href="/deep?q=1">Deep</a>'), '/deep?q=1': html('Leaf'),
    '/redirect': status(302, 'https://outside.example.org/'),
  }, calls)).done;
  assert.deepEqual(calls.map(url => url.slice(origin.length)), ['/robots.txt', '/', '/missing', '/ok', '/redirect', '/deep?q=1']);
  const crawl = result.crawl!;
  assert.deepEqual(crawl.pages.map(page => page.depth), [0, 1, 1, 1, 2]);
  const source = crawl.pages[0].audit;
  assert.deepEqual(source.links?.external, ['https://outside.example.org/']);
  assert.ok(source.findings.some(finding => finding.code === 'broken-internal-links' && finding.evidence.includes('HTTP 404')));
  assert.equal(crawl.pages[3].audit.findings[0].code, 'out-of-scope-redirect');
});

test('shares robots rules and keeps rejected or untested targets out of broken-link findings', async () => {
  const calls: string[] = [];
  const robots = {
    status: 200, headers: { 'content-type': 'text/plain' },
    body: Buffer.from('User-agent: *\nDisallow: /missing\n'),
  };
  const result = await new CrawlJob(origin + '/', null, { ...options, maxPages: 3 }, fixture({
    '/robots.txt': robots, '/': seed, '/ok': html('OK'), '/redirect': status(204),
  }, calls)).done;
  assert.equal(result.crawl?.end, 'Queue exhausted');
  assert.equal(result.crawl?.pages[1].audit.findings[0].code, 'robots-denied');
  assert.equal(calls.filter(url => url.endsWith('robots.txt')).length, 1);
  assert.ok(!calls.includes(origin + '/missing'));
  assert.ok(!result.crawl?.pages[0].audit.findings.some(finding => finding.code === 'broken-internal-links'));
});

test('includes redirect hops in the request cap and honours the independent depth limit', async () => {
  const requests: string[] = [];
  const capped = await new CrawlJob(origin + '/', null, { ...options, maxPages: 1 }, fixture({
    '/robots.txt': status(404), '/': status(302, '/one'), '/one': status(302, '/two'),
    '/two': status(302, '/three'), '/three': status(302, '/never'),
  }, requests)).done;
  assert.deepEqual(requests, ['/robots.txt', '/', '/one', '/two', '/three'].map(path => origin + path));
  assert.equal(capped.crawl?.budget?.requests, 4);
  assert.equal(capped.crawl?.end, 'URL limit');
  const shallow = await new CrawlJob(origin + '/', null, { ...options, maxDepth: 0 }, fixture({
    '/robots.txt': status(404), '/': seed,
  })).done;
  assert.equal(shallow.crawl?.depthLimited, true);
  assert.equal(shallow.crawl?.pages.length, 1);
});

test('bounds concurrent fetches and spaces request starts', async () => {
  let running = 0;
  let peak = 0;
  const starts: number[] = [];
  const base = fixture({ '/robots.txt': status(404), '/': seed, '/missing': status(410), '/ok': html('OK'), '/redirect': html('OK') });
  await new CrawlJob(origin + '/', null, { ...options, delayMs: 25, concurrency: 2 }, async (...args) => {
    starts.push(performance.now());
    peak = Math.max(peak, ++running);
    try { await delay(45); return await base(...args); }
    finally { running--; }
  }).done;
  assert.equal(peak, 2);
  assert.ok(starts.slice(1).every((start, i) => start - starts[i] >= 24));
});

async function waitForState(job: CrawlJob, state: string) {
  for (let i = 0; i < 100 && job.progress().state !== state; i++) await delay(5);
  assert.equal(job.progress().state, state);
}

test('pauses between batches, resumes, and preserves evidence when cancelled while paused', async () => {
  const base = fixture({ '/robots.txt': status(404), '/': seed, '/missing': status(404) });
  let job: CrawlJob;
  job = new CrawlJob(origin + '/', null, { ...options, concurrency: 1 }, async (...args) => {
    if (['/', '/missing'].includes(args[0].pathname)) assert.equal(job.control('pause'), true);
    return base(...args);
  });
  await waitForState(job, 'Paused');
  assert.equal(job.progress().processed, 1);
  assert.equal(job.control('resume'), true);
  await waitForState(job, 'Paused');
  assert.equal(job.progress().processed, 2);
  assert.equal(job.control('cancel'), true);
  const result = await job.done;
  assert.equal(result.crawl?.end, 'Cancelled');
  assert.equal(result.crawl?.pages.length, 2);
  assert.equal(job.control('resume'), false);
});

test('cancelling aborts a page request and records interrupted work', async () => {
  let opened!: () => void;
  const opening = new Promise<void>(resolve => { opened = resolve; });
  const job = new CrawlJob(origin + '/', null, options, async (url, _limit, signal) => {
    if (url.pathname === '/robots.txt') return status(404);
    opened();
    await delay(5000, undefined, { signal });
    return html('Should not complete');
  });
  await opening;
  assert.equal(job.control('cancel'), true);
  const result = await job.done;
  assert.equal(result.crawl?.end, 'Cancelled');
  assert.equal(result.crawl?.remaining, 1);
  assert.equal(result.pagesAnalysed, 0);
});

test('server throttling stops the crawl after the current batch', async () => {
  const result = await new CrawlJob(origin + '/', null, { ...options, concurrency: 1 }, fixture({
    '/robots.txt': status(404), '/': seed, '/missing': status(429),
  })).done;
  assert.equal(result.crawl?.end, 'Stopped by server');
  assert.equal(result.crawl?.remaining, 2);
});

test('non-HTML resources consume requests without using the HTML allowance', async () => {
  const result = await new CrawlJob(origin + '/', null, { ...options, maxPages: 2 }, fixture({
    '/robots.txt': status(404),
    '/': html('<a href="/asset.webp">Image</a><a href="/sheet.css">Styles</a><a href="/about">About</a><a href="/pending">Pending</a>'),
    '/asset.webp': { status: 200, headers: { 'content-type': 'image/webp' }, body: Buffer.alloc(0) },
    '/sheet.css': { status: 200, headers: { 'content-type': 'text/css' }, body: Buffer.alloc(0) },
    '/about': html('Page'),
  })).done;
  assert.equal(result.pagesAnalysed, 2);
  assert.equal(result.crawl?.coverage?.assets, 2);
  assert.equal(result.crawl?.remaining, 1);
  assert.equal(result.crawl?.end, 'HTML page limit');
  assert.equal(result.crawl?.budget?.requests, 4);
});
