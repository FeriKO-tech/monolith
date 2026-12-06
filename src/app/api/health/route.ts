import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { ensureBackupSchedulerStarted } from '@/lib/telegramBackup';
import { warmLayer2ResolverOnce } from '@/lib/yt-stream-resolver';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'health', RATE_LIMITS.health);
  if (blocked) return blocked;

  ensureBackupSchedulerStarted();
  void warmLayer2ResolverOnce();

  return corsJson(
    {
      ok: true,
      service: 'monolith-node',
      ts: Date.now(),
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      },
    },
    req
  );
}
