// MONOLITH — User Feedback (Bug / Idea) -> Telegram Bot API Route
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
import { sendTelegramTextMessage } from '@/lib/telegramAlerts';
import { getRequestId, serverLog } from '@/lib/observability/serverLogger';
import { parseFeedbackBody } from '@/lib/validation/apiSchemas';

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const startedAt = Date.now();
  const requestId = getRequestId(req);

  const blocked = guardApiRequest(req, 'feedback', RATE_LIMITS.feedback, FIFTEEN_MINUTES_MS);
  if (blocked) return blocked;

  let body: unknown;
  try {
    body = await readJsonWithLimit<unknown>(req, REQUEST_BODY_LIMITS.standard);
  } catch (err) {
    if (isPayloadTooLargeError(err)) {
      return payloadTooLargeResponse(req, err.maxBytes);
    }
    return validationErrorResponse(req, 'Invalid JSON body', undefined, { includeOkFalse: true });
  }

  const parsed = parseFeedbackBody(body);
  if (!parsed.ok) {
    return validationErrorResponse(req, parsed.error, parsed.issues, { includeOkFalse: true });
  }

  const { category, message, contact, context } = parsed.data;
  const { platform, locale, userEmail, currentTrack, appVersion } = context;

  const header =
    category === 'bug'
      ? 'ECHOLITH Feedback [BUG REPORT]'
      : 'ECHOLITH Feedback [FEATURE IDEA]';

  const lines: string[] = [header, '', message];

  const metaLines: string[] = [];
  if (contact) metaLines.push(`Contact: ${contact}`);
  if (userEmail) metaLines.push(`Account: ${userEmail}`);
  if (platform || locale || appVersion) {
    const parts = [
      platform ? `Platform: ${platform}` : '',
      locale ? `Locale: ${locale.toUpperCase()}` : '',
      appVersion ? `v${appVersion}` : '',
    ].filter(Boolean);
    if (parts.length > 0) metaLines.push(parts.join(' | '));
  }
  if (currentTrack) metaLines.push(`Track: ${currentTrack}`);
  metaLines.push(`Time: ${new Date().toISOString()}`);

  if (metaLines.length > 0) {
    lines.push('', '---', ...metaLines);
  }

  const result = await sendTelegramTextMessage(lines.join('\n'));
  if (!result.ok) {
    const status = result.error?.includes('not configured') ? 503 : 502;
    serverLog.warn({
      event: 'feedback_delivery_failed',
      requestId,
      route: '/api/feedback',
      status,
      durationMs: Date.now() - startedAt,
      meta: { category, reason: result.error },
    });
    return corsJson(
      { ok: false, error: result.error || 'Failed to deliver feedback', requestId },
      { status },
      req
    );
  }

  serverLog.info({
    event: 'feedback_delivered',
    requestId,
    route: '/api/feedback',
    status: 200,
    durationMs: Date.now() - startedAt,
    meta: { category, platform: platform || undefined, userEmail: userEmail || undefined },
  });

  return corsJson({ ok: true }, { status: 200 }, req);
}
