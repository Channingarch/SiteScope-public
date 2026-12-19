import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectHtml } from '../src/audit/analysis.ts';
import { CrawlJob } from '../src/audit/crawl.ts';
import type { ReadResource, Resource } from '../src/audit/transport.ts';
import { crawlCoverage, defaultCrawlOptions, validateCrawlOptions } from '../src/shared/crawl.ts';

const origin = 'https://www.example.com';
const options = { ...defaultCrawlOptions, delayMs: 0 };
const html = (markup = ''): Resource => ({
  status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from('<title>Test</title><body>' + markup + '</body>'),
});
const status = (code: number, location?: string): Resource => ({
  status: code, headers: location ? { location } : {}, body: Buffer.alloc(0),
});
const plain = (value: string): Resource => ({
  status: 200, headers: { 'content-type': 'text/plain' }, body: Buffer.from(value),
});

test('seed upgrades to HTTPS and follows www aliases before locking the crawl origin', async () => {
  const calls: string[] = [];
  const read: ReadResource = async url => {
    calls.push(url.href);
    if (url.pathname === '/robots.txt') return status(404);
    if (url.href === 'http://example.com/') return status(308, 'https://example.com/');
    if (url.href === 'https://example.com/') return status(301, origin + '/home');
    if (url.pathname === '/home') return html('<a href="/child">Child</a><a href="https://example.com/off">External under final origin</a>');
    if (url.pathname === '/child') return status(302, 'https://example.com/off');
    throw new Error('Unexpected destination');
  };
  const result = await new CrawlJob('http://example.com/', null, { ...options, inspectSitemaps: false }, read).done;
  assert.equal(result.finalUrl, origin + '/home');
  assert.equal(result.crawl?.coverage?.redirects, 3);
  assert.deepEqual(calls, ['http://example.com/robots.txt', 'http://example.com/', 'https://example.com/robots.txt',
    'https://example.com/', origin + '/robots.txt', origin + '/home', origin + '/child']);
  assert.equal(result.crawl?.pages[1].audit.findings[0].code, 'out-of-scope-redirect');
});

test('checks robots on the resolved alias and refuses cross-site, private and HTTPS downgrade redirects', async () => {
  const blocked: string[] = [];
  const read: ReadResource = async url => {
    blocked.push(url.href);
    if (url.pathname === '/robots.txt') return url.hostname.startsWith('www.') ? plain('User-agent: *\nDisallow: /private') : status(404);
    return status(301, origin + '/private');
  };
  const result = await new CrawlJob('https://example.com/', null, { ...options, inspectSitemaps: false }, read).done;
  assert.ok(!blocked.includes(origin + '/private'));
  assert.equal(result.crawl?.pages[0].audit.findings[0].code, 'robots-denied');
  for (const target of ['https://outside.example.org/', 'https://127.0.0.1/', 'http://example.com/']) {
    const calls: string[] = [];
    const report = await new CrawlJob(origin + '/', null, { ...options, inspectSitemaps: false }, async url => {
      calls.push(url.href);
      return url.pathname === '/robots.txt' ? status(404) : status(302, target);
    }).done;
    assert.deepEqual(calls, [origin + '/robots.txt', origin + '/']);
    assert.equal(report.crawl?.end, 'No HTML analysed');
    assert.equal(report.outcome, 'Limited');
  }
});

test('heading text respects raw inline whitespace and explicit line breaks', () => {
  const page = html('<h1>Small <em>business</em> websites<br>built for <span>Bris</span><span>bane</span></h1><h2>Web<strong>site</strong> <span>design</span> &amp; support</h2>');
  const result = inspectHtml(page.body, 'text/html', '', origin);
  assert.deepEqual(result.page.headings.map(heading => heading.text), [
    'Small business websites built for Brisbane', 'Website design & support',
  ]);
});

