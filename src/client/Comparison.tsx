import { useState } from 'react';
import type { FormEvent } from 'react';
import type { AuditHistory, AuditResult } from '../shared/audit.ts';
import { compareAudits } from '../shared/comparison.ts';
import { request } from './api.ts';

const statuses = ['New', 'Recurring', 'No longer observed', 'Unverified change'] as const;
type Result = NonNullable<ReturnType<typeof compareAudits>>;
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });

export function Comparison({ history }: { history: AuditHistory | null }) {
  const [older, setOlder] = useState<AuditHistory[]>([]);
  const [current, setCurrent] = useState('');
  const [baseline, setBaseline] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [status, setStatus] = useState<typeof statuses[number]>('New');
  const [busy, setBusy] = useState(false);
  const [paging, setPaging] = useState(false);
  const [error, setError] = useState('');
  const records = [...new Map([...(history?.recent ?? []), ...older.flatMap(batch => batch.recent)].map(audit => [audit.id, audit])).values()];
  const selected = records.find(record => record.id === current);
  const comparisons = records.filter(record => selected && record.id !== current && record.url === selected.url
    && record.kind === selected.kind && record.createdAt <= selected.createdAt);
  const cursor = older.length ? older.at(-1)?.nextCursor : history?.nextCursor;
  const label = (audit: AuditHistory['recent'][number]) => `${date.format(new Date(audit.createdAt))} · ${audit.kind === 'crawl' ? 'Crawl' : 'Page'} · ${audit.url}`;

  async function loadOlder() {
    if (!cursor) return;
    setPaging(true);
    setError('');
    try {
      const batch = await request<AuditHistory>(`audits?before=${encodeURIComponent(cursor)}`);
      setOlder(previous => [...previous, batch]);
    } catch (error) {
      setError((error as Error).message);
    } finally { setPaging(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setBusy(true);
    setResult(null);
    try {
      const [before, after] = await Promise.all([request<AuditResult>(`audits/${baseline}`), request<AuditResult>(`audits/${current}`)]);
      const comparison = compareAudits(before, after);
      if (!comparison) throw new Error('Choose two saved audits of the same starting URL and audit type.');
      setResult(comparison);
      setStatus(statuses.find(value => comparison.findings.some(entry => entry.status === value)) ?? 'New');
    } catch (error) {
      setError((error as Error).message);
    } finally { setBusy(false); }
  }

  return <>
    <div className="page-heading"><div><h1>Compare audits</h1><p>Compare saved runs of the same starting URL and audit type.</p></div></div>
    <section className="panel settings-panel">
      <form onSubmit={submit}>
        <label>Current audit<select value={current} disabled={busy} onChange={event => {
          setCurrent(event.target.value); setBaseline(''); setResult(null);
        }}>
          <option value="">Select a saved audit</option>
          {records.map(audit => <option key={audit.id} value={audit.id}>{label(audit)}</option>)}
        </select></label>
        <label>Baseline audit<select value={baseline} disabled={busy || !selected} onChange={event => {
          setBaseline(event.target.value); setResult(null);
        }}>
          <option value="">Select an earlier audit</option>
          {comparisons.map(audit => <option key={audit.id} value={audit.id}>{label(audit)}</option>)}
        </select></label>
        <div className="row-actions">
          <button className="button primary" type="submit" disabled={!current || !baseline || busy}>{busy ? 'Comparing…' : 'Compare results'}</button>
          {cursor && <button className="button secondary" type="button" disabled={paging} onClick={() => void loadOlder()}>Load older audits</button>}
        </div>
        {selected && !comparisons.length && <p>No matching earlier audits in the loaded history.</p>}
        {error && <p role="alert" className="error">{error}</p>}
      </form>
    </section>
    {result && <section className="panel evidence-panel">
      <h2>Observed changes</h2>
      {result.warnings.length > 0 && <ul className="values">{result.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>}
      <p>Unverified changes need more evidence. A missing record by itself does not establish a fix.</p>
      <div className="table-toolbar"><label>Finding change<select value={status} onChange={event => setStatus(event.target.value as typeof status)}>
        {statuses.map(value => <option key={value} value={value}>{value} ({result.findings.filter(entry => entry.status === value).length})</option>)}
      </select></label></div>
      <div className="audit-table-scroll"><table><thead><tr><th scope="col">Finding</th><th scope="col">Severity</th><th scope="col">Affected URL</th></tr></thead>
        <tbody>{result.findings.filter(entry => entry.status === status).map(({ finding, url, target }) =>
          <tr key={JSON.stringify([finding.code, url, target])}><th scope="row">{finding.title}</th><td>{finding.severity}</td><td className="break-url">{url}{target && <div className="url-cell">Target · {target}</div>}</td></tr>)}</tbody>
      </table></div>
      {!result.findings.some(entry => entry.status === status) && <p>No findings in this change category.</p>}
      <details><summary>HTTP status changes ({result.responses.length})</summary><ul className="values">{result.responses.map(entry =>
        <li key={entry.url}>{entry.url} · {entry.before ?? 'Unverified'} → {entry.after ?? 'Unverified'}</li>)}</ul></details>
      {([['Seen only in baseline', result.onlyBaseline], ['Seen only in current audit', result.onlyCurrent]] as const).map(([name, urls]) =>
        <details key={name}><summary>{name} ({urls.length})</summary>
          <ul className="values">{urls.map(url => <li key={url}>{url}</li>)}</ul></details>)}
    </section>}
  </>;
}
