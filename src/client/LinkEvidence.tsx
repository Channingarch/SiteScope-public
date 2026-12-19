import { useState } from 'react';
import type { AuditResult } from '../shared/audit.ts';
import { discoveryLabel, linkScopes, placements } from '../shared/links.ts';
import type { LinkEdge, LinkScope, LinkPlacement, LinkObservation } from '../shared/links.ts';
import type { graphForAudit } from '../shared/links.ts';

type Graph = ReturnType<typeof graphForAudit>;
type Inspect = (index: number) => void;
const label = { internal: 'Internal', external: 'External', excluded: 'Excluded' };

function statusText(observation?: LinkObservation) {
  if (!observation) return 'Unverified';
  if (observation.status === null) return observation.note ?? 'Unavailable';
  return `HTTP ${observation.status}${observation.redirectTo ? ' · Redirect' : ''}`;
}

export function LinkInventory({ result, graph, onInspect }: { result: AuditResult; graph: Graph; onInspect: Inspect }) {
  const [query, setQuery] = useState('');
  const [order, setOrder] = useState('crawl');
  const [limit, setLimit] = useState(15);
  const sitemap = result.crawl?.sitemaps;
  const listed = new Set(sitemap?.listedUrls ?? [...sitemap?.sitemapOnly ?? [], ...sitemap?.unverified ?? []]);
  const candidates = (result.crawl?.pages ?? []).flatMap((page, index) => {
    const { audit } = page;
    if (!audit.page || !audit.finalUrl.toLowerCase().includes(query.trim().toLowerCase())) return [];
    return [{ page, index, inbound: graph.incoming.get(audit.finalUrl)?.length ?? 0,
      outbound: graph.outgoing.get(audit.finalUrl)?.filter(edge => edge.scope === 'internal' && edge.to !== edge.from).length ?? 0 }];
  });
  if (order === 'fewest') candidates.sort((left, right) => left.inbound - right.inbound);
  if (order === 'most') candidates.sort((left, right) => right.inbound - left.inbound);
  return <details className="link-inventory">
    <summary>Internal link inventory ({graph.sources} inspected source pages)</summary>
    <p>Incoming counts use exact destination URLs and exclude self links. Redirecting URLs keep their own link evidence.</p>
    <div className="table-toolbar link-toolbar">
      <input type="search" aria-label="Filter URL inventory" placeholder="Filter URL" value={query}
        onChange={event => { setQuery(event.target.value); setLimit(15); }} />
      <label>Sort pages <select value={order} onChange={event => { setOrder(event.target.value); setLimit(15); }}>
        <option value="crawl">Crawl order</option><option value="fewest">Fewest incoming links</option><option value="most">Most incoming links</option>
      </select></label>
    </div>
    <div className="audit-table-scroll"><table>
      <thead><tr><th scope="col">Inspected URL</th><th scope="col">Discovery</th><th scope="col">Incoming sources</th><th scope="col">Outgoing internal</th></tr></thead>
      <tbody>{candidates.slice(0, limit).map(({ page, index, inbound, outbound }) => <tr key={page.audit.id}>
        <th scope="row"><button type="button" className="inline-action" onClick={() => onInspect(index)}>{page.audit.finalUrl}</button></th>
        <td>{discoveryLabel(page)}{listed.has(page.audit.url) || listed.has(page.audit.finalUrl) ? ' · Listed in sitemap' : ''}</td>
        <td>{inbound}</td><td>{outbound}</td>
      </tr>)}</tbody>
    </table></div>
    {!candidates.length && <p>No inspected pages match.</p>}
    {candidates.length > limit && <button className="button secondary small show-links" type="button" onClick={() => setLimit(limit + 15)}>Show more pages</button>}
  </details>;
}

function AnchorEvidence({ edge }: { edge: LinkEdge }) {
  const detail = edge.detail;
  if (!detail) return <span className="muted">Unavailable in this audit</span>;
  return <>
    <div>{detail.anchors.join(' · ') || 'No label observed'}</div>
    <small className="muted">{detail.count} {detail.count === 1 ? 'occurrence' : 'occurrences'}
      {detail.emptyLabels > 0 && ` · ${detail.emptyLabels} without a label`}{detail.samplesLimited && ' · More label variants'}
    </small>
  </>;
}

