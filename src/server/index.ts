import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync } from 'node:fs';
import { resolve, join, extname } from 'node:path';
import { drainCrawl, handleApi } from './api.ts';
import { openStore } from './store.ts';

const dev = process.argv.includes('--dev');
const port = Number(process.env.SITESCOPE_PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SITESCOPE_PORT.');

const dist = resolve('dist');
if (!dev && !existsSync(join(dist, 'index.html'))) throw new Error('Run npm run build before npm start.');
const dataDirectory = resolve(process.env.SITESCOPE_DATA_DIR ?? '.local');
mkdirSync(dataDirectory, { recursive: true });
const store = openStore(join(dataDirectory, 'workspace.sqlite'));
const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

const server = createServer((request, response) => {
  const host = request.headers.host ?? '';
  const origin = request.headers.origin;
  if (!allowedHosts.has(host) || (origin && origin !== `http://${host}`)) {
    response.writeHead(403).end('Open SiteScope from its local address.');
    return;
  }
  const path = request.url?.split('?')[0] ?? '/';
  if (path.startsWith('/api/')) {
    void handleApi(request, response, store);
    return;
  }
  if (vite) {
    vite.middlewares(request, response);
    return;
  }
  const file = path === '/' ? 'index.html' : path === '/favicon.png' || /^\/assets\/[\w.-]+$/.test(path) ? path.slice(1) : '';
  const contentType = mime[extname(file)];
  if (request.method !== 'GET' || !contentType || !existsSync(join(dist, file))) {
    response.writeHead(404).end('Not found.');
    return;
  }
  response.setHeader('Content-Type', contentType);
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'");
  const stream = createReadStream(join(dist, file));
  stream.on('error', () => response.destroy());
  stream.pipe(response);
});

const vite = dev ? await (await import('vite')).createServer({
  server: { middlewareMode: true, ws: { server } },
}) : undefined;

server.listen(port, '127.0.0.1', () => console.log(`SiteScope is running at http://127.0.0.1:${port}`));
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    const closing = new Promise<void>(resolve => server.close(() => resolve()));
    await Promise.all([closing, drainCrawl(), vite?.close()]);
    store.close();
  });
}
