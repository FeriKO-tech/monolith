#!/usr/bin/env node
/**
 * ECHOLITH — Production Standalone Server Entrypoint with Exact HTTP Content-Length Framing
 *
 * Next.js 16 App Router's `sendResponse` unconditionally strips `Content-Length` from Route
 * Handlers (`FORBIDDEN_HEADERS = ['content-length', 'content-encoding', 'transfer-encoding']`),
 * forcing `Transfer-Encoding: chunked` on every `/api/music/stream` `206 Partial Content` response.
 * Older / stricter iOS AppleCoreMedia builds reject chunked 206 responses outright (no audio plays),
 * and newer iOS versions split playback into 15-20 separate 160 KB Range reconnects.
 *
 * This lightweight (~0 MB extra process) same-process HTTP framing proxy runs Next.js's built-in
 * `server.js` on internal loopback (`127.0.0.1:INTERNAL_PORT`), binds the public `PORT` (default 3000),
 * and restores the exact `Content-Length` header whenever `/api/music/stream` emits
 * `X-Stream-Content-Length` — removing `Transfer-Encoding: chunked` while streaming zero-buffer.
 */
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appDir = path.resolve(__dirname, '..');

const publicPort = Number.parseInt(process.env.PORT || '3000', 10) || 3000;
const publicHost = process.env.HOSTNAME || '0.0.0.0';
const internalPort = Number.parseInt(process.env.NEXT_INTERNAL_PORT || '', 10) || (publicPort === 3001 ? 3002 : 3001);

// Boot Next.js standalone server in the same process on loopback internalPort
process.env.PORT = String(internalPort);
process.env.HOSTNAME = '127.0.0.1';

const require = createRequire(import.meta.url);
require(path.join(appDir, 'server.js'));

const upstreamAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 15_000,
  maxSockets: 128,
  maxFreeSockets: 16,
});

function parseValidContentLength(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < 0) return null;
  return trimmed;
}

const server = http.createServer((clientReq, clientRes) => {
  const proxyHeaders = { ...clientReq.headers };
  // Never advertise hop-by-hop connection close issues across loopback
  delete proxyHeaders['proxy-connection'];

  let upstreamFinished = false;
  let clientClosed = false;

  const proxyReq = http.request(
    {
      hostname: '127.0.0.1',
      port: internalPort,
      path: clientReq.url || '/',
      method: clientReq.method || 'GET',
      headers: proxyHeaders,
      agent: upstreamAgent,
    },
    (proxyRes) => {
      if (clientClosed || clientRes.destroyed) {
        proxyRes.destroy();
        return;
      }

      const outHeaders = { ...proxyRes.headers };
      const exactLen = parseValidContentLength(
        Array.isArray(outHeaders['x-stream-content-length'])
          ? outHeaders['x-stream-content-length'][0]
          : outHeaders['x-stream-content-length']
      );

      // Remove internal bridge header before forwarding to Caddy / clients
      delete outHeaders['x-stream-content-length'];

      const statusCode = proxyRes.statusCode || 200;
      const isNoBodyStatus = statusCode === 204 || statusCode === 304 || clientReq.method === 'HEAD';

      const rawEncoding = Array.isArray(outHeaders['content-encoding'])
        ? outHeaders['content-encoding'][0]
        : outHeaders['content-encoding'];
      const normalizedEncoding =
        typeof rawEncoding === 'string' ? rawEncoding.trim().toLowerCase() : '';

      if (exactLen !== null && (!normalizedEncoding || normalizedEncoding === 'identity')) {
        delete outHeaders['transfer-encoding'];
        outHeaders['content-length'] = exactLen;
      }

      clientRes.writeHead(statusCode, proxyRes.statusMessage, outHeaders);

      if (isNoBodyStatus) {
        proxyRes.resume();
        clientRes.end();
        upstreamFinished = true;
        return;
      }

      proxyRes.on('end', () => {
        upstreamFinished = true;
      });

      proxyRes.on('error', () => {
        if (!clientRes.destroyed) {
          clientRes.destroy();
        }
      });

      proxyRes.pipe(clientRes);
    }
  );

  proxyReq.on('error', (err) => {
    if (clientClosed || clientRes.destroyed) return;
    if (!clientRes.headersSent) {
      const isBooting = err && (err.code === 'ECONNREFUSED' || err.code === 'ECONNRESET');
      clientRes.writeHead(isBooting ? 503 : 502, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        ...(isBooting ? { 'retry-after': '1' } : {}),
      });
      clientRes.end(
        JSON.stringify({
          error: isBooting ? 'Stream node starting up' : 'Upstream proxy error',
        })
      );
    } else {
      clientRes.destroy();
    }
  });

  // Propagate client disconnect immediately to Next.js so req.signal aborts upstream fetches
  const abortUpstream = () => {
    clientClosed = true;
    if (!upstreamFinished && !proxyReq.destroyed) {
      proxyReq.destroy();
    }
  };
  clientReq.on('aborted', abortUpstream);
  clientRes.on('close', () => {
    if (!clientRes.writableEnded) {
      abortUpstream();
    }
  });

  if (clientReq.method === 'GET' || clientReq.method === 'HEAD' || clientReq.method === 'OPTIONS') {
    proxyReq.end();
  } else {
    clientReq.pipe(proxyReq);
  }
});

// Keep long-running audio streams alive cleanly without premature idle teardown
server.keepAliveTimeout = 65_000;
server.headersTimeout = 70_000;
server.requestTimeout = 0;

server.listen(publicPort, publicHost, () => {
  console.log(
    `[SERVER ENTRY] Framing proxy listening on http://${publicHost}:${publicPort} -> internal 127.0.0.1:${internalPort}`
  );
});

const shutdown = () => {
  server.close(() => {
    upstreamAgent.destroy();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5_000).unref();
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
