import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inspectHtml } from '../src/audit/analysis.ts';
import { runAudit } from '../src/audit/run.ts';
import { isPublicAddress, readPublicResource, validateDestination } from '../src/audit/transport.ts';
import type { ReadResource, Resource } from '../src/audit/transport.ts';
import { openStore } from '../src/server/store.ts';

const fixture = readFileSync(new URL('./fixtures/page.html', import.meta.url));
const original = 'https://one.example.com/';
const html = { status: 200, headers: { 'content-type': 'text/html' }, body: fixture };
const response = (status: number): Resource => ({ status, headers: {}, body: Buffer.alloc(0) });
const redirect = (location: string): Resource => ({ ...response(302), headers: { location } });
const routes = (responses: Record<string, Resource>, calls: string[] = []): ReadResource => async url => {
  calls.push(url.href);
  const value = responses[url.href];
  assert.ok(value, `Unexpected fixture request to ${url.href}`);
  return value;
};

test('recognises missing metadata, duplicate tags, heading jumps and explicit noindex with evidence', () => {
  const { page, findings } = inspectHtml(fixture, 'text/html', 'googlebot: noindex', original);
  assert.deepEqual(page.title, ['Audit fixture & diagnostics']);
  assert.equal(page.descriptions.length, 2);
  assert.equal(page.imagesWithoutAlt, 1);
  assert.deepEqual(page.canonicals, ['/final']);
  assert.equal(page.language, 'en');
  for (const code of ['description-multiple', 'heading-skip', 'viewport-missing', 'image-alt', 'noindex']) {
    assert.ok(findings.some(finding => finding.code === code && finding.evidence && finding.url === original));
  }
  assert.equal(findings.find(finding => finding.code === 'noindex')?.severity, 'Informational');
  const scoped = inspectHtml(Buffer.from('<html><head></head><body></body></html>'), 'text/html', 'googlebot: noindex', original);
  assert.equal(scoped.findings.some(finding => finding.code === 'noindex'), false);
  assert.ok(scoped.findings.some(finding => finding.code === 'title-missing'));
});

test('rejects non-public, special-use, alternate-form and nonstandard-port destinations', async () => {
  for (const ip of ['127.0.0.1', '0.0.0.0', '10.0.0.1', '100.64.0.1', '169.254.0.1', '192.168.1.1', '172.16.0.2', '198.18.0.1', '192.0.2.8', '224.0.0.1', '240.0.0.1', '::1', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1', '2001:db8::1', '2002:7f00:1::1', '64:ff9b::7f00:1']) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
  assert.equal(isPublicAddress('93.184.216.34'), true);
  assert.equal(isPublicAddress('2606:4700::1111'), true);
  for (const url of ['http://0x7f000001/', 'http://127.1/', 'http://[::ffff:7f00:1]/', 'http://localhost./', 'https://myhost.local/', 'https://example.com:8443/']) {
    assert.throws(() => validateDestination(new URL(url)));
  }
  await assert.rejects(readPublicResource(new URL('http://127.0.0.1'), 1024, AbortSignal.timeout(100)), /private/);
});

test('checks robots before opening a page and follows allow and deny rules', async () => {
  const calls: string[] = [];
  const result = await runAudit(original + 'private', null, routes({
    [original + 'robots.txt']: { status: 200, headers: { 'content-type': 'text/plain' }, body: Buffer.from('User-agent: *\nDisallow: /private\nAllow: /private/public$') },
  }, calls));
  assert.deepEqual(calls, [original + 'robots.txt']);
  assert.equal(result.outcome, 'Limited');
  assert.equal(result.findings[0].code, 'robots-denied');

  const allowed = await runAudit(original + 'private/public', null, routes({
    [original + 'robots.txt']: { status: 200, headers: { 'content-type': 'text/plain' }, body: Buffer.from('User-agent: *\nDisallow: /private\nAllow: /private/public$') },
    [original + 'private/public']: html,
  }));
  assert.equal(allowed.pagesAnalysed, 1);
});

test('redirects recheck destination and robots on the new origin', async () => {
  const destination = 'https://other.example.com/final';
  const calls: string[] = [];
  const result = await runAudit(original, 'fixture', routes({
    [original + 'robots.txt']: response(404),
    [original]: redirect(destination),
    'https://other.example.com/robots.txt': response(410),
    [destination]: html,
  }, calls));
  assert.deepEqual(calls, [original + 'robots.txt', original, 'https://other.example.com/robots.txt', destination]);
  assert.equal(result.outcome, 'Complete');
  assert.equal(result.issueCount, 4);
  assert.equal(result.finalUrl, destination);
  assert.deepEqual(result.redirects, [{ status: 302, url: original, to: destination }]);
  assert.ok(result.findings.every(finding => finding.url === destination));
});

test('blocked redirects, redirect loops, HTTP errors and unavailable robots produce limited outcomes', async () => {
  for (const [value, code] of [
    [redirect('http://localhost/'), 'destination'],
    [redirect(original), 'redirect-loop'],
    [response(404), 'http-error'],
    [response(206), 'non-html'],
    [response(200), 'non-html'],
  ] as const) {
    const result = await runAudit(original, null, routes({ [original + 'robots.txt']: response(404), [original]: value }));
    assert.equal(result.outcome, 'Limited');
    assert.equal(result.page, null);
    assert.equal(result.findings[0].code, code);
  }
  const result = await runAudit(original, null, routes({ [original + 'robots.txt']: response(503) }));
  assert.equal(result.findings[0].code, 'robots-unavailable');
});

test('migrates a Stage 1 database and preserves real result evidence when reopened', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sitescope-audit-'));
  const file = join(dir, 'audit.sqlite');
  try {
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY,name TEXT NOT NULL,url TEXT NOT NULL UNIQUE,createdAt TEXT NOT NULL) STRICT;
      CREATE TABLE settings (key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
      INSERT INTO projects VALUES ('existing','Old project','https://one.example.com/','2026-01-01');
      INSERT INTO settings VALUES ('workspaceName','Existing name');
      PRAGMA user_version = 1;
    `);
    old.close();
    const result = await runAudit(original, 'existing', routes({ [original + 'robots.txt']: response(404), [original]: html }));
    const store = openStore(file);
    try {
      assert.equal(store.read().settings.name, 'Existing name');
      assert.equal(store.read().projects[0].id, 'existing');
      store.saveAudit(result);
    } finally { store.close(); }
    const reopened = openStore(file);
    try {
      assert.deepEqual(reopened.getAudit(result.id), result);
      assert.equal(reopened.listAudits().complete, 1);
      assert.equal(reopened.listAudits().recent[0].pagesAnalysed, 1);
    } finally { reopened.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('stops after the redirect ceiling and never reads the disallowed next hop', async () => {
  const calls: string[] = [];
  const result = await runAudit(original + '1', null, async url => {
    calls.push(url.href);
    return url.pathname === '/robots.txt' ? response(404) : redirect('/' + (Number(url.pathname.slice(1)) + 1));
  });
  assert.equal(result.redirects.length, 6);
  assert.equal(result.findings[0].code, 'redirect-limit');
  assert.equal(calls.length, 7);
  assert.ok(!calls.includes(original + '7'));
});

test('robots redirects receive destination checks before their targets are read', async () => {
  const calls: string[] = [];
  const result = await runAudit(original, null, routes({
    [original + 'robots.txt']: redirect('http://169.254.169.254/robots.txt'),
  }, calls));
  assert.deepEqual(calls, [original + 'robots.txt']);
  assert.equal(result.findings[0].code, 'robots-unavailable');
});