export function LinkEvidence({ audit, graph, onInspect, isCrawl }: {
  audit: AuditResult; graph: Graph; onInspect: Inspect; isCrawl: boolean;
}) {
  const [query, setQuery] = useState('');
  const [direction, setDirection] = useState<'outgoing' | 'incoming'>('outgoing');
  const [scope, setScope] = useState<LinkScope>('internal');
  const [placement, setPlacement] = useState<LinkPlacement | ''>('');
  const [limit, setLimit] = useState(15);
  const incoming = graph.incoming.get(audit.finalUrl) ?? [];
  const outgoing = graph.outgoing.get(audit.finalUrl) ?? [];
  const outbound = outgoing.filter(edge => edge.scope === scope);
  const matches = (direction === 'incoming' ? incoming : outbound).filter(edge =>
    (!placement || edge.detail?.placements.includes(placement)) &&
    [edge.from, edge.to, ...(edge.detail?.anchors ?? [])].some(value => value.toLowerCase().includes(query.trim().toLowerCase())));
  return <section className="panel evidence-panel" id="link-evidence">
    <h2>Link evidence</h2>
    <p>{isCrawl ? `${incoming.length} observed incoming sources · ` : ''}{outgoing.length} distinct outgoing destinations</p>
    {graph.cappedSources > 0 && <p>Link extraction was capped on {graph.cappedSources} source pages. Counts describe saved evidence.</p>}
    <div className="segmented link-direction" aria-label="Link direction">
      <button type="button" aria-pressed={direction === 'outgoing'} onClick={() => { setDirection('outgoing'); setLimit(15); }}>Outgoing links</button>
      {isCrawl && <button type="button" aria-pressed={direction === 'incoming'} onClick={() => { setDirection('incoming'); setLimit(15); }}>Incoming links</button>}
    </div>
    <div className="table-toolbar link-toolbar">
      {direction === 'outgoing' && <div className="segmented" aria-label="Link category">
        {linkScopes.map(category => <button key={category} type="button" aria-pressed={scope === category} onClick={() => { setScope(category); setLimit(15); }}>
          {label[category]} ({outgoing.filter(edge => edge.scope === category).length})
        </button>)}
      </div>}
      <input type="search" aria-label="Filter links by URL or anchor" placeholder="Find URL or anchor text" value={query}
        onChange={event => { setQuery(event.target.value); setLimit(15); }} />
      <select aria-label="Link placement" value={placement} onChange={event => {
        const value = placements.find(item => item === event.target.value);
        setPlacement(value ?? '');
        setLimit(15);
      }}>
        <option value="">All placements</option>{placements.map(value => <option key={value}>{value}</option>)}
      </select>
    </div>
    <div className="audit-table-scroll"><table className="link-evidence-table">
      <thead><tr><th scope="col">{direction === 'incoming' ? 'Source URL' : 'Destination'}</th><th scope="col">HTML label</th><th scope="col">Placement and rel</th><th scope="col">Observed response</th></tr></thead>
      <tbody>{matches.slice(0, limit).map(edge => {
        const url = direction === 'incoming' ? edge.from : edge.to;
        const observed = edge.scope === 'internal' ? graph.observed.get(url) : undefined;
        const index = direction === 'incoming' ? edge.sourceIndex : observed?.index;
        return <tr key={`${edge.from} ${edge.to}`}><th scope="row">
          {index !== undefined && isCrawl ? <button type="button" className="inline-action" onClick={() => onInspect(index)}>{url}</button> : url}
        </th>
          <td><AnchorEvidence edge={edge} /></td>
          <td>{edge.detail?.placements.join(' · ') || 'Unrecorded'}
            {!!edge.detail?.rel.length && <small className="muted link-subline">{edge.detail.rel.join(' ')}
              {!!edge.detail.nofollow && ` · nofollow on ${edge.detail.nofollow}/${edge.detail.count}`}
            </small>}
          </td>
          <td>{edge.scope === 'excluded' ? 'Excluded by policy' : statusText(observed)}
            {observed?.redirectTo && <small className="muted link-subline">{observed.redirectTo}</small>}
          </td>
        </tr>;
      })}</tbody>
    </table></div>
    {!matches.length && <p>{direction === 'incoming' && !incoming.length
      ? 'No incoming links were observed in the saved crawl. This is not proof of an orphan page.' : 'No links match these filters.'}</p>}
    {matches.length > limit && <button type="button" className="button secondary small show-links" onClick={() => setLimit(limit + 15)}>Show more links</button>}
  </section>;
}
