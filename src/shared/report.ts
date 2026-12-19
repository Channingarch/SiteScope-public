import { isIssue, moduleLabels, severities } from './audit.ts';
import type { AuditResult, Finding } from './audit.ts';
import { renderDifferences } from './rendering.ts';
import { graphForAudit } from './links.ts';
import { crawlCoverage } from './crawl.ts';
import { formatMetric, performanceMetrics, performanceScope, securityScope } from './diagnostics.ts';

export const classifications = ['Confirmed issue', 'Potential issue', 'Recommendation', 'Observation', 'Untested check', 'Not applicable', 'Passed'] as const;

export function classifyFinding(finding: Finding): typeof classifications[number] {
  if (finding.severity === 'Not tested') return 'Untested check';
  if (finding.severity === 'Not applicable') return 'Not applicable';
  if (finding.severity === 'Passed') return 'Passed';
  if (finding.kind === 'Confirmed error') return 'Confirmed issue';
  if (finding.kind === 'Manual review') return 'Potential issue';
  if (finding.kind === 'Recommendation') return 'Recommendation';
  return 'Observation';
}

export function prioritizeFindings(findings: Finding[]) {
  return [...findings].sort((left, right) =>
    classifications.indexOf(classifyFinding(left)) - classifications.indexOf(classifyFinding(right))
      || severities.indexOf(left.severity) - severities.indexOf(right.severity));
}

export function auditFindings(result: AuditResult): Finding[] {
  return [...result.findings, ...(result.crawl?.pages.flatMap(entry => entry.audit.findings) ?? [])];
}

