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
import { isValidSoundCloudTrackId } from '@/lib/soundcloud';
import { findCachedScFile, prewarmSoundCloudTrack } from '@/lib/soundcloudHlsCache';
import { resolveCatalogTrackAudio } from '@/lib/spotifyCatalog';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

function detectPreferMp4(req: NextRequest, searchParams: URLSearchParams): boolean {
  const compat = (searchParams.get('compat') || '').trim().toLowerCase();
  const ua = req.headers.get('user-agent') || '';
  return (
    compat === 'ios' ||
    compat === 'safari' ||
    compat === 'mp4' ||
    /iP(?:hone|ad|od)|CFNetwork|AppleCoreMedia/i.test(ua) ||
    (/Safari\//i.test(ua) &&
      !/(?:Chrome|Chromium|CriOS|Edg|EdgiOS|EdgA|Android|Firefox|FxiOS|OPR|OPiOS|Brave|Vivaldi)/i.test(
        ua
      ))
  );
}

function fireBackgroundYoutubePrewarm(
  ytId: string,
  meta: { title?: string; artist?: string; quality: 'high' | 'low'; preferMp4: boolean }
): void {
  if (!isValidYtVideoId(ytId)) return;
  if (hasCachedYtStream(ytId, meta.quality, meta.preferMp4)) return;

  let allowIdleYtDlp = false;
  if (!isYtProxyEnabled()) {
    const pool = getYtDlpPoolTelemetry();
    if (pool.active === 0 && pool.queued === 0) {
      allowIdleYtDlp = true;
    } else {
      return;
    }
  } else if (!isInnertubeReady()) {
    return;
  }

  void resolveYtStream(ytId, {
    title: meta.title,
    artist: meta.artist,
    quality: meta.quality,
    allowYtDlp: allowIdleYtDlp,
    onlyIfInnertubeReady: !allowIdleYtDlp,
    preferMp4: meta.preferMp4,
  }).catch(() => {});
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'prefetch', RATE_LIMITS.prefetch);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const rawProvider = (
    searchParams.get('provider') ||
    searchParams.get('source') ||
    'youtube'
  )
    .trim()
    .toLowerCase();
  const id = searchParams.get('id')?.trim() || '';
  const quality = searchParams.get('quality') === 'low' ? 'low' : 'high';
  const preferMp4 = detectPreferMp4(req, searchParams);
  const title = searchParams.get('title')?.trim().slice(0, 120) || undefined;
  const artist = searchParams.get('artist')?.trim().slice(0, 120) || undefined;
  const rawDur = Number(searchParams.get('duration') || searchParams.get('durationSec') || 0);
  const durationSec = Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur) : 0;
  const corsHeaders = getCorsHeaders(req);

  // 1. SoundCloud Native Prefetch (instant X-Cache: HIT if already on disk,
  // otherwise warms CDN URL + starts singleflight HLS disk assembly so user click attaches seamlessly)
  if (rawProvider === 'soundcloud') {
    const cleanScId = id.replace(/^sc-/, '');
    if (!isValidSoundCloudTrackId(cleanScId)) {
      return corsJson(
        { ok: false, source: null, error: 'Invalid SoundCloud track ID' },
        { status: 400 },
        req
      );
    }
    if (findCachedScFile(cleanScId)) {
      return corsJson(
        {
          ok: true,
          source: 'soundcloud',
          protocol: 'hls',
          cached: true,
        },
        { status: 200, headers: { 'X-Cache': 'HIT' } },
        req
      );
    }
    try {
      const warmed = await prewarmSoundCloudTrack(cleanScId, {
        signal: req.signal,
        allowHlsAssembly: true,
        preferMp4,
      });
      if (!warmed.ok) {
        return new Response(null, { status: 204, headers: corsHeaders });
      }
      return corsJson(
        {
          ok: true,
          source: 'soundcloud',
          protocol: warmed.protocol || 'hls',
          ...(warmed.cached ? { cached: true } : {}),
        },
        {
          status: 200,
          headers: { 'X-Cache': warmed.diskHit ? 'HIT' : 'MISS' },
        },
        req
      );
    } catch {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
  }

  // 2. Spotify / Official Catalog Prefetch (warms /api/music/resolve-track cache + underlying audio)
  if (rawProvider === 'spotify' || rawProvider === 'catalog') {
    if (!title && !artist) {
      return corsJson(
        { ok: false, source: null, error: 'Missing title or artist for catalog prefetch' },
        { status: 400 },
        req
      );
    }
    try {
      const resolved = await resolveCatalogTrackAudio(
        {
          title: title || '',
          artist: artist || '',
          durationSec,
        },
        { signal: req.signal }
      );
      if (!resolved) {
        return new Response(null, { status: 204, headers: corsHeaders });
      }

      if (resolved.source === 'soundcloud' || resolved.id.startsWith('sc-')) {
        const scId = resolved.id.replace(/^sc-/, '');
        if (isValidSoundCloudTrackId(scId)) {
          void prewarmSoundCloudTrack(scId, { allowHlsAssembly: true }).catch(() => {});
        }
      } else if (resolved.source === 'youtube' || resolved.id.startsWith('yt-')) {
        const ytId = resolved.id.replace(/^yt-/, '');
        fireBackgroundYoutubePrewarm(ytId, {
          title: resolved.title,
          artist: resolved.artist,
          quality,
          preferMp4,
        });
      }

      return corsJson(
        {
          ok: true,
          source: resolved.source,
          trackId: resolved.id,
        },
        { status: 200 },
        req
      );
    } catch {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
  }

  // 3. YouTube Prefetch (default)
  const cleanYtId = id.replace(/^yt-/, '');
  if (!isValidYtVideoId(cleanYtId)) {
    return corsJson(
      { ok: false, source: null, error: 'Invalid YouTube video ID' },
      { status: 400 },
      req
    );
  }

  // Instant hit if stream URL is already cached
  if (hasCachedYtStream(cleanYtId, quality, preferMp4)) {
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
    const resolved = await resolveYtStream(cleanYtId, {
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
