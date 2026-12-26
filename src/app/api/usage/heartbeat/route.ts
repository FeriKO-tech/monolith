import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import {
  isPayloadTooLargeError,
  payloadTooLargeResponse,
  readTextWithLimit,
  REQUEST_BODY_LIMITS,
  validationErrorResponse,
} from '@/lib/requestGuard';
import { checkEmailAccess } from '@/lib/accessStore';
import { recordUsageHeartbeat } from '@/lib/usageStore';
import { getRequestId, serverLog } from '@/lib/observability/serverLogger';
import { extractBearerToken, verifyFirebaseIdToken } from '@/lib/security/firebaseIdToken';
import { parseUsageHeartbeatBody } from '@/lib/validation/apiSchemas';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const startedAt = Date.now();
  const requestId = getRequestId(req);

  const blocked = guardApiRequest(req, 'usage-heartbeat', RATE_LIMITS.usageHeartbeat);
  if (blocked) return blocked;

  const token = extractBearerToken(req);
  if (!token) {
    return corsJson(
      { error: 'Authorization Bearer token is required.', requestId },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  const verification = await verifyFirebaseIdToken(token);
  if (!verification.ok) {
    return corsJson(
      { error: verification.error, requestId },
      { status: verification.status, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  let rawText = '';
  try {
    rawText = await readTextWithLimit(req, REQUEST_BODY_LIMITS.standard);
  } catch (err) {
    if (isPayloadTooLargeError(err)) {
      return payloadTooLargeResponse(req, err.maxBytes);
    }
    return validationErrorResponse(req, 'Unable to read request body.');
  }

  let body: unknown;
  try {
    body = rawText ? JSON.parse(rawText) : null;
  } catch {
    return validationErrorResponse(req, 'Invalid JSON payload.');
  }

  const parsed = parseUsageHeartbeatBody(body);
  if (!parsed.ok) {
    return validationErrorResponse(req, parsed.error, parsed.issues);
  }

  const verifiedEmail = verification.claims.email;
  if (parsed.data.email && parsed.data.email !== verifiedEmail) {
    return corsJson(
      { error: 'Authenticated email does not match payload email.', requestId },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  const { displayName, photoUrl, deltaActiveSec, deltaListeningSec, tracksDelta, platform, newSession } =
    parsed.data;

  const access = await checkEmailAccess(verifiedEmail);
  if (!access.allowed) {
    return corsJson(
      { error: 'Access denied for this user.', requestId },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  try {
    const record = await recordUsageHeartbeat({
      email: verifiedEmail,
      displayName,
      photoUrl,
      deltaActiveSec,
      deltaListeningSec,
      tracksDelta,
      platform,
      newSession,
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
    serverLog.error({
      event: 'usage_heartbeat_failed',
      requestId,
      route: '/api/usage/heartbeat',
      status: 500,
      durationMs: Date.now() - startedAt,
      meta: { error: message, platform },
    });
    return corsJson(
      { error: message, requestId },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }
}
