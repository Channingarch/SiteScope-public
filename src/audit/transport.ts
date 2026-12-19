import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { IncomingHttpHeaders, RequestOptions } from 'node:http';
import { networkInterfaces } from 'node:os';
import { TLSSocket } from 'node:tls';
import ipaddr from 'ipaddr.js';

export const userAgent = 'SiteScope';
const globalIPv6 = ipaddr.parseCIDR('2000::/3') as [ipaddr.IPv6, number];
const deniedV4 = ['192.0.0.0/24', '192.88.99.0/24'].map(value => ipaddr.parseCIDR(value) as [ipaddr.IPv4, number]);
const deniedV6 = ['2001::/23', '2002::/16', '3ffe::/16', '3fff::/20'].map(value => ipaddr.parseCIDR(value) as [ipaddr.IPv6, number]);

export class AuditFailure extends Error {}

export function isPublicAddress(value: string): boolean {
  if (!ipaddr.isValid(value) || value.includes('%')) return false;
  const address = ipaddr.process(value);
  if (address.range() !== 'unicast') return false;
  if (address instanceof ipaddr.IPv4) return !deniedV4.some(range => address.match(range));
  return address.match(globalIPv6) && !deniedV6.some(range => address.match(range));
}

export function validateDestination(url: URL) {
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) {
    throw new AuditFailure('Audits require public HTTP or HTTPS URLs on their standard ports, without credentials.');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (ipaddr.isValid(hostname) ? !isPublicAddress(hostname)
    : !hostname.includes('.') || /\.(localhost|local|internal|test|invalid|example|onion|home\.arpa)$/i.test(hostname)) {
    throw new AuditFailure('The destination is local, private or reserved.');
  }
  return hostname;
}

function isLocalInterface(address: string) {
  const normalized = ipaddr.process(address).toString();
  return Object.values(networkInterfaces()).some(entries => entries?.some(entry => {
    const local = entry.address.split('%')[0];
    return ipaddr.isValid(local) && ipaddr.process(local).toString() === normalized;
  }));
}

export interface Resource {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
  tls?: { protocol: string; validTo?: string };
}
export type ReadResource = (url: URL, maxBytes: number, signal: AbortSignal, accept?: string) => Promise<Resource>;

export const isRedirect = (status: number) => [301, 302, 303, 307, 308].includes(status);

export const readPublicResource: ReadResource = async (url, maxBytes, signal, accept = 'text/html,application/xhtml+xml') => {
  const hostname = validateDestination(url);
  signal.throwIfAborted();
  const answers = ipaddr.isValid(hostname)
    ? [{ address: hostname, family: ipaddr.parse(hostname).kind() === 'ipv4' ? 4 : 6 }]
    : await resolveAddresses(hostname, signal);
  if (!answers.length || answers.some(answer => !isPublicAddress(answer.address) || isLocalInterface(answer.address))) {
    throw new AuditFailure('The resolved destination is local, private, reserved or unavailable.');
  }
  const target = answers.find(answer => answer.family === 4) ?? answers[0];
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;

  const options: RequestOptions & { autoSelectFamily: boolean } = {
    agent: false,
    autoSelectFamily: false,
    signal,
    family: target.family,
    maxHeaderSize: 16384,
    lookup: (_hostname, _options, callback) => callback(null, target.address, target.family),
    headers: { 'User-Agent': userAgent, 'Accept-Encoding': 'identity', Accept: accept },
  };
  return new Promise<Resource>((resolve, reject) => {
    const req = request(url, options, response => {
      const status = response.statusCode ?? 0;
      const headers = response.headers;
      const socket = response.socket;
      const tlsProtocol = socket instanceof TLSSocket && socket.authorized ? socket.getProtocol() : null;
      const tls = tlsProtocol && socket instanceof TLSSocket
        ? { protocol: tlsProtocol, validTo: socket.getPeerCertificate().valid_to }
        : undefined;
      if (status < 200 || status >= 300 || status === 204 || status === 206) {
        resolve({ status, headers, tls, body: Buffer.alloc(0) });
        response.destroy();
        return;
      }
      const contentType = headers['content-type']?.split(';')[0].trim().toLowerCase();
      if (accept === 'text/html,application/xhtml+xml' && !['text/html', 'application/xhtml+xml'].includes(contentType ?? '')) {
        resolve({ status, headers, tls, body: Buffer.alloc(0) });
        response.destroy();
        return;
      }
      const encoding = headers['content-encoding']?.trim().toLowerCase();
      if ((encoding && encoding !== 'identity') || Number(headers['content-length']) > maxBytes) {
        reject(new AuditFailure('The response exceeded the size limit or used an unsupported encoding.'));
        response.destroy();
        return;
      }
      let size = 0;
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          reject(new AuditFailure('The response exceeded the size limit.'));
          response.destroy();
        } else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => resolve({ status, headers, tls, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
};

async function resolveAddresses(hostname: string, signal: AbortSignal) {
  return new Promise<Awaited<ReturnType<typeof lookupAll>>>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    void lookupAll(hostname).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

function lookupAll(hostname: string) {
  return lookup(hostname, { all: true });
}
