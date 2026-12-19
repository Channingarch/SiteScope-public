import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import type { Browser, Route } from 'playwright';
import type { RenderEvidence, RenderRequest, RenderSnapshot } from '../shared/rendering.ts';
import type { PerformanceProfile } from '../shared/diagnostics.ts';
import { capturePerformance } from './performance.ts';
import { inspectHtml } from './analysis.ts';
import { AuditFailure, isRedirect, userAgent, validateDestination } from './transport.ts';
import type { ReadResource, Resource } from './transport.ts';

const maxRequests = 30;
const maxResourceBytes = 1024 * 1024;
const maxTotalBytes = 5 * 1024 * 1024;
const maxDomCharacters = 512 * 1024;
const replyHeaders = [
  'content-type', 'content-security-policy', 'content-security-policy-report-only',
  'x-content-type-options', 'cross-origin-resource-policy', 'cross-origin-embedder-policy',
  'cross-origin-opener-policy', 'x-frame-options',
];

export interface RenderInput {
  url: URL;
  resource: Resource;
  raw: RenderSnapshot;
  isAllowed: (url: string) => boolean;
  read: ReadResource;
  screenshot?: boolean;
  performanceProfile?: PerformanceProfile;
  compareRendering?: boolean;
}

export async function renderPage(input: RenderInput, executablePath?: string): Promise<RenderEvidence> {
  const mobile = input.performanceProfile === 'mobile';
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1280, height: 720 };
  const evidence: RenderEvidence = {
    outcome: 'Unavailable', raw: input.raw, consoleErrors: [], failedRequests: [], blockedRequests: [],
    successfulRequests: [], policyConsoleErrors: [], unattributedConsoleErrors: [],
    capture: { durationMs: 0, viewport: `${viewport.width} × ${viewport.height}`, wait: 'DOMContentLoaded, up to 1 s for load, then 650 ms settle',
      origin: input.url.origin, requestLimit: maxRequests, resourceLimit: maxResourceBytes, deadlineMs: 10000 },

  };
  const diagnostic = input.performanceProfile ? {
    outcome: 'Unavailable' as const, profile: input.performanceProfile, viewport: evidence.capture!.viewport,
    wait: evidence.capture!.wait,
  } : undefined;
  if (diagnostic) evidence.performance = diagnostic;
  const resources = new Map<string, { type: string; count: number; bytes: number }>();
  const counts = { successful: 0, failed: 0, blocked: 0, requestLimit: maxRequests, resourceLimit: maxResourceBytes, deadlineMs: 10000 };
  const started = performance.now();
  let browser: Browser | undefined;
  let timedOut: AbortSignal | undefined;
  const shutdown = new AbortController();

  // Chromium has no direct network route. Only Playwright's synthetic responses
  // can contain bytes fetched by the existing, DNS-pinned Node transport.
  const sink = createServer(socket => socket.destroy());
  try {
    sink.listen(0, '127.0.0.1');
    await once(sink, 'listening');
    const address = sink.address();
    if (!address || typeof address === 'string') throw new Error('Browser network boundary unavailable.');
    browser = await chromium.launch({
      executablePath, chromiumSandbox: true, timeout: 7000,
      args: [
        `--proxy-server=http://127.0.0.1:${address.port}`, '--proxy-bypass-list=<-loopback>',
        '--host-resolver-rules=MAP * ~NOTFOUND', '--disable-quic',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      ],
    });
    const context = await browser.newContext({
      offline: true, viewport, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block', acceptDownloads: false, userAgent,
    });
    const page = await context.newPage();
    let requests = 0;
    let transferred = 0;
    let initialServed = false;
    let pending: Promise<void> = Promise.resolve();
    const deadline = AbortSignal.timeout(10_000);
    timedOut = deadline;
    const signal = AbortSignal.any([deadline, shutdown.signal]);
    const closeAtDeadline = () => { void browser?.close().catch(() => {}); };
    deadline.addEventListener('abort', closeAtDeadline, { once: true });

    page.on('console', message => {
      if (message.type() === 'error') recordConsole(message.text());
    });
    page.on('pageerror', error => recordConsole(error.message));
    function recordConsole(message: string) {
      const text = message.slice(0, 500);
      if (evidence.consoleErrors.length < 25 && !evidence.consoleErrors.includes(text)) evidence.consoleErrors.push(text);
    }
    function log(list: RenderRequest[], url: string, reason: string) {
      if (list === evidence.successfulRequests) counts.successful++;
      else if (list === evidence.failedRequests) counts.failed++;
      else counts.blocked++;
      if (list.length < 30) list.push({ url: url.slice(0, 2048), reason });
    }
    function fulfill(route: Route, resource: Resource) {
      const headers: Record<string, string> = {};
      for (const name of replyHeaders) {
        const value = resource.headers[name];
        if (typeof value === 'string') headers[name] = value;
      }
      return route.fulfill({ status: resource.status, headers, body: resource.body });
    }
    await context.routeWebSocket('**/*', socket => {
      log(evidence.blockedRequests, socket.url(), 'WebSockets disabled');
      return socket.close();
    });
    await context.route('**/*', async route => {
      const request = route.request();
      const href = request.url();
      const navigation = request.isNavigationRequest();
      async function block(reason: string) {
        log(evidence.blockedRequests, href, reason);
        await route.abort('blockedbyclient').catch(() => {});
      }
      try {
        if (!initialServed && navigation && href === input.url.href && request.method() === 'GET') {
          initialServed = true;
          await fulfill(route, input.resource);
          log(evidence.successfulRequests!, href, `HTTP ${input.resource.status} · document`);
          return;
        }
        const target = new URL(href);
        if (navigation || request.method() !== 'GET' || target.origin !== input.url.origin || href.length > 2048) {
          await block('Only same-origin GET subresources are allowed');
          return;
        }
        validateDestination(target);
        if (!input.isAllowed(target.href)) {
          await block('Blocked by robots.txt');
          return;
        }
        if (requests >= maxRequests) {
          await block('Render request limit reached');
          return;
        }
        requests++;
        const turn = pending.then(async () => {
          signal.throwIfAborted();
          if (transferred >= maxTotalBytes) { await block('Render byte limit reached'); return; }
          const resource = await input.read(target, Math.min(maxResourceBytes, maxTotalBytes - transferred), signal, '*/*');
          transferred += resource.body.length;
          if (diagnostic) {
            const type = request.resourceType();
            const usage = resources.get(type) ?? { type, count: 0, bytes: 0 };
            usage.count++;
            usage.bytes += resource.body.length;
            resources.set(type, usage);
          }
          if (isRedirect(resource.status) || resource.status < 200) {
            await block('Subresource redirects and provisional responses are not followed');
            return;
          }
          if (resource.status >= 400) log(evidence.failedRequests, href, `HTTP ${resource.status}`);
          await fulfill(route, resource);
          if (resource.status >= 200 && resource.status < 300) log(evidence.successfulRequests!, href, `HTTP ${resource.status}`);
        });
        pending = turn.catch(() => {}).then(() => delay(200, undefined, { signal }).catch(() => {}));
        await turn;
      } catch (error) {
        if (signal.aborted) log(evidence.blockedRequests, href, 'Render time limit or shutdown');
        else if (error instanceof AuditFailure) log(evidence.blockedRequests, href, error.message);
        else log(evidence.failedRequests, href, 'Transfer unavailable');
        await route.abort('failed').catch(() => {});
      }
    });

    try {
      await page.goto(input.url.href, { waitUntil: 'domcontentloaded', timeout: 8000 });
      await page.waitForLoadState('load', { timeout: 1000 }).catch(() => {});
      await delay(650, undefined, { signal });
      if (diagnostic) {
        try {
          const session = await context.newCDPSession(page);
          const sample = await capturePerformance(session);
          evidence.performance = { ...diagnostic, ...sample, outcome: 'Captured' };
          await session.detach().catch(() => {});
        } catch {
          evidence.performance = { ...diagnostic, note: 'Chromium performance entries could not be collected.' };
        }
      }
      if (input.compareRendering !== false) {
        const dom = await page.evaluate(limit => {
          const source = document.documentElement?.outerHTML ?? '';
          return { html: source.slice(0, limit), truncated: source.length > limit };
        }, maxDomCharacters);
        if (!dom.html || dom.truncated) {
          evidence.note = 'Rendered DOM was empty or exceeded the snapshot size limit.';
        } else {
          const browserUrl = new URL(page.url());
          evidence.browserUrl = browserUrl.href.slice(0, 2048);
          evidence.rendered = inspectHtml(Buffer.from(dom.html), 'text/html; charset=utf-8', '', browserUrl.href).renderSnapshot();
          const incomplete = evidence.blockedRequests.length > 0 || evidence.failedRequests.length > 0;
          evidence.outcome = incomplete ? 'Limited' : 'Captured';
          if (incomplete) evidence.note = 'Some network requests were blocked by the render policy or failed.';
          if (input.screenshot) {
            try {
              const png = await page.screenshot({ type: 'png', timeout: 1200, animations: 'disabled' });
              if (png.length <= 512 * 1024) evidence.screenshot = png.toString('base64');
              else evidence.screenshotNote = 'The screenshot exceeded the 512 KiB storage limit.';
            } catch {
              evidence.screenshotNote = 'A screenshot could not be captured within the render window.';
            }
          }
        }
      }
    } finally {
      deadline.removeEventListener('abort', closeAtDeadline);
    }
  } catch {
    evidence.note = timedOut ? 'The browser could not capture a DOM within the render window.'
      : 'Sandboxed Chromium could not start. Install it with npx playwright install chromium and check local browser permissions.';
  } finally {
    shutdown.abort();
    await browser?.close().catch(() => {});
    if (sink.listening) await new Promise<void>(resolve => sink.close(() => resolve()));
    evidence.capture!.durationMs = Math.round(performance.now() - started);
  }
  if (evidence.rendered && (evidence.blockedRequests.length || evidence.failedRequests.length)) {
    evidence.outcome = 'Limited';
    evidence.note ??= 'Some requests were blocked by render policy or failed.';
  }
  if (evidence.performance) {
    const result = evidence.performance;
    result.durationMs = evidence.capture!.durationMs;
    result.resources = [...resources.values()].sort((a, b) => b.bytes - a.bytes);
    result.network = counts;
    if (result.outcome === 'Captured' && (counts.blocked || counts.failed || !result.metrics
      || Object.values(result.metrics).some(metric => metric === null))) {
      result.outcome = 'Limited';
      result.note = 'Requests were blocked or failed, or some metrics were unavailable in the capture window.';
    }
    if (result.outcome === 'Unavailable') result.note ??= evidence.note;
  }
  if (evidence.blockedRequests.length) {
    const messages = evidence.consoleErrors.splice(0);
    for (const message of messages) {
      if (/^Failed to load resource:.*ERR_BLOCKED_BY_CLIENT/i.test(message)) evidence.policyConsoleErrors!.push(message);
      else evidence.unattributedConsoleErrors!.push(message);
    }
  }
  return evidence;
}
