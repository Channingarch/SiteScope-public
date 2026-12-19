import { loadBuffer } from 'cheerio';
import type { Finding, Redirect } from '../shared/audit.ts';
import type { SecurityEvidence } from '../shared/diagnostics.ts';
import type { Resource } from './transport.ts';

const headerNames = [
  'strict-transport-security', 'content-security-policy', 'content-security-policy-report-only',
  'x-content-type-options', 'x-frame-options', 'referrer-policy', 'permissions-policy',
];
const mixedSelectors = [
  ['script[src], iframe[src], img[src], audio[src], video[src], source[src], track[src], embed[src], input[type=image][src]', 'src'],
  ['object[data]', 'data'], ['video[poster]', 'poster'],
  ['link[rel~=stylesheet][href], link[rel~=preload][href], link[rel~=modulepreload][href], link[rel~=icon][href]', 'href'],
];

export function inspectSecurity(url: URL, resource: Resource, redirects: Redirect[], htmlAvailable: boolean) {
  const header = (name: string) => [resource.headers[name]].flat().filter(Boolean).join(', ').slice(0, 1000);
  const https = url.protocol === 'https:';
  const cookieHeaders = resource.headers['set-cookie'] ?? [];
  const evidence: SecurityEvidence = {
    outcome: !htmlAvailable ? 'Limited' : 'Captured',
    note: !htmlAvailable ? 'Only response headers were available. HTML mixed-content declarations were not checked.' : undefined,
    protocol: url.protocol.slice(0, -1).toUpperCase(), tls: resource.tls,
    headers: headerNames.map(name => ({ name, value: header(name) })),
    cookies: cookieHeaders.slice(0, 25).map(value => {
      const attributes = value.split(';').slice(1).map(attribute => attribute.trim());
      const sameSite = attributes.find(attribute => /^samesite\s*=/i.test(attribute))?.split('=')[1]?.trim().toLowerCase();
      return {
        secure: attributes.some(attribute => /^secure$/i.test(attribute)),
        httpOnly: attributes.some(attribute => /^httponly$/i.test(attribute)),
        sameSite: sameSite && ['strict', 'lax', 'none'].includes(sameSite) ? sameSite : sameSite === undefined ? 'Unspecified' : 'Unrecognised',
      };
    }),
    cookiesTruncated: cookieHeaders.length > 25,
  };
  const findings: Finding[] = [];
  function finding(code: string, title: string, details: string, impact: string, remediation: string, kind: Finding['kind'], severity: Finding['severity'], reference: string) {
    findings.push({ code: `security-${code}`, category: 'Security', title, url: url.href, kind, severity, confidence: 'High',
      evidence: details, explanation: details, impact, remediation, reference });
  }
  if (!https) {
    const downgrade = redirects.some(hop => hop.url.startsWith('https:') && hop.to.startsWith('http:'));
    finding('http', 'URL served over HTTP', downgrade ? 'The redirect chain downgraded HTTPS to HTTP.' : 'The final response used HTTP.',
      'Traffic to this URL is unencrypted.', 'Serve the document over HTTPS and redirect HTTP requests to the HTTPS URL.',
      'Confirmed error', downgrade ? 'High' : 'Medium', 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Redirections');
  } else if (!/(?:^|;)\s*max-age\s*=\s*0*[1-9]\d*\s*(?:;|$)/i.test(header('strict-transport-security'))) {
    finding('hsts', 'Review HSTS configuration', 'The response did not declare a positive Strict-Transport-Security max-age.',
      'Supporting browsers may attempt future connections over HTTP.', 'Evaluate HSTS after confirming HTTPS works across the intended scope.',
      'Recommendation', 'Low', 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Strict-Transport-Security');
  }
  if (htmlAvailable && !header('content-security-policy')) {
    finding('csp', 'Review Content Security Policy', header('content-security-policy-report-only')
      ? 'The HTTP response declared only a report-only CSP.' : 'The HTTP response did not include an enforcing CSP header.',
      'The response lacks a header-based browser policy restricting script and resource sources.',
      'Review application resource needs before deploying and testing an enforcing policy.',
      'Recommendation', 'Low', 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CSP');
  }
  if (htmlAvailable) {
    const $ = loadBuffer(resource.body, {
      encoding: { transportLayerEncodingLabel: /charset\s*=\s*["']?([^;"'\s]+)/i.exec(resource.headers['content-type'] ?? '')?.[1] },
    });
    const targets = new Set<string>();
    let base = url;
    const declaration = $('base[href]').first().attr('href');
    if (declaration) {
      try { base = new URL(declaration, url); } catch { /* use the response URL */ }
    }
    if (https) for (const [selector, attribute] of mixedSelectors) {
      for (const node of $(selector).toArray()) {
        const value = $(node).attr(attribute);
        if (!value || targets.size >= 50) continue;
        try {
          const target = new URL(value, base);
          if (target.protocol === 'http:') {
            // Store origin and path only. Query strings may contain tokens.
            targets.add((target.origin + target.pathname).slice(0, 500));
          }
        } catch { /* invalid URLs are outside this check */ }
      }
    }
    evidence.mixedContent = [...targets];
    if (targets.size) {
      finding('mixed-content', 'Review HTTP subresource declarations', `The HTTPS document declares ${targets.size === 50 ? 'at least ' : ''}${targets.size} distinct HTTP subresource URLs in the checked attributes.`,
        'Browsers may upgrade or block these resources, depending on resource type and policy.',
        'Replace HTTP source URLs with working HTTPS equivalents and verify behavior in a browser.',
        'Manual review', 'Medium', 'https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Mixed_content');
      findings.at(-1)!.affectedTargets = evidence.mixedContent;
    }
  }
  const rejectedCookies = evidence.cookies.filter(cookie => cookie.sameSite === 'none' && !cookie.secure).length;
  if (rejectedCookies) finding('cookie-flags', 'SameSite=None cookies lack Secure', `${rejectedCookies} captured Set-Cookie headers declare SameSite=None without Secure.`,
    'Modern browsers reject these cookie declarations.', 'Set Secure over HTTPS when cross-site use is required, or choose a more restrictive SameSite policy.',
    'Confirmed error', 'Low', 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie');
  return { evidence, findings };
}