test('excludes Cloudflare helper links and reports separate crawl coverage', async () => {
  const requested: string[] = [];
  const crawl = await new CrawlJob(origin + '/', null, { ...options, inspectSitemaps: false }, async url => {
    requested.push(url.pathname);
    switch (url.pathname) {
      case '/robots.txt': return plain('User-agent: *\nDisallow: /blocked');
      case '/': return html('<a href="/cdn-cgi/l/email-protection#abc">Email</a><a href="/cdn-cgi/email-protection#def">Also email</a><a href="/miss">Missing</a><a href="/asset">Graphic</a><a href="/relocated">Moved</a><a href="/blocked">Blocked</a><a href="/timed-out">Timed out</a>');
      case '/asset': return { status: 200, headers: { 'content-type': 'image/webp' }, body: Buffer.alloc(0) };
      case '/miss': return status(404);
      case '/relocated': return status(301, '/moved');
      case '/timed-out': throw new Error('Fixture transfer failed');
      default: return html();
    }
  }).done;
  assert.ok(!requested.some(path => path.startsWith('/cdn-cgi') || path === '/blocked'));
  assert.deepEqual(crawl.crawl?.coverage, { html: 2, assets: 1, redirects: 1, failed: 2, excluded: 3, sitemapOnly: 0, unavailable: 0 });
  const broken = crawl.crawl?.pages[0].audit.findings.find(finding => finding.code === 'broken-internal-links');
  assert.ok(broken?.evidence.includes('/miss'));
  assert.ok(!broken?.evidence.includes('/cdn-cgi'));
  assert.equal(crawl.outcome, 'Limited');
  assert.match(crawl.crawl?.incompleteReasons?.join(' ') ?? '', /could not be completed/);
  const oldRecord = crawl.crawl!.pages.map(({ depth, audit }) => ({ depth, audit }));
  assert.deepEqual(crawlCoverage(oldRecord), crawl.crawl?.coverage);
});

test('audits only unlinked sitemap entries when opted in, without expanding from those pages', async () => {
  const calls: string[] = [];
  const xml = ['unlinked', 'linked', 'second-unlinked'].map(path => `<url><loc>${origin}/${path}</loc></url>`).join('');
  const read: ReadResource = async url => {
    calls.push(url.pathname);
    if (url.pathname === '/robots.txt') return status(404);
    if (url.pathname === '/sitemap.xml') return { ...plain('<urlset>' + xml + '</urlset>'), headers: { 'content-type': 'application/xml' } };
    if (url.pathname === '/') return html('<a href="/linked">Linked</a>');
    return html('<a href="/extra">Extra</a>');
  };
  assert.throws(() => validateCrawlOptions({ ...options, inspectSitemaps: false, auditSitemapOnly: true }));
  const report = await new CrawlJob(origin + '/', null, { ...options, maxDepth: 0, maxPages: 2, auditSitemapOnly: true }, read).done;
  assert.deepEqual(calls, ['/robots.txt', '/', '/sitemap.xml', '/unlinked']);
  assert.equal(report.crawl?.pages[1].source, 'Sitemap only');
  assert.equal(report.crawl?.pages[1].depth, null);
  assert.equal(report.crawl?.coverage?.sitemapOnly, 1);
  assert.deepEqual(report.crawl?.sitemaps?.unverified, [origin + '/linked', origin + '/second-unlinked']);
  assert.equal(report.crawl?.end, 'HTML page limit');
  assert.equal(report.outcome, 'Limited');
});

test('reconciles sitemap URLs skipped at the link-depth limit when capacity remains', async () => {
  const calls: string[] = [];
  const result = await new CrawlJob(origin + '/', null, validateCrawlOptions({
    ...defaultCrawlOptions, maxDepth: 0, maxPages: 5,
  }), async url => {
    calls.push(url.pathname);
    if (url.pathname === '/robots.txt') return status(404);
    if (url.pathname === '/') return html('<a href="/linked">Other page</a>');
    if (url.pathname === '/sitemap.xml') {
      return { ...plain('<urlset><url><loc>' + origin + '/linked</loc></url><url><loc>' + origin + '/exclusive</loc></url></urlset>'),
        headers: { 'content-type': 'application/xml' } };
    }
    return html('<h1>Inspected</h1>');
  }).done;
  assert.ok(calls.includes('/linked') && calls.includes('/exclusive'));
  assert.deepEqual(result.crawl?.sitemaps?.unverified, []);
  assert.equal(result.crawl?.sitemaps?.independentlyAudited, 2);
  assert.equal(result.crawl?.pages.find(page => page.audit.url.endsWith('/linked'))?.source, 'Sitemap reconciliation');
});
