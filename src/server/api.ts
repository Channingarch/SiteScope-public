import { auditText } from '../shared/report.ts';
import { performanceProfiles } from '../shared/diagnostics.ts';
import type { AuditResult } from '../shared/audit.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { normalizeWebsiteUrl, validateName, ValidationError } from '../shared/workspace.ts';
import { runAudit } from '../audit/run.ts';
import { CrawlJob } from '../audit/crawl.ts';
import { crawlRequestLimit, validateCrawlOptions } from '../shared/crawl.ts';
import type { CrawlCheckpoint } from '../audit/checkpoint.ts';
import type { CrawlOptions, CrawlProgress } from '../shared/crawl.ts';
import type { Store } from './store.ts';

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(value));
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  if (request.headers['content-type']?.split(';')[0]?.trim() !== 'application/json') {
    throw new ValidationError('Send an application/json request.');
  }
  const buffers: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > 8192) {
      request.resume();
      throw new ValidationError('Request body exceeds 8 KB.');
    }
    buffers.push(buffer);
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(buffers).toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch {
    throw new ValidationError('Send a valid JSON object.');
  }
}

let auditInProgress = false;
let latestCrawl: { job: CrawlJob; error?: string; draining?: boolean; settled?: Promise<void> } | undefined;

export async function drainCrawl() {
  const current = latestCrawl;
  if (!current) return;
  current.draining = true;
  current.job.saveInterrupted();
  await current.settled;
}

function crawlProgress(store: Store): CrawlProgress | null {
  if (latestCrawl && auditInProgress && !latestCrawl.error) return latestCrawl.job.progress();
  const pending = store.pendingCrawl();
  if (pending) {
    const { state, processed } = pending;
    return {
      id: state.id, url: state.url, options: state.options, state: 'Interrupted',
      queued: state.queue.length, active: 0, processed, analysed: state.analysed,
      requests: state.requested.length, requestLimit: crawlRequestLimit(state.options.maxPages),
      error: latestCrawl?.error,
    };
  }
  if (!latestCrawl) return null;
  const progress = latestCrawl.job.progress();
  if (latestCrawl.error) return { ...progress, state: 'Failed', error: latestCrawl.error };
  return store.hasAudit(progress.id) ? { ...progress, reportReady: true } : null;
}

function startCrawl(
  store: Store, url: string, projectId: string | null, options: CrawlOptions,
  checkpoint?: CrawlCheckpoint, stop = false,
) {
  const job = new CrawlJob(url, projectId, options, undefined, { checkpoint, save: value => store.saveCrawl(value) });
  if (stop) job.saveInterrupted();
  const record: NonNullable<typeof latestCrawl> = { job };
  latestCrawl = record;
  auditInProgress = true;
  record.settled = job.done.then(result => {
    if (!record.draining) store.finishCrawl(result);
  }).catch(error => {
    console.error(error);
    record.error = 'The crawl could not be saved. The last completed checkpoint can be recovered.';
  }).finally(() => { auditInProgress = false; });
  return job.progress();
}

