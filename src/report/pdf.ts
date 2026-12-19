import { readFileSync } from 'node:fs';
import PDFDocument from 'pdfkit';
import type { AuditResult, Finding } from '../shared/audit.ts';
import { isIssue, moduleLabels, severities } from '../shared/audit.ts';
import { crawlCoverage } from '../shared/crawl.ts';
import {
  auditCoverage, auditDuration, auditFindings, auditMetrics, classifications, classifyFinding, crawlLimitations,
  findingCounts, findingPages, unverifiedSitemapDestinations,
} from '../shared/report.ts';

const brand = {
  name: 'SiteScope',
  title: 'SiteScope Audit',
  subtitle: 'Technical SEO audit',
  ink: '#18213A',
  accent: '#4A287F',
  muted: '#4B5565',
  line: '#CED9DE',
};
const tones = { Critical: '#991B1B', High: '#9A3412', Medium: '#854D0E', Low: '#155F58', Informational: '#4B5565' };
const width = 491;
const left = 52;
const bottom = 785;

function clean(value: string) {
  return value.replaceAll('→', ' -> ').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim();
}

function reportScope(audit: AuditResult) {
  const modules = audit.modules ?? ['technical'];
  const checks = [];
  if (modules.includes('technical')) {
    checks.push('Technical SEO reviews HTTP responses, crawlability, indexing directives, metadata, internal links and structured data.');
    if (audit.crawl?.sitemaps) checks.push('XML sitemap coverage is compared with observed URLs.');
  }
  if (modules.includes('rendering')) checks.push('Rendering compares the original HTML with a bounded Chromium snapshot.');
  if (modules.includes('performance')) checks.push('Performance measures browser lab timings and resource sizes within the recorded capture.');
  if (modules.includes('security')) checks.push('Security reviews received HTTPS, response headers and static mixed-content signals.');
  return checks.join(' ');
}

function reportFonts(doc: PDFKit.PDFDocument) {
  try {
    const regular = readFileSync(new URL(import.meta.resolve('@fontsource/inter/files/inter-latin-400-normal.woff')));
    const bold = readFileSync(new URL(import.meta.resolve('@fontsource/inter/files/inter-latin-700-normal.woff')));
    doc.registerFont('Inter', regular);
    doc.registerFont('Inter Bold', bold);
    // PDFKit opens registered fonts lazily. Check both before starting the layout.
    doc.font('Inter').font('Inter Bold');
    return { regular: 'Inter', bold: 'Inter Bold' };
  } catch {
    return { regular: 'Helvetica', bold: 'Helvetica-Bold' };
  }
}

