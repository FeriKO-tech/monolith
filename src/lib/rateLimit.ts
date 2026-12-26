// MONOLITH — Lightweight Sliding-Window IP Rate Limiter (globalThis-backed)
import net from 'node:net';
import { NextRequest, NextResponse } from 'next/server';
import { corsJson, enforceCors } from './cors';

export const RATE_LIMITS = {
  search: 45,
  resolveTrack: 45,
  suggest: 45,
  artist: 30,
  album: 30,
  forYou: 15,
  recommend: 20,
  stream: 180,
  hlsSegment: 360,
  prefetch: 20,
  playlist: 12,
  lyrics: 30,
  health: 120,
  admin: 20,
  accessCheck: 12,
  accessRedeem: 10,
  usageHeartbeat: 20,
  importSpotify: 10,
  importSoundcloud: 15,
  supportConfig: 40,
  feedback: 3,
  lyricsTranslate: 20,
  scrobble: 60,
  metadataBatch: 30,
  shareOgOembed: 30,
  videoClip: 30,
  recognize: 6,
  transcribe: 6,
  cspReport: 30,
  accountDelete: 5,
} as const;

interface RateLimitEntry {
  timestamps: number[];
  lastSeen: number;
}

interface RateLimitStore {
  entries: Map<string, RateLimitEntry>;
  lastPruneAt: number;
}

const DEFAULT_WINDOW_MS = 60_000;
const STALE_BUCKET_MS = 5 * 60_000;
const PRUNE_INTERVAL_MS = 120_000;
const SIZE_PRUNE_COOLDOWN_MS = 10_000;
const MAX_IP_LENGTH = 45;
const SOFT_MAX_BUCKETS = 2000;
const HARD_MAX_BUCKETS = 4000;

const globalRateStore = globalThis as typeof globalThis & {
  __monolithRateLimit?: RateLimitStore;
};

function getRateLimitStore(): RateLimitStore {
  if (!globalRateStore.__monolithRateLimit) {
    globalRateStore.__monolithRateLimit = {
      entries: new Map<string, RateLimitEntry>(),
      lastPruneAt: Date.now(),
    };
  }
  return globalRateStore.__monolithRateLimit;
}

function isLoopbackIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!normalized) return true;
  if (normalized === '::1' || normalized === 'localhost') return true;
  if (normalized.startsWith('127.')) return true;
  if (normalized.startsWith('::ffff:127.')) return true;
  return false;
}

function extractValidIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let cleaned = raw.trim();
  if (!cleaned || cleaned.length > 64) return null;
  if (cleaned.startsWith('[')) {
    const closeIdx = cleaned.indexOf(']');
    if (closeIdx > 1) {
      cleaned = cleaned.slice(1, closeIdx);
    }
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(cleaned)) {
    cleaned = cleaned.slice(0, cleaned.lastIndexOf(':'));
  }
  if (cleaned.length > MAX_IP_LENGTH) return null;
  return net.isIP(cleaned) !== 0 ? cleaned : null;
}

export function getClientIp(req: NextRequest | Request): string {
  // 1) Explicit opt-in header overwritten by Caddy (see deploy/Caddyfile.example).
  //    Ignored unless TRUST_CADDY_CLIENT_IP_HEADER=1 so spoofed headers cannot bypass limits.
  if (process.env.TRUST_CADDY_CLIENT_IP_HEADER === '1') {
    const caddyIp = extractValidIp(req.headers.get('x-monolith-client-ip'));
    if (caddyIp) return caddyIp;
  }

  // 2) Rightmost non-loopback IP in X-Forwarded-For (appended by Caddy from real TCP peer;
  //    leftmost entries and unstripped X-Real-Ip headers can be forged by clients)
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const parts = forwarded
      .split(',')
      .map((part) => extractValidIp(part))
      .filter((ip): ip is string => Boolean(ip));
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      if (!isLoopbackIp(parts[i])) {
        return parts[i];
      }
    }
    if (parts.length > 0) {
      return parts[parts.length - 1];
    }
  }

  // 3) Fallback to X-Real-Ip only when X-Forwarded-For is absent
  const realIp = extractValidIp(req.headers.get('x-real-ip'));
  if (realIp) return realIp;

  return '127.0.0.1';
}