export async function handleApi(request: IncomingMessage, response: ServerResponse, store: Store) {
  try {
    const route = request.url?.split('?')[0];
    if (route === '/api/workspace' && request.method === 'GET') {
      return json(response, 200, store.read());
    }
    if (route === '/api/projects' && request.method === 'POST') {
      const { name, url } = await readBody(request);
      const project = store.addProject(validateName(name), normalizeWebsiteUrl(url));
      return project
        ? json(response, 201, project)
        : json(response, 409, { error: 'This URL is already saved in your workspace.' });
    }
    const projectRoute = /^\/api\/projects\/([0-9a-f-]{36})$/.exec(route ?? '');
    if (projectRoute && request.method === 'PUT') {
      const { name, url } = await readBody(request);
      const project = store.updateProject(projectRoute[1], validateName(name), normalizeWebsiteUrl(url));
      return project
        ? json(response, 200, project)
        : project === null
          ? json(response, 409, { error: 'This URL is already saved in your workspace.' })
          : json(response, 404, { error: 'Website not found.' });
    }
    if (projectRoute && request.method === 'DELETE') {
      const { history } = await readBody(request);
      if (history !== 'keep' && history !== 'delete') throw new ValidationError('Choose whether to keep or delete audit history.');
      if (auditInProgress || store.pendingCrawl()) return json(response, 409, { error: 'Finish or save the active or interrupted crawl before deleting a website.' });
      return store.deleteProject(projectRoute[1], history === 'delete')
        ? json(response, 200, { removed: true })
        : json(response, 404, { error: 'Website not found.' });
    }
    if (route === '/api/settings' && request.method === 'PUT') {
      const { name } = await readBody(request);
      store.renameWorkspace(validateName(name));
      return json(response, 200, store.read().settings);
    }
    if (route === '/api/audits' && request.method === 'GET') {
      const parameters = new URL(request.url!, 'http://localhost').searchParams;
      const projectId = parameters.get('projectId');
      const before = parameters.get('before');
      if (before !== null && !/^[a-f0-9-]{36}$/.test(before)) throw new ValidationError('Invalid audit history cursor.');
      if (projectId !== null && !store.hasProject(projectId)) return json(response, 404, { error: 'Website not found.' });
      const history = store.listAudits(projectId, before);
      return history ? json(response, 200, history) : json(response, 404, { error: 'That audit history position is no longer available. Reload the history.' });
    }
    if (route === '/api/crawls/current' && request.method === 'GET') {
      return json(response, 200, crawlProgress(store));
    }
    const crawlAction = /^\/api\/crawls\/([0-9a-f-]{36})\/(pause|resume|cancel)$/.exec(route ?? '');
    if (crawlAction && request.method === 'POST') {
      const action = crawlAction[2] as 'pause' | 'resume' | 'cancel';
      if (!auditInProgress) {
        const checkpoint = store.recoverCrawl();
        if (checkpoint?.id === crawlAction[1]) {
          if (action === 'pause') return json(response, 409, { error: 'This crawl is already interrupted.' });
          return json(response, 200, startCrawl(store, checkpoint.url, checkpoint.projectId,
            checkpoint.options, checkpoint, action === 'cancel'));
        }
      }
      const job = latestCrawl?.job;
      if (!job || job.id !== crawlAction[1]) return json(response, 404, { error: 'Crawl not found.' });
      if (!job.control(action)) return json(response, 409, { error: 'This crawl can no longer perform that action.' });
      return json(response, 200, crawlProgress(store));
    }
    if ((route === '/api/audits' || route === '/api/crawls') && request.method === 'POST') {
      const { url, projectId, options, render, technical, screenshot, renderUrls, performanceProfile, security } = await readBody(request);
      if (render !== undefined && typeof render !== 'boolean') throw new ValidationError('Rendering must be enabled or disabled.');
      if (screenshot !== undefined && typeof screenshot !== 'boolean') throw new ValidationError('Invalid screenshot setting.');
      if (screenshot && !render) throw new ValidationError('Enable rendering to capture a screenshot.');
      if (technical !== undefined && typeof technical !== 'boolean') throw new ValidationError('Invalid technical audit selection.');
      if (performanceProfile !== undefined && !performanceProfiles.some(profile => profile === performanceProfile)) {
        throw new ValidationError('Select a desktop or mobile performance profile.');
      }
      if (security !== undefined && typeof security !== 'boolean') throw new ValidationError('Invalid Security selection.');
      if (technical === false && !render && !performanceProfile && !security) throw new ValidationError('Select a supported audit module.');
      if (route === '/api/crawls' && (technical === false || render || performanceProfile || security)) {
        throw new ValidationError('Site crawls support Technical SEO. Run the other diagnostics on individual pages.');
      }
      if (renderUrls !== undefined && (!render || route !== '/api/audits' || !Array.isArray(renderUrls) || renderUrls.length > 4)) {
        throw new ValidationError('Rendering batches support up to four additional URLs.');
      }
      const normalized = normalizeWebsiteUrl(url);
      const targets = [...new Set([normalized, ...(Array.isArray(renderUrls) ? renderUrls.map(normalizeWebsiteUrl) : [])])];
      if (projectId != null && (typeof projectId !== 'string' || !store.hasProject(projectId))) {
        throw new ValidationError('Select a saved website project.');
      }
      if (auditInProgress) return json(response, 409, { error: 'An audit is already running. Try again shortly.' });
      if (store.pendingCrawl()) return json(response, 409, { error: 'Resume or save the interrupted crawl before starting another audit.' });
      if (route === '/api/crawls') {
        return json(response, 202, startCrawl(store, normalized, projectId ?? null, validateCrawlOptions(options)));
      }
      auditInProgress = true;
      try {
        const profile = performanceProfiles.find(candidate => candidate === performanceProfile);
        const browser = render || profile ? (await import('../audit/render.ts')).renderPage : undefined;
        let first: AuditResult | undefined;
        for (const target of targets) {
          const result = await runAudit(target, projectId ?? null, undefined, undefined,
            browser ? input => browser({ ...input, screenshot: screenshot === true }) : undefined, technical !== false,
            { performanceProfile: profile, security: security === true, compareRendering: render === true });
          store.saveAudit(result);
          first ??= result;
        }
        return json(response, 201, first);
      } finally {
        auditInProgress = false;
      }
    }
    const reportRoute = /^\/api\/audits\/([0-9a-f-]{36})\/report\.(pdf|txt)$/.exec(route ?? '');
    if (reportRoute && request.method === 'GET') {
      const audit = store.getAudit(reportRoute[1]);
      if (!audit) return json(response, 404, { error: 'Audit not found.' });
      if (reportRoute[2] === 'txt') {
        const report = auditText(audit);
        response.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': `attachment; filename="sitescope-audit-${audit.id.slice(0, 8)}.txt"`,
          'Content-Length': Buffer.byteLength(report),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        return response.end(report);
      }
      let pdf: Buffer;
      try {
        const { renderAuditPdf } = await import('../report/pdf.ts');
        pdf = await renderAuditPdf(audit);
      } catch (error) {
        console.error('PDF generation failed for saved audit', audit.id, error);
        const code = (error as NodeJS.ErrnoException | null)?.code;
        if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND') {
          return json(response, 503, { error: 'PDF dependencies are missing. Stop SiteScope, run npm ci in the SiteScope folder, then restart it.' });
        }
        return json(response, 500, { error: 'Could not generate the PDF report. Check the SiteScope terminal for details.' });
      }
      response.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="sitescope-audit-${audit.id.slice(0, 8)}.pdf"`,
        'Content-Length': pdf.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      return response.end(pdf);
    }
    const auditRoute = /^\/api\/audits\/([0-9a-f-]{36})$/.exec(route ?? '');
    if (auditRoute && request.method === 'DELETE') {
      const id = auditRoute[1];
      if (!store.deleteAudit(id)) return json(response, 404, { error: 'Audit not found.' });
      if (latestCrawl?.job.id === id) latestCrawl = undefined;
      return json(response, 200, { removed: true });
    }
    if (auditRoute && request.method === 'GET') {
      const record = store.getAudit(auditRoute[1]);
      return record ? json(response, 200, record) : json(response, 404, { error: 'Audit not found.' });
    }
    json(response, 404, { error: 'Unknown API route.' });
  } catch (error) {
    if (error instanceof ValidationError) return json(response, 400, { error: error.message });
    console.error(error);
    json(response, 500, { error: 'The local workspace could not complete this request.' });
  }
}
