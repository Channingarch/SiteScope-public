import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runAudit } from '../src/audit/run.ts';
import { summarizePerformance } from '../src/audit/performance.ts';
import type { ReadResource, Resource } from '../src/audit/transport.ts';
import { openStore } from '../src/server/store.ts';
import { auditMarkdown } from '../src/shared/report.ts';

const origin = 'https://www.example.com';
const html = `<!doctype html><title>Technical fixture</title>
  <a href="http://peer.example.org/page">Regular link</a>
  <img src="http://static.example.org/image.png?token=hidden"><script src="/local.js"></script>`;
const page: Resource = {
  status: 200, body: Buffer.from(html),
  headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'max-age=600',
    'strict-transport-security': 'max-age=31536000; includeSubDomains',
    'content-security-policy-report-only': "default-src 'self'",
    'set-cookie': ['first=hidden; HttpOnly; SameSite=None', 'second=hidden; Secure; SameSite=Lax'],
  },
  tls: { protocol: 'TLSv1.3', validTo: 'Jan 1 00:00:00 2030 GMT' },
};
const robots: Resource = { status: 200, body: Buffer.from('User-agent: *\nDisallow: /private'), headers: { 'content-type': 'text/plain' } };

test('Security works without Chromium and retains relevant evidence without cookie values', async () => {
  const calls: string[] = [];
  const read: ReadResource = async url => {
    calls.push(url.href);
    return url.pathname === '/robots.txt' ? robots : page;
  };
  const result = await runAudit(origin + '/', null, read, undefined, undefined, false, { security: true });
  assert.deepEqual(calls, [origin + '/robots.txt', origin + '/']);
  assert.deepEqual(result.modules, ['security']);
  assert.equal(result.indexability, undefined);
  assert.equal(result.rendering, undefined);
  assert.equal(result.performance, undefined);
  assert.equal(result.security?.outcome, 'Captured');
  assert.equal(result.security?.tls?.protocol, 'TLSv1.3');
  assert.deepEqual(result.security?.mixedContent, ['http://static.example.org/image.png']);
  assert.deepEqual(result.security?.cookies, [
    { secure: false, httpOnly: true, sameSite: 'none' },
    { secure: true, httpOnly: false, sameSite: 'lax' },
  ]);
  assert.deepEqual(result.findings.map(item => [item.code, item.kind]), [
    ['security-csp', 'Recommendation'], ['security-mixed-content', 'Manual review'], ['security-cookie-flags', 'Confirmed error'],
  ]);
  assert.doesNotMatch(JSON.stringify(result.security), /hidden/);
  const markdown = auditMarkdown(result);
  assert.match(markdown, /TLS TLSv1.3/);
  assert.match(markdown, /HTTP subresource http:\/\/static.example.org\/image.png/);
  assert.doesNotMatch(markdown, /hidden/);
  const store = openStore(':memory:');
  try {
    store.saveAudit(result);
    assert.deepEqual(store.listAudits().recent[0].modules, ['security']);
    assert.equal('security' in store.listAudits().recent[0], false);
    assert.deepEqual(store.getAudit(result.id)?.security?.cookies, result.security?.cookies);
  } finally { store.close(); }
});

test('diagnostic coverage distinguishes assets, blocked URLs and partial combined results', async () => {
  const asset: ReadResource = async url => url.pathname === '/robots.txt' ? robots : {
    status: 200, body: Buffer.alloc(0), headers: { 'content-type': 'image/png' },
  };
  const result = await runAudit(origin + '/asset.png', null, asset, undefined, undefined, false,
    { security: true, performanceProfile: 'desktop' });
  assert.equal(result.outcome, 'Limited');
  assert.equal(result.resourceKind, 'Asset');
  assert.equal(result.security?.outcome, 'Limited');
  assert.equal(result.security?.mixedContent, undefined);
  assert.equal(result.performance?.outcome, 'Not applicable');
  assert.equal(result.findings.some(item => item.code === 'non-html'), false);

  const blocked = await runAudit(origin + '/private', null, async url => {
    assert.equal(url.pathname, '/robots.txt');
    return robots;
  }, undefined, undefined, false, { security: true, performanceProfile: 'mobile' });
  assert.equal(blocked.security?.outcome, 'Unavailable');
  assert.equal(blocked.performance?.outcome, 'Unavailable');

  const combined = await runAudit(origin + '/', null, async url => url.pathname === '/robots.txt' ? robots : page,
    undefined, async () => { throw new Error('Browser unavailable'); }, false,
    { security: true, performanceProfile: 'desktop', compareRendering: false });
  assert.equal(combined.outcome, 'Complete');
  assert.equal(combined.performance?.outcome, 'Unavailable');
  assert.equal(combined.security?.outcome, 'Captured');
  assert.equal(combined.rendering, undefined);
});

test('computes layout-shift windows and bounds blocking time to observed paint and capture', () => {
  const entry = (startTime: number, duration: number, value?: number, hadRecentInput?: boolean) =>
    ({ startTime, duration, value, hadRecentInput });
  assert.deepEqual(summarizePerformance({
    observedMs: 2100, fcp: 100, lcp: [entry(110, 0), entry(140, 0)],
    shifts: [entry(300, 0, 0.02), entry(500, 0, 0.04), entry(600, 0, 0.5, true), entry(1600, 0, 0.05)],
    tasks: [entry(140, 40), entry(300, 80), entry(2000, 200)],
  }), { fcp: 100, lcp: 140, cls: 0.06, tbt: 80 });
  assert.deepEqual(summarizePerformance({ observedMs: 100, fcp: null, lcp: null, shifts: null, tasks: null }),
    { fcp: null, lcp: null, cls: null, tbt: null });
});
