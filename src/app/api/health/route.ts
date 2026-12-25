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

function resolveHealthVersion(): string {
  const raw = (process.env.NEXT_PUBLIC_APP_VERSION || process.env.npm_package_version || '').trim();
  return raw ? raw.replace(/^v/i, '') : 'unknown';
}

function resolveHealthCommit(): string {
  const raw = (
    process.env.NEXT_PUBLIC_COMMIT_SHA ||
    process.env.GITHUB_SHA ||
    process.env.COMMIT_SHA ||
    ''
  ).trim();
  if (/^[0-9a-f]{7,40}$/i.test(raw)) {
    return raw.slice(0, 7).toLowerCase();
  }
  return raw || 'unknown';
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'health', RATE_LIMITS.health);
  if (blocked) return blocked;

  const version = resolveHealthVersion();
  const commit = resolveHealthCommit();

  if (isServerShuttingDown()) {
    return corsJson(
      {
        ok: false,
        service: 'monolith-node',
        status: 'draining',
        version,
        commit,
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
      version,
      commit,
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
