import type { PerformanceEvidence, SecurityEvidence } from './diagnostics.ts';
import type { StructuredEvidence } from './structured.ts';
import type { RenderEvidence } from './rendering.ts';
import type { TechnicalIndexability } from './indexability.ts';
import type { CrawlEvidence, DiscoveredLinks } from './crawl.ts';

export const severities = ['Critical', 'High', 'Medium', 'Low', 'Informational', 'Passed', 'Not tested', 'Not applicable'] as const;
export type Severity = typeof severities[number];

export interface Finding {
  code: string;
  category?: string;
  title: string;
  explanation: string;
  severity: Severity;
  kind: 'Observation' | 'Confirmed error' | 'Recommendation' | 'Manual review' | 'Check';
  confidence: 'High' | 'Medium';
  evidence: string;
  impact: string;
  remediation: string;
  url: string;
  reference?: string;
  affectedTargets?: string[];
  affectedPages?: string[];
}

export interface RuleEvaluation {
  code: string;
  state: 'Evaluated' | 'Partial' | 'Not applicable';
  passed?: true;
}

export interface PageEvidence {
  title: string[];
  descriptions: string[];
  headings: { level: number; text: string }[];
  canonicals: string[];
  canonicalTargets?: string[];
  googlebotMeta?: string[];
  contentFingerprint?: string;
  contentSketch?: number[];
  ruleEvaluations?: RuleEvaluation[];
  openGraph?: string[];
  twitterCards?: string[];
  robotsMeta: string[];
  xRobotsTag: string;
  language: string;
  viewport: string;
  images: number;
  imagesWithoutAlt: number;
}

export interface Redirect {
  url: string;
  status: number;
  to: string;
}

export const technicalRuleset = 2;

export const moduleLabels = {
  technical: 'Technical SEO', rendering: 'Rendering Analysis', performance: 'Performance', security: 'Security',
} as const;

export interface AuditSummary {
  id: string;
  projectId: string | null;
  kind?: 'crawl';
  technicalRuleset?: number;
  resourceKind?: 'Asset';
  modules?: (keyof typeof moduleLabels)[];
  url: string;
  finalUrl: string;
  createdAt: string;
  outcome: 'Complete' | 'Limited';
  status: number | null;
  pagesAnalysed: number;
  issueCount: number;
}

export interface FragmentEvidence {
  targets: string[];
  links: { url: string; fragment: string }[];
  targetLimitReached: boolean;
  linkLimitReached: boolean;
}

export interface AuditResult extends AuditSummary {
  contentType: string;
  durationMs?: number;
  redirects: Redirect[];
  page: PageEvidence | null;
  findings: Finding[];
  links?: DiscoveredLinks;
  fragments?: FragmentEvidence;
  crawl?: CrawlEvidence;
  indexability?: TechnicalIndexability;
  rendering?: RenderEvidence;
  structured?: StructuredEvidence;
  performance?: PerformanceEvidence;
  security?: SecurityEvidence;
}

export function isIssue(finding: Finding) {
  return ['Critical', 'High', 'Medium', 'Low'].includes(finding.severity)
    && ['Confirmed error', 'Recommendation', 'Manual review'].includes(finding.kind);
}

export interface AuditHistory {
  nextCursor?: string;
  recent: AuditSummary[];
  total: number;
  complete: number;
  pages: number;
  issues: number;
}
