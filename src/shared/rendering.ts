import type { PerformanceEvidence } from './diagnostics.ts';

export interface RenderSnapshot {
  titles: string[];
  descriptions: string[];
  canonicals: string[];
  resolvedCanonicals: string[];
  robots: string[];
  googlebot: string[];
  headings: string[];
  bodyCharacters: number;
  links: string[];
  jsonLdBlocks: number;
  repeatedJsonLdBlocks: number;
  mainContent?: string[];
  structuredEntities?: string[];
}

export interface RenderRequest {
  url: string;
  reason: string;
}

export interface RenderEvidence {
  outcome: 'Captured' | 'Limited' | 'Unavailable';
  raw: RenderSnapshot;
  rendered?: RenderSnapshot;
  browserUrl?: string;
  note?: string;
  consoleErrors: string[];
  failedRequests: RenderRequest[];
  blockedRequests: RenderRequest[];
  successfulRequests?: RenderRequest[];
  policyConsoleErrors?: string[];
  unattributedConsoleErrors?: string[];
  capture?: { durationMs: number; viewport: string; wait: string; origin: string; requestLimit: number; resourceLimit: number; deadlineMs: number };
  performance?: PerformanceEvidence;
  screenshot?: string;
  screenshotNote?: string;
}

export const renderFields = [
  ['titles', 'Titles'], ['descriptions', 'Meta descriptions'], ['canonicals', 'Canonicals'],
  ['resolvedCanonicals', 'Resolved canonicals'], ['robots', 'Robots meta'], ['googlebot', 'Googlebot meta'],
  ['headings', 'Headings'], ['mainContent', 'Main content'], ['links', 'Links'], ['structuredEntities', 'Structured entities'],
] as const;

export function renderDifferences(raw: RenderSnapshot, rendered: RenderSnapshot) {
  return renderFields.flatMap<{ label: string; added: string[]; removed: string[]; changed: { before: string; after: string }[] }>(([key, label]) => {
    const before = raw[key];
    const after = rendered[key];
    if (!before || !after) return [];
    const added = [...after];
    const removed = before.filter(value => {
      const index = added.indexOf(value);
      if (index === -1) return true;
      added.splice(index, 1);
      return false;
    });
    if (!added.length && !removed.length) return [];
    // These declarations commonly have a single intended value per page.
    if (!['links', 'mainContent', 'headings', 'structuredEntities'].includes(key)
      && before.length === 1 && after.length === 1 && removed.length && added.length) {
      return [{ label, added: [], removed: [], changed: [{ before: removed[0], after: added[0] }] }];
    }
    return [{ label, added, removed, changed: [] }];
  });
}
