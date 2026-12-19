import type { ReportDetail } from '../shared/report.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowLeft, ArrowRight, Clipboard, Download, ScanLine, Trash2 } from 'lucide-react';
import type { AuditHistory, AuditResult, Finding, Severity } from '../shared/audit.ts';
import { isIssue, moduleLabels, severities } from '../shared/audit.ts';
import { crawlCoverage, crawlFields, crawlRequestLimit, defaultCrawlOptions } from '../shared/crawl.ts';
import type { CrawlProgress } from '../shared/crawl.ts';
import type { Project } from '../shared/workspace.ts';
import type { StructuredEvidence } from '../shared/structured.ts';
import { renderDifferences, renderFields } from '../shared/rendering.ts';
import type { RenderEvidence, RenderSnapshot } from '../shared/rendering.ts';
import { auditCoverage, auditFindings, auditMarkdown, auditMetrics, auditText, findingCounts, findingPages, findingsCsv, classifications, classifyFinding, prioritizeFindings } from '../shared/report.ts';
import { graphForAudit } from '../shared/links.ts';
import { LinkEvidence, LinkInventory } from './LinkEvidence.tsx';
import { request } from './api.ts';
import { DiagnosticsPanel } from './Diagnostics.tsx';
import type { PerformanceProfile } from '../shared/diagnostics.ts';

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function AuditTable({ data, history = false, error, mode = 'pages', projectId, onDeleted, reports = false }: {
  data: AuditHistory | null; history?: boolean; error: string; mode?: 'pages' | 'issues' | 'schema'; projectId?: string; onDeleted?: () => void; reports?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [outcome, setOutcome] = useState('');
  const [older, setOlder] = useState<AuditHistory[]>([]);
  const [paging, setPaging] = useState(false);
  const [pageError, setPageError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<AuditHistory['recent'][number] | null>(null);
  const [deleted, setDeleted] = useState<string[]>([]);
  const [deleteNotice, setDeleteNotice] = useState('');
  const title = useRef<HTMLHeadingElement>(null);
  const loaded = data ? [...new Map([...data.recent, ...older.flatMap(batch => batch.recent)].map(audit => [audit.id, audit])).values()] : undefined;
  const cursor = older.length ? older.at(-1)?.nextCursor : data?.nextCursor;
  async function loadOlder() {
    if (!cursor || paging) return;
    setPaging(true);
    setPageError('');
    const params = new URLSearchParams({ before: cursor });
    if (projectId) params.set('projectId', projectId);
    try {
      const result = await request<AuditHistory>(`audits?${params}`);
      setOlder(previous => [...previous, result]);
    } catch (failure) {
      setPageError((failure as Error).message);
    } finally { setPaging(false); }
  }
  const visible = loaded?.filter(audit => !deleted.includes(audit.id));
  const rows = history ? visible?.filter(audit => audit.url.toLowerCase().includes(query.trim().toLowerCase())
    && (!outcome || audit.outcome === outcome)) : data?.recent.slice(0, 5);
  return <section className="panel audit-panel">
    <div className="panel-heading">
      <div><h2 ref={title} tabIndex={-1}>{history ? 'Saved audits' : 'Recent audits'}</h2><p>{history && data ? `${data.total} saved · Showing ${rows?.length ?? 0} of ${visible?.length ?? 0} loaded` : 'Technical audits run from this workspace.'}</p></div>
      {!history && <a className="button secondary small" href="#audits">View history <ArrowRight size={15} /></a>}
    </div>
    {history && Boolean(data?.recent.length) && <div className="table-toolbar">
      <input type="search" aria-label="Search audit URLs" placeholder="Search audit URLs" value={query} onChange={event => setQuery(event.target.value)} />
      <select aria-label="Audit outcome" value={outcome} onChange={event => setOutcome(event.target.value)}>
        <option value="">All outcomes</option><option>Complete</option><option>Limited</option>
      </select>
    </div>}
    <div className="audit-table-scroll">
      <table className="audit-table">
        <thead><tr><th scope="col">Website</th><th scope="col">Audit type</th><th scope="col">Date</th><th scope="col">Status</th>{(onDeleted || reports) && <th scope="col">Actions</th>}</tr></thead>
        <tbody>{rows?.length ? rows.map(audit => <tr key={audit.id}>
          <th scope="row"><a className="report-link" href={`#${mode}/${audit.id}`}>{audit.url}</a></th>
          <td>{audit.kind === 'crawl' ? 'Site crawl' : audit.modules?.map(module => moduleLabels[module]).join(' · ') || 'Single page'}</td><td>{date.format(new Date(audit.createdAt))}</td>
          <td><span className={`outcome ${audit.outcome.toLowerCase()}`}>{audit.outcome}</span></td>
          {reports && <td><div className="report-actions">
            <SavedReportDownload auditId={audit.id} label="Download PDF" />
            <SavedReportDownload auditId={audit.id} label="Download full technical text" format="txt" />
          </div></td>}
          {onDeleted && <td><button type="button" className="button icon-button secondary small" disabled={paging}
            onClick={() => setDeleteTarget(audit)} title="Delete audit" aria-label={`Delete audit for ${audit.url} from ${date.format(new Date(audit.createdAt))}`}>
            <Trash2 size={15} />
          </button></td>}
        </tr>) : <tr><td colSpan={onDeleted || reports ? 5 : 4}>
          <div className="empty-audits">
            <div className="empty-icon"><ScanLine size={25} /></div>
            <h3>{error || (data?.recent.length ? 'No matching audits' : data ? 'No audits yet' : 'Loading audits…')}</h3>
            {data && !error && data.recent.length === 0 && <><p>Run an audit to start collecting technical findings.</p>
              <a className="text-link" href="#new-audit">Start an audit <ArrowRight size={15} /></a></>}
          </div>
        </td></tr>}</tbody>
      </table>
    </div>
    {deleteNotice && <p className="table-toolbar" role="status">{deleteNotice}</p>}
    {deleteTarget && <DeleteAuditDialog audit={deleteTarget} onClose={() => setDeleteTarget(null)} onDeleted={() => {
      setDeleted(previous => [...previous, deleteTarget.id]);
      if (deleteTarget.id === cursor) setOlder([]);
      setPageError('');
      setDeleteTarget(null);
      setDeleteNotice(`Deleted audit for ${deleteTarget.url}.`);
      onDeleted?.();
      requestAnimationFrame(() => title.current?.focus());
    }} />}
    {history && (cursor || pageError) && <div className="table-toolbar history-pagination">
      {cursor && <button type="button" className="button secondary small" disabled={paging} onClick={() => void loadOlder()}>
        {paging ? 'Loading…' : 'Load older audits'}
      </button>}
      {pageError && <p role="alert" className="error">{pageError}</p>}
    </div>}
  </section>;
}

function DeleteAuditDialog({ audit, onClose, onDeleted }: { audit: AuditHistory['recent'][number]; onClose: () => void; onDeleted: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    dialog.current?.showModal();
    cancel.current?.focus();
  }, []);
  function close() {
    dialog.current?.close();
    onClose();
  }
  async function remove() {
    setBusy(true);
    setError('');
    try {
      await request(`audits/${audit.id}`, 'DELETE');
      onDeleted();
    } catch (failure) {
      setError((failure as Error).message);
      setBusy(false);
    }
  }
  return <dialog ref={dialog} aria-labelledby="delete-audit-title" onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <h2 id="delete-audit-title">Delete saved audit?</h2>
    <p className="break-url">{audit.url}</p>
    <p>{date.format(new Date(audit.createdAt))} · {audit.kind === 'crawl' ? 'Site crawl' : 'Single page'}</p>
    <p>This permanently removes this audit and its saved evidence from the workspace.</p>
    {error && <p role="alert" className="error">{error}</p>}
    <div className="report-actions">
      <button type="button" ref={cancel} className="button secondary" disabled={busy} onClick={close}>Cancel</button>
      <button type="button" className="button danger" disabled={busy} onClick={() => void remove()}>{busy ? 'Deleting…' : 'Delete audit'}</button>
    </div>
  </dialog>;
}

export function NewAudit({ projects, initialProject, onSaved }: { projects: Project[]; initialProject?: Project; onSaved: (result: { id: string }) => void }) {
  const [projectId, setProjectId] = useState(initialProject?.id ?? '');
  const [url, setUrl] = useState(initialProject?.url ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [mode, setMode] = useState('page');
  const [render, setRender] = useState(false);
  const [screenshot, setScreenshot] = useState(false);
  const [renderUrls, setRenderUrls] = useState('');
  const [technical, setTechnical] = useState(true);
  const [performance, setPerformance] = useState(false);
  const [security, setSecurity] = useState(false);
  const [profile, setProfile] = useState<PerformanceProfile>('desktop');
  const count = Number(technical) + Number(render) + Number(performance) + Number(security);
  const [options, setOptions] = useState({ ...defaultCrawlOptions, auditSitemapOnly: true });
  const [crawl, setCrawl] = useState<CrawlProgress | null>(null);
  const [monitorError, setMonitorError] = useState('');
  const active = crawl && ['Running', 'Pausing', 'Paused', 'Cancelling', 'Interrupted'].includes(crawl.state);
  const locked = busy || Boolean(active);

  useEffect(() => {
    let mounted = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await request<CrawlProgress | null>('crawls/current');
        if (mounted) {
          setCrawl(result);
          setMonitorError('');
        }
      } catch {
        if (mounted) setMonitorError('Could not refresh crawl progress. Retrying…');
      } finally {
        if (mounted) timer = setTimeout(poll, 750);
      }
    }
    void poll();
    return () => { mounted = false; clearTimeout(timer); };
  }, []);

  async function control(action: 'pause' | 'resume' | 'cancel') {
    if (!crawl) return;
    setBusy(true);
    setError('');
    try { setCrawl(await request<CrawlProgress>(`crawls/${crawl.id}/${action}`, 'POST')); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const target = { url, projectId: projectId || null };
      if (mode === 'crawl') setCrawl(await request<CrawlProgress>('crawls', 'POST', { ...target, options }));
      else onSaved(await request<AuditResult>('audits', 'POST', {
        ...target, render, technical, security, performanceProfile: performance ? profile : undefined, screenshot: render && screenshot,
        ...(render && { renderUrls: renderUrls.split(/\r?\n/).map(value => value.trim()).filter(Boolean) }),
      }));
    }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }

  return <>
    <div className="page-heading"><div><h1>New audit</h1><p>Inspect one public URL or crawl the links within its origin.</p></div></div>
    <section className="panel settings-panel">
      <h2>Audit configuration</h2>
      <form onSubmit={submit}>
        <fieldset className="audit-modules"><legend>Audit modules</legend>
          <div className="segmented">
            <button type="button" disabled={locked || (technical && count === 1)} aria-pressed={technical} onClick={() => {
              setTechnical(!technical);
              if (technical) setMode('page');
            }}>Technical SEO</button>
            <button type="button" disabled={locked || (render && count === 1)} aria-pressed={render} onClick={() => {
              setRender(!render);
              if (!render) setMode('page');
            }}>Rendering Analysis</button>
          </div>
        </fieldset>
        <fieldset className="audit-modules"><legend>Performance &amp; Security</legend>
          <div className="segmented">
            <button type="button" disabled={locked || (performance && count === 1)} aria-pressed={performance} onClick={() => {
              setPerformance(!performance);
              setMode('page');
            }}>Performance</button>
            <button type="button" disabled={locked || (security && count === 1)} aria-pressed={security} onClick={() => {
              setSecurity(!security);
              setMode('page');
            }}>Security</button>
          </div>
          <p className="diagnostic-hint">Select either or both. Performance uses Chromium. Security inspects the response and HTML.</p>
          {performance && <label>Performance viewport<select disabled={locked} value={profile}
            onChange={event => setProfile(event.target.value === 'mobile' ? 'mobile' : 'desktop')}>
            <option value="desktop">Desktop</option><option value="mobile">Mobile</option>
          </select></label>}
        </fieldset>
        <div className="audit-modules-note"><strong>Content Analysis</strong><p>Planned as a separate audit tool.</p></div>
        <label>Audit type<select disabled={locked || render || performance || security || !technical} value={mode} onChange={event => setMode(event.target.value)}>
          <option value="page">Single page</option><option value="crawl">Site crawl</option>
        </select></label>
        <label>Website project
          <select value={projectId} disabled={locked} onChange={event => {
            const id = event.target.value;
            setProjectId(id);
            const project = projects.find(project => project.id === id);
            if (project) setUrl(project.url);
          }}>
            <option value="">No project</option>
            {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </label>
        <label>Page URL<input type="text" inputMode="url" required maxLength={2048} placeholder="https://example.com/" value={url} disabled={locked} onChange={event => setUrl(event.target.value)} /></label>
        {mode === 'crawl' && <div className="crawl-fields">{crawlFields.map(({ key, label, min, max }) =>
          <label key={key}>{label}<input type="number" required min={min} max={max} disabled={locked}
            value={Number.isNaN(options[key]) ? '' : options[key]}
            onChange={event => setOptions({ ...options, [key]: event.target.valueAsNumber })} /></label>
        )}<label className="sitemap-toggle"><input type="checkbox" disabled={locked}
          checked={options.inspectSitemaps ?? true}
          onChange={event => setOptions({ ...options, inspectSitemaps: event.target.checked, auditSitemapOnly: event.target.checked })} /> Check XML sitemaps</label>
          <label className="sitemap-toggle"><input type="checkbox" disabled={locked || !options.inspectSitemaps}
            checked={options.auditSitemapOnly ?? false}
            onChange={event => setOptions({ ...options, auditSitemapOnly: event.target.checked })} /> Reconcile unverified sitemap URLs within the crawl budget</label></div>}
        {mode === 'page' && <label className="render-toggle">
          <input type="checkbox" checked={render} disabled={locked || (render && count === 1)} onChange={event => setRender(event.target.checked)} />
          Compare with browser-rendered HTML
        </label>}
        {render && mode === 'page' && <>
          <label className="render-toggle"><input type="checkbox" disabled={locked} checked={screenshot}
            onChange={event => setScreenshot(event.target.checked)} /> Capture screenshot</label>
          <label>Additional URLs (optional, one per line)
            <textarea rows={3} maxLength={4200} value={renderUrls} disabled={locked} onChange={event => setRenderUrls(event.target.value)} />
          </label>
          <p>Render up to five selected URLs. Each result is saved separately in Audit history.</p>
        </>}
        {mode === 'crawl' && <p>Up to {crawlRequestLimit(options.maxPages) || '—'} HTTP requests for pages, assets and redirects. Assets do not consume the HTML page allowance.</p>}
        <button type="submit" className="button primary" disabled={locked}><ScanLine size={17} />{mode === 'crawl' ? 'Start crawl' : busy ? 'Running audit…' : 'Run audit'}</button>
        {busy && mode === 'page' && !active && <p role="status">Checking robots.txt and fetching the page. {render || performance ? 'Chromium will run after the HTML fetch if it is installed.' : 'This can take up to 20 seconds.'}</p>}
        {error && <p role="alert" className="error">{error}</p>}
      </form>
      <div className="storage"><div><strong>Audit coverage</strong><p>Checks server-returned HTML and HTTP responses. Robots.txt is enforced. The audit measures technical signals and requires separate evidence to confirm search engine indexing.</p></div></div>
    </section>
    {monitorError && <p role="status">{monitorError}</p>}
    {crawl && <section className="panel evidence-panel crawl-progress">
      <h2>Crawl progress</h2>
      <p className="break-url">{crawl.url}</p>
      <p role="status">{crawl.state}{active && crawl.phase === 'Sitemaps' ? ' · Checking XML sitemaps' : active && crawl.phase === 'Sitemap URLs' ? ' · Auditing sitemap-only URLs' : ''} · {crawl.processed} processed · {crawl.analysed} analysed · {crawl.active} active · {crawl.queued} queued{crawl.requestLimit && ` · ${crawl.requests}/${crawl.requestLimit} requests`}</p>
      <progress aria-label="Analysed HTML pages against configured limit" value={crawl.analysed} max={crawl.options.maxPages} />
      {crawl.error && <p role="alert">{crawl.error}</p>}
      {crawl.state === 'Interrupted' && <p>The last completed checkpoint is available. Resume the crawl or save the evidence collected so far.</p>}
      <div className="audit-view-nav">
        {crawl.state === 'Running' && <button type="button" className="button secondary" disabled={busy} onClick={() => void control('pause')}>Pause</button>}
        {['Pausing', 'Paused', 'Interrupted'].includes(crawl.state) && <button type="button" className="button primary" disabled={busy} onClick={() => void control('resume')}>{crawl.state === 'Interrupted' ? 'Resume crawl' : 'Resume'}</button>}
        {active && crawl.state !== 'Cancelling' && <button type="button" className="button secondary" disabled={busy} onClick={() => void control('cancel')}>{crawl.state === 'Interrupted' ? 'Save partial results' : 'Cancel crawl'}</button>}
        {crawl.reportReady && <>
          <button type="button" className="button primary" onClick={() => onSaved(crawl)}>View crawl results</button>
          <SavedReportDownload auditId={crawl.id} label="Download report" />
        </>}
      </div>
    </section>}
  </>;
}

function AuditSummary({ result, findings }: { result: AuditResult; findings: Finding[] }) {
  const coverage = result.crawl && (result.crawl.coverage ?? crawlCoverage(result.crawl.pages));
  const groups = new Map<string, { finding: Finding; urls: Set<string> }>();
  for (const finding of prioritizeFindings(findings)) {
    if (!isIssue(finding)) continue;
    const group = groups.get(finding.code) ?? { finding, urls: new Set<string>() };
    for (const url of findingPages(finding)) group.urls.add(url);
    groups.set(finding.code, group);
  }
  const priorities = [...groups.values()].slice(0, 5);
  const counts = findingCounts(result);
  const metrics = auditMetrics(result);
  const modes = auditCoverage(result);
  const coverageRows = coverage && [
    ['HTML pages analysed', coverage.html], ['Assets detected', coverage.assets],
    ['Redirect URLs observed', coverage.redirects], ['Request or HTTP failures', coverage.failed],
    ['URLs excluded', coverage.excluded], ['Other unanalysed URLs', coverage.unavailable],
    ['Sitemap-only audits', coverage.sitemapOnly],
  ] as const;

  return <section className="panel evidence-panel">
    <h2>Audit summary</h2>
    <p>Coverage <strong>{result.outcome}</strong>{result.crawl && ' within configured crawl scope'}{result.resourceKind ? ' · Asset response' : result.pagesAnalysed === 0 ? ' · No HTML pages analysed' : ''}</p>
    {result.crawl && <p>Crawl stop reason <strong>{result.crawl.end}</strong></p>}
    <p>{metrics.rules} recorded rules · {metrics.evaluations} recorded rule–URL evaluations · {metrics.affectedUrls} affected URLs · {metrics.pagesWithoutActionableFindings} analysed HTML pages without actionable findings</p>
    <p>HTTP analysis · {modes.http}</p>
    <p>Browser rendering · {modes.rendering} · Performance testing · {modes.performance}</p>
    <p>{counts.actionable} actionable · {counts.observations} observations · {counts.passed} passed · {counts.untested} untested · {counts.notApplicable} not applicable</p>
    {result.finalUrl !== result.url && <p className="break-url">Resolved crawl start · {result.finalUrl}</p>}
    {Boolean(result.crawl?.incompleteReasons?.length) && <Values entries={result.crawl!.incompleteReasons!} />}
    {coverageRows && <dl className="coverage-grid">{coverageRows.map(([label, value]) =>
      <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
    )}</dl>}
    {result.crawl?.budget && <p>{result.crawl.budget.requests}/{result.crawl.budget.requestLimit} page and asset requests · {result.crawl.budget.depthExcluded} beyond depth limit · {result.crawl.budget.frontierExcluded} omitted at queue cap</p>}
    <h3>Priority findings</h3>
    {priorities.length ? <ol className="audit-priorities">{priorities.map(({ finding, urls }) =>
      <li key={finding.code}><strong>{finding.title}</strong> · {classifyFinding(finding)} · {finding.severity}
        <p>{urls.size} affected {urls.size === 1 ? 'URL' : 'URLs'} · {finding.remediation}</p>
        <Values entries={[...urls].slice(0, 3)} />
      </li>
    )}</ol> : <p>No actionable findings in the checks that ran.</p>}
    <a className="text-link" href={`#issues/${result.id}`}>Review all findings ({findings.length})</a>
  </section>;
}

function FindingList({ findings }: { findings: Finding[] }) {
  const [severity, setSeverity] = useState<Severity | ''>('');
  const [query, setQuery] = useState('');
  const [classification, setClassification] = useState('');
  const [category, setCategory] = useState('');
  const categories = [...new Set(findings.map(finding => finding.category ?? 'Technical SEO'))];
  const matching = prioritizeFindings(findings).filter(finding => (!severity || finding.severity === severity)
    && (!category || (finding.category ?? 'Technical SEO') === category)
    && (!classification || classifyFinding(finding) === classification)
    && [finding.title, finding.evidence, finding.url, finding.remediation, finding.explanation].some(value => value.toLowerCase().includes(query.trim().toLowerCase())));
  return <section className="panel finding-panel">
    <div className="panel-heading"><div><h2>Findings</h2><p>{matching.length} of {findings.length} findings</p></div></div>
    <div className="finding-filters">
      <label>Search findings<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <label>Severity<select value={severity} onChange={event => setSeverity(event.target.value as Severity | '')}>
        <option value="">All severities</option>{severities.map(value => <option key={value}>{value}</option>)}
      </select></label>
      <label>Category<select value={category} onChange={event => setCategory(event.target.value)}>
        <option value="">All categories</option>{categories.map(value => <option key={value}>{value}</option>)}
      </select></label>
      <label>Classification<select value={classification} onChange={event => setClassification(event.target.value)}>
        <option value="">All classifications</option>{classifications.map(value => <option key={value}>{value}</option>)}
      </select></label>
    </div>
    {!matching.length && <p className="finding-none">No findings match these filters.</p>}
    {matching.map(finding => <details className="finding" key={`${finding.url}:${finding.code}`}>
      <summary><span className={`severity ${finding.severity.toLowerCase().replace(' ', '-')}`}>{finding.severity}</span> {finding.title} <small>· {classifyFinding(finding)}</small></summary>
      <div className="finding-detail">
        <p>{finding.explanation}</p>
        <dl className="evidence-grid">
          <dt>Classification</dt><dd>{classifyFinding(finding)} · {finding.confidence} confidence</dd>
          <dt>Affected URL</dt><dd>{finding.url}</dd>
          <dt>Evidence</dt><dd>{finding.evidence}</dd>
          {finding.affectedPages?.length ? <><dt>Affected pages</dt><dd><Values entries={finding.affectedPages} /></dd></> : null}
          {finding.affectedTargets?.length ? <><dt>Linked targets</dt><dd><Values entries={finding.affectedTargets} /></dd></> : null}
          <dt>Potential impact</dt><dd>{finding.impact}</dd>
          <dt>Remediation</dt><dd>{finding.remediation}</dd>
          {finding.reference && <><dt>Documentation</dt><dd><a className="report-link" href={finding.reference} target="_blank" rel="noreferrer">Reference documentation</a></dd></>}
        </dl>
      </div>
    </details>)}
  </section>;
}

function RenderingPanel({ evidence }: { evidence: RenderEvidence }) {
  const { raw, rendered } = evidence;
  const changes = rendered ? renderDifferences(raw, rendered) : [];
  const additional = rendered?.links.filter(url => !raw.links.includes(url)) ?? [];
  const missing = rendered ? raw.links.filter(url => !rendered.links.includes(url)) : [];
  const metric = (key: keyof Pick<RenderSnapshot, 'bodyCharacters' | 'jsonLdBlocks' | 'repeatedJsonLdBlocks'>) =>
    `${raw[key]} → ${rendered?.[key] ?? 'Unavailable'}`;
  return <section className="panel evidence-panel">
    <h2>Browser rendering</h2>
    <p><strong>{evidence.outcome}</strong>{evidence.note && ` · ${evidence.note}`}</p>
    {evidence.browserUrl && <p className="break-url">{evidence.browserUrl}</p>}
    <p>Raw HTML → browser snapshot. The comparison uses one bounded Chromium run and the page’s allowed same-origin resources.</p>
    <dl className="evidence-grid">
      <dt>Body text characters</dt><dd>{metric('bodyCharacters')}</dd>
      <dt>JSON-LD blocks</dt><dd>{metric('jsonLdBlocks')}</dd>
      <dt>Repeated JSON-LD</dt><dd>{metric('repeatedJsonLdBlocks')}</dd>
      <dt>Discovered links</dt><dd>{raw.links.length} → {rendered?.links.length ?? 'Unavailable'}</dd>
    </dl>
    {evidence.capture && <p>{evidence.capture.durationMs} ms · {evidence.capture.viewport} · {evidence.capture.wait}.
      Resource policy: same-origin GET only; {evidence.capture.requestLimit} subresources, {evidence.capture.resourceLimit / 1024} KiB each, {evidence.capture.deadlineMs / 1000}s capture deadline.</p>}
    {evidence.screenshot && <button type="button" className="button secondary" onClick={() => {
      const bytes = Uint8Array.from(atob(evidence.screenshot!), character => character.charCodeAt(0));
      downloadFile(new Blob([bytes], { type: 'image/png' }), 'sitescope-rendered.png');
    }}>Download screenshot</button>}
    {evidence.screenshotNote && <p>{evidence.screenshotNote}</p>}
    {rendered && <details><summary>Changes by evidence field ({changes.length})</summary>
      {changes.map(change => <section key={change.label}>
        <h3>{change.label}</h3>
        {!!change.added.length && <p>Added</p>}{!!change.added.length && <Values entries={change.added} />}
        {!!change.removed.length && <p>Removed</p>}{!!change.removed.length && <Values entries={change.removed} />}
        {!!change.changed.length && <p>Changed</p>}{!!change.changed.length && <Values entries={change.changed.map(item => `${item.before} → ${item.after}`)} />}
      </section>)}
      {!changes.length && <p>No differences in the comparable stored fields.</p>}
    </details>}
    {rendered && <details><summary>Metadata and headings comparison</summary>
      <table className="render-comparison">
        <thead><tr><th scope="col">Field</th><th scope="col">Raw HTML</th><th scope="col">Rendered HTML</th></tr></thead>
        <tbody>{renderFields.map(([key, label]) => <tr key={key}><th scope="row">{label}</th>
          <td><Values entries={raw[key] ?? []} /></td><td><Values entries={rendered[key] ?? []} /></td>
        </tr>)}</tbody>
      </table>
    </details>}
    {rendered && <details><summary>Link changes ({additional.length} added, {missing.length} absent)</summary>
      <dl className="evidence-grid"><dt>Added</dt><dd><Values entries={additional} /></dd><dt>Absent after rendering</dt><dd><Values entries={missing} /></dd></dl>
    </details>}
    <details><summary>Console errors ({evidence.consoleErrors.length})</summary><Values entries={evidence.consoleErrors} /></details>
    {!!evidence.unattributedConsoleErrors?.length && <details><summary>Unattributed browser diagnostics ({evidence.unattributedConsoleErrors.length})</summary>
      <p>These messages occurred with request restrictions active. They require independent reproduction.</p>
      <Values entries={evidence.unattributedConsoleErrors} />
    </details>}
    {!!evidence.policyConsoleErrors?.length && <details><summary>Policy-generated console messages ({evidence.policyConsoleErrors.length})</summary>
      <Values entries={evidence.policyConsoleErrors} />
    </details>}
    {evidence.successfulRequests && <details><summary>Successful requests ({evidence.successfulRequests.length})</summary>
      <Values entries={evidence.successfulRequests.map(request => `${request.reason} · ${request.url}`)} />
    </details>}
    <details><summary>Failed requests ({evidence.failedRequests.length})</summary>
      <Values entries={evidence.failedRequests.map(request => `${request.reason} · ${request.url}`)} />
    </details>
    <details><summary>Policy blocks ({evidence.blockedRequests.length})</summary>
      <Values entries={evidence.blockedRequests.map(request => `${request.reason} · ${request.url}`)} />
    </details>
  </section>;
}

export function AuditView({ id, mode }: { id: string; mode: 'pages' | 'issues' | 'schema' }) {
  const [result, setResult] = useState<AuditResult | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void request<AuditResult>(`audits/${id}`).then(record => {
      if (active) setResult(record);
    }, error => {
      if (active) setError(error.message);
    });
    return () => { active = false; };
  }, [id]);

  const [selectedPage, setSelectedPage] = useState(0);
  const inspected = result?.crawl ? result.crawl.pages[selectedPage]?.audit : result;
  const page = inspected?.page;
  const graph = useMemo(() => result ? graphForAudit(result) : null, [result]);
  function inspectLinkedPage(index: number) {
    setSelectedPage(index);
    document.getElementById('audit-url-picker')?.focus();
  }
  const findings = result ? auditFindings(result) : [];
  const title = mode === 'pages' ? 'Page inspection' : mode === 'schema' ? 'Structured data' : 'Issue explorer';
  return <>
    <div className="page-heading"><div><h1>{title}</h1><p className="break-url">{result?.url ?? 'Saved audit'}</p></div>
      <div className="header-actions">
        <a className="button secondary" href="#audits"><ArrowLeft size={16} /> Audit history</a>
        {result && <ReportActions result={result} />}
      </div>
    </div>
    {error ? <p role="alert" className="banner-error">{error}</p> : !result ? <p role="status">Loading audit…</p> : <>
      <div className="audit-view-nav">
        <a href={`#pages/${result.id}`} aria-current={mode === 'pages' ? 'page' : undefined}>Summary &amp; evidence</a>
        <a href={`#issues/${result.id}`} aria-current={mode === 'issues' ? 'page' : undefined}>Findings ({findings.length})</a>
        <a href={`#schema/${result.id}`} aria-current={mode === 'schema' ? 'page' : undefined}>Structured data</a>
      </div>
      {mode === 'pages' && <AuditSummary result={result} findings={findings} />}
      {result.crawl && <section className="panel evidence-panel">
        <h2>Site crawl</h2>
        <p>{result.crawl.end} · {result.crawl.pages.length} processed · {result.pagesAnalysed} analysed · {result.crawl.remaining} pending or interrupted at stop</p>
        <p>Depth limit {result.crawl.options.maxDepth}{result.crawl.depthLimited ? ' reached' : ''} · {result.crawl.budget ? 'HTML page limit' : 'URL limit'} {result.crawl.options.maxPages}</p>
        {mode !== 'issues' && result.crawl.pages.length > 0 && <label className="page-picker">Inspected URL
          <select id="audit-url-picker" value={selectedPage} onChange={event => setSelectedPage(Number(event.target.value))}>
            {result.crawl.pages.map(({ depth, source, audit }, index) => <option key={audit.id} value={index}>{depth === null ? source ?? 'Independent check' : `Depth ${depth}`} · {audit.status ?? 'No status'} · {audit.url}</option>)}
          </select>
        </label>}
        {result.crawl.pages.length === 0 && <p>No page results were collected.</p>}
        {mode === 'pages' && graph && graph.sources > 0 && <LinkInventory result={result} graph={graph} onInspect={inspectLinkedPage} />}
      </section>}
      {mode === 'pages' && result.crawl?.sitemaps && <section className="panel evidence-panel">
        <h2>XML sitemaps</h2>
        <p>{result.crawl.sitemaps.discovered} distinct listed URLs · {result.crawl.sitemaps.matched} matched crawl evidence · {result.crawl.sitemaps.unverified.length} unverified</p>
        {result.crawl.sitemaps.sitemapOnly && <details><summary>Sitemap-only URLs ({result.crawl.sitemaps.sitemapOnly.length})</summary>
          <p>{result.crawl.sitemaps.independentlyAudited ?? 0} independently audited. These URLs were absent from the internal links observed during this crawl.</p>
          <Values entries={result.crawl.sitemaps.sitemapOnly} />
        </details>}
        {result.crawl.sitemaps.limited && <p>Sitemap inspection stopped at a limit or before all documents were read.</p>}
        <details><summary>Documents checked ({result.crawl.sitemaps.documents.length})</summary><ul className="values">
          {result.crawl.sitemaps.documents.map(document => <li key={document.url}>{document.url} · HTTP {document.status ?? 'unavailable'} · {document.kind
            ? `${document.kind} · ${document.entries} entries · ${document.invalid} invalid or out of scope` : document.note}</li>)}
        </ul></details>
        <details><summary>Listed URLs without crawl evidence ({result.crawl.sitemaps.unverified.length})</summary>
          <p>These are candidates for further inspection. Crawl limits, robots restrictions and discovery paths can explain their absence.</p>
          <Values entries={result.crawl.sitemaps.unverified} />
        </details>
      </section>}
      {mode === 'issues' ? <FindingList findings={findings} /> : mode === 'schema'
        ? <StructuredPanel evidence={inspected?.structured} url={inspected?.finalUrl} />
        : inspected && <>
        {(inspected.performance || inspected.security) && <DiagnosticsPanel performance={inspected.performance} security={inspected.security} />}
        {inspected.rendering && <RenderingPanel evidence={inspected.rendering} />}
        <section className="panel evidence-panel"><h2>HTTP response</h2>
          <dl className="evidence-grid">
            <dt>Outcome</dt><dd><span className={`outcome ${inspected.outcome.toLowerCase()}`}>{inspected.outcome}</span></dd>
            <dt>Final URL</dt><dd>{inspected.finalUrl}</dd>
            <dt>HTTP status</dt><dd>{inspected.status ?? 'Unavailable'}</dd>
            <dt>Content type</dt><dd>{inspected.contentType || 'Unavailable'}</dd>
            <dt>Run started</dt><dd>{date.format(new Date(inspected.createdAt))}</dd>
          </dl>
          {inspected.redirects.length > 0 && <><h3>Redirects</h3><ol className="redirect-list">{inspected.redirects.map(redirect => <li key={redirect.url}>{redirect.status} · {redirect.url} → {redirect.to}</li>)}</ol></>}
        </section>
        {inspected.indexability && <section className="panel evidence-panel">
          <h2>Technical indexability</h2>
          <p><strong>{inspected.indexability.state}</strong></p>
          <Values entries={inspected.indexability.evidence} />
          <p>Search engine indexing requires separate confirmation.</p>
        </section>}
        {graph && (inspected.links || graph.incoming.has(inspected.finalUrl)) &&
          <LinkEvidence key={inspected.id} audit={inspected} graph={graph} isCrawl={!!result.crawl} onInspect={inspectLinkedPage} />}
        <section className="panel evidence-panel"><h2>HTML evidence</h2>
          {inspected.resourceKind === 'Asset' ? <p>This response is an asset. HTML document checks do not apply.</p> : !page ? <p>Page HTML was unavailable. Review the <a className="report-link" href={`#issues/${result.id}`}>findings</a> for details.</p> : <>
            <dl className="evidence-grid">
              <dt>Titles</dt><dd><Values entries={page.title} lengths /></dd>
              <dt>Meta descriptions</dt><dd><Values entries={page.descriptions} lengths /></dd>
              <dt>Canonicals</dt><dd><Values entries={page.canonicals} /></dd>
              <dt>Robots meta</dt><dd><Values entries={page.robotsMeta} /></dd>
              {page.googlebotMeta && <><dt>Googlebot meta</dt><dd><Values entries={page.googlebotMeta} /></dd></>}
              {page.openGraph && <><dt>Open Graph</dt><dd><Values entries={page.openGraph} /></dd></>}
              {page.twitterCards && <><dt>Twitter Cards</dt><dd><Values entries={page.twitterCards} /></dd></>}
              <dt>X-Robots-Tag</dt><dd>{page.xRobotsTag || 'Absent'}</dd>
              <dt>Language</dt><dd>{page.language || 'Absent'}</dd>
              <dt>Viewport</dt><dd>{page.viewport || 'Absent'}</dd>
              <dt>Images missing alt</dt><dd>{page.imagesWithoutAlt} of {page.images}</dd>
              <dt>Headings</dt><dd><Values entries={page.headings.map(heading => `H${heading.level} · ${heading.text}`)} /></dd>
            </dl>
            <p>Evidence shows up to 30 values per metadata field, 100 headings and 1,000 characters per extracted value.</p>
          </>}
        </section>
      </>}
    </>}
  </>;
}

