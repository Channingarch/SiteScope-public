import type { AuditResult, Finding } from '../shared/audit.ts';
import type { TechnicalIndexability } from '../shared/indexability.ts';

const docs = 'https://developers.google.com/search/docs/crawling-indexing/';

export function assessIndexability(audit: AuditResult): TechnicalIndexability {
  if (!audit.page) return audit.status !== null && audit.status >= 400
    ? { state: 'HTTP error', evidence: [`Observed HTTP ${audit.status}.`] }
    : { state: 'Not assessed', evidence: [audit.findings[0]?.title ?? 'HTML evidence is unavailable.'] };

  const page = audit.page;
  const canonical = page.canonicalTargets?.length === 1 && page.canonicals.length === 1 ? page.canonicalTargets[0] : undefined;
  const evidence: string[] = [];
  const directives = [...page.robotsMeta, ...(page.googlebotMeta ?? [])];
  // A scope prefix starts a new X-Robots-Tag group. Parameterised directives
  // are left intact so their values cannot be mistaken for standalone tokens.
  let scope = '';
  for (const part of page.xRobotsTag.split(',')) {
    const match = /^\s*([\w-]+)\s*:\s*(.*)$/i.exec(part);
    if (match && !/^(max-snippet|max-image-preview|max-video-preview|unavailable_after)$/i.test(match[1])) {
      scope = match[1].toLowerCase();
      if (scope === 'googlebot') directives.push(match[2]);
    } else if (!scope || scope === 'googlebot') directives.push(part);
  }
  const tokens = new Set(directives.flatMap(value => value.toLowerCase().trim().split(/[\s,]+/)));
  const excluded = tokens.has('noindex') || tokens.has('none');
  if (excluded) evidence.push('A general or Googlebot-specific noindex/none directive was observed.');
  if (excluded && (tokens.has('index') || tokens.has('all'))) {
    audit.findings.push(indexFinding(audit.finalUrl, 'index-conflict', 'Conflicting indexing directives', 'Both an explicit index/all and a noindex/none directive apply to Googlebot.', 'Align the applicable robots directives with the intended indexing policy.'));
  }
  if (canonical && canonical !== audit.finalUrl) evidence.push(`The HTML canonical points to ${canonical}.`);
  const distinctCanonicals = [...new Set(page.canonicalTargets ?? [])];
  if (distinctCanonicals.length > 1) audit.findings.push({
    ...indexFinding(audit.finalUrl, 'canonical-conflict', 'Conflicting canonical URLs', distinctCanonicals.join(' | '),
      'Declare one intended canonical URL consistently.'), kind: 'Recommendation', affectedTargets: distinctCanonicals,
  });
  if (page.canonicals.length > 0 && !canonical) evidence.push('The canonical declaration is ambiguous or could not be resolved.');
  if (!evidence.length) evidence.push('The HTML response had no checked exclusion or alternate canonical signal.');

  return {
    state: excluded ? 'Noindex observed' : canonical && canonical !== audit.finalUrl ? 'Canonical points elsewhere'
      : page.canonicals.length > 0 && !canonical ? 'Review signals' : 'Potentially indexable',
    ...(canonical ? { canonical } : {}), evidence,
  };
}

export function indexFinding(url: string, code: string, title: string, evidence: string, remediation: string, heuristic = false): Finding {
  return {
    url, code, title, evidence, remediation,
    explanation: heuristic ? 'The observed signals warrant a manual review.' : 'This relationship was observed in the audit evidence.',
    kind: heuristic ? 'Manual review' : /^(canonical-|index-conflict$)/.test(code) ? 'Recommendation' : 'Observation',
    impact: 'This can affect how crawlers discover, interpret, or consolidate URLs.',
    severity: heuristic ? 'Low' : 'Medium',
    confidence: heuristic ? 'Medium' : 'High',
    reference: docs + (code.startsWith('canonical') ? 'consolidate-duplicate-urls' : 'robots-meta-tag'),
  };
}

