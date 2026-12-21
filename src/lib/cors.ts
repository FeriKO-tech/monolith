// MONOLITH — Strict CORS Helper for Static Hosting & Home Stream Node
import { NextRequest, NextResponse } from 'next/server';
import { recordHttpError5xx } from './observability/metrics';
import { getRequestId } from './observability/serverLogger';

const DEFAULT_ALLOWED_ORIGINS = [
  'https://echolith.web.app',
  'https://echolith.firebaseapp.com',
  'https://monolith-audio.web.app',
  'https://monolith-audio.firebaseapp.com',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://tauri.localhost',
  'https://tauri.localhost',
  'tauri://localhost',
  'https://localhost',
  'http://localhost',
  'capacitor://localhost',
];

interface CachedOriginsState {
  envValue: string;
  origins: Set<string>;
}

const globalCorsStore = globalThis as typeof globalThis & {
  __monolithAllowedOrigins?: CachedOriginsState;
};

function getAllowedOriginsSet(): Set<string> {
  const rawEnv = process.env.ALLOWED_ORIGINS ?? '';
  const cached = globalCorsStore.__monolithAllowedOrigins;
  if (cached && cached.envValue === rawEnv) {
    return cached.origins;
  }

  const next = new Set<string>(DEFAULT_ALLOWED_ORIGINS);
  for (const part of rawEnv.split(',')) {
    const normalized = part.trim().replace(/\/+$/, '');
    // Reject empty entries and wildcards so ALLOWED_ORIGINS can never accidentally open '*'
    if (!normalized || normalized === '*') continue;
    next.add(normalized);
  }

  globalCorsStore.__monolithAllowedOrigins = {
    envValue: rawEnv,
    origins: next,
  };
  return next;
}

export function getRequestOrigin(req?: NextRequest | Request): string | null {
  const raw = req?.headers?.get('origin')?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, '') || null;
}

export function isOriginAllowed(origin: string | null): boolean {
  // Missing Origin (local curl, Docker healthcheck, server calls, direct <audio>) is allowed
  if (!origin) return true;
  return getAllowedOriginsSet().has(origin);
}

export function getCorsHeaders(req?: NextRequest | Request): Record<string, string> {
  const origin = getRequestOrigin(req);
  const headers: Record<string, string> = {
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Range, X-Request-Id',
    'Access-Control-Expose-Headers':
      'Content-Length, Content-Range, Accept-Ranges, Retry-After, X-Request-Id, X-Audio-Bytes, X-Track-Duration, X-Stream-Fallback, X-Cache, X-ForYou-Cache, X-Search-Cache, X-Search-Time-Ms, X-Search-Debug',
    'Access-Control-Max-Age': '86400',
  };

  if (origin && isOriginAllowed(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }

  if (req) {
    headers['X-Request-Id'] = getRequestId(req);
  }

  return headers;
}

/**
 * Enforce strict CORS origin validation on incoming API requests.
 * Returns a 403 Forbidden response without Access-Control-Allow-Origin if an unrecognized Origin is supplied.
 */
export function enforceCors(req?: NextRequest | Request): NextResponse | null {
  const origin = getRequestOrigin(req);
  if (origin && !isOriginAllowed(origin)) {
    const requestId = getRequestId(req);
    return NextResponse.json(
      { error: 'Origin not allowed', requestId },
      {
        status: 403,
        headers: {
          Vary: 'Origin',
          'X-Request-Id': requestId,
        },
      }
    );
  }
  return null;
}

export function withCors(res: NextResponse, req?: NextRequest): NextResponse {
  const headers = getCorsHeaders(req);
  for (const [key, value] of Object.entries(headers)) {
    res.headers.set(key, value);
  }
  if (!res.headers.has('X-Request-Id')) {
    res.headers.set('X-Request-Id', getRequestId(req));
  }
  return res;
}

export function corsJson(data: unknown, init?: ResponseInit, req?: NextRequest): NextResponse {
  if (typeof init?.status === 'number' && init.status >= 500) {
    recordHttpError5xx();
  }
  const res = NextResponse.json(data, init);
  return withCors(res, req);
}

export function corsOptionsResponse(req?: NextRequest): NextResponse {
  const origin = getRequestOrigin(req);
  if (origin && !isOriginAllowed(origin)) {
    return new NextResponse(null, {
      status: 403,
      headers: {
        Vary: 'Origin',
      },
    });
  }

  return new NextResponse(null, {
    status: 204,
    headers: getCorsHeaders(req),
  });
}
