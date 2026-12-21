// ECHOLITH - Zero-FFmpeg Native Apple HLS v7 VOD Route for Instant iPhone/iOS Playback
//
// Serves YouTube `itag 140` DASH fMP4 directly as an RFC 8216 v7 CMAF/HLS VOD stream:
//   - GET /api/music/hls/playlist.m3u8?provider=youtube&id=...&quality=...
//   - GET /api/music/hls/init.mp4?provider=youtube&id=...&quality=...&itag=...&clen=...
//   - GET /api/music/hls/seg-0.m4s?provider=youtube&id=...&quality=...&itag=...&clen=...&s=...&e=...
//
// Why this eliminates the 2-4s iOS startup delay:
//   1. Zero `bytes=0-1` probe and zero 5-step AppleCoreMedia progressive fMP4 Range waterfall.
//   2. `playlist.m3u8` returns on the VERY FIRST ~4-16 KB TCP packet (~80-120 ms) while the same
//      upstream `bytes=0-524287` socket keeps warming `seg-0..seg-2` (~30s of audio) into RAM.
//   3. `init.mp4` (759 B) and `seg-0..seg-2.m4s` (~161 KB each) serve as clean `200 OK` responses
//      with exact `Content-Length` directly from RAM (< 1 ms) - zero `#EXT-X-BYTERANGE` / `206` quirks.
//   4. AVPlayer starts decoding immediately after `init.mp4` + `seg-0.m4s` (~162 KB total instead of ~1 MB).
//   5. Exact `#EXTINF` + `#EXT-X-ENDLIST` guarantees accurate track duration (immune to 2x duration bugs).

import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse, enforceCors, getCorsHeaders } from '@/lib/cors';
import { guardApiRequest, peekRateLimit, RATE_LIMITS } from '@/lib/rateLimit';
import { createSafeStreamController } from '@/lib/safeReadableStream';
import {
  buildYtUpstreamRequestHeaders,
  extractYtStreamItagAndClen,
  getCachedYtStream,
  getMirrorVideoId,
  invalidateYtStream,
  isByteIdenticalFastStartUrl,
  isIosCompatibleAudio,
  isValidYtVideoId,
  isYtVideoLive,
  isYtVideoUnavailable,
  type ResolvedYtStream,
  resolveYtStream,
} from '@/lib/yt-stream-resolver';
import { ytFetch } from '@/lib/ytProxy';
import { formatAppleHlsVodPlaylist } from '@/lib/mp4IosFix';
import {
  getCachedYtHlsMeta,
  invalidateYtHeadChunk,
  readYtHeadRangeIfWarming,
  warmYtHeadChunkEarlyHeader,
  YT_HEAD_CHUNK_BYTES,
} from '@/lib/ytHeadChunkCache';

const MAX_UPSTREAM_CHUNK_BYTES = 524_288; // 512 KB safe ceiling for WEB_CREATOR + TVHTML5
const MAX_SINGLE_SEGMENT_BYTES = 8 * 1024 * 1024; // 8 MB safety ceiling per segment
const FAST_START_WINDOW_MS = 8_000;
const FIRST_CHUNK_READ_TIMEOUT_MS = 12_000;
const SEG_ASSET_RE = /^seg-(\d{1,4})\.m4s$/i;

type HlsRouteContext = {
  params: Promise<{ asset: string }>;
};

function setFixedContentLength(headers: Headers, byteLength: number): void {
  const len = String(byteLength);
  headers.set('Content-Length', len);
  headers.set('X-Stream-Content-Length', len);
}