export function inspectRelationships(audits: AuditResult[]) {
  const inspected = new Map(audits.filter(audit => audit.page).map(audit => [audit.finalUrl, audit]));
  const redirected = new Map(audits.flatMap(audit => audit.redirects.map(hop => [hop.url, hop.to] as const)));
  const groups = {
    'duplicate-text': new Map<string, AuditResult[]>(),
    'duplicate-title': new Map<string, AuditResult[]>(),
    'duplicate-description': new Map<string, AuditResult[]>(),
  };
  for (const audit of inspected.values()) {
    const { finalUrl: url, findings } = audit;
    const canonical = audit.indexability?.canonical;
    if (canonical && canonical !== url) {
      const visited = new Set([url]);
      const path = [url];
      let target: string | undefined = canonical;
      let loop = false;
      while (target) {
        path.push(target);
        if (visited.has(target)) { loop = true; break; }
        visited.add(target);
        const next: string | undefined = inspected.get(target)?.indexability?.canonical;
        target = next === target ? undefined : next;
      }
      if (loop || path.length > 2) findings.push(indexFinding(url, loop ? 'canonical-loop' : 'canonical-chain',
        loop ? 'Canonical loop' : 'Canonical chain', path.join(' → '), 'Point each alternate URL directly to one preferred URL.'));
      if (redirected.has(canonical)) {
        const redirects = [canonical];
        const seen = new Set(redirects);
        let next = redirected.get(canonical);
        while (next) {
          redirects.push(next);
          if (seen.has(next)) break;
          seen.add(next);
          next = redirected.get(next);
        }
        const loops = Boolean(next && seen.has(next));
        findings.push({
          ...indexFinding(url, 'canonical-redirect', loops ? 'Canonical target enters a redirect loop' : 'Canonical target redirects',
            redirects.join(' → '), loops ? 'Break the redirect loop and declare a working canonical URL.' : 'Declare the final preferred URL directly.'),
          affectedTargets: [...seen],
        });
      }
      const canonicalAudit = audits.find(item => item.url === canonical && item.status !== null) ?? inspected.get(canonical);
      if (canonicalAudit?.indexability?.state === 'Noindex observed' || [404, 410].includes(canonicalAudit?.status ?? 0) || canonicalAudit?.resourceKind === 'Asset') {
        findings.push(indexFinding(url, 'canonical-excluded', 'Canonical target has an exclusion signal',
          `${canonical} · ${canonicalAudit?.resourceKind ?? canonicalAudit?.indexability?.state ?? 'Observed response'} · HTTP ${canonicalAudit?.status}`, 'Verify that the preferred URL can be fetched and is intended for indexing.'));
      }
    }
    const page = audit.page!;
    const keys = {
      'duplicate-text': page.contentFingerprint,
      'duplicate-title': page.title.length === 1 ? page.title[0]?.toLowerCase() : undefined,
      'duplicate-description': page.descriptions.length === 1 ? page.descriptions[0]?.toLowerCase() : undefined,
    };
    for (const code of Object.keys(groups) as (keyof typeof groups)[]) {
      const key = keys[code];
      if (key) groups[code].set(key, [...groups[code].get(key) ?? [], audit]);
    }
    const alternate = new URL(url);
    if (alternate.pathname !== '/' && alternate.pathname.endsWith('/')) {
      alternate.pathname = alternate.pathname.slice(0, -1);
      if (inspected.has(alternate.href)) findings.push(indexFinding(url, 'trailing-slash-variants', 'Both slash variants returned HTML',
        `${url} | ${alternate.href}`, 'Check whether both URLs are intentional and whether they should consolidate.', true));
    }
  }
  const labels = { 'duplicate-text': 'main text', 'duplicate-title': 'titles', 'duplicate-description': 'meta descriptions' };
  for (const code of Object.keys(groups) as (keyof typeof groups)[]) {
    for (const group of groups[code].values()) {
      if (group.length < 2) continue;
      const first = group[0];
      first.findings.push({
        ...indexFinding(first.finalUrl, code, `Potential duplicate ${labels[code]}`,
          `${group.length} inspected pages had matching normalised values.`,
          'Review whether these URLs serve the same purpose and whether differentiation or consolidation is appropriate.', true),
        affectedPages: group.map(audit => audit.finalUrl),
      });
    }
  }

  const comparable = [...inspected.values()].filter(audit => audit.page?.contentSketch?.length);
  for (const [index, audit] of comparable.entries()) {
    const page = audit.page!;
    const related = comparable.slice(index + 1).filter(candidate => {
      const other = candidate.page!;
      if (page.contentFingerprint && page.contentFingerprint === other.contentFingerprint) return false;
      return shingleSimilarity(page.contentSketch!, other.contentSketch!) >= 0.78;
    });
    if (related.length) audit.findings.push({
      ...indexFinding(audit.finalUrl, 'near-duplicate-content', 'Similar primary content needs review',
        `${related.length} later inspected pages shared at least 78% estimated five-word shingle overlap with this page.`,
        'Review page purpose and substantive differences before consolidating or rewriting related pages.', true),
      affectedPages: [audit.finalUrl, ...related.map(candidate => candidate.finalUrl)],
    });
  }

}


function shingleSimilarity(left: number[], right: number[]) {
  let i = 0, j = 0, shared = 0, seen = 0;
  while (seen < 128 && (i < left.length || j < right.length)) {
    const a = left[i] ?? Infinity;
    const b = right[j] ?? Infinity;
    if (a <= b) i++;
    if (b <= a) j++;
    if (a === b) shared++;
    seen++;
  }
  return shared / seen;
}
