import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditCoverage, auditFindings, auditMarkdown, auditMetrics, findingsCsv } from '../src/shared/report.ts';
import { compareAudits } from '../src/shared/comparison.ts';
import { origin, validationCrawl } from './fixtures/validation/site.ts';

test('detects deliberate technical defects while leaving healthy controls and uncovered targets alone', async () => {
  const audit = await validationCrawl();
  const pages = new Map(audit.crawl?.pages.map(entry => [new URL(entry.audit.finalUrl).pathname, entry.audit]));
  const codes = (path: string) => pages.get(path)?.findings.map(finding => finding.code) ?? [];
  assert.equal(audit.outcome, 'Complete');
  assert.equal(pages.get('/')?.page?.headings[0].text, 'Archive visit guide');
  assert.equal(pages.get('/ready')?.page?.headings[0].text, 'International & regional collections');
  assert.equal(pages.get('/help')?.findings.some(finding => finding.kind !== 'Check'), false);
  assert.deepEqual(pages.get('/')?.links?.details?.find(edge => edge.target.endsWith('/tour'))?.placements, ['Navigation', 'Contextual']);
  assert.deepEqual(pages.get('/')?.links?.details?.find(edge => edge.target.endsWith('/help'))?.placements, ['Navigation', 'Footer']);
  assert.ok(codes('/').includes('broken-internal-links'));
  assert.ok(codes('/tour').includes('canonical-chain'));
  assert.ok(codes('/loop-a').includes('canonical-loop'));
  assert.ok(codes('/conflict').includes('canonical-conflict'));
  assert.ok(codes('/soft').includes('soft-404'));
  assert.ok(codes('/hard').includes('http-error'));
  assert.ok(!codes('/hard').includes('soft-404'));
  assert.equal(codes('/lost').includes('soft-404'), false);
  const all = auditFindings(audit);
  assert.equal(all.find(finding => finding.code === 'near-duplicate-content')?.kind, 'Manual review');
  assert.equal(all.find(finding => finding.code === 'duplicate-title')?.affectedPages?.length, 2);
  assert.ok(all.some(finding => finding.code === 'schema-entity-name-conflict'));
  assert.deepEqual(all.find(finding => finding.code === 'schema-cross-page-reference')?.affectedTargets, [origin + '/entities#missing']);
});

