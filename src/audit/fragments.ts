import type { CheerioAPI } from 'cheerio';
import type { AuditResult, Finding, FragmentEvidence } from '../shared/audit.ts';

const maxTargets = 1000;
const maxLinks = 150;

export function extractFragments($: CheerioAPI, page: URL, base: URL): FragmentEvidence {
  const targets = new Set<string>();
  let targetLimitReached = false;
  $('[id],a[name]').each((_, element) => {
    const node = $(element);
    if (node.closest('template').length) return;
    for (const value of [node.attr('id'), node.is('a') ? node.attr('name') : undefined]) {
      if (!value || targets.has(value)) continue;
      if (targets.size >= maxTargets || value.length > 512) {
        targetLimitReached = true;
        continue;
      }
      targets.add(value);
    }
  });
  const links = new Map<string, { url: string; fragment: string }>();
  let linkLimitReached = false;
  $('a[href],area[href]').each((index, element) => {
    if (index >= 4000) {
      linkLimitReached = true;
      return false;
    }
    const link = $(element);
    if (link.closest('template').length) return;
    const href = link.attr('href')?.trim();
    if (!href?.includes('#') || href.length > 2048) return;
    try {
      const url = new URL(href, base);
      if (url.origin !== page.origin || url.username || url.password || !url.hash) return;
      const fragment = decodeURIComponent(url.hash.slice(1));
      // Browser top, text fragments and common client-router targets need their own checks.
      if (!fragment || /^top$/i.test(fragment) || fragment.includes(':~:') || /^[!/?]/.test(fragment) || fragment.length > 512) return;
      url.hash = '';
      const key = JSON.stringify([url.href, fragment]);
      if (links.has(key)) return;
      if (links.size >= maxLinks) {
        linkLimitReached = true;
        return;
      }
      links.set(key, { url: url.href, fragment });
    } catch { /* Invalid URL or fragment encoding. */ }
  });
  return { targets: [...targets], links: [...links.values()], targetLimitReached, linkLimitReached };
}

export function findMissingFragments(source: AuditResult, documents: Map<string, FragmentEvidence>, includeSamePage: boolean): Finding | undefined {
  const missing: string[] = [];
  for (const link of source.fragments?.links ?? []) {
    if ((link.url === source.finalUrl) !== includeSamePage) continue;
    const destination = documents.get(link.url);
    if (!destination || destination.targetLimitReached || destination.targets.includes(link.fragment)) continue;
    missing.push(`${link.url}#${encodeURIComponent(link.fragment)}`);
  }
  if (!missing.length) return;
  return {
    code: includeSamePage ? 'fragment-same-page' : 'fragment-cross-page',
    category: 'Internal links',
    title: includeSamePage ? 'Same-page fragment targets missing from raw HTML' : 'Linked fragment targets missing from raw HTML',
    severity: 'Low', kind: 'Manual review', confidence: 'Medium', url: source.finalUrl,
    explanation: 'The checked HTML contained neither a matching element ID nor a named anchor. Scripts may add targets after load.',
    evidence: `${missing.length} distinct fragment targets absent from inspected raw HTML. ${missing.slice(0, 5).join(' | ')}`,
    affectedTargets: missing,
    impact: 'Visitors may land on the page without being taken to the intended section.',
    remediation: 'Open the affected links in a browser. Correct outdated fragments or add matching IDs for intended sections.',
  };
}
