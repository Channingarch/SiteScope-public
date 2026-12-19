import { isIssue } from './audit.ts';
import type { AuditResult, Finding } from './audit.ts';
import { auditFindings, findingPages } from './report.ts';

const changedRules = /^(soft-404|canonical-conflict|duplicate-text)$/;
const htmlRules = /^(title-|description-|h1-|heading-|language-|viewport-|image-alt$|canonical-(?:invalid|multiple|conflict)$|index-conflict$|soft-404$|hreflang-|schema-(?:invalid-json|jsonld-shape)$)/;

const complete = (audit: AuditResult) => audit.outcome === 'Complete'
  && !audit.crawl?.remaining && !audit.crawl?.incompleteReasons?.length && !audit.crawl?.sitemaps?.unverified.length;
const pages = (audit: AuditResult) => audit.crawl?.pages.map(entry => entry.audit) ?? [audit];
const modules = (audit: AuditResult) => [...(audit.modules ?? ['technical'])].sort().join(', ');
const config = (audit: AuditResult) => audit.crawl && [
  audit.crawl.options.maxPages, audit.crawl.options.maxDepth, audit.crawl.options.concurrency, audit.crawl.options.delayMs,
  audit.crawl.options.inspectSitemaps ?? true, audit.crawl.options.auditSitemapOnly,
].join('|');

export function compareAudits(baseline: AuditResult, current: AuditResult) {
  if (baseline.id === current.id || baseline.url !== current.url || Boolean(baseline.crawl) !== Boolean(current.crawl)) return null;
  const warnings: string[] = [];
  const sameOrigin = new URL(baseline.finalUrl).origin === new URL(current.finalUrl).origin;
  if (!sameOrigin) warnings.push('The resolved audit origin changed.');
  if (config(baseline) !== config(current)) warnings.push('Configured crawl limits or sitemap settings changed.');
  if (baseline.technicalRuleset !== current.technicalRuleset) warnings.push('Technical rule versions differ. Changed rules may need revalidation.');
  if (modules(baseline) !== modules(current)) warnings.push('Selected audit modules changed.');
  if (![baseline, current].every(complete)) warnings.push('At least one audit has limited coverage.');
  if (baseline.performance?.profile !== current.performance?.profile) warnings.push('Performance viewport coverage differs.');
  if (baseline.rendering?.capture?.viewport !== current.rendering?.capture?.viewport) warnings.push('Rendering viewport coverage differs.');

  const previousPages = new Map(pages(baseline).map(page => [page.finalUrl, page]));
  const currentPages = new Map(pages(current).map(page => [page.finalUrl, page]));
  const previousHtml = [...previousPages].filter(([, page]) => page.page && page.indexability).map(([url]) => url);
  const currentHtml = [...currentPages].filter(([, page]) => page.page && page.indexability).map(([url]) => url);
  const equivalentCrawl = Boolean(baseline.crawl && current.crawl && sameOrigin && config(baseline) === config(current)
    && complete(baseline) && complete(current)
    && previousHtml.length === currentHtml.length && previousHtml.every(url => currentHtml.includes(url)));
  if (baseline.crawl && !equivalentCrawl) warnings.push('Cross-page rules require matching, complete crawl coverage before an absence can be interpreted.');

  type Entry = { finding: Finding; url: string; target?: string };
  const indexed = (audit: AuditResult) => {
    const entries = new Map<string, Entry>();
    for (const finding of auditFindings(audit).filter(isIssue)) {
      const usesTargets = /^(?:broken-internal-links|internal-links-to-redirects|fragment-(?:same|cross)-page|schema-cross-page-reference)$/.test(finding.code);
      const targets = usesTargets && finding.affectedTargets?.length ? finding.affectedTargets : [undefined];
      for (const url of findingPages(finding)) for (const target of targets) {
        entries.set(JSON.stringify([finding.code, url, target]), { finding, url, target });
      }
    }
    return entries;
  };
  const before = indexed(baseline);
  const after = indexed(current);
  type Change = Entry & { status: 'New' | 'Recurring' | 'No longer observed' | 'Unverified change' };
  function comparable(finding: Finding, url: string) {
    if (!sameOrigin || (changedRules.test(finding.code) && baseline.technicalRuleset !== current.technicalRuleset)) return false;
    const older = previousPages.get(url);
    const newer = currentPages.get(url);
    if (!older || !newer) return false;
    if (finding.code === 'http-error') return [older, newer].every(page => page.status !== null);
    if (htmlRules.test(finding.code)) return [older, newer].every(page => {
      const state = page.page?.ruleEvaluations?.find(evaluation => evaluation.code === finding.code)?.state;
      return page.page && page.indexability && (state === undefined || state === 'Evaluated');
    });
    if (equivalentCrawl && /^(duplicate-(?:title|description|text)|canonical-(?:chain|loop))$/.test(finding.code)) {
      return finding.code !== 'duplicate-text' || previousHtml.every(page =>
        Boolean(previousPages.get(page)?.page?.contentFingerprint) === Boolean(currentPages.get(page)?.page?.contentFingerprint));
    }
    // Secondary target and diagnostic coverage can vary even with the same crawl limits.
    return false;
  }
  const findings: Change[] = [...new Set([...after.keys(), ...before.keys()])].map(key => {
    const previous = before.get(key);
    const next = after.get(key);
    const entry = next ?? previous!;
    const comparisonCovered = comparable(entry.finding, entry.url) && complete(next ? baseline : current);
    const status = previous && next ? 'Recurring'
      : comparisonCovered ? next ? 'New' : 'No longer observed' : 'Unverified change';
    return { ...entry, status };
  });
  const responses = [...previousPages].flatMap(([url, page]) => {
    const next = currentPages.get(url);
    return next && next.status !== page.status ? [{ url, before: page.status, after: next.status }] : [];
  });
  return {
    warnings, findings, responses,
    onlyBaseline: [...previousPages.keys()].filter(url => !currentPages.has(url)),
    onlyCurrent: [...currentPages.keys()].filter(url => !previousPages.has(url)),
  };
}
