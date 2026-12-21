// ECHOLITH - Native Apple HLS Proxy for SoundCloud on iPhone/iOS (~300-500 ms instant start)
// Streams SoundCloud HLS manifests (`mode=playlist`) and individual segments (`mode=seg`)
// directly over ReadableStream with zero disk caching and zero ffmpeg CPU usage.
// Protected against SSRF via strict SoundCloud CDN host allowlist + short-TTL HMAC signature.

import crypto from 'node:crypto';
import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse, enforceCors, getCorsHeaders } from '@/lib/cors';
import { guardApiRequest, peekRateLimit, RATE_LIMITS } from '@/lib/rateLimit';
import { isSafePublicHttpsUrl } from '@/lib/requestGuard';
import { createSafeStreamController } from '@/lib/safeReadableStream';
import {
  invalidateSoundCloudStream,
  isValidSoundCloudTrackId,
  resolveSoundCloudStream,
  type ResolvedSoundCloudStream,
} from '@/lib/soundcloud';
import {
  isAllowedSoundCloudHlsUrl,
  rewriteSoundCloudHlsPlaylist,
  signSoundCloudHlsProxyToken,
  verifySoundCloudHlsProxyToken,
} from '@/lib/soundcloudHls';
import {
  fetchSoundCloudHlsMedia,
  SC_DESKTOP_UA,
  scCdnFetch,
} from '@/lib/soundcloudHlsCache';

const SC_HLS_TOKEN_TTL_SEC = 20 * 60; // 20 minutes
const SC_HLS_SEGMENT_TIMEOUT_MS = 6_000;
const VALID_RANGE_RE = /^bytes=\d*-\d*$/i;

const globalScHlsSecret = globalThis as typeof globalThis & {
  __monolithScHlsTokenSecret?: string;
};

function getScHlsSigningSecret(): string {
  const configured = (
    process.env.SC_HLS_TOKEN_SECRET ||
    process.env.MONOLITH_ADMIN_TOKEN ||
    ''
  ).trim();
  if (configured) return configured;
  if (!globalScHlsSecret.__monolithScHlsTokenSecret) {
    globalScHlsSecret.__monolithScHlsTokenSecret = crypto.randomBytes(32).toString('hex');
  }
  return globalScHlsSecret.__monolithScHlsTokenSecret;
}

function buildProgressiveFallbackRedirect(
  scId: string,
  corsHeaders: Record<string, string>
): Response {
  const params = new URLSearchParams({
    provider: 'soundcloud',
    id: scId,
    compat: 'ios',
  });
  const headers = new Headers(corsHeaders);
  headers.set('Location', `/api/music/stream?${params.toString()}`);
  headers.set('Cache-Control', 'no-store');
  return new Response(null, { status: 302, headers });
}

function createSegmentAbortController(
  reqSignal: AbortSignal,
  timeoutMs: number
): { controller: AbortController; cleanup: () => void } {
  const controller = new AbortController();
  const onReqAbort = () => controller.abort(reqSignal.reason);
  if (reqSignal.aborted) {
    controller.abort(reqSignal.reason);
  } else {
    reqSignal.addEventListener('abort', onReqAbort, { once: true });
  }
  const timer = setTimeout(() => {
    controller.abort(new DOMException('SoundCloud HLS segment timed out', 'TimeoutError'));
  }, timeoutMs);
  return {
    controller,
    cleanup: () => {
      clearTimeout(timer);
      reqSignal.removeEventListener('abort', onReqAbort);
    },
  };
}

