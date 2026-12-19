import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runAudit } from '../src/audit/run.ts';
import { auditMarkdown, auditText, findingCounts } from '../src/shared/report.ts';
import { renderDifferences } from '../src/shared/rendering.ts';
import type { RenderSnapshot } from '../src/shared/rendering.ts';

const origin = 'https://example.com/';
const robots = { status: 404, headers: {}, body: Buffer.alloc(0) };

test('successful assets skip HTML findings and keep an explicit resource class', async () => {
  const asset = await runAudit(origin + 'logo.webp', null, async url => url.pathname === '/robots.txt' ? robots
    : { status: 200, headers: { 'content-type': 'image/webp' }, body: Buffer.alloc(0) });
  assert.equal(asset.resourceKind, 'Asset');
  assert.equal(asset.outcome, 'Complete');
  assert.equal(asset.pagesAnalysed, 0);
  assert.deepEqual(asset.findings, []);
});

test('exports decoded headings and entities in plain text, with a concise option', async () => {
  const result = await runAudit(origin, null, async url => url.pathname === '/robots.txt' ? robots : {
    status: 200, headers: { 'content-type': 'text/html' },
    body: Buffer.from('<title>Example</title><h1>Hosting &amp; maintenance<span style="display:inline-block">Plans</span></h1>'),
  });
  assert.deepEqual(result.page?.headings, [{ level: 1, text: 'Hosting & maintenance Plans' }]);
  assert.match(auditText(result), /H1 Hosting & maintenance Plans/);
  assert.doesNotMatch(auditText(result), /Hosting &amp;/);
  assert.match(auditMarkdown(result, 'summary'), /Actionable findings/);
  assert.doesNotMatch(auditMarkdown(result, 'summary'), /URL evidence/);
  const baseline = findingCounts(result);
  result.findings.push({
    ...result.findings[0], kind: 'Observation', severity: 'Medium',
  }, { ...result.findings[0], severity: 'Not applicable' });
  const counts = findingCounts(result);
  assert.equal(counts.actionable, baseline.actionable);
  assert.equal(counts.observations, baseline.observations + 1);
  assert.equal(counts.notApplicable, 1);
});

test('render differences distinguish changed declarations and added or removed meaningful elements', () => {
  const raw: RenderSnapshot = {
    titles: ['Old'], descriptions: [], canonicals: [], resolvedCanonicals: [], robots: [], googlebot: [], headings: ['H1 Before'],
    bodyCharacters: 5, links: ['https://example.com/one'], jsonLdBlocks: 1, repeatedJsonLdBlocks: 0,
    mainContent: ['Original content'], structuredEntities: ['Organization · #old'],
  };
  const changes = renderDifferences(raw, {
    ...raw, titles: ['New'], mainContent: ['Changed content'], links: ['https://example.com/two'], structuredEntities: [],
  });
  assert.deepEqual(changes.find(item => item.label === 'Titles')?.changed, [{ before: 'Old', after: 'New' }]);
  assert.deepEqual(changes.find(item => item.label === 'Main content')?.added, ['Changed content']);
  assert.deepEqual(changes.find(item => item.label === 'Links')?.removed, ['https://example.com/one']);
  assert.deepEqual(changes.find(item => item.label === 'Structured entities')?.removed, ['Organization · #old']);
});
