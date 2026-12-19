import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { CrawlJob } from '../src/audit/crawl.ts';
import { defaultCrawlOptions } from '../src/shared/crawl.ts';
import { runAudit } from '../src/audit/run.ts';
import { openStore } from '../src/server/store.ts';
import { validationCrawl } from './fixtures/validation/site.ts';

test('built dashboard stores real projects, handles duplicate URLs and honours the local API boundary', { timeout: 30000 }, async t => {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const address = socket.address();
  assert.ok(address && typeof address !== 'string');
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const url = `http://127.0.0.1:${address.port}`;
  const directory = await mkdtemp(join(tmpdir(), 'sitescope-browser-'));
  const app = spawn(process.execPath, ['src/server/index.ts'], {
    env: { ...process.env, SITESCOPE_PORT: String(address.port), SITESCOPE_DATA_DIR: directory },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = once(app, 'exit');
  t.after(async () => {
    app.kill();
    await exited;
    await rm(directory, { recursive: true, force: true });
  });
  await Promise.race([
    once(app.stdout, 'data'),
    exited.then(([code]) => { throw new Error(`Server exited before startup (${code}).`); }),
  ]);

  const rejected = await fetch(`${url}/api/workspace`, { headers: { Origin: 'https://example.test' } });
  assert.equal(rejected.status, 403);
  const bad = await fetch(`${url}/api/projects`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"name":42}',
  });
  assert.equal(bad.status, 400);

  const browser = await chromium.launch({ executablePath: process.env.SITESCOPE_TEST_CHROMIUM });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' && !message.text().includes('409')) errors.push(message.text());
  });
  await page.goto(url);
  const workspaceLinks = page.getByRole('navigation').locator('.nav-group').first().getByRole('link');
  assert.equal((await workspaceLinks.first().textContent())?.trim(), 'New audit');
  assert.equal(await page.locator('.topbar').getByRole('link', { name: 'New audit' }).count(), 0);

  await page.getByRole('heading', { name: 'No audits yet' }).waitFor();
  await page.getByRole('button', { name: 'Add website' }).click();
  await page.getByLabel('Website name').fill('Controlled fixture');
  await page.getByLabel('Website URL').fill('example.test#target');
  await page.getByRole('button', { name: 'Save website' }).click();
  await page.getByRole('status').filter({ hasText: 'Controlled fixture' }).waitFor();
  await page.getByRole('navigation').getByRole('link', { name: 'Websites', exact: true }).click();
  await page.getByRole('rowheader', { name: 'Controlled fixture' }).waitFor();
  await page.getByText('https://example.test/', { exact: true }).waitFor();

  await page.getByRole('button', { name: 'Add website' }).click();
  await page.getByLabel('Website name').fill('Duplicate');
  await page.getByLabel('Website URL').fill('https://example.test/');
  await page.getByRole('button', { name: 'Save website' }).click();
  await page.getByRole('alert').filter({ hasText: 'already saved' }).waitFor();
  await page.keyboard.press('Escape');

  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByLabel('Workspace name').fill('Technical team');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await page.getByRole('status').filter({ hasText: 'Settings saved.' }).waitFor();
  await page.reload();
  await page.getByLabel('Workspace name').waitFor();
  assert.equal(await page.getByLabel('Workspace name').inputValue(), 'Technical team');
  await page.getByRole('link', { name: 'New audit', exact: true }).click();
  await page.getByRole('heading', { name: 'New audit' }).waitFor();
  await page.getByLabel('Website project').selectOption({ label: 'Controlled fixture' });
  assert.equal(await page.getByLabel('Page URL').inputValue(), 'https://example.test/');
  await page.getByLabel('Page URL').fill('http://127.0.0.1/');
  await page.getByRole('button', { name: 'Run audit' }).click();
  await page.getByRole('heading', { name: 'HTTP response' }).waitFor();
  await page.locator('.outcome').getByText('Limited', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Findings (1)', exact: true }).click();
  await page.getByText('Destination blocked', { exact: false }).click();
  await page.getByText('The destination is local, private or reserved.').waitFor();
  await page.getByLabel('Severity').selectOption('High');
  await page.getByText('No findings match these filters.').waitFor();

  const html = await readFile(new URL('./fixtures/page.html', import.meta.url));
  const result = await runAudit('https://www.example.com/', null, async url => url.pathname === '/robots.txt'
    ? { status: 404, headers: {}, body: Buffer.alloc(0) }
    : { status: 200, headers: { 'content-type': 'text/html' }, body: html });
  const rendered = await runAudit('https://render.example.com/', null, async target => target.pathname === '/robots.txt'
    ? { status: 404, headers: {}, body: Buffer.alloc(0) }
    : { status: 200, headers: { 'content-type': 'text/html' }, body: html },
    undefined, async ({ raw }) => ({
      raw, rendered: { ...raw, titles: ['Client title fixture'] }, outcome: 'Captured',
      browserUrl: 'https://render.example.com/', consoleErrors: ['Fixture diagnostic'], failedRequests: [], blockedRequests: [],
    }));
  const store = openStore(join(directory, 'workspace.sqlite'));
  const crawl = await new CrawlJob('https://crawl.example.com/', null, { ...defaultCrawlOptions, delayMs: 0 }, async target => {
    if (target.pathname === '/sitemap.xml') return {
      status: 200, headers: { 'content-type': 'application/xml' },
      body: Buffer.from('<urlset><url><loc>https://crawl.example.com/unverified</loc></url></urlset>'),
    };
    if (target.pathname === '/') return { status: 200, headers: { 'content-type': 'text/html' },
      body: Buffer.from('<title>Link fixture</title><nav><a href="/linked" rel="nofollow">Fixture navigation</a></nav>') };
    if (target.pathname === '/linked') return { status: 200, headers: { 'content-type': 'text/html' }, body: html };
    return { status: 404, headers: {}, body: Buffer.alloc(0) };
  }).done;
  try {
    store.saveAudit(result);
    store.saveAudit(rendered);
    store.saveAudit(crawl);
    const previous = await validationCrawl();
    const current = await validationCrawl(true);
    store.saveAudit({ ...previous, createdAt: '2026-12-10T00:00:00.000Z' });
    store.saveAudit({ ...current, createdAt: '2026-12-11T00:00:00.000Z' });
  }
  finally { store.close(); }
  await page.reload();
  await page.getByRole('link', { name: 'Audit history', exact: true }).last().click();
  await page.getByRole('link', { name: 'https://www.example.com/' }).click();
  await page.getByText('Audit fixture & diagnostics', { exact: false }).waitFor();
  await page.getByRole('heading', { name: 'Technical indexability' }).waitFor();
  await page.getByText('Noindex observed', { exact: true }).waitFor();
  await page.locator('.audit-view-nav').getByRole('link', { name: 'Structured data', exact: true }).click();
  await page.getByRole('heading', { name: 'Structured data evidence' }).waitFor();
  await page.getByRole('link', { name: 'Findings (5)', exact: true }).click();
  await page.getByLabel('Search findings').fill('noindex');
  await page.getByText('1 of 5 findings').waitFor();
  await page.getByRole('button', { name: 'Copy findings' }).click();
  await page.getByText('Markdown copied.').waitFor();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(copied.includes('# SiteScope audit report') && copied.includes('5 saved finding records'));
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download Markdown' }).click();
  assert.match((await downloading).suggestedFilename(), /\.md$/);
  await page.getByRole('link', { name: 'New audit', exact: true }).click();
  await page.getByLabel('Audit type').selectOption('crawl');
  await page.getByRole('spinbutton', { name: 'HTML page limit', exact: true }).fill('3');
  await page.getByLabel('Page URL').fill('http://127.0.0.1/');
  await page.getByRole('button', { name: 'Start crawl' }).click();
  const crawlDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download report', exact: true }).click();
  const downloadedPdf = await crawlDownload;
  assert.match(downloadedPdf.suggestedFilename(), /^sitescope-audit-.+\.pdf$/);
  const reportPath = await downloadedPdf.path();
  assert.match((await readFile(reportPath)).subarray(0, 8).toString(), /^%PDF-/);
  await page.getByRole('button', { name: 'View crawl results' }).click();
  await page.getByText('No HTML analysed · 1 processed', { exact: false }).waitFor();
  await page.getByRole('heading', { name: 'Audit summary' }).waitFor();
  await page.getByText('URLs excluded', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Findings (1)', exact: true }).click();
  await page.getByText('Destination blocked', { exact: false }).waitFor();
  await page.getByRole('link', { name: 'Audit history', exact: true }).last().click();
  await page.getByRole('link', { name: 'https://crawl.example.com/' }).click();
  await page.getByRole('heading', { name: 'XML sitemaps' }).waitFor();
  await page.getByText('Listed URLs without crawl evidence (1)').click();
  await page.locator('details[open]').getByText('https://crawl.example.com/unverified', { exact: true }).waitFor();
  await page.getByText('Internal link inventory (2 inspected source pages)').click();
  await page.getByLabel('Sort pages').selectOption('most');
  await page.locator('details.link-inventory').getByRole('button', { name: 'https://crawl.example.com/linked', exact: true }).click();
  await page.getByRole('button', { name: 'Incoming links', exact: true }).click();
  await page.getByText('Fixture navigation', { exact: true }).waitFor();
  await page.getByText('nofollow · nofollow on 1/1').waitFor();
  await page.getByLabel('Link placement').selectOption('Footer');
  await page.getByText('No links match these filters.').waitFor();

  await page.getByRole('link', { name: 'Audit history', exact: true }).last().click();
  await page.getByRole('link', { name: 'https://render.example.com/' }).click();
  await page.getByRole('heading', { name: 'Browser rendering' }).waitFor();
  await page.getByText('Metadata and headings comparison').click();
  await page.getByText('Client title fixture', { exact: true }).waitFor();
  await page.getByText('Console errors (1)').click();
  await page.getByText('Fixture diagnostic').waitFor();

  await page.getByRole('link', { name: 'New audit', exact: true }).click();
  await page.getByLabel('Compare with browser-rendered HTML').check();
  await page.getByLabel('Additional URLs').fill('http://127.0.0.1/selected');
  await page.getByLabel('Capture screenshot').check();
  await page.getByLabel('Page URL').fill('http://127.0.0.1/');
  await page.getByRole('button', { name: 'Run audit' }).click();
  await page.getByRole('link', { name: 'Findings (2)', exact: true }).click();
  await page.getByText('Rendering could not start', { exact: false }).waitFor();
  const selectedHistory = await (await page.request.get(`${url}/api/audits`)).json();
  assert.ok(selectedHistory.recent.some((audit: { url: string }) => audit.url === 'http://127.0.0.1/selected'));
  await page.getByRole('navigation').getByRole('link', { name: 'Websites', exact: true }).click();
  await page.getByRole('link', { name: 'New audit', exact: true }).click();
  const diagnostics = page.getByRole('group', { name: 'Performance & Security' });
  await diagnostics.getByRole('button', { name: 'Security', exact: true }).click();
  await page.getByRole('button', { name: 'Technical SEO', exact: true }).click();
  await diagnostics.getByRole('button', { name: 'Performance', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: 'Rendering Analysis', exact: true }).getAttribute('aria-pressed'), 'false');
  assert.ok(await page.getByLabel('Audit type').isDisabled());
  await page.getByLabel('Performance viewport').selectOption('mobile');
  await page.getByText('Planned as a separate audit tool.').waitFor();
  await page.getByLabel('Page URL').fill('http://127.0.0.1/');
  await page.getByRole('button', { name: 'Run audit' }).click();
  await page.getByRole('heading', { name: 'Performance & Security', exact: true }).waitFor();
  await page.getByRole('region', { name: 'Performance results' }).getByText('Unavailable · Mobile viewport').waitFor();
  await page.getByRole('region', { name: 'Security results' }).getByText('Unavailable', { exact: true }).waitFor();
  const diagnosticHistory = await (await page.request.get(`${url}/api/audits`)).json();
  assert.deepEqual(diagnosticHistory.recent[0].modules, ['performance', 'security']);
  await page.getByRole('navigation').getByRole('link', { name: 'Websites', exact: true }).click();
  await page.getByRole('button', { name: 'Edit Controlled fixture' }).click();
  await page.getByLabel('Website name').fill('Updated fixture');
  await page.getByRole('button', { name: 'Save website' }).click();
  await page.getByRole('link', { name: 'Audit history for Updated fixture' }).click();
  await page.getByRole('link', { name: 'http://127.0.0.1/', exact: true }).waitFor();
  await page.getByRole('link', { name: 'Back to websites' }).click();
  await page.getByRole('button', { name: 'Delete Updated fixture' }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Delete Updated fixture' }).click();
  await page.getByRole('button', { name: 'Delete website', exact: true }).click();
  await page.getByRole('heading', { name: 'No websites saved' }).waitFor();

  const recoveredStore = openStore(join(directory, 'workspace.sqlite'));
  try {
    const job = new CrawlJob('https://recovery.example.com/', null, { ...defaultCrawlOptions, inspectSitemaps: false },
      async () => { throw new Error('Recovery fixture must not fetch'); }, { save: state => recoveredStore.saveCrawl(state) });
    job.saveInterrupted();
    await job.done;
  } finally { recoveredStore.close(); }
  await page.getByRole('link', { name: 'New audit', exact: true }).click();
  await page.getByRole('button', { name: 'Resume crawl' }).waitFor();
  await page.getByRole('button', { name: 'Save partial results' }).click();
  await page.getByRole('button', { name: 'View crawl results' }).click();
  await page.getByText('Interrupted · 0 processed', { exact: false }).waitFor();

  await page.getByRole('link', { name: 'Compare audits', exact: true }).click();
  await page.getByRole('heading', { name: 'Compare audits', exact: true }).waitFor();
  const currentAudit = page.getByLabel('Current audit');
  const matching = currentAudit.getByRole('option', { name: /validation\.example\.org/ });
  await matching.first().waitFor({ state: 'attached' });
  await currentAudit.selectOption(await matching.first().getAttribute('value') ?? '');
  const baselineAudit = page.getByLabel('Baseline audit');
  const prior = baselineAudit.getByRole('option', { name: /validation\.example\.org/ });
  await baselineAudit.selectOption(await prior.getAttribute('value') ?? '');
  await page.getByRole('button', { name: 'Compare results' }).click();
  await page.getByRole('heading', { name: 'Observed changes' }).waitFor();
  await page.getByText('HTTP status changes (1)').click();
  await page.getByText('https://validation.example.org/missing · 404 → 200').waitFor();
  await page.getByLabel('Finding change').selectOption('No longer observed');
  await page.getByRole('rowheader', { name: 'HTTP 404 returned' }).waitFor();
  await page.getByRole('link', { name: 'Reports', exact: true }).click();
  await page.getByRole('heading', { name: 'Reports', exact: true }).waitFor();
  const reportRow = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'https://render.example.com/', exact: true }) });
  const historyDownload = page.waitForEvent('download');
  await reportRow.getByRole('button', { name: 'Download PDF', exact: true }).click();
  assert.match((await historyDownload).suggestedFilename(), /\.pdf$/);
  const textDownload = page.waitForEvent('download');
  await reportRow.getByRole('button', { name: 'Download full technical text', exact: true }).click();
  const technicalReport = await textDownload;
  assert.match(technicalReport.suggestedFilename(), /\.txt$/);
  assert.match(await readFile(await technicalReport.path(), 'utf8'), /Full technical report/);
  await page.getByRole('link', { name: 'Audit history', exact: true }).last().click();
  const deleteButton = page.getByRole('button', { name: /^Delete audit for https:\/\/render\.example\.com\// });
  await deleteButton.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await deleteButton.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete audit', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Deleted audit for https://render.example.com/.' }).waitFor();
  await page.reload();
  await page.getByRole('heading', { name: 'Saved audits' }).waitFor();
  assert.ok(!(await (await page.request.get(`${url}/api/audits`)).json()).recent.some((audit: { id: string }) => audit.id === rendered.id));
  assert.equal((await page.request.get(`${url}/api/audits/${rendered.id}/report.pdf`)).status(), 404);

  await page.getByRole('link', { name: 'Overview' }).click();

  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
  assert.deepEqual(errors, []);
});
