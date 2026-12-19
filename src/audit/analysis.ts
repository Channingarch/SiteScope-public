import { extractFragments } from './fragments.ts';
import type { LinkDetail, LinkPlacement } from '../shared/links.ts';
import { createHash } from 'node:crypto';
import { inspectStructuredData } from './structured.ts';
import { loadBuffer } from 'cheerio';
import type { RenderSnapshot } from '../shared/rendering.ts';
import type { Finding, PageEvidence, RuleEvaluation } from '../shared/audit.ts';

import { isEmailProtectionUrl } from '../shared/crawl.ts';
import type { DiscoveredLinks } from '../shared/crawl.ts';

const tidy = (value: string) => value.trim().replace(/\s+/g, ' ').slice(0, 1000);
const searchDocs = 'https://developers.google.com/search/docs/crawling-indexing/';

export function inspectHtml(body: Buffer, contentType: string, xRobotsTag: string, url: string) {
  const charset = /charset\s*=\s*"?([^;"\s]+)/i.exec(contentType)?.[1];
  const $ = loadBuffer(body, {
    ...(charset ? { encoding: { transportLayerEncodingLabel: charset } } : {}),
    ...(contentType.toLowerCase().startsWith('application/xhtml+xml') ? { xml: true } : {}),
  });
  const metaElements = (name: string) => $('meta[name]').filter((_, element) =>
    $(element).attr('name')?.trim().toLowerCase() === name);
  const meta = (name: string) => metaElements(name).map((_, element) =>
    tidy($(element).attr('content') ?? '')).get().slice(0, 30);
  const descriptionCount = metaElements('description').length;
  const titles = $('head title');
  const canonicalElements = $('head link[rel]').filter((_, element) =>
    $(element).attr('rel')?.toLowerCase().split(/\s+/).includes('canonical') ?? false);
  function readableText(node: ReturnType<typeof $>, limit = 1000) {
    const copy = node.clone();
    copy.find('br').replaceWith(' ');
    copy.find('wbr').remove();
    const blockTags = 'address,article,aside,blockquote,dd,div,dl,dt,figcaption,figure,footer,header,li,main,nav,ol,p,pre,section,table,td,th,tr,ul';
    const heading = copy.is('h1,h2,h3,h4,h5,h6');
    copy.find(blockTags + ',[style]' + (heading ? ',[class]' : '')).each((_, element) => {
      const part = $(element);
      const style = part.attr('style') ?? '';
      const display = [...style.matchAll(/(?:^|;)\s*display\s*:\s*([a-z-]+)/gi)].at(-1)?.[1].toLowerCase();
      // Some heading lines use adjacent spans separated by a display utility in the source.
      if (display ? /^(?:block|flex|grid|list-item|inline-block|inline-flex|inline-grid)$/.test(display)
        : part.is(blockTags) || (heading && part.hasClass('block'))) {
        part.before(' ').after(' ');
      }
    });
    copy.find('script,style,template').remove();
    return copy.text().trim().replace(/\s+/g, ' ').slice(0, limit);
  }
  const headingElements = $('h1,h2,h3,h4,h5,h6');
  const headings = headingElements.slice(0, 100).map((_, element) => ({
    level: Number(element.tagName.slice(1)), text: readableText($(element)),
  })).get();
  let documentBase = new URL(url);
  try { documentBase = new URL($('head base[href]').first().attr('href') ?? '', documentBase); }
  catch { /* Keep the response URL when the base declaration is invalid. */ }
  const canonicalTargets = canonicalElements.slice(0, 30).map((_, element) => {
    const href = $(element).attr('href')?.trim();
    if (!href || href.length > 2048) return '';
    try {
      const target = new URL(href, documentBase);
      if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.hash) return '';
      return target.href.length <= 2048 ? target.href : '';
    } catch { return ''; }
  }).get().filter(Boolean);
  const social = (prefix: string) => $('head meta').filter((_, element) =>
    ($(element).attr('property') ?? $(element).attr('name') ?? '').trim().toLowerCase().startsWith(prefix))
    .slice(0, 30).map((_, element) =>
      `${tidy($(element).attr('property') ?? $(element).attr('name') ?? '')} = ${tidy($(element).attr('content') ?? '')}`).get();
  const page: PageEvidence = {
    title: titles.slice(0, 30).map((_, element) => tidy($(element).text())).get(),
    descriptions: meta('description'),
    headings,
    canonicals: canonicalElements.slice(0, 30).map((_, element) => tidy($(element).attr('href') ?? '')).get(),
    canonicalTargets,
    openGraph: social('og:'),
    twitterCards: social('twitter:'),
    googlebotMeta: meta('googlebot'),
    robotsMeta: meta('robots'),
    xRobotsTag,
    language: tidy($('html').attr('lang') ?? $('html').attr('xml:lang') ?? ''),
    viewport: meta('viewport')[0] ?? '',
    images: $('img').length,
    imagesWithoutAlt: $('img:not([alt])').length,
  };
  const findings: Finding[] = [];
  const add = (finding: Omit<Finding, 'url'>) => findings.push({ ...finding, url });
  const recommendation = (code: string, title: string, evidence: string, impact: string, remediation: string, severity: 'Low' | 'Medium' = 'Low') =>
    add({ code, title, explanation: 'This check used the HTML returned by the server.', kind: 'Recommendation', severity, evidence, impact, remediation, confidence: 'High' });

  const ruleEvaluations: RuleEvaluation[] = [];
  function evaluated(code: string, matched: boolean, state: RuleEvaluation['state'] = 'Evaluated') {
    ruleEvaluations.push({ code, state, ...(!matched && state === 'Evaluated' ? { passed: true } : {}) });
    return matched;
  }

  if (evaluated('title-missing', titles.length <= 30 && !page.title.some(Boolean), titles.length > 30 ? 'Partial' : 'Evaluated')) recommendation('title-missing', 'Page title missing', 'No non-empty title element in the HTML head.', 'Search engines have less information for generating a title link.', 'Add a concise, descriptive title element to the document head.', 'Medium');
  if (evaluated('title-multiple', titles.length > 1)) recommendation('title-multiple', 'Multiple title elements', `${titles.length} title elements in the document head.`, 'Multiple values make the intended title ambiguous.', 'Keep one descriptive title element.');
  if (evaluated('description-missing', descriptionCount <= 30 && !page.descriptions.some(Boolean), descriptionCount > 30 ? 'Partial' : 'Evaluated')) recommendation('description-missing', 'Meta description missing', 'No non-empty meta description in the HTML.', 'Search engines may generate a snippet from other page content.', 'Add a descriptive summary where it is useful.');
  if (evaluated('description-multiple', page.descriptions.length > 1)) recommendation('description-multiple', 'Multiple meta descriptions', `${page.descriptions.length} description values found.`, 'Multiple values make the intended summary ambiguous.', 'Keep one meta description.');
  if (evaluated('h1-multiple', $('h1').length > 1)) recommendation('h1-multiple', 'Multiple H1 elements', `${$('h1').length} H1 elements in the raw HTML.`, 'Several primary headings may make the page outline harder to interpret.', 'Review whether the page has a clear primary heading.');
  if (evaluated('h1-missing', !$('h1').length)) recommendation('h1-missing', 'No H1 found', 'No H1 element in the returned HTML.', 'The main heading may be harder to identify.', 'Use a descriptive H1 when it fits the document structure.');
  const jump = headings.find((heading, index) => index > 0 && heading.level > headings[index - 1].level + 1);
  if (evaluated('heading-skip', Boolean(jump), headingElements.length > 100 ? 'Partial' : 'Evaluated') && jump) recommendation('heading-skip', 'Heading level skipped', `Heading hierarchy jumps to H${jump.level}: ${jump.text}`, 'Skipped heading levels can obscure document structure.', 'Check heading levels against the document outline.');
  if (evaluated('language-missing', !page.language)) recommendation('language-missing', 'Document language missing', 'The HTML element has no language value.', 'Assistive technology may select the wrong pronunciation.', 'Set the document language on the HTML element.');
  if (evaluated('viewport-missing', !page.viewport)) recommendation('viewport-missing', 'Viewport metadata missing', 'No viewport value in the HTML.', 'Mobile browsers may use a wider layout viewport.', 'Set a viewport appropriate for the responsive layout.');
  if (evaluated('image-alt', page.imagesWithoutAlt > 0, page.images ? 'Evaluated' : 'Not applicable')) recommendation('image-alt', 'Images without an alt attribute', `${page.imagesWithoutAlt} of ${page.images} images have no alt attribute.`, 'Image purpose can be unavailable to assistive technology.', 'Provide descriptive alt text for meaningful images and empty alt text for decorative images.');
  if (evaluated('canonical-multiple', canonicalElements.length > 1)) recommendation('canonical-multiple', 'Multiple canonical elements', `${canonicalElements.length} canonical elements in the document head.`, 'Multiple canonicals can send inconsistent consolidation signals.', 'Use one canonical declaration when specifying a preferred URL.', 'Medium');
  if (evaluated('canonical-invalid', canonicalTargets.length < Math.min(canonicalElements.length, 30), !canonicalElements.length ? 'Not applicable' : canonicalElements.length > 30 ? 'Partial' : 'Evaluated')) {
    recommendation('canonical-invalid', 'Canonical URL requires review', 'At least one inspected canonical was empty, malformed, oversized, or used credentials or a fragment.',
      'A crawler may be unable to use the intended preferred URL.', 'Use an HTTP or HTTPS canonical without credentials or fragments.');
  }

  const alternateLinks = $('head link[hreflang]').filter((_, element) =>
    $(element).attr('rel')?.toLowerCase().split(/\s+/).includes('alternate') ?? false);
  const badAlternates: string[] = [];
  const alternatesByLocale = new Map<string, Set<string>>();
  alternateLinks.slice(0, 50).each((_, element) => {
    const tag = $(element).attr('hreflang')?.trim() ?? '';
    const href = $(element).attr('href')?.trim() ?? '';
    try {
      if (!tag || href.length > 2048 || !/^https?:\/\//i.test(href)) throw new Error();
      const target = new URL(href);
      if (target.username || target.password || target.hash) throw new Error();
      const locale = tag.toLowerCase() === 'x-default' ? 'x-default' : Intl.getCanonicalLocales(tag)[0];
      if (!locale) throw new Error();
      const targets = alternatesByLocale.get(locale) ?? new Set<string>();
      targets.add(target.href);
      alternatesByLocale.set(locale, targets);
    } catch {
      badAlternates.push(`${tidy(tag) || '(empty)'} → ${tidy(href) || '(empty)'}`);
    }
  });
  const alternateState = !alternateLinks.length ? 'Not applicable' : alternateLinks.length > 50 ? 'Partial' : 'Evaluated';
  if (evaluated('hreflang-invalid', badAlternates.length > 0, alternateState)) recommendation('hreflang-invalid', 'Invalid hreflang declaration', badAlternates.slice(0, 8).join(' | '),
    'Invalid language tags or targets may be ignored.', 'Use valid locale codes or x-default and absolute HTTP or HTTPS URLs.');
  const conflicts = [...alternatesByLocale.entries()].filter(([, targets]) => targets.size > 1);
  if (evaluated('hreflang-conflict', conflicts.length > 0, alternateState)) recommendation('hreflang-conflict', 'Multiple destinations for a hreflang locale',
    conflicts.slice(0, 8).map(([locale]) => locale).join(' | '),
    'Several destinations give conflicting locale signals.', 'Choose one intended destination for each locale.');

  // Scoped headers are displayed as evidence without interpreting their crawler targeting.
  const noindex = (value: string) => value.split(/[\s,]+/).some(token => /^(noindex|none)$/i.test(token));
  if (evaluated('noindex', page.robotsMeta.some(noindex) || (!xRobotsTag.includes(':') && noindex(xRobotsTag)))) {
    add({
      code: 'noindex', title: 'Noindex directive present', severity: 'Informational', kind: 'Observation', confidence: 'High',
      explanation: 'A general noindex directive appears in the response.',
      evidence: [...page.robotsMeta, xRobotsTag].filter(Boolean).join(' | '),
      impact: 'Supporting crawlers may exclude this URL from search after reading the directive.',
      remediation: 'Confirm this directive matches the intended search visibility.',
      reference: searchDocs + 'robots-meta-tag',
    });
  }
  if (!findings.length && ruleEvaluations.every(rule => rule.state !== 'Partial')) add({ code: 'html-baseline', title: 'Baseline HTML checks passed', kind: 'Check', severity: 'Passed', confidence: 'High', evidence: 'The baseline HTTP HTML checks produced no findings.', explanation: 'The rules inspected the HTTP response HTML.', impact: 'This is a baseline result for the tested rules.', remediation: 'Review page evidence for additional context.' });
  function discoverLinks(origin: string, captureDetails = true): DiscoveredLinks {
    const base = documentBase;
    const internal = new Set<string>();
    const external = new Set<string>();
    const excluded = new Set<string>();
    const details = new Map<string, LinkDetail>();
    let truncated = false;
    $('a[href],area[href]').each((index, element) => {
      if (captureDetails && index >= 4000) { truncated = true; return false; }
      const href = $(element).attr('href')?.trim();
      if (!href || href.startsWith('#') || href.length > 2048) return;
      let target: URL;
      try { target = new URL(href, base); }
      catch { return; }
      target.hash = '';
      if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.href.length > 2048) return;
      const targets = target.origin === origin ? isEmailProtectionUrl(target) ? excluded : internal : external;
      if (targets.size >= 150 && !targets.has(target.href)) { truncated = true; return; }
      targets.add(target.href);
      if (!captureDetails) return;
      const node = $(element);
      const images = node.find('img[alt]').map((_, image) => $(image).attr('alt') ?? '').get();
      const anchor = tidy(node.attr('aria-label') || readableText(node) || node.attr('alt') || images.join(' ') || node.attr('title') || '').slice(0, 160);
      const landmark = node.closest('nav,footer,header,main,[role="navigation"],[role="contentinfo"],[role="banner"],[role="main"]').first();
      const placement: LinkPlacement = landmark.is('nav,[role="navigation"]') ? 'Navigation'
        : landmark.is('footer,[role="contentinfo"]') ? 'Footer' : landmark.is('header,[role="banner"]') ? 'Header'
        : landmark.is('main,[role="main"]') || node.closest('article,p').length ? 'Contextual' : 'Other';
      const rel = (node.attr('rel') ?? '').toLowerCase().trim().split(/\s+/).filter(token => /^[a-z0-9-]{1,32}$/.test(token));
      const item = details.get(target.href) ?? { target: target.href, count: 0, anchors: [], placements: [], rel: [], nofollow: 0, emptyLabels: 0 };
      item.count++;
      if (!anchor) item.emptyLabels++;
      else if (!item.anchors.includes(anchor)) {
        if (item.anchors.length < 4) item.anchors.push(anchor);
        else item.samplesLimited = true;
      }
      if (!item.placements.includes(placement)) item.placements.push(placement);
      for (const token of rel) {
        if (!item.rel.includes(token) && item.rel.length < 8) item.rel.push(token);
      }
      if (rel.includes('nofollow')) item.nofollow++;
      details.set(target.href, item);
    });
    return { internal: [...internal], external: [...external], ...(excluded.size ? { excluded: [...excluded] } : {}), ...(captureDetails ? { details: [...details.values()] } : {}), truncated };
  }

  return {
    page, findings, ruleEvaluations, discoverLinks,
    fragments: () => extractFragments($, new URL(url), documentBase),
    structured: () => inspectStructuredData($, url),
    primaryContent() {
      const main = $('main,[role="main"]');
      const copy = (main.length === 1 ? main : $('body')).clone();
      copy.find('script,style,template,noscript,header,nav,footer,aside,[hidden],[role="navigation"],[role="banner"],[role="contentinfo"],[role="complementary"]').remove();
      const text = readableText(copy, 16001).toLowerCase();
      const contentFingerprint = text.length >= 200 && text.length <= 16000 ? createHash('sha256').update(text).digest('hex') : undefined;
      // Retain bounded hashes rather than full source text. Use bottom-k samples of distinct word shingles.
      const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
      const hashes = new Set<number>();
      if (text.length <= 16000 && words.length >= 80 && words.length <= 2000) {
        for (let index = 0; index <= words.length - 5; index++) {
          hashes.add(createHash('sha256').update(words.slice(index, index + 5).join(' ')).digest().readUInt32BE());
        }
      }
      return { contentFingerprint, contentSketch: hashes.size >= 60 ? [...hashes].sort((a, b) => a - b).slice(0, 128) : undefined };
    },
    renderSnapshot(): RenderSnapshot {
      const body = $('body').clone();
      body.find('script,style,template,noscript,[hidden]').remove();
      const structured = $('script[type]').filter((_, element) =>
        $(element).attr('type')?.trim().toLowerCase() === 'application/ld+json');
      const keys = new Set<string>();
      let repeats = 0;
      structured.each((_, element) => {
        const value = $(element).text().trim();
        if (!value) return;
        let key = value;
        try { key = JSON.stringify(JSON.parse(value)); }
        catch { /* Keep invalid blocks as text without validating their schema. */ }
        const digest = createHash('sha256').update(key).digest('hex');
        if (keys.has(digest)) repeats++;
        keys.add(digest);
      });
      const links = discoverLinks(new URL(url).origin, false);
      const main = $('main,[role="main"]').first();
      const region = (main.length ? main : body).clone();
      region.find('header,nav,footer,aside,script,style,template,noscript,[hidden]').remove();
      const blocks = region.find('h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,td,dd').filter((_, node) =>
        $(node).find('h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,td,dd').length === 0);
      const mainContent = blocks.length
        ? blocks.slice(0, 80).map((_, node) => readableText($(node)).slice(0, 360)).get().filter(Boolean)
        : [readableText(region).slice(0, 1000)].filter(Boolean);
      const markup = inspectStructuredData($, url).evidence;
      const structuredEntities = markup.entities.map(entity =>
        [entity.types.join(', '), entity.id, entity.name, ...entity.references].filter(Boolean).join(' · ').slice(0, 1000));
      return {
        titles: page.title, descriptions: page.descriptions, canonicals: page.canonicals,
        resolvedCanonicals: page.canonicalTargets ?? [],
        robots: page.robotsMeta, googlebot: page.googlebotMeta ?? [],
        headings: page.headings.map(heading => `H${heading.level} ${heading.text}`),
        bodyCharacters: Array.from(body.text().trim().replace(/\s+/g, ' ')).length,
        mainContent, structuredEntities, links: [...links.internal, ...links.external], jsonLdBlocks: structured.length, repeatedJsonLdBlocks: repeats,
      };
    },
  };
}
