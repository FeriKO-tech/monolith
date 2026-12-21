// ECHOLITH - SoundCloud Native Streaming (Progressive MP3, HLS Assembly Cache & YT->SC Fallback Map)
import { NextRequest } from 'next/server';
import { corsJson } from '@/lib/cors';
import { isSafePublicHttpsUrl } from '@/lib/requestGuard';
import {
  createSafeStreamController,
  type SafeStreamController,
} from '@/lib/safeReadableStream';
import {
  getCachedSoundCloudDurationSec,
  invalidateSoundCloudStream,
  isValidSoundCloudTrackId,
  resolveSoundCloudStream,
  type ResolvedSoundCloudStream,
} from '@/lib/soundcloud';
import {
  formatHlsByteRangeHeader,
  type HlsMediaSegment,
} from '@/lib/soundcloudHls';
import {
  assembleSoundCloudHlsToDisk,
  fetchSoundCloudHlsMedia,
  findOrAwaitCachedScFile,
  SC_DESKTOP_UA,
  scCdnFetch,
} from '@/lib/soundcloudHlsCache';
import {
  buildBufferAudioResponse,
  isIosOrSafariRequest,
  prepareValidatedAudioProxyResponse,
  recordRecentStreamFailure,
  sleepAbortable,
  streamFile,
} from './proxyResponse';
import { observeStreamResolveMs } from '@/lib/observability/metrics';

const ytToScFallbackCache = new Map<string, { scTrackId: string; expiresAt: number }>();
const YT_TO_SC_FALLBACK_TTL_MS = 30 * 60 * 1000;
const YT_TO_SC_FALLBACK_MAX = 200;

export function getCachedYoutubeToScFallback(ytId: string): string | null {
  const entry = ytToScFallbackCache.get(ytId);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    ytToScFallbackCache.delete(ytId);
    return null;
  }
  ytToScFallbackCache.delete(ytId);
  ytToScFallbackCache.set(ytId, entry);
  return entry.scTrackId;
}

export function setCachedYoutubeToScFallback(ytId: string, scTrackId: string): void {
  if (ytToScFallbackCache.has(ytId)) {
    ytToScFallbackCache.delete(ytId);
  }
  while (ytToScFallbackCache.size >= YT_TO_SC_FALLBACK_MAX) {
    const oldest = ytToScFallbackCache.keys().next().value;
    if (!oldest) break;
    ytToScFallbackCache.delete(oldest);
  }
  ytToScFallbackCache.set(ytId, {
    scTrackId,
    expiresAt: Date.now() + YT_TO_SC_FALLBACK_TTL_MS,
  });
}

export function deleteCachedYoutubeToScFallback(ytId: string): void {
  ytToScFallbackCache.delete(ytId);
}

