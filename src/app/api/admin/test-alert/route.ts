import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { verifyAdminRequest } from '@/lib/adminAuth';
import { isTelegramConfigured, sendTestTelegramAlert } from '@/lib/telegramAlerts';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const denied = verifyAdminRequest(req, 'admin-test-alert');
  if (denied) return denied;

  if (!isTelegramConfigured()) {
    return corsJson(
      {
        ok: false,
        error: 'Telegram Alerts are not configured. Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in the node environment.',
      },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  const result = await sendTestTelegramAlert();
  if (!result.ok) {
    return corsJson(
      {
        ok: false,
        error: result.error || 'Telegram API failed to send test message.',
      },
      { status: 502, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  return corsJson(
    {
      ok: true,
      message: 'Test alert delivered to Telegram.',
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } },
    req
  );
}