function buildStreamFallbackRedirect(req: NextRequest, corsHeaders: Record<string, string>): Response {
  const { searchParams } = new URL(req.url);
  const nextParams = new URLSearchParams();
  for (const key of ['provider', 'id', 'quality', 'title', 'artist', 'compat']) {
    const val = searchParams.get(key);
    if (val) nextParams.set(key, val);
  }
  if (!nextParams.has('compat')) {
    nextParams.set('compat', 'ios');
  }
  const headers = new Headers(corsHeaders);
  headers.set('Location', `/api/music/stream?${nextParams.toString()}`);
  headers.set('Cache-Control', 'no-store');
  return new Response(null, { status: 302, headers });
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseContentRangeHeader(
  header: string | null
): { start: number; end: number; total: number } | null {
  if (!header) return null;
  const match = header.trim().match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i);
  if (!match) return null;
  const start = Number.parseInt(match[1], 10);
  const end = Number.parseInt(match[2], 10);
  const total = Number.parseInt(match[3], 10);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(total) ||
    start < 0 ||
    end < start ||
    total <= 0 ||
    end >= total
  ) {
    return null;
  }
  return { start, end, total };
}

function looksLikeTextPayload(chunk: Uint8Array): boolean {
  if (chunk.byteLength === 0) return true;
  const head = new TextDecoder('utf-8', { fatal: false })
    .decode(chunk.subarray(0, Math.min(chunk.byteLength, 96)))
    .trimStart()
    .toLowerCase();
  return (
    head.startsWith('<!doctype') ||
    head.startsWith('<html') ||
    head.startsWith('<head') ||
    head.startsWith('<body') ||
    head.startsWith('<?xml') ||
    head.startsWith('{"error') ||
    head.startsWith('{"message') ||
    head.startsWith('#extm3u')
  );
}

