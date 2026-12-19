import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  ArrowRight, ArrowUpRight, AudioLines, Braces, CircleAlert,
  ClipboardList, Clock3, FileSearch, Files, GitCompareArrows, Globe2, LayoutGrid,
  Plus, Settings2, ShieldCheck,
} from 'lucide-react';
import type { Project, Workspace } from '../shared/workspace.ts';
import { request } from './api.ts';
import type { AuditHistory } from '../shared/audit.ts';
import { Comparison } from './Comparison.tsx';
import { AuditTable, AuditView, NewAudit } from './Audits.tsx';
import { ProjectDialog, WebsiteList, WebsiteHistory } from './Projects.tsx';
import type { ProjectAction } from './Projects.tsx';

const navigation = [
  { label: 'Workspace', items: [
    { id: 'new-audit', title: 'New audit', icon: Plus },
    { id: 'overview', title: 'Overview', icon: LayoutGrid },
    { id: 'projects', title: 'Websites', icon: Globe2 },
    { id: 'audits', title: 'Audit history', icon: Clock3 },
  ] },
  { label: 'Analysis', items: [
    { id: 'pages', title: 'Page inspection', icon: FileSearch },
    { id: 'issues', title: 'Issue explorer', icon: CircleAlert },
    { id: 'schema', title: 'Structured data', icon: Braces },
    { id: 'comparison', title: 'Compare audits', icon: GitCompareArrows },
    { id: 'reports', title: 'Reports', icon: ClipboardList },
  ] },
  { label: 'Preferences', items: [{ id: 'settings', title: 'Settings', icon: Settings2 }] },
] as const;

function currentView() {
  const route = location.hash.slice(1);
  if (/^(pages|issues|schema|audits|new-audit)\/[a-f0-9-]{36}$/.test(route)) return route;
  return route === 'new-audit' || navigation.some(group => group.items.some(item => item.id === route)) ? route : 'overview';
}

