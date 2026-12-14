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
  getSupportConfigSnapshot,
  getSupportStorePath,
  mutateSupportStore,
  SupporterTier,
} from '@/lib/supportStore';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const denied = verifyAdminRequest(req, 'admin-support');
  if (denied) return denied;

  const config = await getSupportConfigSnapshot();
  return corsJson(
    {
      ok: true,
      config,
      storePath: getSupportStorePath(),
    },
    {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    },
    req
  );
}

export async function POST(req: NextRequest) {
  const denied = verifyAdminRequest(req, 'admin-support');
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
    let config;
    if (action === 'updateConfig') {
      const patch =
        payload.patch && typeof payload.patch === 'object'
          ? (payload.patch as Record<string, unknown>)
          : payload;
      config = await mutateSupportStore({
        action: 'updateConfig',
        patch: {
          ...(patch.enabled !== undefined ? { enabled: Boolean(patch.enabled) } : {}),
          ...(patch.goalTitle !== undefined ? { goalTitle: String(patch.goalTitle) } : {}),
          ...(patch.goalDescription !== undefined
            ? { goalDescription: String(patch.goalDescription) }
            : {}),
          ...(patch.goalTitleI18n && typeof patch.goalTitleI18n === 'object'
            ? { goalTitleI18n: patch.goalTitleI18n as Record<string, string> }
            : {}),
          ...(patch.goalDescriptionI18n && typeof patch.goalDescriptionI18n === 'object'
            ? { goalDescriptionI18n: patch.goalDescriptionI18n as Record<string, string> }
            : {}),
          ...(patch.currentAmount !== undefined
            ? { currentAmount: Number(patch.currentAmount) }
            : {}),
          ...(patch.goalAmount !== undefined ? { goalAmount: Number(patch.goalAmount) } : {}),
          ...(patch.currency !== undefined ? { currency: String(patch.currency) } : {}),
          ...(patch.monobankJarUrl !== undefined
            ? { monobankJarUrl: String(patch.monobankJarUrl) }
            : {}),
          ...(patch.monobankBaseUrl !== undefined
            ? { monobankBaseUrl: String(patch.monobankBaseUrl) }
            : {}),
          ...(patch.tributeUrl !== undefined ? { tributeUrl: String(patch.tributeUrl) } : {}),
          ...(patch.kofiUrl !== undefined ? { kofiUrl: String(patch.kofiUrl) } : {}),
          ...(patch.usdtTrc20 !== undefined ? { usdtTrc20: String(patch.usdtTrc20) } : {}),
          ...(patch.tonAddress !== undefined ? { tonAddress: String(patch.tonAddress) } : {}),
          ...(patch.contactTelegram !== undefined
            ? { contactTelegram: String(patch.contactTelegram) }
            : {}),
          ...(patch.telegramChatUrl !== undefined
            ? { telegramChatUrl: String(patch.telegramChatUrl) }
            : {}),
        },
      });
    } else if (action === 'setSupporter') {
      const rawTier = typeof payload.tier === 'string' ? payload.tier : 'none';
      const tier: SupporterTier =
        rawTier === 'founder' ? 'founder' : rawTier === 'supporter' ? 'supporter' : 'none';
      config = await mutateSupportStore({
        action: 'setSupporter',
        email: typeof payload.email === 'string' ? payload.email : '',
        tier,
        note: typeof payload.note === 'string' ? payload.note : undefined,
      });
    } else {
      return corsJson(
        { error: `Unsupported support action: ${action || 'none'}` },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
        req
      );
    }

    return corsJson(
      {
        ok: true,
        config,
      },
      {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      },
      req
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Support update failed.';
    return corsJson(
      { error: message },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }
}

export async function PUT(req: NextRequest) {
  const denied = verifyAdminRequest(req, 'admin-support');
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
  const patch =
    payload.patch && typeof payload.patch === 'object'
      ? (payload.patch as Record<string, unknown>)
      : payload;

  try {
    const config = await mutateSupportStore({
      action: 'updateConfig',
      patch: {
        ...(patch.enabled !== undefined ? { enabled: Boolean(patch.enabled) } : {}),
        ...(patch.goalTitle !== undefined ? { goalTitle: String(patch.goalTitle) } : {}),
        ...(patch.goalDescription !== undefined
          ? { goalDescription: String(patch.goalDescription) }
          : {}),
        ...(patch.goalTitleI18n && typeof patch.goalTitleI18n === 'object'
          ? { goalTitleI18n: patch.goalTitleI18n as Record<string, string> }
          : {}),
        ...(patch.goalDescriptionI18n && typeof patch.goalDescriptionI18n === 'object'
          ? { goalDescriptionI18n: patch.goalDescriptionI18n as Record<string, string> }
          : {}),
        ...(patch.currentAmount !== undefined
          ? { currentAmount: Number(patch.currentAmount) }
          : {}),
        ...(patch.goalAmount !== undefined ? { goalAmount: Number(patch.goalAmount) } : {}),
        ...(patch.currency !== undefined ? { currency: String(patch.currency) } : {}),
        ...(patch.monobankJarUrl !== undefined
          ? { monobankJarUrl: String(patch.monobankJarUrl) }
          : {}),
        ...(patch.monobankBaseUrl !== undefined
          ? { monobankBaseUrl: String(patch.monobankBaseUrl) }
          : {}),
        ...(patch.tributeUrl !== undefined ? { tributeUrl: String(patch.tributeUrl) } : {}),
        ...(patch.kofiUrl !== undefined ? { kofiUrl: String(patch.kofiUrl) } : {}),
        ...(patch.usdtTrc20 !== undefined ? { usdtTrc20: String(patch.usdtTrc20) } : {}),
        ...(patch.tonAddress !== undefined ? { tonAddress: String(patch.tonAddress) } : {}),
        ...(patch.contactTelegram !== undefined
          ? { contactTelegram: String(patch.contactTelegram) }
          : {}),
        ...(patch.telegramChatUrl !== undefined
          ? { telegramChatUrl: String(patch.telegramChatUrl) }
          : {}),
      },
    });
    return corsJson(
      { ok: true, config },
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Support update failed.';
    return corsJson(
      { error: message },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }
}
