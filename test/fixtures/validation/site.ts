import { CrawlJob } from '../../../src/audit/crawl.ts';
import type { ReadResource } from '../../../src/audit/transport.ts';
import { defaultCrawlOptions } from '../../../src/shared/crawl.ts';

export const origin = 'https://validation.example.org';
const primary = [
  'The booking calendar explains seasonal opening hours and the times available for guided group visits.',
  'Visitors arriving by bicycle can use the covered racks near the main entrance and information desk.',
  'The collection catalogue includes scanned maps and letters from the independent archives held on site.',
  'On Wednesdays the staff run introductory workshops covering document handling and archival research methods.',
  'Advance registration reserves a place for the attendee and provides written instructions for the scheduled visit.',
  'The entrance is level and the main gallery offers seating beside each permanent collection display.',
  'For questions about group visits the reception team can arrange a quiet introduction before opening.',
].join(' ');
const viewport = '<meta name="viewport" content="width=device-width, initial-scale=1">';
const link = (path: string) => `<a href="${path}">${path}</a>`;
const schema = (value: unknown) => `<script type="application/ld+json">${JSON.stringify(value)}</script>`;
function html(title: string, body: string, extras = '', description = title + ' details') {
  return `<!doctype html><html lang="en"><head><title>${title}</title>${viewport}<meta name="description" content="${description}">${extras}</head><body>${body}</body></html>`;
}
const canonical = (path: string) => `<link rel="canonical" href="${path}">`;

export function fixtureTransport(repaired = false): ReadResource {
  const pages: Record<string, string> = {
    '/': html('Archive visit guide',
      `<header><nav>${['/help', '/tour', '/tours', '/lost', '/loop-a', '/loop-b', '/conflict', '/soft', '/entities', '/references', '/ready', '/hard'].map(link).join(' ')}</nav></header>
      <main><h1><span style="display: block">Archive</span><span style="display:inline-flex">visit guide</span></h1><p>${link('/tour')} ${link('/missing')}</p></main>
      <footer>${link('/help')}</footer>`),
    '/tour': html('Tours at the archive', `<main><h1>Plan a tour</h1><p>${primary}</p></main>`, canonical('/tours')),
    '/tours': html('Tours at the archive', `<main><h1>Plan a tour</h1><p>${primary.replace('Wednesdays', 'Thursdays')}</p></main>`, canonical('/ready')),
    '/help': html('Travel and contact', '<main><h1>Travel &amp; contact</h1><p>Telephone bookings are open on weekdays.</p></main>'),
    '/lost': html('Finding old maps', '<h1>Finding old maps</h1>'),
    '/loop-a': html('Source A', '<h1>Source A</h1>', canonical('/loop-b')),
    '/loop-b': html('Source B', '<h1>Source B</h1>', canonical('/loop-a')),
    '/conflict': html('Conflicting signals', '<h1>Conflicting signals</h1>', canonical('/ready') + canonical('/missing')),
    '/soft': html('Request result', '<h1>Page not found</h1>'),
    '/entities': html('Organisation profiles', '<h1>Organisation profiles</h1>',
      schema({ '@type': 'Organization', '@id': '/entities#company', name: 'City Archive' })),
    '/references': html('Institution directory', '<h1>Institution directory</h1>', schema({
      '@graph': [
        { '@type': 'Organization', '@id': '/entities#company', name: 'Archive Society' },
        { '@type': 'WebPage', about: { '@id': '/entities#missing' }, publisher: { '@id': '/entities#company' } },
        { '@type': 'WebPage', about: { '@id': '/unvisited#unverified' } },
      ],
    })),
    '/ready': html('Verified document', '<h1>Inter<strong>national</strong> &amp; regional collections</h1>'),
    '/hard': html('Page not found', '<h1>Page not found</h1>'),
  };
  if (repaired) pages['/missing'] = html('Restored archive directory', '<h1>Restored archive directory</h1>');
  return async url => {
    if (url.origin !== origin) throw new Error('Unexpected fixture origin');
    if (url.pathname === '/robots.txt') return { status: 200, headers: { 'content-type': 'text/plain' }, body: Buffer.from('User-agent: *\nDisallow: /blocked') };
    if (url.pathname === '/hard' || !(url.pathname in pages)) return { status: 404, headers: {}, body: Buffer.alloc(0) };
    return { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: Buffer.from(pages[url.pathname]) };
  };
}

export function validationCrawl(repaired = false) {
  return new CrawlJob(origin + '/', null, { ...defaultCrawlOptions, delayMs: 0, inspectSitemaps: false }, fixtureTransport(repaired)).done;
}
