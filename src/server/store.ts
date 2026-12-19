import type { CrawlCheckpoint } from '../audit/checkpoint.ts';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { AuditHistory, AuditResult, AuditSummary } from '../shared/audit.ts';
import type { Project, Workspace } from '../shared/workspace.ts';

export function openStore(filename: string) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    const version = db.prepare('PRAGMA user_version').get()?.user_version;
    if (version === 0) {
      db.exec(`
        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          url TEXT NOT NULL UNIQUE,
          createdAt TEXT NOT NULL
        ) STRICT;
        CREATE TABLE settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        ) STRICT;
      `);
    }
    if (version === 0 || version === 1) {
      db.exec(`
        CREATE TABLE audits (
          id TEXT PRIMARY KEY,
          createdAt TEXT NOT NULL,
          summary TEXT NOT NULL,
          result TEXT NOT NULL
        ) STRICT;
        CREATE INDEX audits_created_at ON audits(createdAt DESC, id);
        PRAGMA user_version = 2;
      `);
    }
    if (version === 0 || version === 1 || version === 2) {
      db.exec(`
        CREATE TABLE crawl_checkpoint (
          slot INTEGER PRIMARY KEY CHECK (slot = 1),
          id TEXT UNIQUE NOT NULL,
          state TEXT NOT NULL,
          pageCount INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE crawl_checkpoint_pages (
          crawlId TEXT NOT NULL, position INTEGER NOT NULL, result TEXT NOT NULL,
          PRIMARY KEY (crawlId, position)
        ) STRICT;
        PRAGMA user_version = 3;
      `);
    } else if (version !== 3) {
      throw new Error('This workspace requires a newer version of SiteScope.');
    }
    db.exec('COMMIT');
  } catch (error) {
    db.close();
    throw error;
  }

  function writeAudit(result: AuditResult) {
    const { durationMs, page, findings, redirects, contentType, links, fragments, crawl, indexability, rendering, structured, performance, security, ...summary } = result;
    db.prepare('INSERT INTO audits VALUES (?, ?, ?, ?)')
      .run(result.id, result.createdAt, JSON.stringify(summary), JSON.stringify(result));
  }

  function transaction<T>(run: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = run();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function listAudits(projectId?: string | null): AuditHistory;
  function listAudits(projectId: string | null, before: string | null): AuditHistory | null;
  function listAudits(projectId: string | null = null, before: string | null = null): AuditHistory | null {
    const cursor = before && db.prepare(`
      SELECT createdAt, id FROM audits WHERE id = ?1 AND (?2 IS NULL OR json_extract(summary, '$.projectId') = ?2)
    `).get({ 1: before, 2: projectId });
    if (before && !cursor) return null;
    const rows = db.prepare(`
      SELECT summary FROM audits
      WHERE (?1 IS NULL OR json_extract(summary, '$.projectId') = ?1)
        AND (?2 IS NULL OR createdAt < ?2 OR (createdAt = ?2 AND id > ?3))
      ORDER BY createdAt DESC, id LIMIT 101
    `).all({ 1: projectId, 2: cursor ? cursor.createdAt : null, 3: cursor ? cursor.id : null });
    const recent = rows.slice(0, 100).map(row => JSON.parse(String(row.summary)) as AuditSummary);
    const totals = db.prepare(`
      SELECT COUNT(*) AS total,
        SUM(json_extract(summary, '$.outcome') = 'Complete') AS complete,
        SUM(json_extract(summary, '$.pagesAnalysed')) AS pages,
        SUM(json_extract(summary, '$.issueCount')) AS issues
      FROM audits
      WHERE ?1 IS NULL OR json_extract(summary, '$.projectId') = ?1
    `).get({ 1: projectId });
    return {
      recent,
      ...(rows.length > recent.length ? { nextCursor: recent.at(-1)!.id } : {}),
      total: Number(totals?.total ?? 0),
      complete: Number(totals?.complete ?? 0),
      pages: Number(totals?.pages ?? 0),
      issues: Number(totals?.issues ?? 0),
    };
  }


  return {
    read(): Workspace {
      const rows = db.prepare('SELECT id, name, url, createdAt FROM projects ORDER BY createdAt DESC, id').all();
      const projects = rows.map(row => ({
        id: String(row.id),
        name: String(row.name),
        url: String(row.url),
        createdAt: String(row.createdAt),
      }));
      const name = db.prepare("SELECT value FROM settings WHERE key = 'workspaceName'").get()?.value;
      return { projects, settings: { name: typeof name === 'string' ? name : 'Local workspace' } };
    },
    addProject(name: string, url: string): Project | null {
      const project = { id: randomUUID(), name, url, createdAt: new Date().toISOString() };
      const result = db.prepare('INSERT INTO projects VALUES (?, ?, ?, ?) ON CONFLICT(url) DO NOTHING')
        .run(project.id, project.name, project.url, project.createdAt);
      return result.changes ? project : null;
    },
    updateProject(id: string, name: string, url: string): Project | null | undefined {
      const row = db.prepare(`
        UPDATE projects SET name = ?1, url = ?2 WHERE id = ?3
        AND NOT EXISTS (SELECT 1 FROM projects WHERE url = ?2 AND id != ?3)
        RETURNING createdAt
      `).get({ 1: name, 2: url, 3: id });
      if (row) return { id, name, url, createdAt: String(row.createdAt) };
      return db.prepare('SELECT 1 FROM projects WHERE id = ?').get(id) ? null : undefined;
    },
    deleteProject(id: string, deleteHistory: boolean): boolean {
      db.exec('BEGIN IMMEDIATE');
      try {
        const deleted = db.prepare('DELETE FROM projects WHERE id = ?').run(id);
        if (deleted.changes && deleteHistory) {
          db.prepare("DELETE FROM audits WHERE json_extract(summary, '$.projectId') = ?").run(id);
        } else if (deleted.changes) {
          const rows = db.prepare("SELECT id FROM audits WHERE json_extract(summary, '$.projectId') = ?").all(id);
          const read = db.prepare('SELECT result FROM audits WHERE id = ?');
          const update = db.prepare("UPDATE audits SET summary = json_set(summary, '$.projectId', NULL), result = ? WHERE id = ?");
          for (const { id: auditId } of rows) {
            const row = read.get(auditId);
            const audit = JSON.parse(String(row?.result)) as AuditResult;
            audit.projectId = null;
            for (const page of audit.crawl?.pages ?? []) page.audit.projectId = null;
            update.run(JSON.stringify(audit), auditId);
          }
        }
        db.exec('COMMIT');
        return Boolean(deleted.changes);
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    renameWorkspace(name: string): void {
      db.prepare("INSERT INTO settings VALUES ('workspaceName', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(name);
    },
    hasProject(id: string): boolean {
      return !!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(id);
    },
    saveAudit: writeAudit,
    saveCrawl(checkpoint: CrawlCheckpoint): void {
      transaction(() => {
        const { pages, ...state } = checkpoint;
        const existing = db.prepare('SELECT id, pageCount FROM crawl_checkpoint WHERE slot = 1').get();
        if (existing && existing.id !== state.id) throw new Error('A crawl checkpoint already exists.');
        const offset = Number(existing?.pageCount ?? 0);
        if (pages.length < offset) throw new Error('The crawl checkpoint is out of date.');
        const append = db.prepare('INSERT INTO crawl_checkpoint_pages VALUES (?, ?, ?)');
        for (let index = offset; index < pages.length; index++) {
          append.run(state.id, index, JSON.stringify(pages[index]));
        }
        db.prepare(`
          INSERT INTO crawl_checkpoint VALUES (1, ?, ?, ?)
          ON CONFLICT(slot) DO UPDATE SET state = excluded.state, pageCount = excluded.pageCount
        `).run(state.id, JSON.stringify(state), pages.length);
      });
    },
    pendingCrawl(): { state: Omit<CrawlCheckpoint, 'pages'>; processed: number } | null {
      const row = db.prepare('SELECT state, pageCount FROM crawl_checkpoint WHERE slot = 1').get();
      return row ? { state: JSON.parse(String(row.state)), processed: Number(row.pageCount) } : null;
    },
    recoverCrawl(): CrawlCheckpoint | null {
      const row = db.prepare('SELECT id, state, pageCount FROM crawl_checkpoint WHERE slot = 1').get();
      if (!row) return null;
      const pages = db.prepare('SELECT result FROM crawl_checkpoint_pages WHERE crawlId = ? ORDER BY position').all(row.id)
        .map(entry => JSON.parse(String(entry.result)));
      if (pages.length !== row.pageCount) throw new Error('Crawl checkpoint pages are incomplete.');
      return { ...JSON.parse(String(row.state)), pages };
    },
    finishCrawl(result: AuditResult): void {
      transaction(() => {
        const removed = db.prepare('DELETE FROM crawl_checkpoint WHERE slot = 1 AND id = ?').run(result.id);
        if (!removed.changes) throw new Error('Crawl checkpoint no longer exists.');
        db.prepare('DELETE FROM crawl_checkpoint_pages WHERE crawlId = ?').run(result.id);
        writeAudit(result);
      });
    },
    listAudits,
    hasAudit(id: string): boolean {
      return Boolean(db.prepare('SELECT 1 FROM audits WHERE id = ?').get(id));
    },
    deleteAudit(id: string): boolean {
      return Boolean(db.prepare('DELETE FROM audits WHERE id = ?').run(id).changes);
    },
    getAudit(id: string): AuditResult | null {
      const row = db.prepare('SELECT result FROM audits WHERE id = ?').get(id);
      return row ? JSON.parse(String(row.result)) as AuditResult : null;
    },
    close: () => db.close(),
  };
}

export type Store = ReturnType<typeof openStore>;
