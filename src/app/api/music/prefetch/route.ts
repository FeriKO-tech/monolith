import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse, getCorsHeaders } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import {
  buildYtUpstreamRequestHeaders,
  getCachedYtStream,
  hasCachedYtStream,
  isInnertubeReady,
  isValidYtVideoId,
  type ResolvedYtStream,
  resolveYtStream,
} from '@/lib/yt-stream-resolver';
import { getYtDlpPoolTelemetry } from '@/lib/ytdlp';
import { isYtProxyEnabled, ytFetch } from '@/lib/ytProxy';
import { warmYtHeadChunk } from '@/lib/ytHeadChunkCache';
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

const IOS_EDGE_PROBE_TTL_MS = 10 * 60 * 1000;
const IOS_EDGE_PROBE_MAX_ENTRIES = 200;
const IOS_EDGE_PROBE_TIMEOUT_MS = 4_000;
const iosEdgeProbeCache = new Map<string, number>();

function trimIosEdgeProbeCache(now: number): void {
  for (const [key, ts] of iosEdgeProbeCache) {
    if (now - ts > IOS_EDGE_PROBE_TTL_MS) {
      iosEdgeProbeCache.delete(key);
    }
  }
  while (iosEdgeProbeCache.size > IOS_EDGE_PROBE_MAX_ENTRIES) {
    const oldest = iosEdgeProbeCache.keys().next().value;
    if (!oldest) break;
    iosEdgeProbeCache.delete(oldest);
  }
}

/**
 * Fires a lightweight, deduplicated 2-byte Range probe (`bytes=0-1`) against the resolved
 * TVHTML5 URL in the background for iOS (`preferMp4=true`) so googlevideo edge nodes activate
 * before the user taps Play (eliminating the 3.4s cold TVHTML5 403 wait on iPhone).
 */
function triggerIosEdgeActivationProbe(stream: ResolvedYtStream | null | undefined): void {
  if (!stream?.url) return;
  const now = Date.now();
  trimIosEdgeProbeCache(now);
  const existingTs = iosEdgeProbeCache.get(stream.url);
  if (existingTs && now - existingTs < IOS_EDGE_PROBE_TTL_MS) {
    return;
  }
  iosEdgeProbeCache.set(stream.url, now);

  void (async () => {
    const probeOnce = async (): Promise<number> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), IOS_EDGE_PROBE_TIMEOUT_MS);
      try {
        const res = await ytFetch(
          stream.url,
          {
            method: 'GET',
            headers: buildYtUpstreamRequestHeaders(stream.headers, 'bytes=0-1'),
            redirect: 'follow',
            signal: controller.signal,
          },
          { useProxy: Boolean(stream.viaProxy) }
        );
        try {
          await res.body?.cancel();
        } catch {}
        return res.status;
      } catch {
        return 0;
      } finally {
        clearTimeout(timer);
      }
    };

    const status = await probeOnce();
    // Fresh TVHTML5 URLs take ~3.0-3.7s to activate on googlevideo edge nodes:
    // perform one quiet follow-up 2-byte probe after the activation window so it lands warm.
    if (status === 403 && stream.source === 'yt-dlp') {
      const resolvedAt = stream.resolvedAt ?? now;
      const ageMs = Date.now() - resolvedAt;
      const waitMs = Math.max(450, Math.min(3650, 3650 - ageMs));
      await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
      await probeOnce();
    }
  })().catch(() => {});
}

function fireBackgroundYoutubePrewarm(
  ytId: string,
  meta: { title?: string; artist?: string; quality: 'high' | 'low'; preferMp4: boolean }
): void {
  if (!isValidYtVideoId(ytId)) return;
  if (hasCachedYtStream(ytId, meta.quality, meta.preferMp4)) {
    if (meta.preferMp4) {
      const cachedStream = getCachedYtStream(ytId, meta.quality, true);
      triggerIosEdgeActivationProbe(cachedStream);
      if (cachedStream?.url) {
        void warmYtHeadChunk(ytId, cachedStream, true).catch(() => {});
      }
    }
    return;
  }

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
  })
    .then((resolved) => {
      if (meta.preferMp4 && resolved?.url) {
        triggerIosEdgeActivationProbe(resolved);
        void warmYtHeadChunk(resolved.mirrorId || ytId, resolved, true).catch(() => {});
      }
    })
    .catch(() => {});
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
      // On iOS (preferMp4), live SoundCloud playback uses native zero-disk /api/music/sc-hls,
      // so skip full 30-50 segment disk assembly during iOS prefetch to save VPS RAM/disk.
      const warmed = await prewarmSoundCloudTrack(cleanScId, {
        signal: req.signal,
        allowHlsAssembly: !preferMp4,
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
          void prewarmSoundCloudTrack(scId, {
            allowHlsAssembly: !preferMp4,
            preferMp4,
          }).catch(() => {});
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
    if (preferMp4) {
      const cachedStream = getCachedYtStream(cleanYtId, quality, true);
      triggerIosEdgeActivationProbe(cachedStream);
      if (cachedStream?.url) {
        void warmYtHeadChunk(cleanYtId, cachedStream, true).catch(() => {});
      }
    }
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
    if (preferMp4) {
      triggerIosEdgeActivationProbe(resolved);
      void warmYtHeadChunk(resolved.mirrorId || cleanYtId, resolved, true).catch(() => {});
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
