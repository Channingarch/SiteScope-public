import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { handleApi } from '../src/server/api.ts';
import { openStore } from '../src/server/store.ts';
import { renderAuditPdf } from '../src/report/pdf.ts';
import { auditEvaluations, auditText, findingCounts, unverifiedSitemapDestinations } from '../src/shared/report.ts';
import { reportFixture } from './fixtures/validation/report-site.ts';
import type { AuditResult, Finding } from '../src/shared/audit.ts';

function savedAudit(): AuditResult {
  return {
    id: randomUUID(), projectId: null, url: 'https://example.com/', finalUrl: 'https://example.com/', outcome: 'Limited',
    status: 200, contentType: 'text/html', page: null, redirects: [], findings: [], createdAt: '2026-12-14T12:00:00Z',
    pagesAnalysed: 1, issueCount: 24,
  };
}

test('SiteScope PDF uses saved findings, groups priorities and paginates locally', async () => {
  const result = savedAudit();
  for (let index = 0; index < 24; index++) {
    result.findings.push({
      code: `rule-${index}`, title: `Finding number ${index}`, url: result.url, severity: ['High', 'Medium', 'Low'][index % 3] as Finding['severity'],
      kind: 'Recommendation', confidence: 'High', explanation: 'Controlled finding', impact: 'Test impact',
      remediation: 'Correct the fixture.', evidence: 'Example evidence.',
    });
  }
  const content = await renderAuditPdf(result);
  const structure = content.toString('latin1');
  assert.match(structure, /^%PDF-/);
  assert.match(structure, /\(SiteScope Audit\)/);
  assert.match(structure, /\(SiteScope\)/);
  assert.ok((structure.match(/\/Type \/Page\b/g) ?? []).length > 1);
  assert.match(structure, /%%EOF\s*$/);
  assert.doesNotMatch(structure, /\/JavaScript|\/OpenAction/);
});


test('PDF generation falls back to built-in fonts when the optional font files are missing', async t => {
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('@fontsource/inter/files/')) {
        throw Object.assign(new Error('Missing font fixture'), { code: 'ERR_MODULE_NOT_FOUND' });
      }
      return next(specifier, context);
    },
  });
  t.after(() => hook.deregister());
  const pdf = (await renderAuditPdf(savedAudit())).toString('latin1');
  assert.match(pdf, /^%PDF-/);
  assert.match(pdf, /\/BaseFont \/Helvetica-Bold/);
  assert.match(pdf, /%%EOF\s*$/);
});

test('PDF API reports a missing dependency as recoverable without exposing internal paths', async t => {
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === '../report/pdf.ts') {
        throw Object.assign(new Error('Synthetic internal filesystem path'), { code: 'ERR_MODULE_NOT_FOUND' });
      }
      return next(specifier, context);
    },
  });
  t.after(() => hook.deregister());
  const reportError = t.mock.method(console, 'error', () => {});
  const store = openStore(':memory:');
  t.after(() => store.close());
  const audit = savedAudit();
  store.saveAudit(audit);
  let status: number | undefined;
  let body = '';
  const response = {
    writeHead(code: number) { status = code; },
    end(value: string) { body = value; },
  } as unknown as ServerResponse;
  await handleApi({ url: `/api/audits/${audit.id}/report.pdf`, method: 'GET' } as IncomingMessage, response, store);
  assert.equal(status, 503);
  assert.match(JSON.parse(body).error, /run npm ci/);
  assert.doesNotMatch(body, /internal filesystem path/);
  assert.equal(reportError.mock.callCount(), 1);
  assert.ok(store.hasAudit(audit.id));
});


test('client PDF and full text handle both clean and incomplete crawls from the saved evidence', async () => {
  const [clean, incomplete] = await Promise.all([reportFixture(true), reportFixture()]);
  assert.equal(findingCounts(clean).actionable, 0);
  assert.ok(auditEvaluations(clean).counts.Passed > 0);
  assert.equal(clean.outcome, 'Complete');
  assert.equal(incomplete.outcome, 'Limited');
  assert.equal(findingCounts(incomplete).observations, 1);
  assert.ok((incomplete.durationMs ?? -1) >= 0);
  const unverified = unverifiedSitemapDestinations(incomplete);
  assert.equal(unverified.length, 3);
  assert.match(unverified.find(entry => entry.url.endsWith('/blocked'))?.reason ?? '', /robots.txt/i);
  assert.match(unverified.find(entry => entry.url.endsWith('/unlinked-report-fixture'))?.reason ?? '', /disabled/);
  assert.match(unverified.find(entry => entry.url.endsWith('/protected-report-fixture'))?.reason ?? '', /HTTP 403/);
  const report = auditText(incomplete);
  assert.match(report, /Rule evaluations/);
  assert.match(report, /Report identifier/);
  assert.match(report, /Informational 1/);
  assert.match(report, /unlinked-report-fixture/);
  const cleanPdf = (await renderAuditPdf(clean)).toString('latin1');
  assert.equal((cleanPdf.match(/\/Type \/Page\b/g) ?? []).length, 1);
  const incompletePdf = (await renderAuditPdf(incomplete)).toString('latin1');
  assert.ok((incompletePdf.match(/\/Type \/Page\b/g) ?? []).length > 1);
});
