// A tiny static file server for the end-to-end tests: serves ../public the way production does,
// including the strict Content-Security-Policy, so a CSP mistake fails a test instead of a deploy.
// There is no backend here: /api/* answers 404 unless a test installs the fake API (helpers/fake-api.mjs).
//
//   node static-server.mjs [port]        (default 8011)
import { createReadStream, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
const PORT = Number(process.argv[2] || process.env.PORT || 8011);
// The policy production sends: read from vercel.json when it is there, so the two cannot drift apart.
function productionPolicy() {
  const fallback = "default-src 'self'; img-src 'self' data:";
  try {
    const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
    for (const rule of config.headers || []) {
      for (const header of rule.headers || []) {
        if (String(header.key).toLowerCase() === 'content-security-policy') return header.value;
      }
    }
  } catch (error) {
    // No vercel.json (yet): use the policy the app was written against.
  }
  return fallback;
}
const CONTENT_SECURITY_POLICY = productionPolicy();

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const baseHeaders = { 'Content-Security-Policy': CONTENT_SECURITY_POLICY, 'Cache-Control': 'no-cache' };

  if (url.pathname.startsWith('/api/')) {
    response.writeHead(404, Object.assign({ 'Content-Type': 'application/json' }, baseHeaders));
    response.end('{"detail":"Not Found"}');
    return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, baseHeaders);
    response.end();
    return;
  }

  let relativePath = decodeURIComponent(url.pathname);
  if (relativePath.endsWith('/')) relativePath += 'index.html';
  const filePath = normalize(join(PUBLIC_DIR, relativePath));
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + sep)) {
    response.writeHead(403, baseHeaders);
    response.end();
    return;
  }

  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error('not a file');
    response.writeHead(200, Object.assign({ 'Content-Type': TYPES[extname(filePath)] || 'application/octet-stream', 'Content-Length': info.size }, baseHeaders));
    if (request.method === 'HEAD') response.end();
    else createReadStream(filePath).pipe(response);
  } catch (error) {
    response.writeHead(404, Object.assign({ 'Content-Type': 'text/plain' }, baseHeaders));
    response.end('Not found');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('Serving ' + PUBLIC_DIR + ' at http://127.0.0.1:' + PORT);
  console.log('Content-Security-Policy: ' + CONTENT_SECURITY_POLICY);
});
