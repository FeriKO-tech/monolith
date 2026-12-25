import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { getRequestId, serverLog } from '@/lib/observability/serverLogger';
import { verifyFirebaseIdToken } from '@/lib/security/firebaseIdToken';
import { deleteUserAccountRecords } from '@/lib/usageStore';

function extractBearerToken(req: NextRequest): string {
  const header = req.headers.get('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || '';
}

function maskEmailForLog(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  const head = local.slice(0, 2);
  return `${head}***@${domain}`;
}

async function handleAccountDelete(req: NextRequest) {
  const startedAt = Date.now();
  const requestId = getRequestId(req);

  const blocked = guardApiRequest(req, 'account-delete', RATE_LIMITS.accountDelete);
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

  try {
    const deleted = await deleteUserAccountRecords(verification.claims.email);
    serverLog.info({
      event: 'account_data_deleted',
      requestId,
      route: '/api/account/delete',
      status: 200,
      durationMs: Date.now() - startedAt,
      meta: {
        uid: verification.claims.uid,
        emailMasked: maskEmailForLog(verification.claims.email),
        deletedUsageUsers: deleted.deletedUsageUsers,
        deletedUsageDaily: deleted.deletedUsageDaily,
        deletedAllowedEmails: deleted.deletedAllowedEmails,
      },
    });

    return corsJson(
      {
        ok: true,
        deleted: {
          usageUsers: deleted.deletedUsageUsers,
          usageDaily: deleted.deletedUsageDaily,
          allowedEmails: deleted.deletedAllowedEmails,
        },
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to delete account data.';
    serverLog.error({
      event: 'account_data_delete_failed',
      requestId,
      route: '/api/account/delete',
      status: 500,
      durationMs: Date.now() - startedAt,
      meta: { error: message },
    });
    return corsJson(
      { ok: false, error: message, requestId },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  return handleAccountDelete(req);
}

export async function DELETE(req: NextRequest) {
  return handleAccountDelete(req);
}
