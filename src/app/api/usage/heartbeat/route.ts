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
import { parseUsageHeartbeatBody } from '@/lib/validation/apiSchemas';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const startedAt = Date.now();
  const requestId = getRequestId(req);

  const blocked = guardApiRequest(req, 'usage-heartbeat', RATE_LIMITS.usageHeartbeat);
  if (blocked) return blocked;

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

  const { email, displayName, photoUrl, deltaActiveSec, deltaListeningSec, tracksDelta, platform, newSession } =
    parsed.data;

  const access = await checkEmailAccess(email);
  if (!access.allowed) {
    return corsJson(
      { error: 'Access denied for this user.', requestId },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  try {
    const record = await recordUsageHeartbeat({
      email,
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
