import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { normalizeWebsiteUrl, validateName, ValidationError } from '../src/shared/workspace.ts';
import { openStore } from '../src/server/store.ts';

test('normalizes domains while preserving path, query order and HTTP', () => {
  assert.equal(normalizeWebsiteUrl('  EXAMPLE.com/Case/?b=2&a=1#anchor  '), 'https://example.com/Case/?b=2&a=1');
  assert.equal(normalizeWebsiteUrl('http://EXAMPLE.com:80'), 'http://example.com/');
  assert.equal(normalizeWebsiteUrl('bücher.de'), 'https://xn--bcher-kva.de/');
});

test('rejects missing, ambiguous and unsupported URL inputs', () => {
  for (const input of ['', null, 'https://person:secret@example.com', 'ftp://example.com', 'https://bad host/', 'https://example.com\\a', '//example.com', 'https:///example.com', 'javascript:80']) {
    assert.throws(() => normalizeWebsiteUrl(input), ValidationError);
  }
});

test('validates project and workspace names', () => {
  assert.equal(validateName('  Client Website  '), 'Client Website');
  for (const input of [42, '   ', 'a'.repeat(81)]) {
    assert.throws(() => validateName(input), ValidationError);
  }
});

test('local SQLite store persists projects and settings across restarts', () => {
  const directory = mkdtempSync(join(tmpdir(), 'sitescope-store-'));
  const file = join(directory, 'workspace.sqlite');
  const store = openStore(file);
  try {
    assert.deepEqual(store.read(), { projects: [], settings: { name: 'Local workspace' } });
    const project = store.addProject('Client Website', 'https://example.test/');
    assert.ok(project);
    assert.equal(store.addProject('Duplicate', 'https://example.test/'), null);
    store.renameWorkspace('My Workspace');
    store.close();
    const reopened = openStore(file);
    try {
      assert.deepEqual(reopened.read(), { projects: [project], settings: { name: 'My Workspace' } });
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('website edits preserve identity and deletion supports detaching or removing nested audits', () => {
  const store = openStore(':memory:');
  try {
    const first = store.addProject('Original', 'https://example.com/')!;
    const second = store.addProject('Other', 'https://example.org/')!;
    assert.equal(store.updateProject(first.id, 'Duplicate', second.url), null);
    assert.equal(store.updateProject('missing', 'Missing', first.url), undefined);
    assert.deepEqual(store.updateProject(first.id, 'Updated', 'https://example.net/'),
      { ...first, name: 'Updated', url: 'https://example.net/' });
    for (const project of [first, second]) {
      const result = {
        id: project.id, projectId: project.id, url: project.url, finalUrl: project.url, createdAt: project.createdAt,
        outcome: 'Limited' as const, status: null, pagesAnalysed: 0, issueCount: 0, contentType: '',
        findings: [], redirects: [], page: null,
      };
      store.saveAudit({
        ...result, kind: 'crawl', crawl: {
          options: { maxPages: 25, maxDepth: 3, concurrency: 2, delayMs: 500 },
          end: 'No HTML analysed', depthLimited: false, remaining: 0,
          pages: [{ depth: 0, audit: { ...result, id: 'seed' } }],
        },
      });
    }
    assert.equal(store.listAudits(first.id).total, 1);
    assert.equal(store.deleteProject(first.id, false), true);
    assert.equal(store.getAudit(first.id)?.projectId, null);
    assert.equal(store.getAudit(first.id)?.crawl?.pages[0].audit.projectId, null);
    assert.equal(store.getAudit(first.id)?.url, first.url);
    assert.equal(store.listAudits(first.id).total, 0);
    assert.equal(store.deleteProject(second.id, true), true);
    assert.equal(store.getAudit(second.id), null);
    assert.equal(store.listAudits().total, 1);
  } finally { store.close(); }
});
