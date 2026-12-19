import type { AuditResult } from './audit.ts';
import type { CrawledPage, DiscoveredLinks } from './crawl.ts';

export const linkScopes = ['internal', 'external', 'excluded'] as const;
export type LinkScope = typeof linkScopes[number];
export const placements = ['Navigation', 'Footer', 'Header', 'Contextual', 'Main', 'Other'] as const;
export type LinkPlacement = typeof placements[number];

export interface LinkDetail {
  target: string;
  count: number;
  anchors: string[];
  placements: LinkPlacement[];
  rel: string[];
  nofollow: number;
  emptyLabels: number;
  samplesLimited?: boolean;
}

export interface LinkEdge {
  from: string;
  to: string;
  scope: LinkScope;
  sourceIndex: number;
  detail?: LinkDetail;
}

export interface LinkObservation {
  index: number;
  status: number | null;
  redirectTo?: string;
  note?: 'Excluded' | 'Unavailable';
}

export function edgesFrom(links: DiscoveredLinks, source: string, sourceIndex: number): LinkEdge[] {
  const details = new Map(links.details?.map(detail => [detail.target, detail]));
  return linkScopes.flatMap(scope => (links[scope] ?? []).map(to => ({
    from: source, to, scope, sourceIndex, detail: details.get(to),
  })));
}

/** The graph represents exact URLs observed in saved HTML. Redirects
 * are response evidence and never create synthetic inbound edges. */
export function buildLinkGraph(pages: CrawledPage[]) {
  const incoming = new Map<string, LinkEdge[]>();
  const outgoing = new Map<string, LinkEdge[]>();
  const observed = new Map<string, LinkObservation>();
  let sources = 0;
  let cappedSources = 0;
  const emitted = new Set<string>();
  pages.forEach(({ audit }, index) => {
    if (audit.status !== null) observed.set(audit.finalUrl, { index, status: audit.status });
    else if (!observed.has(audit.finalUrl) && !audit.findings.some(finding => finding.code === 'already-requested')) {
      const excluded = audit.findings.some(finding => ['destination', 'email-protection', 'robots-denied'].includes(finding.code));
      observed.set(audit.finalUrl, { index, status: null, note: excluded ? 'Excluded' : 'Unavailable' });
    }
    for (const hop of audit.redirects) observed.set(hop.url, { index, status: hop.status, redirectTo: hop.to });

    if (!audit.links || emitted.has(audit.finalUrl)) return;
    emitted.add(audit.finalUrl);
    sources++;
    if (audit.links.truncated) cappedSources++;
    const edges = edgesFrom(audit.links, audit.finalUrl, index);
    outgoing.set(audit.finalUrl, edges);
    for (const edge of edges) {
      if (edge.scope !== 'internal' || edge.from === edge.to) continue;
      const current = incoming.get(edge.to);
      if (current) current.push(edge);
      else incoming.set(edge.to, [edge]);
    }
  });
  return { incoming, outgoing, observed, sources, cappedSources };
}

export function discoveryLabel(page: CrawledPage): string {
  if (page.source) return page.source;
  if (page.depth === 0) return 'Seed';
  if (page.depth !== null) return 'Internal link';
  return 'Unrecorded';
}

export function graphForAudit(result: AuditResult) {
  return buildLinkGraph(result.crawl?.pages ?? [{ depth: 0, source: 'Seed', audit: result }]);
}