function StructuredPanel({ evidence, url }: { evidence?: StructuredEvidence; url?: string }) {
  return <section className="panel evidence-panel">
    <h2>Structured data evidence</h2>
    {url && <p className="break-url">{url}</p>}
    {evidence ? <>
      <dl className="evidence-grid">
        <dt>JSON-LD</dt><dd>{evidence.jsonLd.blocks} blocks · {evidence.jsonLd.parsed} parsed · {evidence.jsonLd.invalid.length} invalid</dd>
        <dt>Typed Microdata</dt><dd><Values entries={evidence.microdata} /></dd>
        <dt>RDFa declarations</dt><dd><Values entries={evidence.rdfa} /></dd>
        <dt>Google rich results</dt><dd>Not tested</dd>
      </dl>
      {evidence.limited && <p>Structured data extraction reached its evidence limit.</p>}
      <p>JSON-LD syntax and selected entity checks use raw HTML. Microdata and RDFa coverage is an inventory of type declarations.</p>
      {!!evidence.entities.length && <div className="audit-table-scroll"><table>
        <thead><tr><th scope="col">Entity type</th><th scope="col">Identifier</th><th scope="col">Name and references</th></tr></thead>
        <tbody>{evidence.entities.map((entity, index) => <tr key={index}><td>{entity.types.join(', ') || 'Unspecified'}</td>
          <td>{entity.id || 'Unspecified'}</td><td>{entity.name}{entity.references.length > 0 && <Values entries={entity.references} />}</td></tr>)}</tbody>
      </table></div>}
    </> : <p>No structured data evidence was captured for this audit and URL.</p>}
  </section>;
}

