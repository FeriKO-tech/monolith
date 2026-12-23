import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { ensureBackupSchedulerStarted } from '@/lib/telegramBackup';
import { warmLayer2ResolverOnce } from '@/lib/yt-stream-resolver';
import { warmYtDlpDaemonOnce } from '@/lib/ytdlp';
import { isYtProxyEnabled } from '@/lib/ytProxy';
import { warmSoundCloudClientIdOnce } from '@/lib/soundcloud';
import { isServerShuttingDown } from '@/lib/observability/shutdown';
import { listMusicSourceHealth } from '@/lib/music/musicSource';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'health', RATE_LIMITS.health);
  if (blocked) return blocked;

  if (isServerShuttingDown()) {
    return corsJson(
      {
        ok: false,
        service: 'monolith-node',
        status: 'draining',
        ts: Date.now(),
      },
      {
        status: 503,
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          'Retry-After': '1',
        },
      },
      req
    );
  }

  ensureBackupSchedulerStarted();
  if (isYtProxyEnabled()) {
    void warmLayer2ResolverOnce();
  } else {
    void warmYtDlpDaemonOnce();
  }
  void warmSoundCloudClientIdOnce();

  const breakerHealth = listMusicSourceHealth();
  const providerBreakers = Object.fromEntries(
    Object.entries(breakerHealth).map(([id, snap]) => [
      id,
      {
        state: snap.state,
        consecutiveFailures: snap.consecutiveFailures,
        nextAttemptAt: snap.nextAttemptAt,
      },
    ])
  );

  return corsJson(
    {
      ok: true,
      service: 'monolith-node',
      ts: Date.now(),
      providerBreakers,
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