function pruneStoreIfNeeded(store: RateLimitStore, now: number): void {
  const elapsed = now - store.lastPruneAt;
  const needsTimePrune = elapsed >= PRUNE_INTERVAL_MS;
  const needsSizePrune =
    store.entries.size > SOFT_MAX_BUCKETS && elapsed >= SIZE_PRUNE_COOLDOWN_MS;
  const needsHardTrim = store.entries.size > HARD_MAX_BUCKETS;
  if (!needsTimePrune && !needsSizePrune && !needsHardTrim) return;

  if (needsTimePrune || needsSizePrune) {
    store.lastPruneAt = now;
    const expireBefore = now - STALE_BUCKET_MS;

    for (const [key, entry] of store.entries.entries()) {
      if (entry.lastSeen < expireBefore || entry.timestamps.length === 0) {
        store.entries.delete(key);
      }
    }
  }

  while (store.entries.size > HARD_MAX_BUCKETS) {
    const oldestKey = store.entries.keys().next().value;
    if (!oldestKey) break;
    store.entries.delete(oldestKey);
  }
}

export function checkRateLimit(
  req: NextRequest,
  scope: string,
  maxRequests: number,
  windowMs: number = DEFAULT_WINDOW_MS
): NextResponse | null {
  const now = Date.now();
  const store = getRateLimitStore();
  pruneStoreIfNeeded(store, now);

  const ip = getClientIp(req);
  const key = `${scope}:${ip}`;
  const cutoff = now - windowMs;

  let entry = store.entries.get(key);
  if (!entry) {
    entry = { timestamps: [], lastSeen: now };
  } else {
    // Refresh insertion order for LRU eviction if memory ceiling is reached
    store.entries.delete(key);
    entry.timestamps = entry.timestamps.filter((ts) => ts > cutoff);
    entry.lastSeen = now;
  }

  if (entry.timestamps.length >= maxRequests) {
    const oldest = entry.timestamps[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    store.entries.set(key, entry);

    return corsJson(
      {
        error: 'Rate limit exceeded. Please slow down.',
        retryAfter: retryAfterSec,
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(retryAfterSec),
          'Cache-Control': 'no-store',
        },
      },
      req
    );
  }

  entry.timestamps.push(now);
  store.entries.set(key, entry);
  return null;
}

/**
 * Non-consuming read-only rate-limit check used by lightweight HEAD diagnostics so
 * probing after a 429 never consumes an extra slot or extends the block window.
 */
export function peekRateLimit(
  req: NextRequest,
  scope: string,
  maxRequests: number,
  windowMs: number = DEFAULT_WINDOW_MS
): NextResponse | null {
  const now = Date.now();
  const store = getRateLimitStore();
  const ip = getClientIp(req);
  const key = `${scope}:${ip}`;
  const entry = store.entries.get(key);
  if (!entry) return null;

  const cutoff = now - windowMs;
  const active = entry.timestamps.filter((ts) => ts > cutoff);
  if (active.length < maxRequests) {
    return null;
  }

  const oldest = active[0] ?? now;
  const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
  return corsJson(
    {
      error: 'Rate limit exceeded. Please slow down.',
      retryAfter: retryAfterSec,
    },
    {
      status: 429,
      headers: {
        'Retry-After': String(retryAfterSec),
        'Cache-Control': 'no-store',
      },
    },
    req
  );
}

/**
 * Combined strict CORS + IP sliding-window rate-limit guard for API route handlers.
 */
export function guardApiRequest(
  req: NextRequest,
  scope: string,
  maxRequests: number,
  windowMs: number = DEFAULT_WINDOW_MS
): NextResponse | null {
  const corsError = enforceCors(req);
  if (corsError) return corsError;
  return checkRateLimit(req, scope, maxRequests, windowMs);
}
