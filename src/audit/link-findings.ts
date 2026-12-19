import type { CrawledPage } from '../shared/crawl.ts';
import { isEmailProtectionUrl } from '../shared/crawl.ts';
import type { FragmentEvidence } from '../shared/audit.ts';
import { findMissingFragments } from './fragments.ts';
import { buildLinkGraph } from '../shared/links.ts';

export function inspectCrawlLinks(pages: CrawledPage[]) {
  const { incoming, outgoing, observed } = buildLinkGraph(pages);
  const documents = new Map<string, FragmentEvidence>();
  for (const { audit } of pages) {
    if (audit.fragments) documents.set(audit.finalUrl, audit.fragments);
  }
  const broken = new Map<string, number>();
  for (const { audit } of pages) {
    if (audit.status !== 404 && audit.status !== 410) continue;
    broken.set(audit.url, audit.status);
    broken.set(audit.finalUrl, audit.status);
    for (const redirect of audit.redirects) broken.set(redirect.url, audit.status);
  }
  for (const { audit, source } of pages) {
    if (!audit.page) continue;
    const fragmentFinding = findMissingFragments(audit, documents, false);
    if (fragmentFinding) audit.findings.push(fragmentFinding);
    const targets = (outgoing.get(audit.finalUrl) ?? [])
      .filter(edge => edge.scope === 'internal' && !isEmailProtectionUrl(new URL(edge.to))).map(edge => edge.to);
    const missing = targets.filter(url => broken.has(url));
    if (missing.length) audit.findings.push({
      code: 'broken-internal-links', category: 'Internal links', title: 'Broken internal links', severity: 'High',
      kind: 'Confirmed error', confidence: 'High', url: audit.finalUrl, affectedTargets: missing,
      explanation: 'Internal links from this page target URLs that returned 404 or 410 during this crawl.',
      evidence: `${missing.length} observed. ${missing.slice(0, 20).map(url => `HTTP ${broken.get(url)} · ${url}`).join(' | ')}`,
      impact: 'Visitors and crawlers following these links may reach missing pages.',
      remediation: 'Update the links to working destinations or restore the intended pages.',
    });
    const redirects = targets.filter(url => observed.get(url)?.redirectTo && !broken.has(url));
    if (redirects.length) audit.findings.push({
      code: 'internal-links-to-redirects', category: 'Internal links', title: 'Internal links point to redirects', severity: 'Low',
      kind: 'Recommendation', confidence: 'High', url: audit.finalUrl, affectedTargets: redirects,
      explanation: 'These destinations returned a redirect during the crawl.',
      evidence: `${redirects.length} redirecting destinations. ${redirects.slice(0, 20).map(url => {
        const hop = observed.get(url)!;
        return `HTTP ${hop.status} · ${url} → ${hop.redirectTo}`;
      }).join(' | ')}`,
      impact: 'Linking to an intermediate URL adds a request and may obscure the intended destination.',
      remediation: 'Where appropriate, link to the verified final destination directly.',
    });
    if (source === 'Sitemap only' && !incoming.has(audit.url) && !incoming.has(audit.finalUrl)) audit.findings.push({
      code: 'sitemap-no-observed-inlinks', category: 'Internal links', title: 'No incoming links observed for sitemap URL', severity: 'Low',
      kind: 'Manual review', confidence: 'Medium', url: audit.finalUrl,
      explanation: 'The sitemap supplied this URL, and no other inspected HTML page linked to the requested or final URL.',
      evidence: `Sitemap-only discovery · ${audit.url}`,
      impact: 'The page may be difficult to find through site navigation.',
      remediation: 'Review navigation and relevant contextual links. Check other discovery sources before treating the URL as orphaned.',
    });
  }
}