const escape = (value: string) => value.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}\[\]()|#~]/g, '\\$&')
  .replace(/&(?=[a-zA-Z#][a-zA-Z0-9#]*;)/g, '\\&').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const list = (values: string[]) => values.map(value => `- ${escape(value)}`).join('\n');

export function findingPages(finding: Finding): string[] {
  return [...new Set([finding.url, ...(finding.affectedPages ?? [])])];
}

export const evaluationOutcomes = ['Actionable', 'Informational', 'Passed', 'Untested', 'Not applicable', 'Outcome unavailable'] as const;
type EvaluationOutcome = typeof evaluationOutcomes[number];

export function auditEvaluations(audit: AuditResult) {
  const entries = new Map<string, { code: string; url: string; outcome: EvaluationOutcome; partial: boolean }>();
  const key = (code: string, url: string) => JSON.stringify([code, url]);
  const pages = audit.crawl?.pages.map(entry => entry.audit) ?? [audit];
  for (const page of pages) for (const rule of page.page?.ruleEvaluations ?? []) {
    const outcome = rule.state === 'Not applicable' ? 'Not applicable' : rule.state === 'Partial' ? 'Untested'
      : rule.passed ? 'Passed' : 'Outcome unavailable';
    entries.set(key(rule.code, page.finalUrl), { code: rule.code, url: page.finalUrl, outcome, partial: rule.state === 'Partial' });
  }
  const priority: EvaluationOutcome[] = ['Actionable', 'Informational', 'Untested', 'Not applicable', 'Passed', 'Outcome unavailable'];
  for (const finding of auditFindings(audit)) {
    if (finding.code === 'html-baseline') continue;
    const outcome: EvaluationOutcome = isIssue(finding) ? 'Actionable'
      : finding.severity === 'Not tested' ? 'Untested' : finding.severity === 'Not applicable' ? 'Not applicable'
      : finding.severity === 'Passed' ? 'Passed' : 'Informational';
    for (const url of findingPages(finding)) {
      const id = key(finding.code, url);
      const previous = entries.get(id);
      if (!previous || priority.indexOf(outcome) < priority.indexOf(previous.outcome)) {
        entries.set(id, { code: finding.code, url, outcome, partial: previous?.partial ?? false });
      }
    }
  }
  const records = [...entries.values()];
  const counts = Object.fromEntries(evaluationOutcomes.map(outcome => [
    outcome, records.filter(record => record.outcome === outcome).length,
  ])) as Record<EvaluationOutcome, number>;
  return { records, counts };
}

export function auditMetrics(audit: AuditResult) {
  const affected = new Set(auditFindings(audit).filter(isIssue).flatMap(findingPages));
  const pages = audit.crawl?.pages.map(entry => entry.audit) ?? [audit];
  const analysed = new Set(pages.filter(page => page.page).map(page => page.finalUrl));
  const { records, counts } = auditEvaluations(audit);
  return {
    rules: new Set(records.map(item => item.code)).size,
    evaluations: records.length,
    counts,
    partialBaselineEvaluations: records.filter(entry => entry.partial).length,
    nonApplicableBaselineEvaluations: counts['Not applicable'],
    affectedUrls: affected.size,
    pagesWithoutActionableFindings: [...analysed].filter(url => !affected.has(url)).length,
  };
}

export function auditDuration(audit: AuditResult) {
  if (audit.durationMs === undefined) return 'Unavailable in this saved audit';
  if (audit.durationMs < 1000) return `${audit.durationMs} ms`;
  const seconds = Math.round(audit.durationMs / 1000);
  return seconds < 60 ? `${seconds} sec` : `${Math.floor(seconds / 60)} min ${seconds % 60} sec`;
}

export function unverifiedSitemapDestinations(audit: AuditResult) {
  const crawl = audit.crawl;
  if (!crawl?.sitemaps) return [];
  const attempts = new Map(crawl.pages.map(entry => [entry.audit.url, entry.audit]));
  return [...new Set(crawl.sitemaps.unverified)].map(url => {
    const attempt = attempts.get(url);
    const rows = attempt?.findings.filter(item => item.severity === 'Not tested') ?? [];
    let reason = [...new Set(rows.map(item => item.title))].join('; ');
    if (!reason) {
      if (attempt?.status && ([401, 403, 429].includes(attempt.status) || attempt.status >= 500)) {
        reason = `HTTP ${attempt.status} was observed, but access or a server error prevented verification of the destination content.`;
      } else if (attempt) reason = 'The saved request contains no verified response for this destination.';
      else if (crawl.options.auditSitemapOnly === false) reason = 'Independent checks of unlinked sitemap URLs were disabled, and link traversal did not verify this destination.';
      else if (crawl.end !== 'Queue exhausted') reason = `The crawl stopped before a response was recorded. Stop reason: ${crawl.end}.`;
      else reason = 'No request for this destination was recorded within the configured crawl scope.';
    }
    return { url, reason };
  });
}

export function crawlLimitations(audit: AuditResult) {
  const crawl = audit.crawl;
  if (!crawl) return [];
  return [...new Set(crawl.incompleteReasons ?? [])].filter(reason =>
    reason !== crawl.end
    && !(crawl.sitemaps && /^\d+ sitemap destinations remain unverified$/.test(reason))
    && !(crawl.sitemaps?.limited && reason === 'Sitemap inspection was limited'));
}

export function auditCoverage(audit: AuditResult) {
  const pages = audit.crawl?.pages.map(entry => entry.audit) ?? [audit];
  const http = pages.filter(page => page.status !== null || page.redirects.length > 0).length;
  const headers = audit.crawl ? `${http}/${pages.length} processed URLs returned HTTP evidence` : http ? 'HTTP response evidence captured' : 'No HTTP response evidence captured';
  return {
    http: headers + ` · ${audit.pagesAnalysed} HTML pages analysed`,
    rendering: audit.rendering?.outcome ?? (audit.modules?.includes('rendering') ? 'Unavailable' : 'Not requested'),
    performance: audit.performance?.outcome ?? (audit.modules?.includes('performance') ? 'Unavailable' : 'Not requested'),
  };
}

export type ReportDetail = 'summary' | 'actionable' | 'detailed';

export function findingCounts(result: AuditResult) {
  const findings = auditFindings(result);
  return {
    actionable: findings.filter(isIssue).length,
    observations: findings.filter(item => classifyFinding(item) === 'Observation').length,
    passed: findings.filter(item => item.severity === 'Passed').length,
    untested: findings.filter(item => item.severity === 'Not tested').length,
    notApplicable: findings.filter(item => item.severity === 'Not applicable').length,
  };
}

export function auditMarkdown(result: AuditResult, detail: ReportDetail = 'detailed') {
  const counts = findingCounts(result);
  const detailed = detail === 'detailed';
  const metrics = auditMetrics(result);
  const coverage = auditCoverage(result);
  const sitemapUnverified = unverifiedSitemapDestinations(result);
  const profile = detail === 'summary' ? 'Executive summary' : detail === 'actionable' ? 'Actionable findings' : 'Full technical report';
  const lines = ['# SiteScope audit report', '', `## ${profile}`, '',
    `- **Starting URL** ${escape(result.url)}`,
    `- **Final URL** ${escape(result.finalUrl)}`,
    `- **Audit type** ${result.crawl ? 'Site crawl' : 'Single page'}`,
    ...(result.modules ? [`- **Modules** ${result.modules.map(module => moduleLabels[module]).join(', ')}`] : []),
    `- **Started** ${escape(result.createdAt)}`,
    `- **Report identifier** ${escape(result.id)}`,
    `- **${result.crawl ? 'Active crawl duration' : 'Audit duration'}** ${auditDuration(result)}`,
    `- **Coverage** ${result.outcome}${result.crawl ? ' within configured crawl scope' : ''}`,
    `- **HTTP analysis** ${coverage.http}`,
    `- **Browser rendering** ${coverage.rendering}`,
    `- **Performance testing** ${coverage.performance}`,
    `- **Unique recorded rules** ${metrics.rules}`,
    `- **Recorded rule evaluations (rule × URL)** ${metrics.evaluations}`,
    `- **URLs with actionable findings** ${metrics.affectedUrls}`,
    `- **Analysed HTML pages without actionable findings** ${metrics.pagesWithoutActionableFindings}`,
    `- **Rule evaluation outcomes** ${evaluationOutcomes.map(outcome => outcome + ' ' + metrics.counts[outcome]).join(' · ')}`,
    `- **Partially inspected rule evaluations** ${metrics.partialBaselineEvaluations}`,
    '- Each recorded rule–URL pair is counted once. Untested, non-applicable and historical unknown outcomes are listed separately from passes.',
    `- **Saved finding records** ${counts.actionable} actionable · Observations ${counts.observations} · Passed ${counts.passed} · Untested ${counts.untested} · Not applicable ${counts.notApplicable}`,
    ...(result.resourceKind ? [`- **Resource class** ${result.resourceKind}`] : []),
    `- **HTML pages analysed** ${result.pagesAnalysed}`,
  ];
  if (result.crawl) {
    const { coverage, pages, options, budget, end, remaining, sitemaps } = result.crawl;
    const counts = coverage ?? crawlCoverage(pages);
    lines.push('', '## Crawl coverage', '',
      `- **Stop reason** ${end}`,
      `- **${budget ? 'HTML page' : 'URL'} limit** ${options.maxPages}`,
      `- **Depth limit** ${options.maxDepth}`,
      `- **Request spacing** ${options.delayMs} ms`,
      `- **Concurrency** ${options.concurrency}`,
      `- **Pending or interrupted URLs** ${remaining}`,
      `- **Assets detected** ${counts.assets}`,
      `- **Redirect URLs** ${counts.redirects}`,
      `- **Failures** ${counts.failed}`,
      `- **Excluded URLs** ${counts.excluded}`,
      `- **Sitemap-only audits** ${counts.sitemapOnly}`,
      `- **Other unanalysed URLs** ${counts.unavailable}`);
    if (budget) lines.push(`- **Request budget** ${budget.requests}/${budget.requestLimit}`,
      `- **Beyond depth limit** ${budget.depthExcluded}`, `- **Omitted at frontier cap** ${budget.frontierExcluded}`, `- **Omitted at query variant limit** ${budget.queryExcluded ?? 0}`);
    const limitations = crawlLimitations(result);
    if (limitations.length) lines.push('', '### Incomplete coverage', '', list(limitations));
    if (sitemaps) {
      lines.push('', '### XML sitemaps', '',
        `- ${sitemaps.discovered} listed URLs, ${sitemaps.matched} matched, ${sitemaps.unverified.length} unverified.`);
      if (sitemaps.limited) lines.push('- Sitemap inspection was limited.');
      if (detailed) for (const document of sitemaps.documents) lines.push(`- ${escape(document.url)} · HTTP ${document.status ?? 'unavailable'} · ${escape(document.kind ?? document.note ?? 'unavailable')} · ${document.entries} entries · ${document.invalid} invalid or out of scope`);
      if (detailed && sitemaps.sitemapOnly?.length) lines.push('', '#### Sitemap-only destinations', '', list(sitemaps.sitemapOnly));
      if (detailed && sitemapUnverified.length) lines.push('', '#### Unverified listed destinations', '',
        list(sitemapUnverified.map(({ url, reason }) => `${url} · ${reason}`)));
    }
  }

  if (result.performance || result.security) lines.push('', '## Performance & Security', '');
  if (result.performance) {
    const evidence = result.performance;
    lines.push('### Performance', '', `- ${evidence.outcome} · ${evidence.profile}`, `- ${performanceScope}`);
    if (evidence.note) lines.push(`- ${escape(evidence.note)}`);
    if (evidence.metrics) for (const [key, label, unit] of performanceMetrics) {
      lines.push(`- ${label} = ${formatMetric(evidence.metrics[key], unit)}`);
    }
    if (detailed) {
      if (evidence.viewport) lines.push(`- Viewport ${evidence.viewport} · ${escape(evidence.wait ?? '')}`);
      if (evidence.durationMs !== undefined) lines.push(`- Browser capture ${evidence.durationMs} ms · observed window ${formatMetric(evidence.observedMs, 'ms')}`);
      if (evidence.documentRequestMs !== undefined) lines.push(`- Checked document request ${evidence.documentRequestMs} ms`);
      if (evidence.documentBytes !== undefined) lines.push(`- HTML body bytes ${evidence.documentBytes}`);
      if (evidence.cacheControl) lines.push(`- Cache-Control ${escape(evidence.cacheControl)}`);
      if (evidence.contentEncoding) lines.push(`- Content-Encoding ${escape(evidence.contentEncoding)}`);
      if (evidence.network) lines.push(`- Browser requests ${evidence.network.successful} fulfilled, ${evidence.network.failed} failed, ${evidence.network.blocked} blocked`,
        `- Subresource limits ${evidence.network.requestLimit} requests, ${evidence.network.resourceLimit} B per response, ${evidence.network.deadlineMs} ms`);
      for (const entry of evidence.renderBlocking ?? []) lines.push(`- Render-blocking resource ${escape(entry.url)} · ${escape(entry.type)}`);
      for (const resource of evidence.resources ?? []) lines.push(`- ${escape(resource.type)} · ${resource.count} responses · ${resource.bytes} B`);
    }
    lines.push('');
  }
  if (result.security) {
    const evidence = result.security;
    lines.push('### Security', '', `- ${evidence.outcome}${evidence.protocol ? ' · ' + evidence.protocol : ''}`, `- ${securityScope}`);
    if (evidence.note) lines.push(`- ${escape(evidence.note)}`);
    if (evidence.tls) lines.push(`- TLS ${escape(evidence.tls.protocol)}${evidence.tls.validTo ? ' · certificate valid until ' + escape(evidence.tls.validTo) : ''}`);
    if (evidence.mixedContent) lines.push(`- HTTP subresource declarations ${evidence.mixedContent.length === 50 ? 'at least ' : ''}${evidence.mixedContent.length}`);
    if (detailed) {
      for (const header of evidence.headers) lines.push(`- ${header.name} = ${escape(header.value || 'Absent')}`);
      evidence.cookies.forEach((cookie, index) => lines.push(`- Cookie ${index + 1} · Secure ${cookie.secure ? 'yes' : 'no'} · HttpOnly ${cookie.httpOnly ? 'yes' : 'no'} · SameSite ${cookie.sameSite}`));
      if (evidence.cookiesTruncated) lines.push('- Cookie evidence was capped at 25 declarations.');
      for (const target of evidence.mixedContent ?? []) lines.push(`- HTTP subresource ${escape(target)}`);
    }
  }

  const findings = prioritizeFindings(auditFindings(result));
  lines.push('', detailed ? '## Findings' : detail === 'summary' ? '## Actionable findings' : '## Findings by rule', '', `${findings.length} saved finding records, including passed and untested checks.`);
  const groups = new Map<string, Finding[]>();
  for (const finding of findings) {
    if (!detailed && !isIssue(finding)) continue;
    const key = `${finding.code}:${finding.severity}:${finding.kind}`;
    const group = groups.get(key) ?? [];
    group.push(finding);
    groups.set(key, group);
  }
  if (!detailed && !groups.size) lines.push('', 'No actionable findings in the saved checks.');
  const reportedGroups = detail === 'summary' ? [...groups.values()].slice(0, 5) : [...groups.values()];
  for (const group of reportedGroups) {
    const first = group[0];
    const distinct = (key: 'explanation' | 'impact' | 'remediation' | 'reference') =>
      [...new Set(group.map(item => item[key]))].filter((value): value is string => Boolean(value)).map(escape).join(' / ');
    if (detail === 'summary') {
      const affected = new Set(group.flatMap(findingPages)).size;
      lines.push(`- **${escape(first.title)}** · ${first.severity} · ${affected} affected ${affected === 1 ? 'URL' : 'URLs'} · ${distinct('remediation')}`);
      continue;
    }
    lines.push('', `### ${escape(first.title)}`, '',
      `**${classifyFinding(first)} · ${first.severity}**`, '',
      `- **Explanation** ${distinct('explanation')}`,
      `- **Impact** ${distinct('impact')}`,
      `- **Remediation** ${distinct('remediation')}`,
      ...(distinct('reference') ? [`- **Reference** ${distinct('reference')}`] : []),
      '', '**Affected URLs and evidence**', '');
    for (const item of group) {
      lines.push(`- ${escape(item.url)} · ${item.confidence} confidence · ${escape(item.evidence)}`);
      if (item.affectedPages?.length) lines.push(`  - Affected pages: ${item.affectedPages.map(escape).join(' | ')}`);
      if (item.affectedTargets?.length) lines.push(`  - Linked targets: ${item.affectedTargets.map(escape).join(' | ')}`);
    }
  }

  if (detail === 'summary' && groups.size > 5) lines.push(`- ${groups.size - 5} more actionable groups in the actionable and full reports.`);
  const links = detailed ? graphForAudit(result) : null;
  if (links?.sources) lines.push('', '## Link coverage', '',
    `- Link inventory covers ${links.sources} inspected source pages; ${links.cappedSources} had extraction limits.`,
    '- Incoming counts use the exact linked URL and exclude self-links. Redirects do not create inferred incoming links.');
  if (detailed) lines.push('', '## URL evidence', '');
  const pages = result.crawl?.pages ?? [{ depth: null, source: undefined, audit: result }];
  for (const { audit, depth, source } of detailed ? pages : []) {
    lines.push(`### ${escape(audit.url)}`, '',
      `- HTTP ${audit.status ?? 'unavailable'} · ${escape(audit.contentType || 'unknown content type')} · ${audit.outcome}`);
    if (depth !== null || source) lines.push(`- Discovery: ${source ?? 'Crawl'}${depth === null ? '' : ` · depth ${depth}`}`);
    if (audit.finalUrl !== audit.url) lines.push(`- Final URL: ${escape(audit.finalUrl)}`);
    for (const hop of audit.redirects) lines.push(`- Redirect ${hop.status}: ${escape(hop.url)} → ${escape(hop.to)}`);
    if (audit.indexability) lines.push(`- Technical indexability: ${audit.indexability.state} · ${escape(audit.indexability.evidence.join(' | '))}`);
    if (audit.page) lines.push(`- Titles: ${escape(audit.page.title.join(' | ') || 'None')}`,
      `- Descriptions: ${escape(audit.page.descriptions.join(' | ') || 'None')}`,
      `- Canonicals: ${escape(audit.page.canonicals.join(' | ') || 'None')}`,
      `- Headings: ${escape(audit.page.headings.map(heading => `H${heading.level} ${heading.text}`).join(' | ') || 'None')}`,
      `- Robots meta: ${escape(audit.page.robotsMeta.join(' | ') || 'None')} · Googlebot: ${escape(audit.page.googlebotMeta?.join(' | ') || 'None')} · X-Robots-Tag: ${escape(audit.page.xRobotsTag || 'None')}`,
      `- Document language: ${escape(audit.page.language || 'None')} · Viewport: ${escape(audit.page.viewport || 'None')} · Images missing alt: ${audit.page.imagesWithoutAlt}/${audit.page.images}`);
    if (audit.page?.openGraph?.length) lines.push(`- Open Graph: ${escape(audit.page.openGraph.join(' | '))}`);
    if (audit.page?.twitterCards?.length) lines.push(`- Twitter Cards: ${escape(audit.page.twitterCards.join(' | '))}`);
    if (result.crawl && links?.sources) lines.push(`- Observed incoming sources: ${links.incoming.get(audit.finalUrl)?.length ?? 0}`);
    if (audit.links) lines.push(`- Discovered links: ${audit.links.internal.length} internal, ${audit.links.external.length} external, ${audit.links.excluded?.length ?? 0} excluded${audit.links.truncated ? ' (extraction capped)' : ''}`);
    if (audit.links) {
      const details = new Map(audit.links.details?.map(item => [item.target, item]));
      for (const [scope, targets] of [['Internal', audit.links.internal], ['External', audit.links.external], ['Excluded', audit.links.excluded ?? []]] as const) {
        for (const target of targets) {
          const detail = details.get(target);
          lines.push(`  - ${scope}: ${escape(target)}${detail ? ' · ' + detail.count + ' occurrences · ' + escape(detail.placements.join(', '))
            + (detail.anchors.length ? ' · Anchors: ' + escape(detail.anchors.join(' | ')) : '')
            + (detail.rel.length ? ' · Rel: ' + escape(detail.rel.join(', ')) : '') : ''}`);
        }
      }
    }
    if (audit.structured) lines.push(
      `- Structured data: ${audit.structured.jsonLd.blocks} JSON-LD blocks, ${audit.structured.jsonLd.invalid.length} invalid JSON, ${audit.structured.microdata.length} typed Microdata items, ${audit.structured.rdfa.length} RDFa type declarations.`,
      '- Rich-result eligibility was not evaluated.',
      ...(audit.structured.microdata.length ? [`- Microdata types: ${escape(audit.structured.microdata.join(' | '))}`] : []),
      ...(audit.structured.rdfa.length ? [`- RDFa types: ${escape(audit.structured.rdfa.join(' | '))}`] : []),
      ...audit.structured.entities.map(entity => `  - ${escape([entity.types.join(', ') || 'Unspecified type', entity.id, entity.name,
        ...(entity.references.length ? ['References ' + entity.references.join(', ')] : [])].filter(Boolean).join(' · '))}`));
    if (audit.rendering) {
      const render = audit.rendering;
      lines.push(`- Browser rendering: ${render.outcome}${render.note ? ' · ' + escape(render.note) : ''}`);
      if (render.browserUrl) lines.push(`- Browser URL: ${escape(render.browserUrl)}`);
      if (render.rendered) lines.push(
        `- Rendered titles: ${escape(render.rendered.titles.join(' | ') || 'None')}`,
        `- Rendered descriptions: ${escape(render.rendered.descriptions.join(' | ') || 'None')}`,
        `- Rendered canonicals: ${escape(render.rendered.canonicals.join(' | ') || 'None')}`,
        `- Rendered robots directives: ${escape([...render.rendered.robots, ...render.rendered.googlebot].join(' | ') || 'None')}`,
        `- Body text: ${render.raw.bodyCharacters} → ${render.rendered.bodyCharacters} characters · JSON-LD: ${render.raw.jsonLdBlocks} → ${render.rendered.jsonLdBlocks} blocks`);
      if (render.rendered) for (const change of renderDifferences(render.raw, render.rendered)) {
        lines.push(`- ${change.label}: ${change.added.length} added, ${change.removed.length} removed, ${change.changed.length} changed`);
        for (const value of change.added) lines.push(`  - Added: ${escape(value)}`);
        for (const value of change.removed) lines.push(`  - Removed: ${escape(value)}`);
        for (const value of change.changed) lines.push(`  - Changed: ${escape(value.before)} → ${escape(value.after)}`);
      }
      if (render.capture) lines.push(`- Capture: ${render.capture.durationMs} ms · ${render.capture.viewport} · ${escape(render.capture.wait)} · same-origin GET only`);
      if (render.successfulRequests) lines.push(`- Successful requests captured: ${render.successfulRequests.length}`);
      for (const error of render.consoleErrors) lines.push(`- Console diagnostic: ${escape(error)}`);
      for (const error of render.policyConsoleErrors ?? []) lines.push(`- Policy-induced browser diagnostic: ${escape(error)}`);
      for (const error of render.unattributedConsoleErrors ?? []) lines.push(`- Unattributed browser diagnostic: ${escape(error)}`);
      for (const request of render.failedRequests) lines.push(`- Failed render request: ${escape(request.url)} · ${escape(request.reason)}`);
      for (const request of render.blockedRequests) lines.push(`- Blocked render request: ${escape(request.url)} · ${escape(request.reason)}`);
    }
    lines.push('');
  }
  if (detailed) {
    const groups = new Map<string, Set<string>>();
    for (const row of auditEvaluations(result).records) {
      const label = `${row.code} · ${row.outcome}${row.partial ? ' (partial evidence)' : ''}`;
      const urls = groups.get(label) ?? new Set<string>();
      urls.add(row.url);
      groups.set(label, urls);
    }
    if (groups.size) lines.push('## Rule evaluations', '', ...[...groups].sort(([a], [b]) => a.localeCompare(b)).flatMap(
      ([label, urls]) => [`### ${escape(label)} · ${urls.size}`, '', list([...urls]), '']));
  }
  lines.push('## Interpretation limits', '',
    '- Technical indexability requires separate evidence to confirm search engine indexing.',
    '- Crawl discovery is bounded by scope, robots rules, depth, request budgets and the links present in HTTP HTML. External destinations are recorded without verification.',
    '- Optional rendering uses one bounded same-origin snapshot. Manual review signals require confirmation.', '');
  return lines.join('\n');
}

export function auditText(result: AuditResult, detail: ReportDetail = 'detailed') {
  return auditMarkdown(result, detail).split('\n').map(line =>
    line.replace(/^#{1,6} /, '').replace(/(?<!\\)\*\*/g, '')
      .replace(/(?<!\\)&(lt|gt);/g, (_, name: string) => name === 'lt' ? '<' : '>')
      .replace(/\\([\\`*_{}\[\]()|#~&])/g, '$1')).join('\n');
}

export function findingsCsv(result: AuditResult) {
  const headings = ['Rule', 'Category', 'Classification', 'Severity', 'Confidence', 'URL', 'Affected pages', 'Affected targets',
    'Title', 'Evidence', 'Explanation', 'Impact', 'Remediation', 'Reference'];
  // A spreadsheet must treat externally supplied values as text.
  function cell(value: string) {
    const safe = /^[\s\u0000-\u001f]*[=+@-]|^[\r\n\t]/.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  }
  const rows = prioritizeFindings(auditFindings(result)).map(finding => [
    finding.code, finding.category ?? 'Technical SEO', classifyFinding(finding), finding.severity, finding.confidence, finding.url,
    finding.affectedPages?.join(' | ') ?? '', finding.affectedTargets?.join(' | ') ?? '', finding.title, finding.evidence, finding.explanation, finding.impact,
    finding.remediation, finding.reference ?? '',
  ]);
  return [headings, ...rows].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
