import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse, getCorsHeaders } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import {
  hasCachedYtStream,
  isInnertubeReady,
  isValidYtVideoId,
  resolveYtStream,
} from '@/lib/yt-stream-resolver';
import { getYtDlpPoolTelemetry } from '@/lib/ytdlp';
import { isYtProxyEnabled } from '@/lib/ytProxy';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'prefetch', RATE_LIMITS.prefetch);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const id = searchParams.get('id')?.trim() || '';
  const quality = searchParams.get('quality') === 'low' ? 'low' : 'high';
  const compat = (searchParams.get('compat') || '').trim().toLowerCase();
  const ua = req.headers.get('user-agent') || '';
  const preferMp4 =
    compat === 'ios' ||
    compat === 'safari' ||
    compat === 'mp4' ||
    /iP(?:hone|ad|od)|CFNetwork|AppleCoreMedia/i.test(ua) ||
    (/Safari\//i.test(ua) &&
      !/(?:Chrome|Chromium|CriOS|Edg|EdgiOS|EdgA|Android|Firefox|FxiOS|OPR|OPiOS|Brave|Vivaldi)/i.test(
        ua
      ));
  const title = searchParams.get('title')?.trim().slice(0, 120) || undefined;
  const artist = searchParams.get('artist')?.trim().slice(0, 120) || undefined;

  if (!isValidYtVideoId(id)) {
    return corsJson(
      { ok: false, source: null, error: 'Invalid YouTube video ID' },
      { status: 400 },
      req
    );
  }

  const corsHeaders = getCorsHeaders(req);

  // Instant hit if stream URL is already cached
  if (hasCachedYtStream(id, quality, preferMp4)) {
    return corsJson({ ok: true, source: 'innertube', cached: true }, { status: 200 }, req);
  }

  let allowIdleYtDlp = false;

  if (!isYtProxyEnabled()) {
    // Direct yt-dlp daemon mode: permit strictly idle-only prefetch
    // ONLY while the single-worker yt-dlp pool is completely free (active === 0 && queued === 0).
    const pool = getYtDlpPoolTelemetry();
    if (pool.active === 0 && pool.queued === 0) {
      allowIdleYtDlp = true;
    } else {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
  } else if (!isInnertubeReady()) {
    // Never trigger cold Innertube.create or yt-dlp from background prefetch while proxy mode is cold
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  try {
    const resolved = await resolveYtStream(id, {
      title,
      artist,
      quality,
      signal: req.signal,
      allowYtDlp: allowIdleYtDlp,
      onlyIfInnertubeReady: !allowIdleYtDlp,
      preferMp4,
    });
    if (!resolved?.url) {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    return corsJson(
      {
        ok: true,
        source: resolved.source ?? 'innertube',
        ...(resolved.mirrorId ? { mirrorId: resolved.mirrorId } : {}),
      },
      { status: 200 },
      req
    );
  } catch {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
}
