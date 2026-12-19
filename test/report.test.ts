import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AuditResult, Finding } from '../src/shared/audit.ts';
import { auditMarkdown } from '../src/shared/report.ts';

test('Markdown is generated from all saved evidence, including nested and untested findings', () => {
  const url = 'https://example.com/';
  const finding: Finding = {
    code: 'broken-link', url, title: 'Broken link', severity: 'High', kind: 'Confirmed error', confidence: 'High',
    evidence: 'HTTP 404', explanation: 'A target returned an error.', impact: 'Navigation fails.',
    remediation: 'Repair the link.', reference: url + 'docs',
  };
  const page: AuditResult = {
    id: 'page', projectId: null, url, finalUrl: url, createdAt: '2026-12-10',
    status: 200, outcome: 'Complete', pagesAnalysed: 1, issueCount: 1,
    findings: [finding, {
      ...finding, code: 'untested', severity: 'Not tested', title: 'Untested check',
      evidence: '# hostile heading\n<img src=tracker>',
    }], page: null, contentType: 'text/html', redirects: [],
  };
  const result: AuditResult = { ...page, findings: [], kind: 'crawl', crawl: {
    options: { maxPages: 1, maxDepth: 1, concurrency: 1, delayMs: 500 }, pages: [{ depth: 0, audit: page }],
    depthLimited: true, end: 'HTML page limit', remaining: 2, incompleteReasons: ['Two URLs remained'],
    budget: { requests: 3, requestLimit: 4, depthExcluded: 1, frontierExcluded: 0 },
    sitemaps: { documents: [], discovered: 1, matched: 0, unverified: [url + 'unverified'], limited: false },
  } };
  const markdown = auditMarkdown(result);
  for (const value of ['Broken link', 'HTTP 404', 'Repair the link', 'Confirmed issue', 'Untested check', '3/4',
    'Two URLs remained', url + 'docs', url + 'unverified', 'Interpretation limits']) assert.ok(markdown.includes(value), value);
  assert.ok(!markdown.includes('\n# hostile'));
  assert.ok(!markdown.includes('<img'));
});
