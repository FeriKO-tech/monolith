import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { verifyAdminRequest } from '@/lib/adminAuth';
import {
  isPayloadTooLargeError,
  payloadTooLargeResponse,
  readJsonWithLimit,
  REQUEST_BODY_LIMITS,
  validationErrorResponse,
} from '@/lib/requestGuard';
import {
  getAccessStoreSnapshot,
  getAccessStorePath,
  getSuperAdminEmails,
  mutateAccessStore,
} from '@/lib/accessStore';
import { getRequestId, serverLog } from '@/lib/observability/serverLogger';
import { parseAdminAccessBody } from '@/lib/validation/apiSchemas';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const denied = verifyAdminRequest(req, 'admin-access');
  if (denied) return denied;

  const store = await getAccessStoreSnapshot();

  return corsJson(
    {
      ok: true,
      ...store,
      superAdminEmails: getSuperAdminEmails(),
      storePath: getAccessStorePath(),
    },
    {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    },
    req
  );
}

export async function POST(req: NextRequest) {
  const startedAt = Date.now();
  const requestId = getRequestId(req);

  const denied = verifyAdminRequest(req, 'admin-access');
  if (denied) return denied;

  let body: unknown;
  try {
    body = await readJsonWithLimit<unknown>(req, REQUEST_BODY_LIMITS.standard);
  } catch (err) {
    if (isPayloadTooLargeError(err)) {
      return payloadTooLargeResponse(req, err.maxBytes);
    }
    return validationErrorResponse(req, 'Invalid JSON payload.');
  }

  const parsed = parseAdminAccessBody(body);
  if (!parsed.ok) {
    return validationErrorResponse(req, parsed.error, parsed.issues);
  }

  try {
    const result = await mutateAccessStore(parsed.data);

    serverLog.info({
      event: 'admin_access_mutated',
      requestId,
      route: '/api/admin/access',
      status: 200,
      durationMs: Date.now() - startedAt,
      meta: { action: parsed.data.action },
    });

    return corsJson(
      {
        ok: true,
        ...result.store,
        superAdminEmails: getSuperAdminEmails(),
        ...(result.createdInvite ? { createdInvite: result.createdInvite } : {}),
      },
      {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      },
      req
    );
  } catch (err) {
    return corsJson(
      {
        error: err instanceof Error ? err.message : 'Failed to update access store.',
        requestId,
      },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }
}