export function renderAuditPdf(audit: AuditResult, notice?: string): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4', bufferPages: true, margins: { top: left, bottom: 57, left, right: left },
    info: { Title: brand.title, Author: brand.name, Subject: 'Website audit coverage and remediation' },
  });
  const fonts = reportFonts(doc);
  const output: Buffer[] = [];
  const complete = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', chunk => output.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(output)));
    doc.on('error', reject);
  });
  doc.rect(0, 0, doc.page.width, 8).fill(brand.accent);

  function space(height: number) {
    if (doc.y + height <= bottom) return false;
    doc.addPage();
    return true;
  }
  function paragraph(value: string, { size = 11, bold = false, color = brand.ink, gap = 6 } = {}) {
    const content = clean(value);
    if (!content) return;
    const options = { width, lineGap: 2 };
    doc.font(bold ? fonts.bold : fonts.regular).fontSize(size).fillColor(color);
    doc.text(content, left, doc.y, options);
    doc.y += gap;
  }

  const counts = findingCounts(audit);
  const metrics = auditMetrics(audit);
  const modes = auditCoverage(audit);
  const sitemapUnverified = unverifiedSitemapDestinations(audit);
  const mastheadTop = doc.y;
  doc.roundedRect(left, mastheadTop, 32, 32, 6).fill("#100C1D");
  doc.image(readFileSync(new URL('../../public/favicon.png', import.meta.url)), left, mastheadTop, { width: 32 });
  doc.font(fonts.bold).fontSize(30).fillColor(brand.ink).text(brand.title, left + 44, mastheadTop - 2, { width: width - 44 });
  doc.font(fonts.regular).fontSize(10).fillColor(brand.muted).text(brand.subtitle, left + 44, doc.y, { width: width - 44 });
  doc.y += 12;
  doc.moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor(brand.line).stroke();
  doc.y += 16;
  if (notice) paragraph(notice, { size: 10, bold: true, color: brand.accent });
  paragraph(audit.url, { size: 13, bold: true, color: brand.accent });
  if (audit.finalUrl !== audit.url) paragraph(`Final URL: ${audit.finalUrl}`, { size: 10, color: brand.muted });
  const started = new Date(audit.createdAt);
  const date = Number.isNaN(started.getTime()) ? audit.createdAt
    : new Intl.DateTimeFormat('en-AU', { dateStyle: 'long', timeZone: 'UTC' }).format(started);
  paragraph(`${date} (UTC) | ${audit.crawl ? 'Active crawl time' : 'Duration'}: ${auditDuration(audit)}`,
    { size: 10, color: brand.muted, gap: 4 });
  paragraph(`Report ID: ${audit.id}`, { size: 9, color: brand.muted, gap: 12 });

  const summary: [string, number | string][] = [
    ['HTML pages analysed', audit.pagesAnalysed], ['Actionable findings', counts.actionable],
    ['Observations', counts.observations], ['Unverified sitemap URLs', audit.crawl?.sitemaps ? sitemapUnverified.length : 'Not checked'],
  ];
  space(66);
  const cardWidth = width / summary.length;
  const top = doc.y;
  doc.roundedRect(left, top, width, 54, 4).fill('#F3EDF9');
  for (const [index, [label, value]] of summary.entries()) {
    const x = left + cardWidth * index + 8;
    doc.font(fonts.bold).fontSize(typeof value === 'number' ? 20 : 12).fillColor(brand.accent)
      .text(String(value), x, top + 9, { width: cardWidth - 16 });
    doc.font(fonts.regular).fontSize(9).fillColor(brand.ink)
      .text(label, x, top + 34, { width: cardWidth - 16 });
  }
  doc.y = top + 69;

  space(60);
  paragraph('Audit scope and coverage', { size: 17, bold: true });
  paragraph(reportScope(audit));
  paragraph(`${audit.outcome} coverage ${audit.crawl ? 'within the configured crawl scope' : 'for the requested URL'}.`, { bold: true });
  paragraph(`HTTP analysis: ${modes.http}. Browser rendering: ${modes.rendering}. Performance testing: ${modes.performance}.`, { size: 10 });
  paragraph(`${metrics.rules} recorded rules and ${metrics.evaluations} recorded rule and URL pairs.`, { size: 10, gap: 3 });
  paragraph(`Rule outcomes: ${metrics.counts.Actionable} actionable, ${metrics.counts.Informational} informational, ${metrics.counts.Passed} passed, ${metrics.counts.Untested} untested and ${metrics.counts['Not applicable']} not applicable.`, { size: 10 });
  if (metrics.partialBaselineEvaluations || metrics.counts['Outcome unavailable']) paragraph(
    `${metrics.partialBaselineEvaluations} checks had partial evidence. ${metrics.counts['Outcome unavailable']} saved evaluations had no explicit outcome.`, { size: 10 });
  if (metrics.counts['Not applicable']) paragraph('A non-applicable check did not apply to the page, such as checking image alternative text on a page without images.', { size: 10, color: brand.muted });
  if (audit.crawl) {
    const crawl = audit.crawl;
    const coverage = crawl.coverage ?? crawlCoverage(crawl.pages);
    paragraph(`Crawl stop: ${crawl.end}. ${crawl.pages.length} URLs processed, ${crawl.remaining} pending or interrupted, ${coverage.excluded} excluded.`);
    paragraph(`Crawl limits: ${crawl.options.maxPages} HTML pages and depth ${crawl.options.maxDepth}. ${coverage.assets} assets, ${coverage.redirects} redirects and ${coverage.failed} failures were observed.`, { size: 10 });
    for (const reason of crawlLimitations(audit)) paragraph(reason, { size: 10, color: brand.muted });
    if (crawl.sitemaps?.limited) paragraph('Sitemap inspection reached a limit. Other sitemap documents or URLs may remain undiscovered.', { size: 10, color: brand.muted });
  }
  for (const [label, module] of [['Rendering', audit.rendering], ['Performance', audit.performance], ['Security', audit.security]] as const) {
    if (module?.note) paragraph(`${label} coverage: ${module.note}`, { size: 10, color: brand.muted });
  }
  if (audit.crawl || (audit.modules ?? ['technical']).includes('technical')) {
    paragraph('Technical indexability describes signals observed by the audit. Search engine indexing requires separate evidence.', { size: 10, color: brand.muted });
  }

  const groups = new Map<Finding['severity'], Map<string, Finding[]>>();
  for (const finding of auditFindings(audit)) {
    if (!isIssue(finding) && classifyFinding(finding) !== 'Observation') continue;
    const bucket = groups.get(finding.severity) ?? new Map<string, Finding[]>();
    groups.set(finding.severity, bucket);
    const key = JSON.stringify([finding.category, finding.code, finding.kind]);
    const group = bucket.get(key) ?? [];
    group.push(finding);
    bucket.set(key, group);
  }
  space(104);
  doc.y += 14;
  paragraph('Findings and recommendations', { size: 22, bold: true, gap: 9 });
  if (!groups.size) paragraph('The recorded checks found no actionable issues or observations. See audit coverage for the checks that could be completed.');
  for (const severity of severities.slice(0, 5) as (keyof typeof tones)[]) {
    const section = groups.get(severity);
    if (!section) continue;
    space(72);
    paragraph(severity === 'Informational' ? 'Informational observations' : `${severity} severity`,
      { size: 14, bold: true, color: tones[severity], gap: 10 });
    const ordered = [...section.values()].sort(([a], [b]) =>
      classifications.indexOf(classifyFinding(a)) - classifications.indexOf(classifyFinding(b))
      || a.title.localeCompare(b.title, 'en-AU'));
    for (const group of ordered) {
      const first = group[0];
      const urls = new Set(group.flatMap(findingPages));
      space(68);
      paragraph(`${first.title} [${severity}]`, { size: 12, bold: true });
      paragraph(`${first.category ?? moduleLabels.technical} | ${classifyFinding(first)} | ${urls.size} affected ${urls.size === 1 ? 'URL' : 'URLs'}`,
        { size: 9, color: brand.muted });
      for (const [key, label] of [['explanation', 'What we found'], ['impact', 'Why it matters'], ['remediation', 'Recommended action'], ['reference', 'Reference']] as const) {
        for (const value of new Set(group.map(finding => finding[key]))) {
          if (value) paragraph(`${label}: ${value}`, { size: 10 });
        }
      }
      const evidence = new Map<string, { finding: Finding; pages: Set<string> }>();
      for (const finding of group) {
        const key = JSON.stringify([finding.confidence, finding.evidence, finding.affectedTargets]);
        const entry = evidence.get(key) ?? { finding, pages: new Set<string>() };
        for (const url of findingPages(finding)) entry.pages.add(url);
        evidence.set(key, entry);
      }
      for (const { finding, pages } of evidence.values()) {
        const caption = `Supporting evidence (${finding.confidence.toLowerCase()} confidence): ${finding.evidence}`;
        const affected = [...pages].map(url => `Affected URL: ${url}`);
        const related = [...new Set(finding.affectedTargets ?? [])].filter(url => !pages.has(url)).map(url => `Related target: ${url}`);
        const urls = [...affected, ...related];
        const firstBlock = [caption, ...urls.slice(0, 6)];
        doc.font(fonts.regular).fontSize(9);
        const blockHeight = firstBlock.reduce((total, value) =>
          total + doc.heightOfString(clean(value), { width, lineGap: 2 }) + 3, 4);
        if (space(blockHeight <= 165 ? blockHeight + 16 : 42)) {
          paragraph(`${first.title} (continued)`, { size: 10, bold: true });
        }
        paragraph(caption, { size: 9, color: brand.muted });
        for (const url of affected) paragraph(url, { size: 9, gap: 2 });
        for (const url of related) paragraph(url, { size: 9, color: brand.muted, gap: 2 });
      }
      doc.y += 10;
    }
  }

  if (sitemapUnverified.length) {
    space(92);
    paragraph('Unverified sitemap destinations', { size: 17, bold: true });
    paragraph('The sitemap lists these URLs, but the audit could not verify their content from the available responses. Their status and indexing eligibility require separate checking.');
    for (const { url, reason } of sitemapUnverified) {
      space(34);
      paragraph(url, { size: 10, bold: true, gap: 2 });
      paragraph(reason, { size: 9, color: brand.muted });
    }
  }

  const { count: pageCount } = doc.bufferedPageRange();
  for (let page = 0; page < pageCount; page++) {
    doc.switchToPage(page);
    const footer = `Page ${page + 1} of ${pageCount}`;
    doc.font(fonts.regular).fontSize(8).fillColor(brand.muted)
      .text(footer, left + width - doc.widthOfString(footer), 807, { lineBreak: false });
  }
  doc.end();
  return complete;
}