function buildSoundCloudHlsStreamingResponse(
  segments: HlsMediaSegment[],
  mimeType: string,
  durationSec: number,
  corsHeaders: Record<string, string>,
  signal: AbortSignal,
  extraHeaders?: Record<string, string>
): Response {
  const streamAbort = new AbortController();
  let segIndex = 0;
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let cancelled = false;
  let abortAttached = false;

  const cancelReader = () => {
    const r = activeReader;
    activeReader = null;
    if (r) r.cancel().catch(() => {});
  };

  const cleanupAbort = () => {
    if (abortAttached) {
      signal.removeEventListener('abort', onAbort);
      abortAttached = false;
    }
  };

  let safe: SafeStreamController<Uint8Array> | null = null;

  const onAbort = () => {
    cancelled = true;
    cleanupAbort();
    cancelReader();
    if (!streamAbort.signal.aborted) {
      streamAbort.abort(signal.reason);
    }
    safe?.close();
  };

  if (!signal.aborted) {
    signal.addEventListener('abort', onAbort, { once: true });
    abortAttached = true;
  } else {
    cancelled = true;
    streamAbort.abort(signal.reason);
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      safe = createSafeStreamController(controller, () => {
        cleanupAbort();
        cancelReader();
        if (!streamAbort.signal.aborted) {
          streamAbort.abort();
        }
      });
      if (cancelled || signal.aborted || streamAbort.signal.aborted) {
        safe.close();
      }
    },
    async pull() {
      if (!safe || safe.isClosed()) return;
      try {
        while (true) {
          if (cancelled || signal.aborted || streamAbort.signal.aborted || safe.isClosed()) {
            safe.close();
            return;
          }

          if (activeReader) {
            const { done, value } = await activeReader.read();
            if (!done) {
              if (value && value.byteLength > 0) {
                safe.enqueue(value);
                return;
              }
              continue;
            }
            activeReader = null;
          }

          if (segIndex >= segments.length) {
            safe.close();
            return;
          }

          const seg = segments[segIndex++];
          const segHeaders: Record<string, string> = {
            'User-Agent': SC_DESKTOP_UA,
            Accept: '*/*',
          };
          if (seg.byteRange) {
            segHeaders['Range'] = formatHlsByteRangeHeader(seg.byteRange);
          }

          let segRes: Response | null = null;
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const candidate = await scCdnFetch(seg.url, {
                headers: segHeaders,
                signal: streamAbort.signal,
              });
              if (candidate.ok && candidate.body) {
                segRes = candidate;
                break;
              }
              candidate.body?.cancel().catch(() => {});
              if (attempt === 0) {
                await sleepAbortable(250, streamAbort.signal);
              }
            } catch (err) {
              if (streamAbort.signal.aborted || attempt === 1) throw err;
              await sleepAbortable(250, streamAbort.signal);
            }
          }

          if (!segRes?.body) {
            safe.error(new Error(`Failed to fetch SoundCloud HLS segment ${segIndex}`));
            return;
          }

          if (cancelled || signal.aborted || streamAbort.signal.aborted || safe.isClosed()) {
            segRes.body.cancel().catch(() => {});
            safe.close();
            return;
          }

          activeReader = segRes.body.getReader();
        }
      } catch (err) {
        if (cancelled || signal.aborted || streamAbort.signal.aborted) {
          safe?.close();
          return;
        }
        safe?.error(err);
      }
    },
    cancel(reason) {
      cancelled = true;
      const r = activeReader;
      activeReader = null;
      safe?.markClosed();
      cleanupAbort();
      if (!streamAbort.signal.aborted) {
        streamAbort.abort(reason);
      }
      return r ? r.cancel(reason).catch(() => {}) : Promise.resolve();
    },
  });

  const headers = new Headers(corsHeaders);
  headers.set('Content-Type', mimeType || 'audio/mpeg');
  headers.set('Content-Encoding', 'identity');
  headers.set('Cache-Control', 'public, max-age=3600, no-transform');
  if (durationSec > 0) {
    headers.set('X-Track-Duration', String(durationSec));
  }
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
  }
  return new Response(stream, { status: 200, headers });
}