async function readFirstNonEmptyChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs: number
): Promise<Uint8Array | null> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const remaining = Math.max(1, deadline - Date.now());
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const result = await Promise.race([
        reader.read(),
        new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), remaining);
        }),
      ]);
      if (result === 'timeout') return null;
      if (result.done) return null;
      if (result.value && result.value.byteLength > 0) {
        return result.value;
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

async function fetchUpstreamChunk(
  stream: ResolvedYtStream,
  chunkStart: number,
  chunkEnd: number,
  expectedTotal: number | null,
  signal: AbortSignal
): Promise<{ res: Response } | { is403: boolean; status: number }> {
  const resolvedAt = stream.resolvedAt ?? 0;
  const rangeStr = `bytes=${chunkStart}-${chunkEnd}`;
  const fastStartMatches = isByteIdenticalFastStartUrl(stream.url, stream.fastStartUrl);
  const canTryFast =
    fastStartMatches &&
    Boolean(stream.fastStartUrl) &&
    stream.source === 'yt-dlp' &&
    (resolvedAt === 0 || Date.now() - resolvedAt < FAST_START_WINDOW_MS);

  const tryFastOnce = async (): Promise<Response | null> => {
    if (!fastStartMatches || !stream.fastStartUrl) return null;
    try {
      const fastRes = await ytFetch(
        stream.fastStartUrl,
        {
          method: 'GET',
          headers: buildYtUpstreamRequestHeaders(stream.headers, rangeStr),
          redirect: 'follow',
          signal,
        },
        { useProxy: Boolean(stream.viaProxy) }
      );
      const parsed = parseContentRangeHeader(fastRes.headers.get('content-range'));
      const rawMime = fastRes.headers.get('content-type');
      const normMime = rawMime?.split(';')[0].trim().toLowerCase() || '';
      const mimeOk =
        !normMime ||
        normMime === 'application/octet-stream' ||
        isIosCompatibleAudio(normMime, null);
      if (
        fastRes.status === 206 &&
        fastRes.body &&
        parsed &&
        parsed.start === chunkStart &&
        mimeOk &&
        (expectedTotal === null || parsed.total === expectedTotal)
      ) {
        return fastRes;
      }
      fastRes.body?.cancel().catch(() => {});
    } catch (err) {
      if (signal.aborted) throw err;
    }
    return null;
  };

  let triedFast = false;
  if (canTryFast) {
    triedFast = true;
    const hit = await tryFastOnce();
    if (hit) return { res: hit };
  }

  const maxActivationRetries =
    stream.source === 'yt-dlp' && resolvedAt > 0 && Date.now() - resolvedAt < 6_500 ? 3 : 0;

  for (let attempt = 0; ; attempt++) {
    const res = await ytFetch(
      stream.url,
      {
        method: 'GET',
        headers: buildYtUpstreamRequestHeaders(stream.headers, rangeStr),
        redirect: 'follow',
        signal,
      },
      { useProxy: Boolean(stream.viaProxy) }
    );

    if (res.status === 403 && !triedFast && !signal.aborted) {
      triedFast = true;
      const fastFallback = await tryFastOnce();
      if (fastFallback) {
        res.body?.cancel().catch(() => {});
        return { res: fastFallback };
      }
    }

    if (res.status === 206 && res.body) {
      const parsed = parseContentRangeHeader(res.headers.get('content-range'));
      if (parsed && parsed.start === chunkStart && (expectedTotal === null || parsed.total === expectedTotal)) {
        return { res };
      }
      res.body.cancel().catch(() => {});
      return { is403: false, status: 502 };
    }

    const isFreshActivation403 =
      res.status === 403 && attempt < maxActivationRetries && !signal.aborted;
    if (!isFreshActivation403) {
      const status = res.status;
      res.body?.cancel().catch(() => {});
      return { is403: status === 403, status };
    }

    const ageMs = Date.now() - resolvedAt;
    const waitMs =
      attempt === 0 ? Math.max(450, 3_650 - ageMs) : attempt === 1 ? 700 : 950;
    if (ageMs + waitMs > 7_200) {
      res.body?.cancel().catch(() => {});
      return { is403: true, status: 403 };
    }
    res.body?.cancel().catch(() => {});
    await sleepAbortable(waitMs, signal);
  }
}

async function streamSegmentFromUpstream(
  stream: ResolvedYtStream,
  segStart: number,
  segEnd: number,
  expectedTotal: number | null,
  corsHeaders: Record<string, string>,
  signal: AbortSignal
): Promise<{ response: Response } | { is403: boolean; status: number }> {
  const segLength = segEnd - segStart + 1;
  const firstChunkEnd = Math.min(segEnd, segStart + MAX_UPSTREAM_CHUNK_BYTES - 1);
  const firstFetch = await fetchUpstreamChunk(stream, segStart, firstChunkEnd, expectedTotal, signal);
  if (!('res' in firstFetch)) {
    return firstFetch;
  }

  const firstRes = firstFetch.res;
  if (!firstRes.body) {
    return { is403: false, status: 502 };
  }

  const firstReader = firstRes.body.getReader();
  const initialChunk = await readFirstNonEmptyChunk(firstReader, FIRST_CHUNK_READ_TIMEOUT_MS);
  if (!initialChunk || initialChunk.byteLength === 0 || looksLikeTextPayload(initialChunk)) {
    firstReader.cancel().catch(() => {});
    return { is403: false, status: 502 };
  }

  const parsedFirst = parseContentRangeHeader(firstRes.headers.get('content-range'));
  const resolvedTotal = parsedFirst?.total ?? expectedTotal;

  const streamAbort = new AbortController();
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = firstReader;
  let currentOffset = segStart;
  let continuationFetches = 0;
  const maxContinuationFetches = Math.ceil(segLength / MAX_UPSTREAM_CHUNK_BYTES) + 2;
  let cancelled = false;
  let abortAttached = false;

  const cancelReader = () => {
    const r = activeReader;
    activeReader = null;
    if (r) r.cancel().catch(() => {});
  };

  const cleanupAbort = () => {
    if (abortAttached) {
      abortAttached = false;
      signal.removeEventListener('abort', onClientAbort);
    }
  };

  const onClientAbort = () => {
    cancelled = true;
    streamAbort.abort();
    cancelReader();
  };

  const firstEmit =
    initialChunk.byteLength > segLength ? initialChunk.subarray(0, segLength) : initialChunk;

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const safe = createSafeStreamController(controller);
      if (signal.aborted) {
        cancelled = true;
        streamAbort.abort();
        cancelReader();
        safe.close();
        return;
      }
      signal.addEventListener('abort', onClientAbort, { once: true });
      abortAttached = true;

      if (!safe.enqueue(firstEmit)) {
        cancelled = true;
        cleanupAbort();
        cancelReader();
        return;
      }
      currentOffset += firstEmit.byteLength;
      if (currentOffset > segEnd) {
        cleanupAbort();
        cancelReader();
        safe.close();
      }
    },
    async pull(controller) {
      const safe = createSafeStreamController(controller);
      try {
        while (!cancelled && !streamAbort.signal.aborted && !safe.isClosed()) {
          if (currentOffset > segEnd) {
            cleanupAbort();
            cancelReader();
            safe.close();
            return;
          }

          if (!activeReader) {
            continuationFetches += 1;
            if (continuationFetches > maxContinuationFetches) {
              cleanupAbort();
              safe.error(new Error('HLS segment upstream truncated prematurely'));
              return;
            }
            const nextEnd = Math.min(segEnd, currentOffset + MAX_UPSTREAM_CHUNK_BYTES - 1);
            const nextFetch = await fetchUpstreamChunk(
              stream,
              currentOffset,
              nextEnd,
              resolvedTotal,
              streamAbort.signal
            );
            if (!('res' in nextFetch) || !nextFetch.res.body) {
              cleanupAbort();
              safe.error(new Error(`HLS segment chunk fetch failed (${'status' in nextFetch ? nextFetch.status : 502})`));
              return;
            }
            activeReader = nextFetch.res.body.getReader();
          }

          const { done, value } = await activeReader.read();
          if (done) {
            activeReader = null;
            if (currentOffset > segEnd) {
              cleanupAbort();
              safe.close();
              return;
            }
            continue;
          }

          if (value && value.byteLength > 0) {
            const remaining = segEnd + 1 - currentOffset;
            const out = value.byteLength > remaining ? value.subarray(0, remaining) : value;
            currentOffset += out.byteLength;
            if (!safe.enqueue(out)) {
              cancelled = true;
              cleanupAbort();
              cancelReader();
              return;
            }
            if (currentOffset > segEnd) {
              cleanupAbort();
              cancelReader();
              safe.close();
            }
            return;
          }
        }
      } catch (err) {
        cleanupAbort();
        cancelReader();
        if (!cancelled && !signal.aborted && !safe.isClosed()) {
          safe.error(err);
        }
      }
    },
    cancel() {
      cancelled = true;
      cleanupAbort();
      streamAbort.abort();
      cancelReader();
    },
  });

  const headers = new Headers(corsHeaders);
  headers.set('Content-Type', 'audio/mp4');
  headers.set('Content-Encoding', 'identity');
  headers.set('Cache-Control', 'public, max-age=3600, no-transform');
  setFixedContentLength(headers, segLength);

  return {
    response: new Response(body, {
      status: 200,
      headers,
    }),
  };
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function HEAD(req: NextRequest, context: HlsRouteContext) {
  const corsError = enforceCors(req);
  if (corsError) return corsError;

  const { asset } = await context.params;
  const corsHeaders = getCorsHeaders(req);
  const isPlaylist = asset === 'playlist.m3u8';
  const isInit = asset === 'init.mp4';
  const isSeg = SEG_ASSET_RE.test(asset || '');
  if (!isPlaylist && !isInit && !isSeg) {
    return new Response(null, { status: 404, headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
  }

  const rateLimited = peekRateLimit(
    req,
    isPlaylist ? 'stream' : 'hlsSegment',
    isPlaylist ? RATE_LIMITS.stream : RATE_LIMITS.hlsSegment
  );
  if (rateLimited) {
    const headers = new Headers(corsHeaders);
    const retryAfter = rateLimited.headers.get('Retry-After');
    if (retryAfter) headers.set('Retry-After', retryAfter);
    headers.set('Cache-Control', 'no-store');
    return new Response(null, { status: 429, headers });
  }

  const { searchParams } = new URL(req.url);
  const provider = (searchParams.get('provider') || 'youtube').toLowerCase();
  const id = (searchParams.get('id') || '').trim();
  if (provider !== 'youtube' || !isValidYtVideoId(id)) {
    return new Response(null, { status: 400, headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
  }

  const effectiveId = getMirrorVideoId(id) || id;
  if (isYtVideoUnavailable(id) || isYtVideoUnavailable(effectiveId)) {
    return new Response(null, { status: 410, headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
  }
  if (isYtVideoLive(id) || isYtVideoLive(effectiveId)) {
    return new Response(null, { status: 422, headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
  }

  const headers = new Headers(corsHeaders);
  headers.set(
    'Content-Type',
    isPlaylist ? 'application/vnd.apple.mpegurl; charset=utf-8' : 'audio/mp4'
  );
  headers.set('Cache-Control', 'no-store');
  return new Response(null, { status: 200, headers });
}

export async function GET(req: NextRequest, context: HlsRouteContext) {
  const { asset } = await context.params;
  const isPlaylist = asset === 'playlist.m3u8';
  const isInit = asset === 'init.mp4';
  const isSeg = SEG_ASSET_RE.test(asset || '');

  if (!isPlaylist && !isInit && !isSeg) {
    return corsJson({ error: 'Unknown HLS asset' }, { status: 404 }, req);
  }

  const blocked = guardApiRequest(
    req,
    isPlaylist ? 'stream' : 'hlsSegment',
    isPlaylist ? RATE_LIMITS.stream : RATE_LIMITS.hlsSegment
  );
  if (blocked) return blocked;

  const corsHeaders = getCorsHeaders(req);
  const { searchParams } = new URL(req.url);
  const provider = (searchParams.get('provider') || 'youtube').trim().toLowerCase();
  const rawId = (searchParams.get('id') || '').trim();
  const quality = searchParams.get('quality') === 'low' ? 'low' : 'high';
  const title = searchParams.get('title')?.trim().slice(0, 120) || undefined;
  const artist = searchParams.get('artist')?.trim().slice(0, 120) || undefined;

  if (provider !== 'youtube') {
    return buildStreamFallbackRedirect(req, corsHeaders);
  }
  if (!isValidYtVideoId(rawId)) {
    return corsJson({ error: 'Invalid YouTube video ID' }, { status: 400 }, req);
  }

  const knownMirrorId = getMirrorVideoId(rawId);
  let effectiveId = knownMirrorId || rawId;
  if (isYtVideoLive(rawId) || isYtVideoLive(effectiveId)) {
    return corsJson(
      { error: 'Live streams are not supported', code: 'LIVE_STREAM_UNSUPPORTED' },
      { status: 422 },
      req
    );
  }

  try {
    // 1. PLAYLIST: /api/music/hls/playlist.m3u8
    if (isPlaylist) {
      const resolved = await resolveYtStream(rawId, {
        title,
        artist,
        quality,
        signal: req.signal,
        preferMp4: true,
        skipMirror: Boolean(title || artist),
      });

      if (req.signal.aborted) {
        return new Response(null, { status: 499, headers: corsHeaders });
      }
      if (resolved?.isLive) {
        return corsJson(
          { error: 'Live streams are not supported', code: 'LIVE_STREAM_UNSUPPORTED' },
          { status: 422 },
          req
        );
      }
      if (resolved?.timedOut) {
        return corsJson(
          { error: 'Upstream resolver timed out. Please retry shortly.', code: 'RESOLVER_TIMEOUT' },
          { status: 504, headers: { 'Retry-After': '5' } },
          req
        );
      }
      if (resolved?.unavailable && !title && !artist) {
        return corsJson(
          { error: 'Track unavailable on YouTube', code: 'VIDEO_UNAVAILABLE' },
          { status: 410 },
          req
        );
      }
      if (!resolved?.url || resolved.unavailable) {
        // Seamlessly delegate SoundCloud/mirror/disk fallback to /api/music/stream
        return buildStreamFallbackRedirect(req, corsHeaders);
      }

      effectiveId = resolved.mirrorId || effectiveId;
      const early = await warmYtHeadChunkEarlyHeader(effectiveId, resolved, true, req.signal);
      if (req.signal.aborted) {
        return new Response(null, { status: 499, headers: corsHeaders });
      }
      if (!early || !early.hlsIndex || !early.initSegment) {
        // Non-fragmented or non-sidx stream -> seamless 302 to progressive /api/music/stream
        return buildStreamFallbackRedirect(req, corsHeaders);
      }

      const segParams = new URLSearchParams({
        provider: 'youtube',
        id: effectiveId,
        quality,
        compat: 'ios',
      });
      if (early.itag) segParams.set('itag', early.itag);
      if (early.clen) segParams.set('clen', early.clen);
      if (title) segParams.set('title', title);
      if (artist) segParams.set('artist', artist);

      const playlistText = formatAppleHlsVodPlaylist(early.hlsIndex, segParams.toString());
      const bodyBytes = new TextEncoder().encode(playlistText);

      const headers = new Headers(corsHeaders);
      headers.set('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      headers.set('Content-Encoding', 'identity');
      headers.set('Cache-Control', 'public, max-age=300, no-transform');
      setFixedContentLength(headers, bodyBytes.byteLength);
      const roundedDur = Math.round(early.hlsIndex.totalDurationSec);
      if (roundedDur > 0) {
        headers.set('X-Track-Duration', String(roundedDur));
      }

      return new Response(bodyBytes, { status: 200, headers });
    }

    // Resolve cached or live stream for init.mp4 / seg-*.m4s
    let stream: ResolvedYtStream | null =
      getCachedYtStream(effectiveId, quality, true) ||
      (effectiveId !== rawId ? getCachedYtStream(rawId, quality, true) : null);

    if (!stream?.url) {
      const resolvedSeg = await resolveYtStream(effectiveId, {
        title,
        artist,
        quality,
        signal: req.signal,
        preferMp4: true,
        skipMirror: Boolean(title || artist),
      });
      stream = resolvedSeg && resolvedSeg.url ? resolvedSeg : null;
    }

    if (req.signal.aborted) {
      return new Response(null, { status: 499, headers: corsHeaders });
    }
    if (!stream?.url) {
      return corsJson({ error: 'HLS stream unavailable' }, { status: 503, headers: { 'Retry-After': '3' } }, req);
    }
    effectiveId = stream.mirrorId || effectiveId;

    // 2. INIT SEGMENT: /api/music/hls/init.mp4
    if (isInit) {
      const cachedMeta = getCachedYtHlsMeta(effectiveId, stream);
      if (!cachedMeta) {
        const early = await warmYtHeadChunkEarlyHeader(effectiveId, stream, true, req.signal);
        if (early?.initSegment) {
          const initBytes = Uint8Array.from(early.initSegment);
          const headers = new Headers(corsHeaders);
          headers.set('Content-Type', 'audio/mp4');
          headers.set('Content-Encoding', 'identity');
          headers.set('Cache-Control', 'public, max-age=3600, no-transform');
          setFixedContentLength(headers, initBytes.byteLength);
          return new Response(initBytes, { status: 200, headers });
        }
        return corsJson({ error: 'HLS init segment unavailable' }, { status: 503 }, req);
      }

      const initBytes = Uint8Array.from(cachedMeta.initSegment);
      const headers = new Headers(corsHeaders);
      headers.set('Content-Type', 'audio/mp4');
      headers.set('Content-Encoding', 'identity');
      headers.set('Cache-Control', 'public, max-age=3600, no-transform');
      setFixedContentLength(headers, initBytes.byteLength);
      return new Response(initBytes, { status: 200, headers });
    }

    // 3. MEDIA SEGMENT: /api/music/hls/seg-<N>.m4s?s=<start>&e=<end>
    const segStart = Number.parseInt(searchParams.get('s') || '', 10);
    const segEnd = Number.parseInt(searchParams.get('e') || '', 10);
    if (
      !Number.isSafeInteger(segStart) ||
      !Number.isSafeInteger(segEnd) ||
      segStart < 0 ||
      segEnd < segStart ||
      segEnd - segStart + 1 > MAX_SINGLE_SEGMENT_BYTES
    ) {
      return corsJson({ error: 'Invalid HLS segment byte range' }, { status: 400 }, req);
    }

    const segLength = segEnd - segStart + 1;
    const urlMeta = extractYtStreamItagAndClen(stream.url);
    const clenRaw = searchParams.get('clen') || urlMeta.clen || '';
    const expectedTotalNum = Number.parseInt(clenRaw, 10);
    const expectedTotal =
      Number.isSafeInteger(expectedTotalNum) && expectedTotalNum > 0 ? expectedTotalNum : null;

    if (expectedTotal !== null && segEnd >= expectedTotal) {
      return corsJson({ error: 'Segment byte range out of bounds' }, { status: 416 }, req);
    }

    // Fast path: 0.1 ms RAM hit (or live-warming singleflight attach) for segments inside first 512 KB (`seg-0..seg-2`)
    if (segEnd < YT_HEAD_CHUNK_BYTES) {
      const headSlice = await readYtHeadRangeIfWarming(
        effectiveId,
        stream,
        true,
        segStart,
        segEnd,
        req.signal
      );
      if (headSlice && headSlice.data.byteLength === segLength) {
        const headers = new Headers(corsHeaders);
        headers.set('Content-Type', 'audio/mp4');
        headers.set('Content-Encoding', 'identity');
        headers.set('Cache-Control', 'public, max-age=3600, no-transform');
        setFixedContentLength(headers, headSlice.data.byteLength);
        return new Response(Uint8Array.from(headSlice.data), { status: 200, headers });
      }
    }

    if (req.signal.aborted) {
      return new Response(null, { status: 499, headers: corsHeaders });
    }

    const firstAttempt = await streamSegmentFromUpstream(
      stream,
      segStart,
      segEnd,
      expectedTotal,
      corsHeaders,
      req.signal
    );
    if ('response' in firstAttempt) {
      return firstAttempt.response;
    }

    // Self-heal once on expired cached URL (e.g. user paused for hours then resumed on seg-8.m4s)
    if (firstAttempt.is403 && !req.signal.aborted) {
      invalidateYtStream(effectiveId);
      invalidateYtHeadChunk(effectiveId);
      const refreshed = await resolveYtStream(effectiveId, {
        title,
        artist,
        quality,
        signal: req.signal,
        forceRefresh: true,
        preferMp4: true,
        skipMirror: Boolean(title || artist),
      });
      if (refreshed?.url && !req.signal.aborted) {
        const retryAttempt = await streamSegmentFromUpstream(
          refreshed,
          segStart,
          segEnd,
          expectedTotal,
          corsHeaders,
          req.signal
        );
        if ('response' in retryAttempt) {
          return retryAttempt.response;
        }
      }
    }

    return corsJson(
      { error: 'Failed to stream HLS audio segment' },
      { status: 503, headers: { 'Retry-After': '2' } },
      req
    );
  } catch (err) {
    if (req.signal?.aborted) {
      return new Response(null, { status: 499, headers: corsHeaders });
    }
    console.warn(`[HLS ERROR] ${asset} for ${rawId}:`, err instanceof Error ? err.message : err);
    return corsJson(
      { error: 'HLS stream temporarily unavailable' },
      { status: 503, headers: { 'Retry-After': '3' } },
      req
    );
  }
}
