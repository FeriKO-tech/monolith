import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import {
  isPayloadTooLargeError,
  payloadTooLargeResponse,
  readJsonWithLimit,
  REQUEST_BODY_LIMITS,
  validationErrorResponse,
} from '@/lib/requestGuard';
import { redeemInviteCode } from '@/lib/accessStore';
import { getRequestId, serverLog } from '@/lib/observability/serverLogger';
import { extractBearerToken, verifyFirebaseIdToken } from '@/lib/security/firebaseIdToken';
import { parseAccessRedeemBody } from '@/lib/validation/apiSchemas';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const startedAt = Date.now();
  const requestId = getRequestId(req);

  const blocked = guardApiRequest(req, 'access-redeem', RATE_LIMITS.accessRedeem);
  if (blocked) return blocked;

  const token = extractBearerToken(req);
  if (!token) {
    return corsJson(
      { ok: false, error: 'Authorization Bearer token is required.', requestId },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  const verification = await verifyFirebaseIdToken(token);
  if (!verification.ok) {
    return corsJson(
      { ok: false, error: verification.error, requestId },
      { status: verification.status, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  let body: unknown;
  try {
    body = await readJsonWithLimit<unknown>(req, REQUEST_BODY_LIMITS.standard);
  } catch (err) {
    if (isPayloadTooLargeError(err)) {
      return payloadTooLargeResponse(req, err.maxBytes);
    }
    return validationErrorResponse(req, 'Invalid JSON payload.', undefined, { includeOkFalse: true });
  }

  const parsed = parseAccessRedeemBody(body);
  if (!parsed.ok) {
    return validationErrorResponse(req, parsed.error, parsed.issues, { includeOkFalse: true });
  }

  const verifiedEmail = verification.claims.email;
  if (parsed.data.email && parsed.data.email !== verifiedEmail) {
    return corsJson(
      { ok: false, error: 'Authenticated email does not match invite redemption email.', requestId },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  const result = await redeemInviteCode(parsed.data.code, verifiedEmail);
  if (!result.ok) {
    serverLog.warn({
      event: 'invite_redeem_rejected',
      requestId,
      route: '/api/access/redeem',
      status: result.status,
      durationMs: Date.now() - startedAt,
      meta: { code: parsed.data.code, uid: verification.claims.uid, reason: result.error },
    });
    return corsJson(
      { ok: false, error: result.error || 'Failed to redeem invite.', requestId },
      { status: result.status, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  serverLog.info({
    event: 'invite_redeemed',
    requestId,
    route: '/api/access/redeem',
    status: 200,
    durationMs: Date.now() - startedAt,
    meta: { code: parsed.data.code, uid: verification.claims.uid, alreadyAllowed: Boolean(result.alreadyAllowed) },
  });

  return corsJson(
    {
      ok: true,
      allowed: true,
      email: result.email,
      alreadyAllowed: Boolean(result.alreadyAllowed),
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } },
    req
  );
}
