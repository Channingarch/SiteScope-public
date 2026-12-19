import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Clock3, Globe2, Pencil, ScanLine, Trash2 } from 'lucide-react';
import type { Project } from '../shared/workspace.ts';
import type { AuditHistory } from '../shared/audit.ts';
import { AuditTable } from './Audits.tsx';
import { request } from './api.ts';

export type ProjectAction = { type: 'add' } | { type: 'edit' | 'delete'; project: Project };

export function ProjectDialog({ action, onClose, onSaved, onRemoved }: {
  action: ProjectAction; onClose: () => void; onSaved: (project: Project) => void; onRemoved: (project: Project) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState('keep');
  const project = action.type === 'add' ? undefined : action.project;
  const title = action.type === 'delete' ? 'Delete website' : project ? 'Edit website' : 'Add website';

  useEffect(() => { dialog.current?.showModal(); }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      if (action.type === 'delete') {
        await request(`projects/${action.project.id}`, 'DELETE', { history });
        onRemoved(action.project);
      } else {
        onSaved(await request<Project>(project ? `projects/${project.id}` : 'projects', project ? 'PUT' : 'POST', {
          name: form.get('name'), url: form.get('url'),
        }));
      }
    } catch (error) {
      setError((error as Error).message);
      setBusy(false);
    }
  }

  return <dialog ref={dialog} aria-labelledby="project-title" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={submit}>
      <h2 id="project-title">{title}</h2>
      {action.type === 'delete' ? <>
        <p>Remove <strong>{action.project.name}</strong> from the workspace.</p>
        <label>Associated audit history<select value={history} onChange={event => setHistory(event.target.value)} disabled={busy}>
          <option value="keep">Keep audits in general history</option>
          <option value="delete">Permanently delete associated audits</option>
        </select></label>
        {history === 'delete' && <p className="error">Deleting the associated audit history is permanent.</p>}
      </> : <>
        {project && <p>Existing audits keep their recorded URLs and stay with this website.</p>}
        <label>Website name<input name="name" required maxLength={80} defaultValue={project?.name} placeholder="Example Company" autoFocus /></label>
        <label>Website URL<input name="url" required maxLength={2048} defaultValue={project?.url} inputMode="url" placeholder="https://example.com" /></label>
      </>}
      {error && <p role="alert" className="error">{error}</p>}
      <div className="form-actions">
        <button type="button" className="button secondary" onClick={onClose} disabled={busy} autoFocus={action.type === 'delete'}>Cancel</button>
        <button type="submit" className={`button ${action.type === 'delete' ? 'danger' : 'primary'}`} disabled={busy}>
          {busy ? 'Working…' : action.type === 'delete' ? history === 'delete' ? 'Delete website and audits' : 'Delete website' : 'Save website'}
        </button>
      </div>
    </form>
  </dialog>;
}

export function WebsiteList({ projects, onAction }: { projects: Project[]; onAction: (action: ProjectAction) => void }) {
  const [query, setQuery] = useState('');
  const shown = projects.filter(project => `${project.name} ${project.url}`.toLowerCase().includes(query.trim().toLowerCase()));
  if (!projects.length) return <section className="panel empty-audits">
    <div className="empty-icon"><Globe2 size={23} /></div>
    <h3>No websites saved</h3><p>Add a website to create your first project.</p>
  </section>;
  return <section className="panel project-panel" aria-label="Saved websites">
    <div className="panel-heading"><div><h2>Registered websites</h2><p>{shown.length} of {projects.length} websites</p></div>
      <input type="search" aria-label="Search websites" placeholder="Search websites" value={query} onChange={event => setQuery(event.target.value)} />
    </div>
    <div className="audit-table-scroll"><table><thead><tr><th scope="col">Website</th><th scope="col">Actions</th></tr></thead>
      <tbody>{shown.map(project => <tr key={project.id}>
        <th scope="row"><div className="website-name">{project.name}</div><div className="url-cell">{project.url}</div></th>
        <td><div className="row-actions">
          <a className="button secondary small" href={`#new-audit/${project.id}`}><ScanLine size={14} /> Audit website</a>
          <a className="button icon-button secondary small" href={`#audits/${project.id}`} aria-label={`Audit history for ${project.name}`} title="Audit history"><Clock3 size={15} /></a>
          <button type="button" className="button icon-button secondary small" onClick={() => onAction({ type: 'edit', project })} aria-label={`Edit ${project.name}`} title="Edit website"><Pencil size={15} /></button>
          <button type="button" className="button icon-button secondary small" onClick={() => onAction({ type: 'delete', project })} aria-label={`Delete ${project.name}`} title="Delete website"><Trash2 size={15} /></button>
        </div></td>
      </tr>)}</tbody>
    </table>{!shown.length && <p className="finding-none">No websites match this search.</p>}</div>
  </section>;
}

export function WebsiteHistory({ id, name }: { id: string; name?: string }) {
  const [history, setHistory] = useState<AuditHistory | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    void request<AuditHistory>(`audits?projectId=${id}`).then(data => {
      if (active) setHistory(data);
    }, (failure: Error) => {
      if (active) setError(failure.message);
    });
    return () => { active = false; };
  }, [id, revision]);
  return <>
    <div className="page-heading"><div><h1>Audit history</h1><p>{name ?? 'Saved website'}</p></div>
      <a className="button secondary" href="#projects">Back to websites</a></div>
    <AuditTable data={history} error={error} projectId={id} history onDeleted={() => setRevision(value => value + 1)} />
  </>;
}
