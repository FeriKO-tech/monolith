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
const enableMockApi = process.env.E2E_MOCK_API === '1';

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

function buildMockWavBuffer(durationSec = 12, sampleRate = 22050, freqHz = 440) {
  const numSamples = Math.max(1, Math.round(durationSec * sampleRate));
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 2400);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

const MOCK_WAV = enableMockApi ? buildMockWavBuffer(12, 22050, 440) : null;
const MOCK_TRACKS = [
  {
    id: 'yt-dQw4w9WgXcQ',
    title: 'Midnight Signal',
    artist: 'Chrome Echo',
    album: 'Neon Archive',
    genre: 'Electronic',
    duration: 12,
    coverUrl: '/icons/icon-192.png',
    source: 'youtube',
    streamUrl: '/api/music/stream?provider=youtube&id=dQw4w9WgXcQ',
    externalId: 'dQw4w9WgXcQ',
    bpm: 124,
  },
  {
    id: 'yt-kXYiU_JCYtU',
    title: 'Static Horizon',
    artist: 'Glass Circuit',
    album: 'Obsidian Tape',
    genre: 'Electronic',
    duration: 12,
    coverUrl: '/icons/icon-192.png',
    source: 'youtube',
    streamUrl: '/api/music/stream?provider=youtube&id=kXYiU_JCYtU',
    externalId: 'kXYiU_JCYtU',
    bpm: 118,
  },
  {
    id: 'yt-fJ9rUzIMcZQ',
    title: 'Neon Pulse',
    artist: 'Velvet Wire',
    album: 'Night Grid',
    genre: 'Synthwave',
    duration: 12,
    coverUrl: '/icons/icon-192.png',
    source: 'youtube',
    streamUrl: '/api/music/stream?provider=youtube&id=fJ9rUzIMcZQ',
    externalId: 'fJ9rUzIMcZQ',
    bpm: 122,
  },
];

let mockStreamRequestLog = [];

