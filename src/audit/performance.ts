import type { CDPSession } from 'playwright';

interface Entry { startTime: number; duration: number; value?: number; hadRecentInput?: boolean }
interface PerformanceSample {
  observedMs: number;
  fcp: number | null;
  lcp: Entry[] | null;
  shifts: Entry[] | null;
  tasks: Entry[] | null;
  renderBlocking?: { url: string; type: string }[];
}

// Measure the largest layout-shift session window and blocking after FCP.
// Both are bounded by the observation window, including for pages that stay open.
export function summarizePerformance(sample: PerformanceSample) {
  let maximum = 0;
  let windowScore = 0;
  let first = -Infinity;
  let previous = -Infinity;
  for (const entry of sample.shifts ?? []) {
    if (entry.hadRecentInput) continue;
    if (entry.startTime - previous >= 1000 || entry.startTime - first >= 5000) {
      windowScore = 0;
      first = entry.startTime;
    }
    windowScore += entry.value ?? 0;
    maximum = Math.max(maximum, windowScore);
    previous = entry.startTime;
  }
  const lcp = sample.lcp?.at(-1)?.startTime;
  const fcp = sample.fcp;
  const blocking = fcp === null || !sample.tasks ? null : sample.tasks.reduce((total, task) =>
    total + Math.max(0, Math.min(sample.observedMs, task.startTime + task.duration) - Math.max(fcp, task.startTime) - 50), 0);
  return {
    fcp: fcp === null ? null : Math.round(fcp),
    lcp: lcp === undefined ? null : Math.round(lcp),
    cls: sample.shifts === null ? null : maximum,
    tbt: blocking === null ? null : Math.round(blocking),
  };
}

export async function capturePerformance(session: CDPSession) {
  const { frameTree } = await session.send('Page.getFrameTree');
  const { executionContextId } = await session.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'sitescope-performance' });
  const result = await session.send('Runtime.evaluate', {
    contextId: executionContextId, awaitPromise: true, returnByValue: true,
    expression: `(async () => {
      const observedMs = performance.now();
      async function entries(type) {
        if (!PerformanceObserver.supportedEntryTypes.includes(type)) return null;
        const observer = new PerformanceObserver(() => {});
        observer.observe({ type, buffered: true });
        const items = observer.takeRecords();
        observer.disconnect();
        return items.filter(item => item.startTime <= observedMs).map(
          ({ startTime, duration, value, hadRecentInput }) => ({ startTime, duration, value, hadRecentInput }));
      }
      return {
        observedMs, fcp: performance.getEntriesByName('first-contentful-paint', 'paint')[0]?.startTime ?? null,
        lcp: await entries('largest-contentful-paint'),
        shifts: await entries('layout-shift'),
        tasks: await entries('longtask'),
        renderBlocking: performance.getEntriesByType('resource')
          .filter(entry => entry.renderBlockingStatus === 'blocking')
          .slice(0, 30)
          .flatMap(entry => {
            const url = new URL(entry.name);
            if (url.origin !== location.origin) return [];
            return [{ url: (url.origin + url.pathname).slice(0, 500), type: entry.initiatorType }];
          }),
      };
    })()`,
  });
  if (result.exceptionDetails || !result.result.value) throw new Error('Performance timeline unavailable.');
  const sample = result.result.value as PerformanceSample;
  return { observedMs: Math.round(sample.observedMs), metrics: summarizePerformance(sample), renderBlocking: sample.renderBlocking };
}
