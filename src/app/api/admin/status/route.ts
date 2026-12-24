import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { verifyAdminRequest } from '@/lib/adminAuth';
import { getRecommendCacheSize } from '@/lib/yt-recommend';
import { getResolverTelemetry } from '@/lib/yt-stream-resolver';
import { getTelegramAlertStatus } from '@/lib/telegramAlerts';
import { getServerCacheStats } from '@/lib/serverCache';
import { getYtDlpPoolTelemetry } from '@/lib/ytdlp';
import { getCookiePoolSummary } from '@/lib/cookiePool';
import {
  ensureBackupSchedulerStarted,
  getLastBackupTimestamp,
} from '@/lib/telegramBackup';
import { getMetricsSnapshot } from '@/lib/observability/metrics';
import { listMusicSourceHealth } from '@/lib/music/musicSource';
import { getCspReportSummary } from '@/lib/security/cspReports';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const denied = verifyAdminRequest(req, 'admin-status');
  if (denied) return denied;

  ensureBackupSchedulerStarted();
  const telemetry = getResolverTelemetry(getRecommendCacheSize());
  const telegram = getTelegramAlertStatus();
  const cache = getServerCacheStats();
  const ytdlpPool = getYtDlpPoolTelemetry();
  const cookiePool = getCookiePoolSummary();
  const lastBackupAt = await getLastBackupTimestamp();
  const uptimeSec = Math.max(0, Math.round((Date.now() - telemetry.startedAt) / 1000));

  return corsJson(
    {
      ok: true,
      uptimeSec,
      nodeVersion: process.version,
      platform: process.platform,
      ...telemetry,
      telegram,
      cache,
      ytdlpPool,
      cookiePool,
      lastBackupAt,
      providerBreakers: listMusicSourceHealth(),
      cspReports: getCspReportSummary(),
      metrics: getMetricsSnapshot(),
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
      },
    },
    req
  );
}
