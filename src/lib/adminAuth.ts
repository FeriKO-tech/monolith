// MONOLITH — Protected Admin Authentication Guard (Bearer Token + Timing-Safe Compare + Brute-Force Alert)
import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { corsJson } from './cors';
import { getClientIp, guardApiRequest, RATE_LIMITS } from './rateLimit';
import { notifyTelegramAlert } from './telegramAlerts';

const UNIFIED_ADMIN_SCOPE = 'admin-auth';
const ADMIN_FAIL_WINDOW_MS = 60_000;
const ADMIN_FAIL_ALERT_THRESHOLD = 5;
const ADMIN_FAIL_ALERT_COOLDOWN_MS = 10 * 60_000;
const MAX_TRACKED_FAIL_IPS = 500;

interface AdminFailRecord {
  timestamps: number[];
  alertedAt: number;
}

const globalAdminFailStore = globalThis as typeof globalThis & {
  __monolithAdminAuthFailures?: Map<string, AdminFailRecord>;
};

function recordAdminAuthFailure(req: NextRequest, routeHint: string): void {
  if (!globalAdminFailStore.__monolithAdminAuthFailures) {
    globalAdminFailStore.__monolithAdminAuthFailures = new Map();
  }
  const map = globalAdminFailStore.__monolithAdminAuthFailures;
  const now = Date.now();
  const cutoff = now - ADMIN_FAIL_WINDOW_MS;
  const ip = getClientIp(req);

  if (map.size > MAX_TRACKED_FAIL_IPS) {
    for (const [k, rec] of map.entries()) {
      rec.timestamps = rec.timestamps.filter((ts) => ts > cutoff);
      if (rec.timestamps.length === 0) map.delete(k);
    }
    while (map.size > MAX_TRACKED_FAIL_IPS) {
      const oldest = map.keys().next().value;
      if (!oldest) break;
      map.delete(oldest);
    }
  }

  const existing = map.get(ip) || { timestamps: [], alertedAt: 0 };
  existing.timestamps = existing.timestamps.filter((ts) => ts > cutoff);
  existing.timestamps.push(now);
  map.delete(ip);
  map.set(ip, existing);

  if (
    existing.timestamps.length >= ADMIN_FAIL_ALERT_THRESHOLD &&
    now - existing.alertedAt >= ADMIN_FAIL_ALERT_COOLDOWN_MS
  ) {
    existing.alertedAt = now;
    const message =
      `🚨 MONOLITH Security: возможный брутфорс Node Admin API\n` +
      `IP: ${ip}\n` +
      `Ошибок 401 за 1 мин: ${existing.timestamps.length}\n` +
      `Маршрут: ${routeHint || 'admin'}`;
    void notifyTelegramAlert('admin_bruteforce', message, ADMIN_FAIL_ALERT_COOLDOWN_MS);
  }
}

export function verifyAdminRequest(req: NextRequest, scope = UNIFIED_ADMIN_SCOPE): NextResponse | null {
  // Unified rate-limit scope across all admin routes so 7 endpoints cannot multiply quota by 7x
  const blocked = guardApiRequest(req, UNIFIED_ADMIN_SCOPE, RATE_LIMITS.admin);
  if (blocked) return blocked;

  const configuredToken = process.env.MONOLITH_ADMIN_TOKEN?.trim() || '';
  if (!configuredToken) {
    return corsJson(
      { error: 'Node admin API is disabled (MONOLITH_ADMIN_TOKEN is not configured).' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  const authHeader = req.headers.get('authorization')?.trim() || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const providedToken = match?.[1]?.trim() || '';

  if (!providedToken) {
    recordAdminAuthFailure(req, scope);
    return corsJson(
      { error: 'Unauthorized: missing Bearer token.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  const expectedDigest = crypto.createHash('sha256').update(configuredToken, 'utf8').digest();
  const providedDigest = crypto.createHash('sha256').update(providedToken, 'utf8').digest();

  if (!crypto.timingSafeEqual(expectedDigest, providedDigest)) {
    recordAdminAuthFailure(req, scope);
    return corsJson(
      { error: 'Unauthorized: invalid admin token.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  return null;
}