function streamUpstreamResponseSafely(
  upstreamBody: ReadableStream<Uint8Array>,
  reqSignal: AbortSignal,
  onDone: () => void
): ReadableStream<Uint8Array> {
  const reader = upstreamBody.getReader();
  let cleaned = false;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    reqSignal.removeEventListener('abort', onAbort);
    reader.cancel().catch(() => {});
    onDone();
  };

  let safeCtrl: ReturnType<typeof createSafeStreamController<Uint8Array>> | null = null;
  const onAbort = () => {
    safeCtrl?.close();
    cleanup();
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      safeCtrl = createSafeStreamController(controller, cleanup);
      if (reqSignal.aborted) {
        safeCtrl.close();
        return;
      }
      reqSignal.addEventListener('abort', onAbort, { once: true });
    },
    async pull() {
      if (!safeCtrl || safeCtrl.isClosed() || reqSignal.aborted) {
        safeCtrl?.close();
        return;
      }
      try {
        const { done, value } = await reader.read();
        if (done) {
          safeCtrl.close();
          return;
        }
        if (value && value.byteLength > 0) {
          safeCtrl.enqueue(value);
        }
      } catch (err) {
        if (reqSignal.aborted) {
          safeCtrl.close();
        } else {
          safeCtrl.error(err);
        }
      }
    },
    cancel() {
      safeCtrl?.markClosed();
      cleanup();
    },
  });
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function HEAD(req: NextRequest) {
  const corsError = enforceCors(req);
  if (corsError) return corsError;

  const { searchParams } = new URL(req.url);
  const mode = (searchParams.get('mode') || 'playlist').trim().toLowerCase();
  const corsHeaders = getCorsHeaders(req);

  const isSeg = mode === 'seg';
  const rateLimited = peekRateLimit(
    req,
    isSeg ? 'hlsSegment' : 'stream',
    isSeg ? RATE_LIMITS.hlsSegment : RATE_LIMITS.stream
  );
  if (rateLimited) {
    const headers = new Headers(corsHeaders);
    const retryAfter = rateLimited.headers.get('Retry-After');
    if (retryAfter) headers.set('Retry-After', retryAfter);
    headers.set('Cache-Control', 'no-store');
    return new Response(null, { status: 429, headers });
  }

  const scId = (searchParams.get('id') || '').trim().replace(/^sc-/, '');
  if (!isSeg && !isValidSoundCloudTrackId(scId)) {
    return new Response(null, { status: 400, headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
  }

  const ctTag = searchParams.get('ct') === 'mp3' ? 'mp3' : 'mp4';
  const headers = new Headers(corsHeaders);
  headers.set(
    'Content-Type',
    isSeg
      ? ctTag === 'mp3'
        ? 'audio/mpeg'
        : 'audio/mp4'
      : 'application/vnd.apple.mpegurl; charset=utf-8'
  );
  headers.set('Cache-Control', 'no-store');
  return new Response(null, { status: 200, headers });
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const mode = (searchParams.get('mode') || 'playlist').trim().toLowerCase();
  const isSeg = mode === 'seg';

  if (mode !== 'playlist' && mode !== 'seg') {
    return corsJson({ error: 'Invalid SoundCloud HLS mode' }, { status: 400 }, req);
  }

  const blocked = guardApiRequest(
    req,
    isSeg ? 'hlsSegment' : 'stream',
    isSeg ? RATE_LIMITS.hlsSegment : RATE_LIMITS.stream
  );
  if (blocked) return blocked;

  const corsHeaders = getCorsHeaders(req);

  // 1. MODE=SEG: Direct zero-disk ReadableStream proxy for a single SoundCloud CDN segment
  if (isSeg) {
    const rawTarget = (searchParams.get('u') || '').trim();
    const ctTag: 'mp4' | 'mp3' = searchParams.get('ct') === 'mp3' ? 'mp3' : 'mp4';
    const exp = Number.parseInt(searchParams.get('exp') || '', 10);
    const sig = (searchParams.get('sig') || '').trim();

    const allowedUrl = isAllowedSoundCloudHlsUrl(rawTarget);
    const publicSafeUrl = allowedUrl ? isSafePublicHttpsUrl(allowedUrl.toString()) : null;
    if (!allowedUrl || !publicSafeUrl) {
      return corsJson({ error: 'Forbidden HLS segment origin' }, { status: 403 }, req);
    }

    const secret = getScHlsSigningSecret();
    if (!verifySoundCloudHlsProxyToken(publicSafeUrl.toString(), exp, sig, secret, ctTag)) {
      return corsJson({ error: 'Expired or invalid HLS segment token' }, { status: 403 }, req);
    }

    const clientRangeRaw = req.headers.get('range')?.trim() || '';
    const brParam = (searchParams.get('br') || '').trim();
    let upstreamRange: string | null = null;
    if (clientRangeRaw && VALID_RANGE_RE.test(clientRangeRaw)) {
      upstreamRange = clientRangeRaw;
    } else if (/^\d+-\d+$/.test(brParam)) {
      upstreamRange = `bytes=${brParam}`;
    }

    const { controller: segController, cleanup: cleanupTimeout } = createSegmentAbortController(
      req.signal,
      SC_HLS_SEGMENT_TIMEOUT_MS
    );

    try {
      const fetchHeaders: Record<string, string> = {
        'User-Agent': SC_DESKTOP_UA,
        Accept: '*/*',
        'Accept-Encoding': 'identity',
      };
      if (upstreamRange) {
        fetchHeaders['Range'] = upstreamRange;
      }

      const upstreamRes = await scCdnFetch(publicSafeUrl.toString(), {
        method: 'GET',
        headers: fetchHeaders,
        redirect: 'follow',
        signal: segController.signal,
      });

      // Defense in depth: verify any redirect destination also stayed on SoundCloud CDN
      if (upstreamRes.url && !isAllowedSoundCloudHlsUrl(upstreamRes.url)) {
        upstreamRes.body?.cancel().catch(() => {});
        cleanupTimeout();
        return corsJson({ error: 'Forbidden redirected HLS origin' }, { status: 403 }, req);
      }

      if (!upstreamRes.ok || !upstreamRes.body) {
        const status = upstreamRes.status === 416 ? 416 : upstreamRes.status === 404 ? 404 : 502;
        upstreamRes.body?.cancel().catch(() => {});
        cleanupTimeout();
        return corsJson(
          { error: 'SoundCloud HLS segment unavailable' },
          { status, headers: { 'Cache-Control': 'no-store' } },
          req
        );
      }

      const safeStream = streamUpstreamResponseSafely(
        upstreamRes.body,
        req.signal,
        cleanupTimeout
      );

      const resHeaders = new Headers(corsHeaders);
      const upstreamMime = (upstreamRes.headers.get('content-type') || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const finalMime =
        upstreamMime === 'audio/mp4' ||
        upstreamMime === 'audio/mpeg' ||
        upstreamMime === 'audio/aac' ||
        upstreamMime === 'video/mp4'
          ? upstreamMime === 'video/mp4'
            ? 'audio/mp4'
            : upstreamMime
          : ctTag === 'mp3'
          ? 'audio/mpeg'
          : 'audio/mp4';

      resHeaders.set('Content-Type', finalMime);
      resHeaders.set('Content-Encoding', 'identity');
      resHeaders.set('Accept-Ranges', 'bytes');
      resHeaders.set('Cache-Control', 'public, max-age=600, no-transform');

      const contentLength = upstreamRes.headers.get('content-length');
      if (contentLength && /^\d+$/.test(contentLength.trim())) {
        resHeaders.set('Content-Length', contentLength.trim());
      }
      const contentRange = upstreamRes.headers.get('content-range');
      const status = upstreamRes.status === 206 && contentRange ? 206 : 200;
      if (status === 206 && contentRange) {
        resHeaders.set('Content-Range', contentRange);
      }

      return new Response(safeStream, { status, headers: resHeaders });
    } catch (err) {
      cleanupTimeout();
      if (req.signal.aborted) {
        return new Response(null, { status: 499, headers: corsHeaders });
      }
      console.warn(
        '[SC-HLS SEG ERROR]',
        err instanceof Error ? err.message : String(err || 'unknown')
      );
      return corsJson(
        { error: 'Failed to proxy SoundCloud HLS segment' },
        { status: 504, headers: { 'Cache-Control': 'no-store' } },
        req
      );
    }
  }

  // 2. MODE=PLAYLIST: Resolve SoundCloud HLS manifest and rewrite URIs to our signed proxy
  const scId = (searchParams.get('id') || '').trim().replace(/^sc-/, '');
  if (!isValidSoundCloudTrackId(scId)) {
    return corsJson({ error: 'Invalid SoundCloud track ID' }, { status: 400 }, req);
  }

  try {
    let resolved: ResolvedSoundCloudStream | null = await resolveSoundCloudStream(scId, {
      signal: req.signal,
    });
    if (req.signal.aborted) {
      return new Response(null, { status: 499, headers: corsHeaders });
    }
    if (!resolved) {
      return corsJson(
        { error: 'SoundCloud track unavailable', code: 'SOUNDCLOUD_UNAVAILABLE' },
        { status: 502, headers: { 'Cache-Control': 'no-store' } },
        req
      );
    }

    // Progressive MP3 or OGG streams delegate straight to /api/music/stream
    const lowerMime = (resolved.mimeType || '').toLowerCase();
    if (resolved.protocol === 'progressive' || lowerMime.includes('ogg')) {
      return buildProgressiveFallbackRedirect(scId, corsHeaders);
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      if (req.signal.aborted) {
        return new Response(null, { status: 499, headers: corsHeaders });
      }

      const safeManifestUrl = isAllowedSoundCloudHlsUrl(resolved.url);
      if (!safeManifestUrl) {
        return buildProgressiveFallbackRedirect(scId, corsHeaders);
      }

      const media = await fetchSoundCloudHlsMedia(safeManifestUrl.toString(), req.signal);
      if (req.signal.aborted) {
        return new Response(null, { status: 499, headers: corsHeaders });
      }

      if (!media || media.segments.length === 0) {
        if (attempt === 0 && resolved.cached) {
          invalidateSoundCloudStream(scId);
          resolved = await resolveSoundCloudStream(scId, {
            signal: req.signal,
            bypassCache: true,
          });
          if (!resolved) break;
          if (resolved.protocol === 'progressive' || (resolved.mimeType || '').toLowerCase().includes('ogg')) {
            return buildProgressiveFallbackRedirect(scId, corsHeaders);
          }
          continue;
        }
        return buildProgressiveFallbackRedirect(scId, corsHeaders);
      }

      const isMp4 =
        (resolved.mimeType || '').toLowerCase().includes('mp4') || Boolean(media.initSegment);
      const ctTag: 'mp4' | 'mp3' = isMp4 ? 'mp4' : 'mp3';
      const secret = getScHlsSigningSecret();
      const exp = Math.floor(Date.now() / 1000) + SC_HLS_TOKEN_TTL_SEC;

      const rewritten = rewriteSoundCloudHlsPlaylist(media, {
        validateUrl: isAllowedSoundCloudHlsUrl,
        buildSegmentProxyUrl: (seg) => {
          const sig = signSoundCloudHlsProxyToken(seg.url, exp, secret, ctTag);
          const sp = new URLSearchParams({
            mode: 'seg',
            id: scId,
            ct: ctTag,
            exp: String(exp),
            sig,
            u: seg.url,
          });
          return `sc-hls?${sp.toString()}`;
        },
      });

      if (!rewritten) {
        return buildProgressiveFallbackRedirect(scId, corsHeaders);
      }

      const bodyBytes = new TextEncoder().encode(rewritten);
      const headers = new Headers(corsHeaders);
      headers.set('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      headers.set('Content-Encoding', 'identity');
      headers.set('Cache-Control', 'no-store');
      headers.set('Content-Length', String(bodyBytes.byteLength));
      if (resolved.durationSec > 0) {
        headers.set('X-Track-Duration', String(Math.round(resolved.durationSec)));
      }

      return new Response(bodyBytes, { status: 200, headers });
    }

    return buildProgressiveFallbackRedirect(scId, corsHeaders);
  } catch (err) {
    if (req.signal.aborted) {
      return new Response(null, { status: 499, headers: corsHeaders });
    }
    console.warn(
      `[SC-HLS PLAYLIST ERROR] ${scId}:`,
      err instanceof Error ? err.message : String(err || 'unknown')
    );
    return buildProgressiveFallbackRedirect(scId, corsHeaders);
  }
}
