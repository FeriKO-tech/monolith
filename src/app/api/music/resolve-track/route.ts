import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import {
  isPayloadTooLargeError,
  payloadTooLargeResponse,
  readJsonWithLimit,
  REQUEST_BODY_LIMITS,
} from '@/lib/requestGuard';
import { resolveCatalogTrackAudio } from '@/lib/spotifyCatalog';
import {
  hasCachedYtStream,
  isInnertubeReady,
  isValidYtVideoId,
  resolveYtStream,
} from '@/lib/yt-stream-resolver';
import { getYtDlpPoolTelemetry } from '@/lib/ytdlp';
import { isYtProxyEnabled } from '@/lib/ytProxy';
import { isValidSoundCloudTrackId } from '@/lib/soundcloud';
import { prewarmSoundCloudTrack } from '@/lib/soundcloudHlsCache';

function detectPreferMp4FromReq(req: NextRequest): boolean {
  const ua = req.headers.get('user-agent') || '';
  return (
    /iP(?:hone|ad|od)|CFNetwork|AppleCoreMedia/i.test(ua) ||
    (/Safari\//i.test(ua) &&
      !/(?:Chrome|Chromium|CriOS|Edg|EdgiOS|EdgA|Android|Firefox|FxiOS|OPR|OPiOS|Brave|Vivaldi)/i.test(
        ua
      ))
  );
}

/**
 * Fire-and-forget prewarm of the resolved track's audio stream right before returning JSON
 * so that when the client's <audio> calls GET /api/music/stream ~50ms later, the stream
 * URL or SoundCloud HLS cache is already hot or coalesced in-flight.
 */
function prewarmResolvedAudioStream(
  req: NextRequest,
  resolved: { id: string; source: string; title?: string; artist?: string }
): void {
  if (resolved.source === 'soundcloud' || resolved.id.startsWith('sc-')) {
    const scId = resolved.id.replace(/^sc-/, '');
    if (isValidSoundCloudTrackId(scId)) {
      void prewarmSoundCloudTrack(scId, { allowHlsAssembly: true }).catch(() => {});
    }
    return;
  }

  if (resolved.source === 'youtube' || resolved.id.startsWith('yt-')) {
    const ytId = resolved.id.replace(/^yt-/, '');
    if (!isValidYtVideoId(ytId)) return;
    const preferMp4 = detectPreferMp4FromReq(req);
    if (hasCachedYtStream(ytId, 'high', preferMp4)) return;

    const proxyEnabled = isYtProxyEnabled();
    const pool = getYtDlpPoolTelemetry();
    const allowYtDlp = !proxyEnabled && pool.active === 0 && pool.queued === 0;
    if (proxyEnabled && !isInnertubeReady()) return;
    if (!proxyEnabled && !allowYtDlp) return;

    void resolveYtStream(ytId, {
      title: resolved.title,
      artist: resolved.artist,
      quality: 'high',
      preferMp4,
      allowYtDlp,
      onlyIfInnertubeReady: proxyEnabled,
    }).catch(() => {});
  }
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

async function handleResolve(
  req: NextRequest,
  input: {
    title: string;
    artist: string;
    durationSec: number;
    coverUrl?: string;
    album?: string;
  }
) {
  if (!input.title.trim() && !input.artist.trim()) {
    return corsJson({ error: 'Missing title or artist' }, { status: 400 }, req);
  }

  const resolved = await resolveCatalogTrackAudio(
    {
      title: input.title.trim().slice(0, 160),
      artist: input.artist.trim().slice(0, 160),
      durationSec: input.durationSec,
      ...(input.coverUrl ? { coverUrl: input.coverUrl.trim().slice(0, 500) } : {}),
      ...(input.album ? { album: input.album.trim().slice(0, 160) } : {}),
    },
    { signal: req.signal }
  );

  if (!resolved) {
    return corsJson(
      { ok: false, error: 'No playable audio match found across YouTube, SoundCloud, or Audius.' },
      { status: 404 },
      req
    );
  }

  // Fire-and-forget audio prewarm (never delays JSON response)
  prewarmResolvedAudioStream(req, resolved);

  return corsJson(
    {
      ok: true,
      provider: resolved.source,
      track: resolved,
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'public, max-age=600',
      },
    },
    req
  );
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'resolve-track', RATE_LIMITS.resolveTrack);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const title = searchParams.get('title') || '';
  const artist = searchParams.get('artist') || '';
  const rawDur = Number(searchParams.get('duration') || searchParams.get('durationSec') || 0);
  const durationSec = Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur) : 0;
  const coverUrl = searchParams.get('coverUrl') || undefined;
  const album = searchParams.get('album') || undefined;

  return handleResolve(req, { title, artist, durationSec, coverUrl, album });
}

export async function POST(req: NextRequest) {
  const blocked = guardApiRequest(req, 'resolve-track', RATE_LIMITS.resolveTrack);
  if (blocked) return blocked;

  let body: unknown;
  try {
    body = await readJsonWithLimit<unknown>(req, REQUEST_BODY_LIMITS.standard);
  } catch (err) {
    if (isPayloadTooLargeError(err)) {
      return payloadTooLargeResponse(req, err.maxBytes);
    }
    return corsJson({ error: 'Invalid JSON payload' }, { status: 400 }, req);
  }

  const obj = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const title = typeof obj.title === 'string' ? obj.title : '';
  const artist = typeof obj.artist === 'string' ? obj.artist : '';
  const rawDur = Number(obj.durationSec ?? obj.duration ?? 0);
  const durationSec = Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur) : 0;
  const coverUrl = typeof obj.coverUrl === 'string' ? obj.coverUrl : undefined;
  const album = typeof obj.album === 'string' ? obj.album : undefined;

  return handleResolve(req, { title, artist, durationSec, coverUrl, album });
}
