import { formatMetric, performanceMetrics, performanceScope, securityScope } from '../shared/diagnostics.ts';
import type { PerformanceEvidence, SecurityEvidence } from '../shared/diagnostics.ts';

const number = new Intl.NumberFormat();
const bytes = (value: number | undefined) => value === undefined ? 'Unavailable' : `${number.format(value)} B`;

export function DiagnosticsPanel({ performance, security }: { performance?: PerformanceEvidence; security?: SecurityEvidence }) {
  return <section className="panel evidence-panel">
    <h2>Performance &amp; Security</h2>
    {performance && <section className="diagnostic-result" aria-label="Performance results">
      <h3>Performance</h3>
      <p><strong>{performance.outcome}</strong> · {performance.profile === 'mobile' ? 'Mobile viewport' : 'Desktop viewport'}</p>
      {performance.note && <p>{performance.note}</p>}
      {performance.metrics && <dl className="evidence-grid">{performanceMetrics.map(([key, label, unit]) =>
        <Metric key={key} label={label} value={formatMetric(performance.metrics?.[key], unit)} />)}</dl>}
      <p>{performanceScope}</p>
      <details>
        <summary>Capture and resource evidence</summary>
        <dl className="evidence-grid">
          <Metric label="Viewport" value={performance.viewport ?? 'Unavailable'} />
          <Metric label="Wait conditions" value={performance.wait ?? 'Unavailable'} />
          <Metric label="Total browser capture" value={formatMetric(performance.durationMs, 'ms')} />
          <Metric label="Observed page window" value={formatMetric(performance.observedMs, 'ms')} />
          <Metric label="Checked document request" value={formatMetric(performance.documentRequestMs, 'ms')} />
          <Metric label="HTML body bytes" value={bytes(performance.documentBytes)} />
          <Metric label="Cache-Control" value={performance.cacheControl ?? 'Absent or unavailable'} />
          <Metric label="Content-Encoding" value={performance.contentEncoding ?? 'Absent or unavailable'} />
          {performance.network && <>
            <Metric label="Browser requests" value={`${performance.network.successful} fulfilled · ${performance.network.failed} failed · ${performance.network.blocked} blocked`} />
            <Metric label="Subresource limits" value={`${performance.network.requestLimit} requests · ${bytes(performance.network.resourceLimit)} per response · ${performance.network.deadlineMs} ms`} />
          </>}
          {performance.resources?.map(resource => <Metric key={resource.type} label={resource.type} value={`${resource.count} responses · ${bytes(resource.bytes)}`} />)}
        </dl>
        {!!performance.renderBlocking?.length && <>
          <h4>Resources Chromium marked as render-blocking</h4>
          <ul className="values">{performance.renderBlocking.map((entry, index) =>
            <li key={index}>{entry.type} · {entry.url}</li>)}</ul>
        </>}
      </details>
    </section>}
    {security && <section className="diagnostic-result" aria-label="Security results">
      <h3>Security</h3>
      <p><strong>{security.outcome}</strong>{security.protocol && ` · ${security.protocol}`}{security.tls && ` · ${security.tls.protocol}`}</p>
      {security.note && <p>{security.note}</p>}
      <p>{securityScope}</p>
      <dl className="evidence-grid">
        {security.tls?.validTo && <Metric label="Certificate valid until" value={security.tls.validTo} />}
        <Metric label="HTTP subresource declarations" value={security.mixedContent === undefined ? 'Not checked' : security.mixedContent.length === 50 ? 'At least 50' : security.mixedContent.length} />
      </dl>
      {!!security.mixedContent?.length && <details><summary>HTTP subresources</summary><ul className="values">
        {security.mixedContent.map(url => <li key={url}>{url}</li>)}
      </ul></details>}
      {security.headers.length > 0 && <details><summary>Response headers</summary><dl className="evidence-grid">
        {security.headers.map(header => <Metric key={header.name} label={header.name} value={header.value || 'Absent'} />)}
      </dl></details>}
      {security.headers.length > 0 && <details><summary>Cookie flags · {security.cookies.length}{security.cookiesTruncated && '+'} captured</summary>
        <p>Cookie names and values are omitted.</p>
        {security.cookies.length ? <ul className="values">{security.cookies.map((cookie, index) => <li key={index}>
          Cookie {index + 1} · Secure {cookie.secure ? 'yes' : 'no'} · HttpOnly {cookie.httpOnly ? 'yes' : 'no'} · SameSite {cookie.sameSite}
        </li>)}</ul> : <p>No Set-Cookie headers observed.</p>}
      </details>}
    </section>}
  </section>;
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return <><dt>{label}</dt><dd>{value}</dd></>;
}
