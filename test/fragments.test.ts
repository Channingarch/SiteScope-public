import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CrawlJob } from '../src/audit/crawl.ts';
import { defaultCrawlOptions } from '../src/shared/crawl.ts';
import { runAudit } from '../src/audit/run.ts';
import type { ReadResource } from '../src/audit/transport.ts';

const origin = 'https://www.example.com';
const root = `
  <a href="#present">Present</a><a href="#legacy">Named anchor</a><a href="#caf%C3%A9">Encoded</a>
  <a href="#missing">Missing</a><a href="#missing">Duplicate</a><a href="#TOP">Top</a>
  <a href="#:~:text=hello">Text fragment</a><a href="#/app">Client route</a>
  <a href="/contact#signup">Working cross-page</a><a href="/contact#wrong">Missing section</a>
  <a href="/redirect#unknown">Redirect fragment</a><a href="/never#missing">Outside depth</a>
  <h2 id="present">Valid</h2><p id="café">Valid</p><a name="legacy"></a>`;
const html = (body: string) => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: Buffer.from(body) });
const read: ReadResource = async url => {
  switch (url.pathname) {
    case '/robots.txt': return { status: 404, headers: {}, body: Buffer.alloc(0) };
    case '/': return html(root);
    case '/contact': return html('<h1 id="signup">Contact</h1>');
    case '/redirect': return { status: 302, headers: { location: '/contact' }, body: Buffer.alloc(0) };
    default: return { status: 404, headers: {}, body: Buffer.alloc(0) };
  }
};

test('single-page fragment analysis recognises encoded IDs, named anchors and special fragments', async () => {
  const audit = await runAudit(origin + '/', null, read);
  const finding = audit.findings.find(item => item.code === 'fragment-same-page');
  assert.deepEqual(finding?.affectedTargets, [origin + '/#missing']);
  assert.equal(finding?.kind, 'Manual review');
  assert.equal(audit.findings.some(item => item.code === 'fragment-cross-page'), false);
});

test('crawl fragment analysis uses directly observed HTML and skips missing or redirecting documents', async () => {
  const audit = await new CrawlJob(origin + '/', null, { ...defaultCrawlOptions, delayMs: 0, inspectSitemaps: false }, read).done;
  const findings = audit.crawl?.pages[0].audit.findings;
  assert.deepEqual(findings?.find(item => item.code === 'fragment-cross-page')?.affectedTargets, [origin + '/contact#wrong']);
});

test('truncated target inventories cannot establish a missing fragment', async () => {
  const ids = Array.from({ length: 1001 }, (_, index) => `<span id="target-${index}"></span>`).join('');
  const audit = await runAudit(origin + '/', null, async url => url.pathname === '/robots.txt' ? read(url, 1, new AbortController().signal)
    : html(ids + '<a href="#target-1000">Existing beyond limit</a>'));
  assert.ok(audit.fragments?.targetLimitReached);
  assert.ok(!audit.findings.some(item => item.code === 'fragment-same-page'));
});
