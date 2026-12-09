import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { verifyAdminRequest } from '@/lib/adminAuth';
import {
  isPayloadTooLargeError,
  payloadTooLargeResponse,
  readJsonWithLimit,
  REQUEST_BODY_LIMITS,
} from '@/lib/requestGuard';
import {
  getAccessStoreSnapshot,
  getAccessStorePath,
  getSuperAdminEmails,
  mutateAccessStore,
} from '@/lib/accessStore';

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
  const denied = verifyAdminRequest(req, 'admin-access');
  if (denied) return denied;

  let body: unknown;
  try {
    body = await readJsonWithLimit<unknown>(req, REQUEST_BODY_LIMITS.standard);
  } catch (err) {
    if (isPayloadTooLargeError(err)) {
      return payloadTooLargeResponse(req, err.maxBytes);
    }
    return corsJson(
      { error: 'Invalid JSON payload.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  if (!body || typeof body !== 'object') {
    return corsJson(
      { error: 'Malformed request body.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  const payload = body as Record<string, unknown>;
  const action = typeof payload.action === 'string' ? payload.action : '';

  try {
    let result;
    switch (action) {
      case 'addEmail':
        result = await mutateAccessStore({
          action: 'addEmail',
          email: typeof payload.email === 'string' ? payload.email : '',
        });
        break;
      case 'removeEmail':
        result = await mutateAccessStore({
          action: 'removeEmail',
          email: typeof payload.email === 'string' ? payload.email : '',
        });
        break;
      case 'setOpenAccess':
        result = await mutateAccessStore({
          action: 'setOpenAccess',
          openAccess: Boolean(payload.openAccess),
        });
        break;
      case 'createInvite': {
        const rawMax = payload.maxUses;
        const maxUses =
          rawMax === null || rawMax === undefined ? 1 : Number(rawMax);
        const expiresAt =
          typeof payload.expiresAt === 'number' && Number.isFinite(payload.expiresAt)
            ? payload.expiresAt
            : null;
        result = await mutateAccessStore({
          action: 'createInvite',
          label: typeof payload.label === 'string' ? payload.label : undefined,
          maxUses,
          expiresAt,
        });
        break;
      }
      case 'deleteInvite':
        result = await mutateAccessStore({
          action: 'deleteInvite',
          code: typeof payload.code === 'string' ? payload.code : '',
        });
        break;
      default:
        return corsJson(
          { error: `Unsupported access action: ${action || 'none'}` },
          { status: 400, headers: { 'Cache-Control': 'no-store' } },
          req
        );
    }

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
      { error: err instanceof Error ? err.message : 'Failed to update access store.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }
}