test('reports separate rule counts, coverage and actionable evidence across report variants', async () => {
  const audit = await validationCrawl();
  const summary = auditMarkdown(audit, 'summary');
  const actionable = auditMarkdown(audit, 'actionable');
  const full = auditMarkdown(audit, 'detailed');
  const counts = auditMetrics(audit);
  assert.ok(counts.evaluations > counts.rules);
  assert.ok(counts.pagesWithoutActionableFindings > 0);
  assert.deepEqual(auditCoverage(audit).rendering, 'Not requested');
  assert.deepEqual(auditCoverage(audit).performance, 'Not requested');
  assert.match(summary, /complete within configured crawl scope/i);
  assert.match(summary, /more actionable groups/);
  assert.doesNotMatch(summary, /## URL evidence/);
  assert.match(actionable, /Affected pages:.*\/tour.*\/tours/);
  assert.doesNotMatch(actionable, /Baseline HTML checks passed/);
  assert.match(full, /## URL evidence/);
  assert.match(full, /Baseline HTML checks passed/);
  assert.match(findingsCsv(audit), /"Affected pages"/);
});

test('compares observed HTTP regressions and keeps insufficient comparisons unverified', async () => {
  const broken = await validationCrawl();
  const repaired = await validationCrawl(true);
  const changes = compareAudits(broken, repaired);
  assert.ok(changes);
  assert.deepEqual(changes.responses, [{ url: origin + '/missing', before: 404, after: 200 }]);
  assert.ok(changes.findings.some(item => item.finding.code === 'http-error'
    && item.url.endsWith('/missing') && item.status === 'No longer observed'));
  assert.ok(changes.findings.some(item => item.finding.code === 'broken-internal-links' && item.status === 'Unverified change'));
  assert.ok(changes.findings.some(item => item.finding.code === 'canonical-loop' && item.status === 'Recurring'));
  assert.ok(changes.warnings.some(warning => warning.includes('Cross-page')));
  assert.equal(compareAudits(broken, broken), null);
  assert.equal(compareAudits(broken, { ...repaired, url: origin + '/different' }), null);
});

test('bounded metadata extraction does not report missing values beyond the captured sample', async () => {
  const { runAudit } = await import('../src/audit/run.ts');
  const result = await runAudit(origin + '/', null, async url => url.pathname === '/robots.txt'
    ? { status: 404, headers: {}, body: Buffer.alloc(0) }
    : { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: Buffer.from(
      '<!doctype html><head>' + '<title></title><meta name="description" content="">'.repeat(30)
      + '<title>Actual title</title><meta name="description" content="Actual description"></head>') });
  assert.ok(result.findings.some(item => item.code === 'title-multiple'));
  assert.ok(result.findings.some(item => item.code === 'description-multiple'));
  assert.ok(!result.findings.some(item => ['title-missing', 'description-missing'].includes(item.code)));
  assert.equal(result.page?.ruleEvaluations?.find(rule => rule.code === 'title-missing')?.state, 'Partial');
  assert.equal(result.page?.ruleEvaluations?.find(rule => rule.code === 'image-alt')?.state, 'Not applicable');
});

test('incomplete follow-up coverage keeps a missing finding unverified even with an observed HTTP change', async () => {
  const broken = await validationCrawl();
  const repaired = await validationCrawl(true);
  const limited = { ...repaired, outcome: 'Limited' as const, crawl: { ...repaired.crawl!, remaining: 1, end: 'HTML page limit' as const } };
  const changes = compareAudits(broken, limited);
  assert.ok(changes?.responses.some(item => item.url.endsWith('/missing') && item.before === 404 && item.after === 200));
  assert.equal(changes?.findings.find(item => item.url.endsWith('/missing') && item.finding.code === 'http-error')?.status, 'Unverified change');
});

test('heading extraction separates explicit layout lines and preserves inline word fragments', async () => {
  const { inspectHtml } = await import('../src/audit/analysis.ts');
  const source = '<h1><span class="block">Websites for Australian</span><span class="block">small service businesses.</span></h1>'
    + '<h2><span>Inter</span><strong>national</strong> &amp; regional collections</h2>'
    + '<h3><span class="block" style="display:inline">Field</span><span>work</span></h3>';
  const headings = inspectHtml(Buffer.from(source), 'text/html', '', origin).page.headings.map(item => item.text);
  assert.deepEqual(headings, ['Websites for Australian small service businesses.', 'International & regional collections', 'Fieldwork']);
});

test('canonical validation follows observed redirect hops and identifies loops without new requests', async () => {
  const { CrawlJob } = await import('../src/audit/crawl.ts');
  const { defaultCrawlOptions } = await import('../src/shared/crawl.ts');
  const requests: string[] = [];
  const crawl = await new CrawlJob(origin + '/', null, { ...defaultCrawlOptions, concurrency: 1, delayMs: 0, inspectSitemaps: false }, async url => {
    requests.push(url.pathname);
    const data = (body: string) => ({ status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from(body) });
    const redirect = (location: string) => ({ status: 301, headers: { location }, body: Buffer.alloc(0) });
    switch (url.pathname) {
      case '/': return data('<title>Chain fixture</title><link rel="canonical" href="/first"><h1>Chain fixture</h1><a href="/first">First</a><a href="/cycle">Cycle</a>');
      case '/first': return redirect('/second');
      case '/second': return redirect('/preferred');
      case '/preferred': return data('<title>Preferred page</title><h1>Preferred page</h1>');
      case '/cycle': return data('<title>Loop fixture</title><link rel="canonical" href="/loop-one"><h1>Loop fixture</h1><a href="/loop-one">Loop</a>');
      case '/loop-one': return redirect('/loop-two');
      case '/loop-two': return redirect('/loop-one');
      default: return { status: 404, headers: {}, body: Buffer.alloc(0) };
    }
  }).done;
  const redirects = auditFindings(crawl).filter(finding => finding.code === 'canonical-redirect');
  assert.deepEqual(redirects.find(item => item.url === origin + '/')?.affectedTargets,
    ['/first', '/second', '/preferred'].map(path => origin + path));
  assert.match(redirects.find(item => item.url.endsWith('/cycle'))?.title ?? '', /loop/);
  assert.equal(requests.filter(path => path === '/loop-one').length, 1);
});
