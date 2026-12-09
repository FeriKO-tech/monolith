import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import {
  isPayloadTooLargeError,
  payloadTooLargeResponse,
  readJsonWithLimit,
  REQUEST_BODY_LIMITS,
} from '@/lib/requestGuard';
import { redeemInviteCode } from '@/lib/accessStore';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const blocked = guardApiRequest(req, 'access-redeem', RATE_LIMITS.accessRedeem);
  if (blocked) return blocked;

  let body: unknown;
  try {
    body = await readJsonWithLimit<unknown>(req, REQUEST_BODY_LIMITS.standard);
  } catch (err) {
    if (isPayloadTooLargeError(err)) {
      return payloadTooLargeResponse(req, err.maxBytes);
    }
    return corsJson(
      { ok: false, error: 'Invalid JSON payload.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  const code =
    body && typeof body === 'object' && typeof (body as { code?: unknown }).code === 'string'
      ? (body as { code: string }).code
      : '';
  const email =
    body && typeof body === 'object' && typeof (body as { email?: unknown }).email === 'string'
      ? (body as { email: string }).email
      : '';

  const result = await redeemInviteCode(code, email);
  if (!result.ok) {
    return corsJson(
      { ok: false, error: result.error || 'Failed to redeem invite.' },
      { status: result.status, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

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
