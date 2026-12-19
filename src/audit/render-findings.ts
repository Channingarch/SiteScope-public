import type { Finding } from '../shared/audit.ts';
import type { RenderEvidence } from '../shared/rendering.ts';

export function renderingFindings(evidence: RenderEvidence, url: string): Finding[] {
  const findings: Finding[] = [];
  const add = (code: string, title: string, detail: string, remediation: string, kind: Finding['kind'], severity: Finding['severity']) => {
    findings.push({
      code, title, url, category: 'Rendering', evidence: detail, remediation, kind, severity,
      confidence: kind === 'Manual review' ? 'Medium' : 'High',
      explanation: 'This check compares the HTTP response with one bounded browser snapshot.',
      impact: 'Crawlers may encounter different content or technical signals when JavaScript runs.',
    });
  };
  if (evidence.outcome !== 'Captured') add('render-coverage', 'Rendering coverage limited',
    evidence.note ?? 'The rendered snapshot is unavailable.', 'Review the render diagnostics before interpreting differences.', 'Check', 'Not tested');
  const { raw, rendered } = evidence;
  const originFailures = evidence.failedRequests.filter(request => /^HTTP [45]\d\d$/.test(request.reason));
  const observations = evidence.blockedRequests.length ? [] : evidence.consoleErrors;
  if (observations.length || originFailures.length) {
    add('render-browser-errors', 'Browser errors need review',
      `${observations.length} console or script diagnostics · ${originFailures.length} upstream HTTP errors`,
      'Review the browser diagnostics and retest in the target browser before assigning a cause.', 'Manual review', 'Low');
  }
  if (!rendered) return findings;
  if (JSON.stringify(raw.canonicals) !== JSON.stringify(rendered.canonicals)
    || JSON.stringify(raw.resolvedCanonicals) !== JSON.stringify(rendered.resolvedCanonicals)) {
    add('render-canonical', 'Canonical changed after JavaScript', `Raw: ${(raw.resolvedCanonicals.length ? raw.resolvedCanonicals : raw.canonicals).join(' | ') || 'Absent'} · Rendered: ${(rendered.resolvedCanonicals.length ? rendered.resolvedCanonicals : rendered.canonicals).join(' | ') || 'Absent'}`,
      'Check that the server and rendered page send the same intended canonical.', 'Observation', 'Medium');
  }
  const changed = (['titles', 'descriptions', 'robots', 'googlebot'] as const)
    .filter(key => JSON.stringify(raw[key]) !== JSON.stringify(rendered[key]));
  if (changed.length) add('render-meta-change', 'Metadata changed after JavaScript',
    changed.join(', '), 'Review the raw and rendered values and make intended metadata available in the HTTP response.', 'Observation', 'Informational');
  const fields = ['titles', 'descriptions', 'canonicals', 'robots', 'googlebot'] as const;
  const duplicated = fields.filter(key => rendered[key].length > Math.max(1, raw[key].length));
  if (duplicated.length) add('render-duplicate-meta', 'Additional metadata declarations after JavaScript',
    duplicated.join(', '), 'Check whether client code inserts another declaration instead of updating the existing value.', 'Manual review', 'Medium');
  if (rendered.repeatedJsonLdBlocks > raw.repeatedJsonLdBlocks) add('render-duplicate-jsonld', 'Repeated JSON-LD added after JavaScript',
    `Raw repeated blocks: ${raw.repeatedJsonLdBlocks} · Rendered: ${rendered.repeatedJsonLdBlocks}`,
    'Check whether hydration adds JSON-LD already supplied by the server.', 'Manual review', 'Medium');
  if ((raw.mainContent?.join(' ').length ?? raw.bodyCharacters) < 80 && (rendered.mainContent?.join(' ').length ?? rendered.bodyCharacters) >= 200) add('render-content-dependence', 'Substantial content appeared after JavaScript',
    `Raw body text: ${raw.bodyCharacters} characters · Rendered: ${rendered.bodyCharacters}`,
    'Review whether important content should be present in the HTML response.', 'Manual review', 'Low');
  if (evidence.browserUrl && new URL(evidence.browserUrl).pathname !== new URL(url).pathname) {
    add('render-route-change', 'Browser route changed after JavaScript', evidence.browserUrl,
      'Check the HTTP responses and metadata for both routes before drawing an indexability conclusion.', 'Manual review', 'Low');
  }
  if (rendered.titles.some(title => /^(?:404(?: error)?|page not found|not found)$/i.test(title))) {
    add('render-soft-404', 'Possible browser-rendered soft 404', rendered.titles.join(' | '),
      'Check whether the rendered view indicates a missing page and should return a 404 or 410 status.', 'Manual review', 'Low');
  }
  return findings;
}