function ReportActions({ result }: { result: AuditResult }) {
  const [status, setStatus] = useState('');
  const [fallback, setFallback] = useState('');
  async function copy() {
    const markdown = auditMarkdown(result, detail);
    try {
      await navigator.clipboard.writeText(markdown);
      setStatus('Markdown copied.');
      setFallback('');
    } catch {
      setFallback(markdown);
      setStatus('Automatic copy is unavailable. Select the Markdown to copy it manually.');
    }
  }
  const [format, setFormat] = useState('md');
  const [detail, setDetail] = useState<ReportDetail>('detailed');
  function download() {
    const content = format === 'json' ? JSON.stringify(result, null, 2)
      : format === 'csv' ? findingsCsv(result) : format === 'txt' ? auditText(result, detail) : auditMarkdown(result, detail);
    const mime = format === 'json' ? 'application/json' : format === 'csv' ? 'text/csv' : 'text/plain';
    downloadFile(new Blob([content], { type: mime + ';charset=utf-8' }), `sitescope-${result.id.slice(0, 8)}.${format}`);
  }
  return <div className="report-actions">
    <SavedReportDownload auditId={result.id} label="Download PDF report" />
    <SavedReportDownload auditId={result.id} label="Download full technical text" format="txt" />
    <button type="button" className="button primary" onClick={() => void copy()}><Clipboard size={16} /> Copy findings</button>
    {['md', 'txt'].includes(format) && <select className="export-format" aria-label="Report detail" value={detail}
      onChange={event => setDetail(event.target.value as ReportDetail)}>
      <option value="detailed">Full technical report</option><option value="actionable">Actionable findings</option><option value="summary">Executive summary</option>
    </select>}
    <select className="export-format" aria-label="Export format" value={format} onChange={event => setFormat(event.target.value)}>
      <option value="md">Markdown</option><option value="txt">TXT</option><option value="csv">Findings CSV</option><option value="json">Audit JSON</option>
    </select>
    <button type="button" className="button secondary" onClick={download}><Download size={16} /> Download {format === 'md' ? 'Markdown' : format.toUpperCase()}</button>
    {status && <p role="status" className="copy-status">{status}</p>}
    {fallback && <textarea aria-label="Audit Markdown" value={fallback} readOnly onFocus={event => event.target.select()} />}
  </div>;
}