export async function serveSoundCloudTrackStream(
  scTrackId: string,
  req: NextRequest,
  corsHeaders: Record<string, string>,
  options: {
    clientRange: string | null;
    isDownload: boolean;
    preferMp4: boolean;
    extraHeaders?: Record<string, string>;
  }
): Promise<Response | null> {
  const applyExtraHeaders = (res: Response, durationSec = 0): Response => {
    if (durationSec > 0 && !res.headers.has('X-Track-Duration')) {
      res.headers.set('X-Track-Duration', String(durationSec));
    }
    if (options.extraHeaders) {
      for (const [k, v] of Object.entries(options.extraHeaders)) {
        res.headers.set(k, v);
      }
    }
    return res;
  };

  // Serve directly from compact HLS disk cache (.m4a / .mp3 / .ogg) if already assembled or finishing write
  const cachedDiskFile = await findOrAwaitCachedScFile(scTrackId);
  if (cachedDiskFile) {
    const fileRes = await streamFile(cachedDiskFile, req);
    return applyExtraHeaders(fileRes, getCachedSoundCloudDurationSec(scTrackId));
  }

  const scResolveStartedAt = Date.now();
  let resolved: ResolvedSoundCloudStream | null = await resolveSoundCloudStream(scTrackId, {
    signal: req.signal,
  });
  observeStreamResolveMs('soundcloud', Date.now() - scResolveStartedAt);
  if (!resolved) return null;

  for (let attempt = 0; attempt < 2; attempt++) {
    if (req.signal.aborted) return new Response(null, { status: 499, headers: corsHeaders });
    const safeUrl = isSafePublicHttpsUrl(resolved.url);
    if (!safeUrl) return null;

    if (resolved.protocol === 'progressive') {
      const fetchHeaders: HeadersInit = {
        'User-Agent': SC_DESKTOP_UA,
        Accept: '*/*',
        'Accept-Encoding': 'identity',
      };
      if (options.clientRange && !options.isDownload) {
        fetchHeaders['Range'] = options.clientRange;
      }

      const upstreamRes = await scCdnFetch(safeUrl.toString(), {
        headers: fetchHeaders,
        redirect: 'follow',
        signal: req.signal,
      });

      if ((upstreamRes.status === 403 || upstreamRes.status === 404) && attempt === 0) {
        try {
          await upstreamRes.body?.cancel();
        } catch {}
        invalidateSoundCloudStream(scTrackId);
        resolved = await resolveSoundCloudStream(scTrackId, {
          signal: req.signal,
          bypassCache: true,
        });
        if (!resolved) return null;
        continue;
      }

      const prepared = await prepareValidatedAudioProxyResponse(
        upstreamRes,
        resolved.mimeType || 'audio/mpeg',
        corsHeaders,
        { requestedRange: options.isDownload ? null : options.clientRange, signal: req.signal }
      );
      if ('response' in prepared) {
        return applyExtraHeaders(prepared.response, resolved.durationSec);
      }

      if (attempt === 0 && resolved.cached) {
        invalidateSoundCloudStream(scTrackId);
        resolved = await resolveSoundCloudStream(scTrackId, {
          signal: req.signal,
          bypassCache: true,
        });
        if (!resolved) return null;
        continue;
      }
      console.warn(
        `[SC STREAM] Progressive audio rejected for ${scTrackId}: ${prepared.invalidReason}`
      );
      return null;
    }

    // HLS SoundCloud track (audio/mp4 fMP4/TS, audio/mpeg MP3, or audio/ogg)
    const media = await fetchSoundCloudHlsMedia(safeUrl.toString(), req.signal);
    if (!media) {
      if (attempt === 0 && resolved.cached) {
        invalidateSoundCloudStream(scTrackId);
        resolved = await resolveSoundCloudStream(scTrackId, {
          signal: req.signal,
          bypassCache: true,
        });
        if (!resolved) return null;
        continue;
      }
      return null;
    }

    const lowerMime = (resolved.mimeType || '').toLowerCase();
    const isMp4Hls = lowerMime.includes('mp4') || Boolean(media.initSegment);
    const isMp3Hls = !isMp4Hls && (lowerMime.includes('mpeg') || lowerMime.includes('mp3'));

    // HLS audio/mp4 (fMP4 / MPEG-TS) MUST always be assembled + `-c copy` remuxed into a clean
    // seekable .m4a (works identically on desktop, iOS AVFoundation, Web Audio DSP, and ?download=1).
    // HLS audio/mpeg is assembled to .mp3 for iOS or Range seeking, and streamed directly for ?download=1.
    const shouldAssembleToDisk =
      isMp4Hls ||
      (!options.isDownload && (options.preferMp4 || Boolean(options.clientRange)));

    if (shouldAssembleToDisk) {
      try {
        const assembled = await assembleSoundCloudHlsToDisk(scTrackId, media, {
          mimeType: resolved.mimeType,
          preferMp4: options.preferMp4,
          signal: req.signal,
        });
        // Instant zero-I/O first-byte response directly from assembled memory Buffer
        // while background atomic disk write persists to /tmp/monolith-sc-cache/ in parallel.
        if (assembled.buffer) {
          return buildBufferAudioResponse(
            assembled.buffer,
            assembled.contentType,
            options.clientRange,
            options.isDownload,
            corsHeaders,
            resolved.durationSec,
            options.extraHeaders
          );
        }
        const fileRes = await streamFile(assembled.filePath, req);
        return applyExtraHeaders(fileRes, resolved.durationSec);
      } catch (assembleErr) {
        if (req.signal.aborted) {
          return new Response(null, { status: 499, headers: corsHeaders });
        }
        console.warn(
          `[SC HLS ASSEMBLE ${scTrackId}] (mime=${resolved.mimeType}, preset=${resolved.preset || '?'})`,
          assembleErr
        );
        // Raw MP4/TS cannot be streamed un-remuxed; only MP3 can fall back to direct segment streaming
        if (!isMp3Hls) {
          return null;
        }
      }
    }

    // Direct zero-ffmpeg MP3 HLS streaming (e.g. un-ranged ?download=1 on audio/mpeg HLS)
    return buildSoundCloudHlsStreamingResponse(
      media.segments,
      resolved.mimeType || 'audio/mpeg',
      resolved.durationSec,
      corsHeaders,
      req.signal,
      options.extraHeaders
    );
  }

  return null;
}

export async function handleSoundCloudStreamRequest(
  req: NextRequest,
  params: {
    id: string;
    searchParams: URLSearchParams;
    corsHeaders: Record<string, string>;
    clientRange: string | null;
    isDownload: boolean;
  }
): Promise<Response> {
  const { id, searchParams, corsHeaders, clientRange, isDownload } = params;

  if (!isValidSoundCloudTrackId(id)) {
    return corsJson({ error: 'Invalid SoundCloud track ID' }, { status: 400 }, req);
  }

  const preferMp4 = isIosOrSafariRequest(req, searchParams);
  const scRes = await serveSoundCloudTrackStream(id, req, corsHeaders, {
    clientRange,
    isDownload,
    preferMp4,
  });
  if (scRes) {
    return scRes;
  }
  recordRecentStreamFailure(req, 'soundcloud', id, 502);
  return corsJson(
    { error: 'SoundCloud audio stream unavailable', code: 'SOUNDCLOUD_UNAVAILABLE' },
    { status: 502 },
    req
  );
}
