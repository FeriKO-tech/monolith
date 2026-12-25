// MONOLITH — Admin Endpoint: Manual Data Backup to Telegram
import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { verifyAdminRequest } from '@/lib/adminAuth';
import {
  ensureBackupSchedulerStarted,
  sendDataBackupToTelegram,
} from '@/lib/telegramBackup';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const denied = verifyAdminRequest(req, 'admin-backup');
  if (denied) return denied;

  ensureBackupSchedulerStarted();
  const result = await sendDataBackupToTelegram({ manual: true });
  if (!result.ok) {
    const status = result.error?.includes('not configured') ? 503 : 500;
    return corsJson(
      { ok: false, error: result.error || 'Backup failed' },
      { status },
      req
    );
  }

  return corsJson(
    {
      ok: true,
      filename: result.filename,
      sizeBytes: result.sizeBytes,
      sentAt: result.sentAt,
      includedFiles: result.includedFiles,
      encrypted: Boolean(result.encrypted),
    },
    { status: 200 },
    req
  );
}