function handleMockApiRequest(req, res, parsedUrl) {
  const pathname = parsedUrl.pathname;
  const method = (req.method || 'GET').toUpperCase();
  const origin = req.headers.origin || '*';
  const corsHeaders = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Range',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
  };

  if (method === 'OPTIONS') {
    res.writeHead(204, corsHeaders);
    res.end();
    return;
  }

  if (pathname === '/__e2e/stream-log') {
    if (method === 'DELETE') {
      mockStreamRequestLog = [];
    }
    const payload = JSON.stringify({ requests: mockStreamRequestLog });
    res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(payload);
    return;
  }

  if (pathname === '/api/music/stream' && MOCK_WAV) {
    const rangeHeader = req.headers.range || null;
    const total = MOCK_WAV.byteLength;
    const baseHeaders = {
      ...corsHeaders,
      'Content-Type': 'audio/wav',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    };

    if (method === 'HEAD') {
      mockStreamRequestLog.push({ method, range: rangeHeader, status: 200 });
      res.writeHead(200, { ...baseHeaders, 'Content-Length': String(total) });
      res.end();
      return;
    }

    if (typeof rangeHeader === 'string' && /^bytes=\d*-\d*$/i.test(rangeHeader.trim())) {
      const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
      const start = m && m[1] ? Number.parseInt(m[1], 10) : 0;
      const end = m && m[2] ? Math.min(Number.parseInt(m[2], 10), total - 1) : total - 1;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
        mockStreamRequestLog.push({ method, range: rangeHeader, status: 416 });
        res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${total}` });
        res.end();
        return;
      }
      const slice = MOCK_WAV.subarray(start, end + 1);
      mockStreamRequestLog.push({ method, range: rangeHeader, status: 206 });
      res.writeHead(206, {
        ...baseHeaders,
        'Content-Length': String(slice.byteLength),
        'Content-Range': `bytes ${start}-${end}/${total}`,
      });
      res.end(slice);
      return;
    }

    mockStreamRequestLog.push({ method, range: null, status: 200 });
    res.writeHead(200, { ...baseHeaders, 'Content-Length': String(total) });
    res.end(MOCK_WAV);
    return;
  }

  let bodyObj = { ok: true, tracks: [], items: [] };
  if (pathname === '/api/health') {
    bodyObj = { ok: true, service: 'monolith-node', ts: Date.now() };
  } else if (pathname === '/api/access/check') {
    bodyObj = { allowed: true, openAccess: true, superAdmin: false, supporterTier: 'none' };
  } else if (pathname === '/api/support/config') {
    bodyObj = {
      enabled: true,
      goalTitle: 'Server and streaming',
      goalDescription: 'Zero-ad community streaming node.',
      currentAmount: 500,
      goalAmount: 2000,
      currency: 'USD',
      monobankJarUrl: '',
      monobankBaseUrl: '',
      tributeUrl: '',
      kofiUrl: '',
      usdtTrc20: '',
      tonAddress: '',
      contactTelegram: '',
      telegramChatUrl: 'https://t.me/echolith_chat',
      supportersCount: 1,
      updatedAt: Date.now(),
    };
  } else if (pathname === '/api/music/for-you') {
    bodyObj = { tracks: MOCK_TRACKS, basedOn: ['Chrome Echo'], mode: 'wave', coldStart: false };
  } else if (pathname === '/api/music/search') {
    bodyObj = { tracks: MOCK_TRACKS, artists: [], playlists: [], provider: 'all' };
  } else if (pathname === '/api/music/suggest') {
    bodyObj = { suggestions: ['Midnight Signal'] };
  } else if (pathname === '/api/music/lyrics' || pathname === '/api/lyrics') {
    bodyObj = { found: false };
  } else if (pathname === '/api/music/metadata/batch') {
    bodyObj = { items: {}, pending: 0 };
  }

  const json = JSON.stringify(bodyObj);
  res.writeHead(200, {
    ...corsHeaders,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(json)),
  });
  if (method === 'HEAD') {
    res.end();
    return;
  }
  res.end(json);
}

function resolveRouteTarget(urlPath) {
  const [rawPath, rawQuery] = urlPath.split('?');
  let decoded;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return null;
  }

  const normalized = path.posix.normalize(decoded);
  if (normalized.includes('..')) return null;

  const rel = normalized.replace(/^\/+/, '');
  if (!rel) {
    const rootIndex = path.join(outDir, 'index.html');
    return fs.existsSync(rootIndex) ? { type: 'file', filePath: rootIndex } : null;
  }

  // Match Firebase Hosting trailingSlash: true behavior for directory routes (e.g. /about -> 301 /about/)
  const dirIndex = path.resolve(path.join(outDir, rel, 'index.html'));
  if (!decoded.endsWith('/') && dirIndex.startsWith(outDir)) {
    try {
      if (fs.statSync(dirIndex).isFile()) {
        const location = `${normalized}/${rawQuery ? `?${rawQuery}` : ''}`;
        return { type: 'redirect', location };
      }
    } catch {
      // Not a directory route; continue normal resolution
    }
  }

  const candidates = [
    path.join(outDir, rel),
    path.join(outDir, rel, 'index.html'),
    path.join(outDir, `${rel}.html`),
  ];

  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (!resolved.startsWith(outDir)) continue;
    try {
      const stat = fs.statSync(resolved);
      if (stat.isFile()) return { type: 'file', filePath: resolved };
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
  const parsedUrl = new URL(req.url || '/', `http://${host}:${port}`);
  if (enableMockApi && (parsedUrl.pathname.startsWith('/api/') || parsedUrl.pathname.startsWith('/__e2e/'))) {
    handleMockApiRequest(req, res, parsedUrl);
    return;
  }

  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  const target = resolveRouteTarget(req.url || '/');
  if (!target) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  if (target.type === 'redirect') {
    res.writeHead(301, {
      Location: target.location,
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-cache, must-revalidate',
    });
    res.end();
    return;
  }

  const filePath = target.filePath;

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
  console.log(`[E2E SERVER] Serving out/ at http://${host}:${port} (mockApi=${enableMockApi})`);
});

const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
