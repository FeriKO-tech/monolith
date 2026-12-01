// MONOLITH — User Feedback (Bug / Idea) -> Telegram Bot API Route
import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import {
  isPayloadTooLargeError,
  payloadTooLargeResponse,
  readJsonWithLimit,
  REQUEST_BODY_LIMITS,
} from '@/lib/requestGuard';
import { sendTelegramTextMessage } from '@/lib/telegramAlerts';

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

interface FeedbackContextPayload {
  platform?: string;
  locale?: string;
  userEmail?: string;
  currentTrack?: string;
  appVersion?: string;
}

interface FeedbackRequestBody {
  category?: string;
  message?: string;
  contact?: string;
  context?: FeedbackContextPayload;
}

function clampString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const blocked = guardApiRequest(req, 'feedback', RATE_LIMITS.feedback, FIFTEEN_MINUTES_MS);
  if (blocked) return blocked;

  let body: FeedbackRequestBody;
  try {
    body = await readJsonWithLimit<FeedbackRequestBody>(req, REQUEST_BODY_LIMITS.standard);
  } catch (err) {
    if (isPayloadTooLargeError(err)) {
      return payloadTooLargeResponse(req, err.maxBytes);
    }
    return corsJson({ ok: false, error: 'Invalid JSON body' }, { status: 400 }, req);
  }

  const category = body?.category === 'idea' ? 'idea' : 'bug';
  const message = clampString(body?.message, 1500);
  if (message.length < 5) {
    return corsJson(
      { ok: false, error: 'Message must be between 5 and 1500 characters' },
      { status: 400 },
      req
    );
  }

  const contact = clampString(body?.contact, 120);
  const ctx = body?.context && typeof body.context === 'object' ? body.context : undefined;
  const platform = clampString(ctx?.platform, 40);
  const locale = clampString(ctx?.locale, 12);
  const userEmail = clampString(ctx?.userEmail, 120);
  const currentTrack = clampString(ctx?.currentTrack, 180);
  const appVersion = clampString(ctx?.appVersion, 24);

  const header =
    category === 'bug'
      ? '🐞 MONOLITH Feedback — BUG REPORT'
      : '💡 MONOLITH Feedback — FEATURE IDEA';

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
    return corsJson(
      { ok: false, error: result.error || 'Failed to deliver feedback' },
      { status },
      req
    );
  }

  return corsJson({ ok: true }, { status: 200 }, req);
}
