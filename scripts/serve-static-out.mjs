#!/usr/bin/env node
// ECHOLITH - Lightweight Zero-Dependency Static HTTP Server for Playwright E2E against out/
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const outDir = path.resolve(__dirname, '..', 'out');
const host = process.env.E2E_HOST || '127.0.0.1';
const port = Number.parseInt(process.env.E2E_PORT || '4173', 10) || 4173;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};

function resolveFilePath(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0]);
  } catch {
    return null;
  }

  const normalized = path.posix.normalize(decoded);
  if (normalized.includes('..')) return null;

  const rel = normalized.replace(/^\/+/, '');
  const candidates = [];
  if (!rel) {
    candidates.push(path.join(outDir, 'index.html'));
  } else {
    candidates.push(path.join(outDir, rel));
    candidates.push(path.join(outDir, rel, 'index.html'));
    candidates.push(path.join(outDir, `${rel}.html`));
  }

  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (!resolved.startsWith(outDir)) continue;
    try {
      const stat = fs.statSync(resolved);
      if (stat.isFile()) return resolved;
    } catch {
      // Try next candidate
    }
  }

  return null;
}

if (!fs.existsSync(path.join(outDir, 'index.html'))) {
  console.error('[E2E SERVER] Missing out/index.html. Run `npm run build:static` first.');
  process.exit(1);
}

const server = http.createServer((req, res) => {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  const filePath = resolveFilePath(req.url || '/');
  if (!filePath) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const relPath = path.relative(outDir, filePath).replace(/\\/g, '/');
  const isImmutable = relPath.startsWith('_next/static/');

  const data = fs.readFileSync(filePath);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': String(data.byteLength),
    'Cache-Control': isImmutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  });

  if (method === 'HEAD') {
    res.end();
    return;
  }
  res.end(data);
});

server.listen(port, host, () => {
  console.log(`[E2E SERVER] Serving out/ at http://${host}:${port}`);
});

const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
