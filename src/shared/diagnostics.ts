export const performanceProfiles = ['desktop', 'mobile'] as const;
export type PerformanceProfile = typeof performanceProfiles[number];

export interface PerformanceEvidence {
  outcome: 'Captured' | 'Limited' | 'Unavailable' | 'Not applicable';
  profile: PerformanceProfile;
  note?: string;
  viewport?: string;
  wait?: string;
  durationMs?: number;
  observedMs?: number;
  metrics?: { fcp: number | null; lcp: number | null; cls: number | null; tbt: number | null };
  documentBytes?: number;
  documentRequestMs?: number;
  cacheControl?: string;
  contentEncoding?: string;
  renderBlocking?: { url: string; type: string }[];
  resources?: { type: string; count: number; bytes: number }[];
  network?: { successful: number; failed: number; blocked: number; requestLimit: number; resourceLimit: number; deadlineMs: number };
}

export interface SecurityEvidence {
  outcome: 'Captured' | 'Limited' | 'Unavailable';
  note?: string;
  protocol?: string;
  tls?: { protocol: string; validTo?: string };
  headers: { name: string; value: string }[];
  cookies: { secure: boolean; httpOnly: boolean; sameSite: string }[];
  cookiesTruncated?: boolean;
  mixedContent?: string[];
}

export const performanceMetrics = [
  ['lcp', 'Largest Contentful Paint', 'ms'],
  ['cls', 'Cumulative Layout Shift', ''],
  ['tbt', 'Total Blocking Time in capture window', 'ms'],
  ['fcp', 'First Contentful Paint', 'ms'],
] as const;

export function formatMetric(value: number | null | undefined, unit: string) {
  return value == null ? 'Unavailable' : unit ? `${value} ${unit}` : value.toFixed(3);
}

export const performanceScope = 'Chromium lab snapshot · Same-origin GET only · No CPU or network throttling · No real-user field data. Request bytes are response body bytes, excluding HTTP overhead. The checked transport requests identity encoding.';
export const securityScope = 'Passive checks of the received response and static HTML. TLS evidence comes from the verified connection. Mixed-content declarations are observed without fetching their targets.';
