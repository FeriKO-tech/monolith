import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import {
  isPayloadTooLargeError,
  payloadTooLargeResponse,
  readTextWithLimit,
  REQUEST_BODY_LIMITS,
} from '@/lib/requestGuard';
import { checkEmailAccess, isValidEmailFormat, normalizeEmail } from '@/lib/accessStore';
import { recordUsageHeartbeat } from '@/lib/usageStore';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const blocked = guardApiRequest(req, 'usage-heartbeat', RATE_LIMITS.usageHeartbeat);
  if (blocked) return blocked;

  let rawText = '';
  try {
    rawText = await readTextWithLimit(req, REQUEST_BODY_LIMITS.standard);
  } catch (err) {
    if (isPayloadTooLargeError(err)) {
      return payloadTooLargeResponse(req, err.maxBytes);
    }
    return corsJson(
      { error: 'Unable to read request body.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  let body: unknown;
  try {
    body = rawText ? JSON.parse(rawText) : null;
  } catch {
    return corsJson(
      { error: 'Invalid JSON payload.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  if (!body || typeof body !== 'object') {
    return corsJson(
      { error: 'Malformed usage heartbeat payload.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  const payload = body as Record<string, unknown>;
  const email = normalizeEmail(typeof payload.email === 'string' ? payload.email : '');
  if (!email || !isValidEmailFormat(email)) {
    return corsJson(
      { error: 'Valid email address is required.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  const access = await checkEmailAccess(email);
  if (!access.allowed) {
    return corsJson(
      { error: 'Access denied for this user.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  try {
    const record = await recordUsageHeartbeat({
      email,
      displayName: typeof payload.displayName === 'string' ? payload.displayName : undefined,
      photoUrl: typeof payload.photoUrl === 'string' ? payload.photoUrl : undefined,
      deltaActiveSec: typeof payload.deltaActiveSec === 'number' ? payload.deltaActiveSec : Number(payload.deltaActiveSec),
      deltaListeningSec:
        typeof payload.deltaListeningSec === 'number'
          ? payload.deltaListeningSec
          : Number(payload.deltaListeningSec),
      tracksDelta: typeof payload.tracksDelta === 'number' ? payload.tracksDelta : Number(payload.tracksDelta),
      platform: typeof payload.platform === 'string' ? payload.platform : undefined,
      newSession: Boolean(payload.newSession),
    });

    return corsJson(
      {
        ok: true,
        recordedAt: record.lastSeenAt,
        sessionsCount: record.sessionsCount,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to store usage heartbeat.';
    return corsJson(
      { error: message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }
}
