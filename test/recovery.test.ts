import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { CrawlJob } from '../src/audit/crawl.ts';
import type { ReadResource } from '../src/audit/transport.ts';
import { defaultCrawlOptions } from '../src/shared/crawl.ts';
import { openStore } from '../src/server/store.ts';
import { copyWorkspace, restoreWorkspace } from '../src/server/workspace-copy.ts';

const origin = 'https://example.com';
const options = { ...defaultCrawlOptions, delayMs: 0, inspectSitemaps: false };
const html = (text: string) => ({ status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from('<title>Fixture</title><body>' + text) });
const missing = { status: 404, headers: {}, body: Buffer.alloc(0) };

test('restores a persisted frontier and same audit identity without repeating completed pages', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sitescope-recovery-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'workspace.sqlite');
  let store = openStore(file);
  let entered!: () => void;
  const inFlight = new Promise<void>(resolve => { entered = resolve; });
  const original = new CrawlJob(origin + '/', null, options, async (url, _bytes, signal) => {
    if (url.pathname === '/robots.txt') return missing;
    if (url.pathname === '/') return html('<a href="/child">Child</a>');
    entered();
    await delay(10_000, undefined, { signal });
    return html('Child');
  }, { save: checkpoint => store.saveCrawl(checkpoint) });
  await inFlight;
  original.saveInterrupted();
  await original.done;
  store.close();

  store = openStore(file);
  try {
    const pending = store.recoverCrawl()!;
    assert.deepEqual(pending.queue, [{ url: origin + '/child', depth: 1 }]);
    assert.equal(store.pendingCrawl()?.processed, 1);
    assert.deepEqual(pending.requested, [origin + '/']);
    assert.throws(() => store.saveCrawl({ ...pending, id: 'different' }), /already exists/);
    const calls: string[] = [];
    const read: ReadResource = async url => {
      calls.push(url.pathname);
      return url.pathname === '/robots.txt' ? missing : html('Child');
    };
    const resumed = new CrawlJob(pending.url, pending.projectId, pending.options, read, {
      checkpoint: pending, save: checkpoint => store.saveCrawl(checkpoint),
    });
    const result = await resumed.done;
    assert.equal(result.id, original.id);
    assert.equal(result.createdAt, pending.startedAt);
    assert.equal(result.pagesAnalysed, 2);
    assert.equal(result.crawl?.budget?.requests, 2);
    assert.deepEqual(calls, ['/robots.txt', '/child']);
    store.finishCrawl(result);
    assert.equal(store.pendingCrawl(), null);
    assert.equal(store.getAudit(result.id)?.pagesAnalysed, 2);
  } finally { store.close(); }
});

test('can save an interrupted checkpoint without opening any network requests', async () => {
  const store = openStore(':memory:');
  try {
    const job = new CrawlJob(origin + '/', null, options, async () => missing, { save: state => store.saveCrawl(state) });
    job.saveInterrupted();
    await job.done;
    const pending = store.recoverCrawl()!;
    let attempted = false;
    const saved = new CrawlJob(pending.url, null, pending.options, async () => { attempted = true; return missing; }, { checkpoint: pending, save: state => store.saveCrawl(state) });
    saved.saveInterrupted();
    const result = await saved.done;
    assert.equal(attempted, false);
    assert.equal(result.crawl?.end, 'Interrupted');
    assert.equal(result.crawl?.remaining, 1);
    store.finishCrawl(result);
  } finally { store.close(); }
});

test('ends honestly when the active crawl deadline expires', async () => {
  const job = new CrawlJob(origin + '/', null, options, async (url, _bytes, signal) => {
    if (url.pathname === '/robots.txt') return missing;
    await delay(10_000, undefined, { signal });
    return html('Too late');
  }, { save: () => {}, activeLimitMs: 30 });
  const result = await job.done;
  assert.equal(result.outcome, 'Limited');
  assert.equal(result.crawl?.end, 'Time limit');
  assert.equal(result.pagesAnalysed, 0);
});

test('copies live SQLite data and checkpoints, restores separately, and refuses overwrites', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sitescope-backup-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, 'workspace.sqlite');
  const backup = join(directory, 'backup.sqlite');
  const restored = join(directory, 'restored');
  const store = openStore(source);
  try {
    const registered = store.addProject('Fixture', origin + '/')!;
    const job = new CrawlJob(registered.url, registered.id, options, async () => missing, { save: state => store.saveCrawl(state) });
    job.saveInterrupted();
    await job.done;
    await copyWorkspace(source, backup);
    const before = await readFile(backup);
    await assert.rejects(copyWorkspace(source, backup), { code: 'EEXIST' });
    assert.deepEqual(await readFile(backup), before);
    await restoreWorkspace(backup, restored);
    await assert.rejects(restoreWorkspace(backup, restored), { code: 'EEXIST' });
    const restoredStore = openStore(join(restored, 'workspace.sqlite'));
    try {
      assert.deepEqual(restoredStore.read().projects, [registered]);
      assert.equal(restoredStore.recoverCrawl()?.id, job.id);
    } finally { restoredStore.close(); }
    const invalid = join(directory, 'invalid.sqlite');
    await writeFile(invalid, 'invalid');
    await assert.rejects(copyWorkspace(invalid, join(directory, 'missing.sqlite')));
  } finally { store.close(); }
});

test('pages audit history across equal timestamps and keeps project filtering stable', () => {
  const store = openStore(':memory:');
  try {
    for (let index = 0; index < 102; index++) {
      const id = String(index).padStart(36, '0');
      store.saveAudit({
        id, projectId: 'project', url: origin, finalUrl: origin, createdAt: '2026-12-11',
        outcome: 'Complete', status: 200, pagesAnalysed: 1, issueCount: 0,
        contentType: 'text/html', redirects: [], page: null, findings: [],
      });
    }
    const first = store.listAudits('project');
    assert.equal(first.recent.length, 100);
    const rest = store.listAudits('project', first.nextCursor!)!;
    assert.equal(rest.recent.length, 2);
    assert.equal(rest.nextCursor, undefined);
    assert.equal(rest.total, 102);
    assert.equal(new Set([...first.recent, ...rest.recent].map(record => record.id)).size, 102);
    assert.equal(store.listAudits('other-project', first.nextCursor!), null);
  } finally { store.close(); }
});
