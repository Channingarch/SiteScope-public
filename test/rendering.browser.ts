import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { runAudit } from '../src/audit/run.ts';
import { renderPage } from '../src/audit/render.ts';
import { openStore } from '../src/server/store.ts';
import type { ReadResource, Resource } from '../src/audit/transport.ts';

const origin = 'https://www.example.com';
const response = (body: string, type = 'text/html', status = 200): Resource =>
  ({ status, headers: { 'content-type': type }, body: Buffer.from(body) });
const render = (input: Parameters<typeof renderPage>[0]) => renderPage(input, process.env.SITESCOPE_TEST_CHROMIUM);

test('runs a real sandboxed browser, compares hydration, and blocks network policy escapes', { timeout: 24000 }, async t => {
  let privateConnections = 0;
  const local = createServer(socket => {
    privateConnections++;
    socket.destroy();
  }).listen(0, '127.0.0.1');
  await once(local, 'listening');
  t.after(() => local.close());
  const address = local.address();
  assert.ok(address && typeof address !== 'string');

  const shell = `<!doctype html><html lang="en"><head><title>Raw title</title>
  <link rel="canonical" href="/raw"><script type="application/ld+json">{"name":"Fixture"}</script>
  </head><body><h1>Loading</h1><a href="/raw-link">Raw link</a>
  <script src="/hydrate.js"></script></body></html>`;
  const js = `
    document.title = 'Client title';
    document.head.insertAdjacentHTML('beforeend', '<title>Second title</title>');
    document.querySelector('link[rel=canonical]').href = '/new';
    const ld = document.querySelector('script[type="application/ld+json"]');
    document.head.appendChild(ld.cloneNode(true));
    document.querySelector('h1').textContent = 'Rendered heading';
    document.body.insertAdjacentHTML('beforeend', '<a href="/rendered-link">Rendered link</a><p>' + 'Fixture paragraph '.repeat(20) + '</p>');
    history.pushState({}, '', '/browser-view');
    console.error('controlled console error');
    setTimeout(() => { throw new Error('controlled page exception'); }, 0);
    fetch('/missing.json').catch(() => {});
    fetch('/restricted.json').catch(() => {});
    fetch('/redirect.json').catch(() => {});
    fetch('/mutation', { method: 'POST' }).catch(() => {});
    fetch('https://outside.example.org/private').catch(() => {});
    new Image().src = 'http://127.0.0.1:${address.port}/secret';
    new WebSocket('ws://127.0.0.1:${address.port}/socket');
  `;
  const calls: string[] = [];
  const read: ReadResource = async (url, maxBytes, signal) => {
    signal.throwIfAborted();
    calls.push(url.href);
    assert.equal(url.origin, origin);
    assert.ok(maxBytes <= 2 * 1024 * 1024);
    switch (url.pathname) {
      case '/robots.txt': return response('User-agent: *\nDisallow: /restricted.json', 'text/plain');
      case '/': return response(shell);
      case '/hydrate.js': return response(js, 'text/javascript');
      case '/missing.json': return response('', 'application/json', 404);
      case '/redirect.json': return {
        status: 302, headers: { location: `http://127.0.0.1:${address.port}/redirect-target` }, body: Buffer.alloc(0),
      };
      default: throw new Error('Unexpected fixture request');
    }
  };
  const audit = await runAudit(origin + '/', null, read, undefined, render);
  const evidence = audit.rendering;
  assert.ok(evidence?.rendered, JSON.stringify(evidence));
  assert.equal(evidence.outcome, 'Limited');
  assert.equal(evidence.browserUrl, origin + '/browser-view');
  assert.deepEqual(evidence.raw.titles, ['Raw title']);
  assert.deepEqual(evidence.rendered.titles, ['Client title', 'Second title']);
  assert.deepEqual(evidence.rendered.headings, ['H1 Rendered heading']);
  assert.ok(evidence.rendered.links.includes(origin + '/rendered-link'));
  assert.ok(evidence.unattributedConsoleErrors?.some(error => error.includes('controlled console error')));
  assert.ok(evidence.unattributedConsoleErrors?.some(error => error.includes('controlled page exception')));
  assert.ok(evidence.failedRequests.some(request => request.url.endsWith('/missing.json') && request.reason === 'HTTP 404'));
  assert.ok(evidence.blockedRequests.some(request => request.url.endsWith('/restricted.json') && request.reason.includes('robots.txt')));
  assert.ok(evidence.blockedRequests.some(request => request.url.endsWith('/redirect.json') && request.reason.includes('redirects')));
  assert.ok(evidence.blockedRequests.some(request => request.url.endsWith('/mutation')));
  assert.equal(privateConnections, 0);
  assert.deepEqual(new Set(calls), new Set(['/robots.txt', '/', '/hydrate.js', '/missing.json', '/redirect.json'].map(path => origin + path)));
  assert.equal(evidence.rendered.repeatedJsonLdBlocks, 1);
  for (const code of ['render-coverage', 'render-canonical', 'render-duplicate-meta', 'render-duplicate-jsonld', 'render-content-dependence', 'render-route-change']) {
    assert.ok(audit.findings.some(finding => finding.code === code), code);
  }

  const store = openStore(':memory:');
  try {
    store.saveAudit(audit);
    assert.deepEqual(store.getAudit(audit.id)?.rendering, evidence);
    assert.equal('rendering' in store.listAudits().recent[0], false);
  } finally { store.close(); }
});

