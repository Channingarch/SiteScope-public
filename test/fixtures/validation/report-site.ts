import { CrawlJob } from '../../../src/audit/crawl.ts';
import { defaultCrawlOptions } from '../../../src/shared/crawl.ts';
import type { ReadResource } from '../../../src/audit/transport.ts';
import { fixtureTransport, origin } from './site.ts';

export const unverifiedSitemapUrls = ['/blocked', '/unlinked-report-fixture', '/protected-report-fixture'];

export function reportFixture(clean = false) {
  const base = fixtureTransport();
  const read: ReadResource = async (url, limit, signal, accept) => {
    const html = (markup: string) => ({
      status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: Buffer.from(markup),
    });
    switch (url.pathname) {
      case '/robots.txt':
        return { status: 200, headers: { 'content-type': 'text/plain' }, body: Buffer.from(
          clean ? 'User-agent: *' : `User-agent: *\nDisallow: /blocked\nSitemap: ${origin}/sitemap.xml`) };
      case '/sitemap.xml':
        return {
          status: 200, headers: { 'content-type': 'application/xml' },
          body: Buffer.from(`<urlset>${['/', ...unverifiedSitemapUrls].map(path => `<url><loc>${origin}${path}</loc></url>`).join('')}</urlset>`),
        };
      case '/':
        if (clean) return html('<html lang="en"><head><title>Archive opening hours</title><meta name="description" content="Visiting times"><meta name="viewport" content="width=device-width"></head><body><h1>Archive opening hours</h1><p>The archive is open from Tuesday to Saturday.</p></body></html>');
        {
          const response = await base(url, limit, signal, accept);
          return html(response.body.toString().replace('</main>', '<a href="/blocked">Restricted</a><a href="/read-only-notice">Notice</a><a href="/protected-report-fixture">Protected</a></main>'));
        }
      case '/protected-report-fixture':
        return { status: 403, headers: {}, body: Buffer.alloc(0) };
      case '/read-only-notice':
        return html('<html lang="en"><head><title>Reading room notice</title><meta name="description" content="Visitor notice"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"></head><body><h1>Reading room notice</h1></body></html>');
      default:
        return base(url, limit, signal, accept);
    }
  };
  return new CrawlJob(origin + '/', null, {
    ...defaultCrawlOptions, delayMs: 0, inspectSitemaps: !clean, auditSitemapOnly: false,
  }, read).done;
}