function WorkspaceSettings({ name, onSave }: { name: string; onSave: (name: string) => void }) {
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setStatus('');
    setError('');
    setBusy(true);
    try {
      const result = await request<Workspace['settings']>('settings', 'PUT', { name: data.get('name') });
      onSave(result.name);
      setStatus('Settings saved.');
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel settings-panel">
    <h2>Workspace preferences</h2>
    <form onSubmit={submit}>
      <label>Workspace name<input key={name} name="name" defaultValue={name} required maxLength={80} /></label>
      <button type="submit" className="button primary" disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</button>
      {status && <p role="status">{status}</p>}
      {error && <p role="alert" className="error">{error}</p>}
    </form>
    <div className="storage"><ShieldCheck size={20} /><div><strong>Local storage</strong><p>Website and workspace data are stored in a SQLite database on this computer.</p></div></div>
  </section>;
}

export function App() {
  const [view, setView] = useState(currentView);
  const [history, setHistory] = useState<AuditHistory | null>(null);
  const [historyError, setHistoryError] = useState('');
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [loadingError, setLoadingError] = useState('');
  const [projectAction, setProjectAction] = useState<ProjectAction | null>(null);
  const [notice, setNotice] = useState('');
  const main = useRef<HTMLElement>(null);
  const addButton = useRef<HTMLElement | null>(null);

  async function load() {
    setLoadingError('');
    try { setWorkspace(await request<Workspace>('workspace')); }
    catch { setLoadingError('Could not connect to the local workspace.'); }
  }

  async function loadAudits() {
    setHistoryError('');
    try { setHistory(await request<AuditHistory>('audits')); }
    catch { setHistoryError('Could not load saved audits.'); }
  }

  function showAudit(result: { id: string }) {
    void loadAudits();
    if (currentView().split('/')[0] === 'new-audit') location.hash = `pages/${result.id}`;
  }

  useEffect(() => {
    void load();
    void loadAudits();
    const onNavigate = () => {
      const next = currentView();
      setView(next);
      if (['overview', 'audits', 'pages', 'issues', 'reports', 'comparison'].includes(next)) void loadAudits();
      setNotice('');
      main.current?.focus();
    };
    window.addEventListener('hashchange', onNavigate);
    return () => window.removeEventListener('hashchange', onNavigate);
  }, []);

  function openProjectDialog(action: ProjectAction) {
    addButton.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setProjectAction(action);
  }

  function closeProjectDialog() {
    setProjectAction(null);
    requestAnimationFrame(() => {
      if (addButton.current?.isConnected) addButton.current.focus();
      else main.current?.focus();
    });
  }

  const [section, auditId] = view.split('/');
  const selectedProject = workspace?.projects.find(project => project.id === auditId);
  const current = navigation.flatMap(group => [...group.items]).find(item => item.id === section);
  const projectCount = workspace === null ? '—' : workspace.projects.length;

  return <div className="app">
    <a href="#main" className="skip-link" onClick={event => { event.preventDefault(); main.current?.focus(); }}>Skip to content</a>
    <aside className="sidebar" aria-label="Sidebar">
      <a href="#overview" className="brand"><img className="brand-mark" src="/favicon.png" width="48" height="48" alt="" /><span><strong>Site<span className="brand-scope">Scope</span></strong><small>TECHNICAL SEO AUDITOR</small></span></a>
      <nav aria-label="Main navigation">
        {navigation.map(group => <div className="nav-group" key={group.label}>
          <div className="nav-label">{group.label}</div>
          {group.items.map(({ id, title, icon: Icon }) => <a key={id} href={`#${id}`} className={id === 'new-audit' ? 'nav-new-audit' : undefined} aria-current={section === id ? 'page' : undefined}><Icon size={18} strokeWidth={1.8} />{title}</a>)}
        </div>)}
      </nav>
      <div className="sidebar-footer"><div className="sidebar-indicator"><ShieldCheck size={18} /></div><div><strong>Local workspace</strong><small>Stored on this device</small></div></div>
    </aside>
    <div className="workspace">
      <header className="topbar">
        <div className="breadcrumb"><span>Workspace</span><span aria-hidden="true">/</span><strong>{current?.title ?? 'New audit'}</strong></div>
        <div className="header-actions"><span className="local-pill">Local mode</span></div>
      </header>
      <main id="main" tabIndex={-1} ref={main}>
        {loadingError && <div className="banner-error" role="alert">{loadingError}<button className="button secondary small" onClick={() => void load()}>Retry</button></div>}
        {notice && <div className="notice" role="status">{notice}</div>}
        {view === 'overview' && <>
          <div className="page-heading"><div><h1>Workspace overview</h1><p>Manage your websites and monitor technical SEO findings.</p></div></div>
          <section className="metrics" aria-label="Workspace totals">
            {[
              { title: 'Websites', count: projectCount, detail: 'Saved in this workspace', icon: Globe2, href: '#projects' },
              { title: 'Completed audits', count: history?.complete ?? '—', detail: 'With inspected HTML', icon: ClipboardList, href: '#audits' },
              { title: 'Pages analysed', count: history?.pages ?? '—', detail: 'Across saved audit runs', icon: Files, href: '#pages' },
              { title: 'Recorded issues', count: history?.issues ?? '—', detail: 'Across saved audit runs', icon: AudioLines, href: '#issues' },
            ].map(({ title, count, detail, icon: Icon, href }) => <a className="metric panel" href={href} key={title}>
              <div className="metric-top"><div className="metric-icon"><Icon size={19} /></div><ArrowUpRight className="metric-arrow" size={16} /></div>
              <div className="metric-value">{count}</div><h2>{title}</h2><p>{detail}</p>
            </a>)}
          </section>
          <div className="overview-grid">
            <AuditTable data={history} error={historyError} />
            <section className="panel overview-websites">
              <div className="panel-heading"><div><h2>Websites</h2><p>{workspace?.settings.name ?? 'Local workspace'}</p></div><Globe2 size={18} /></div>
              {workspace?.projects.slice(0, 4).map(project => <a className="overview-website" href={`#audits/${project.id}`} key={project.id}>
                <div><strong>{project.name}</strong><span>{project.url}</span></div><ArrowUpRight size={15} />
              </a>)}
              {workspace?.projects.length === 0 && <p className="overview-empty">No websites registered.</p>}
              <div className="overview-actions"><button className="button secondary" disabled={!workspace} onClick={() => openProjectDialog({ type: 'add' })}><Plus size={16} /> Add website</button>
                <a className="text-link" href="#projects">View all <ArrowRight size={14} /></a></div>
            </section>
          </div>
        </>}
        {view === 'projects' && <>
          <div className="page-heading"><div><h1>Websites</h1><p>Manage website projects saved in this workspace.</p></div>
            <button className="button primary" disabled={!workspace} onClick={() => openProjectDialog({ type: 'add' })}><Plus size={17} /> Add website</button>
          </div>
          {workspace && <WebsiteList projects={workspace.projects} onAction={openProjectDialog} />}
        </>}
        {section === 'audits' && (auditId
          ? <WebsiteHistory key={auditId} id={auditId} name={selectedProject?.name} />
          : <><div className="page-heading"><div><h1>Audit history</h1><p>Review previous technical SEO audits.</p></div></div><AuditTable data={history} error={historyError} history onDeleted={() => void loadAudits()} /></>
        )}
        {view === 'reports' && <><div className="page-heading"><div><h1>Reports</h1><p>Download SiteScope PDFs and full technical text reports from saved audits.</p></div></div>
          <AuditTable data={history} error={historyError} history reports />
        </>}
        {view === 'settings' && <><div className="page-heading"><div><h1>Settings</h1><p>Manage your local SiteScope workspace.</p></div></div>
          {workspace && <WorkspaceSettings name={workspace.settings.name} onSave={name => setWorkspace(previous => previous && { ...previous, settings: { name } })} />}
        </>}
        {section === 'new-audit' && (!auditId || workspace) && <NewAudit key={view} projects={workspace?.projects ?? []}
          initialProject={selectedProject} onSaved={showAudit} />}
        {(section === 'pages' || section === 'issues' || section === 'schema') && (auditId
          ? <AuditView key={auditId} id={auditId} mode={section} />
          : <><div className="page-heading"><div><h1>{current?.title}</h1><p>Select a saved audit to review its {section === 'pages' ? 'page evidence' : section === 'schema' ? 'structured data' : 'findings'}.</p></div></div>
            <AuditTable data={history} error={historyError} mode={section} history /></>
        )}
        {view === 'comparison' && <Comparison history={history} />}
        <footer className="workspace-footer"><span>SiteScope <span aria-hidden="true">·</span> Technical SEO Auditor</span><span>v0.6.0</span></footer>
      </main>
    </div>
    {projectAction && <ProjectDialog action={projectAction} onClose={closeProjectDialog} onSaved={(project: Project) => {
      setWorkspace(previous => previous && { ...previous, projects: projectAction.type === 'add'
        ? [project, ...previous.projects]
        : previous.projects.map(item => item.id === project.id ? project : item) });
      setNotice(`${project.name} was ${projectAction.type === 'add' ? 'added' : 'updated'}.`);
      closeProjectDialog();
    }} onRemoved={project => {
      setWorkspace(previous => previous && { ...previous, projects: previous.projects.filter(item => item.id !== project.id) });
      setNotice(`${project.name} was removed.`);
      void loadAudits();
      closeProjectDialog();
    }} />}
  </div>;
}
