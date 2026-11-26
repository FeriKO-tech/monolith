// MONOLITH — Protected Admin Authentication Guard (Bearer Token + Timing-Safe Compare)
import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { corsJson } from './cors';
import { guardApiRequest, RATE_LIMITS } from './rateLimit';

export function verifyAdminRequest(req: NextRequest, scope: string): NextResponse | null {
  const blocked = guardApiRequest(req, scope, RATE_LIMITS.admin);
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
    return corsJson(
      { error: 'Unauthorized: missing Bearer token.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  const expectedDigest = crypto.createHash('sha256').update(configuredToken, 'utf8').digest();
  const providedDigest = crypto.createHash('sha256').update(providedToken, 'utf8').digest();

  if (!crypto.timingSafeEqual(expectedDigest, providedDigest)) {
    return corsJson(
      { error: 'Unauthorized: invalid admin token.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  return null;
}