test('keeps raw results when a sandboxed browser is unavailable', { timeout: 10000 }, async () => {
  const audit = await runAudit(origin + '/', null,
    async url => url.pathname === '/robots.txt' ? response('', 'text/plain', 404) : response('<title>Raw only</title><h1>Fixture</h1>'),
    undefined, input => renderPage(input, '/sitescope-test/browser-missing'));
  assert.equal(audit.outcome, 'Complete');
  assert.equal(audit.rendering?.outcome, 'Unavailable');
  assert.deepEqual(audit.page?.title, ['Raw only']);
  assert.ok(audit.findings.some(finding => finding.code === 'render-coverage' && finding.severity === 'Not tested'));
});

test('policy-blocked resources are diagnostics, not browser defect findings, and capture can include PNG', { timeout: 15000 }, async () => {
  const audit = await runAudit(origin + '/', null, async url => url.pathname === '/robots.txt'
    ? response('', 'text/plain', 404)
    : response(`<!doctype html><title>Before</title><main><p>Old &amp; useful content</p></main>
      <script src="https://outside.example.org/app.js"></script>
      <script>
        console.error('Dependency unavailable in this capture');
        document.title = 'After';
        document.querySelector('main').innerHTML = '<p>New useful content</p>';
      </script>`), undefined,
    input => renderPage({ ...input, screenshot: true }, process.env.SITESCOPE_TEST_CHROMIUM));
  const result = audit.rendering!;
  assert.ok(result.rendered, JSON.stringify(result));
  assert.equal(result.outcome, 'Limited');
  assert.equal(result.failedRequests.length, 0);
  assert.ok(result.blockedRequests.some(item => item.url.includes('outside.example.org')));
  assert.ok(result.successfulRequests?.some(item => item.reason.includes('document')));
  assert.ok(result.unattributedConsoleErrors?.includes('Dependency unavailable in this capture'));
  assert.ok(!audit.findings.some(finding => finding.code === 'render-browser-errors'));
  assert.deepEqual(result.raw.mainContent, ['Old & useful content']);
  assert.deepEqual(result.rendered.mainContent, ['New useful content']);
  assert.equal(result.capture?.viewport, '1280 × 720');
  assert.ok((result.capture?.durationMs ?? 0) > 0);
  assert.equal(Buffer.from(result.screenshot ?? '', 'base64').subarray(1, 4).toString(), 'PNG');
});

test('captures Chromium Performance independently with a bounded mobile viewport', { timeout: 15000 }, async () => {
  const calls: string[] = [];
  const audited = await runAudit(origin + '/', null, async url => {
    calls.push(url.href);
    switch (url.pathname) {
      case '/robots.txt': return response('', 'text/plain', 404);
      case '/local.css': return response('h1 { font-size: 32px }', 'text/css');
      case '/': return response(`<!doctype html><title>Performance fixture</title>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <link rel="stylesheet" href="/local.css"><h1>Performance fixture</h1>
        <img src="https://outside.example.org/img"><script>
          setTimeout(() => { const end = performance.now() + 90; while (performance.now() < end) {} }, 300);
        </script>`);
      default: throw new Error('Unexpected transfer');
    }
  }, undefined, render, false, { performanceProfile: 'mobile', compareRendering: false });
  const result = audited.performance;
  assert.deepEqual(audited.modules, ['performance']);
  assert.equal(audited.rendering, undefined);
  assert.equal(audited.findings.some(finding => finding.code.startsWith('render-')), false);
  assert.equal(result?.outcome, 'Limited');
  assert.equal(result?.viewport, '390 × 844');
  assert.ok((result?.metrics?.fcp ?? 0) > 0, JSON.stringify(result));
  assert.ok((result?.metrics?.lcp ?? 0) > 0, JSON.stringify(result));
  assert.ok((result?.metrics?.tbt ?? 0) > 0, JSON.stringify(result));
  assert.ok(result?.network?.blocked);
  assert.ok(result?.renderBlocking?.some(entry => entry.url === origin + '/local.css'), JSON.stringify(result));
  assert.deepEqual(result?.resources, [{ type: 'stylesheet', count: 1, bytes: 22 }]);
  assert.deepEqual(calls, [origin + '/robots.txt', origin + '/', origin + '/local.css']);
});