function SavedReportDownload({ auditId, label, format = 'pdf' }: { auditId: string; label: string; format?: 'pdf' | 'txt' }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function download() {
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`/api/audits/${auditId}/report.${format}`);
      if (!response.ok) {
        const details = await response.json().catch(() => null);
        if (details?.error === 'Unknown API route.') {
          throw new Error('The running SiteScope server does not support this report download. Restart it from the updated project folder.');
        }
        throw new Error(typeof details?.error === 'string' ? details.error : `Report download failed (HTTP ${response.status}).`);
      }
      if (response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== (format === 'pdf' ? 'application/pdf' : 'text/plain')) {
        throw new Error('SiteScope returned an unexpected response for this download. Restart the local server and try again.');
      }
      downloadFile(await response.blob(), `sitescope-audit-${auditId.slice(0, 8)}.${format}`);
    } catch (failure) {
      setError((failure as Error).message);
    } finally { setBusy(false); }
  }
  return <>
    <button type="button" className="button secondary" disabled={busy} onClick={() => void download()}>
      <Download size={16} /> {busy ? 'Preparing report…' : label}
    </button>
    {error && <p className="error" role="alert">{error}</p>}
  </>;
}

function downloadFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Values({ entries, lengths = false }: { entries: string[]; lengths?: boolean }) {
  if (!entries.length) return 'Absent';
  return <ul className="values">{entries.map((entry, index) => <li key={index}>{entry || '(empty)'}{lengths && <small> · {Array.from(entry).length} shown characters</small>}</li>)}</ul>;
}
