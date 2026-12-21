// ECHOLITH - YouTube Audio Streaming (Head-Chunk Cache, FastStart WEB_CREATOR, TVHTML5, Chunked 206 & Fallbacks)
import { NextRequest } from 'next/server';
import { corsJson } from '@/lib/cors';
import {
  createSafeStreamController,
  type ContinuousRangeRequest,
  type SafeStreamController,
} from '@/lib/safeReadableStream';
import { isYtDlpAbortError, isYtDlpBusyError } from '@/lib/ytdlp';
import {
  buildYtUpstreamRequestHeaders,
  checkYtVideoIsLive,
  extractYtStreamItagAndClen,
  getCachedYtStream,
  getMirrorVideoId,
  invalidateYtStream,
  isByteIdenticalFastStartUrl,
  isIosCompatibleAudio,
  isProxyConnectionError,
  isValidYtVideoId,
  isYtVideoLive,
  isYtVideoUnavailable,
  markYtVideoInnertube403,
  recordCookieAuthDegradation,
  recordProxyConnectFailure,
  recordYtdlpFallback,
  resolveYtStream,
  type ResolvedYtStream,
} from '@/lib/yt-stream-resolver';
import { ytFetch } from '@/lib/ytProxy';
import { normalizeLeadingYoutubeMp4Chunk } from '@/lib/mp4IosFix';
import {
  getCachedYtHeadChunk,
  invalidateYtHeadChunk,
  readYtHeadRangeIfWarming,
  warmYtHeadChunk,
  warmYtHeadChunkEarlyHeader,
  YT_HEAD_CHUNK_BYTES,
  type CachedYtHeadChunk,
} from '@/lib/ytHeadChunkCache';
import {
  findBestSoundCloudMatch,
  type SoundCloudNormalizedTrack,
} from '@/lib/soundcloud';
import {
  CHUNK_TRANSIENT_RETRY_DELAY_MS,
  clampUpstreamRangeHeader,
  FAST_START_WINDOW_MS,
  FIRST_CHUNK_READ_TIMEOUT_MS,
  FULL_STREAM_CHUNK_BYTES,
  isTwoByteRangeProbe,
  MAX_CHUNKED_FULL_STREAM_BYTES,
  MAX_UPSTREAM_RANGE_CHUNK_BYTES,
  parseClosedByteRange,
  parseContentRangeHeader,
  parseContinuousRangeRequest,
} from './rangeUtils';
import {
  bufferLeadingMp4MoovIfNeeded,
  isAcceptedAudioContentType,
  isIosOrSafariRequest,
  looksLikeTextOrMarkupPayload,
  mergeVaryRange,
  prepareValidatedAudioProxyResponse,
  readFirstNonEmptyChunkWithTimeout,
  recordRecentStreamFailure,
  setKnownStreamContentLength,
  sleepAbortable,
  streamFile,
} from './proxyResponse';
import {
  deleteCachedYoutubeToScFallback,
  getCachedYoutubeToScFallback,
  serveSoundCloudTrackStream,
  setCachedYoutubeToScFallback,
} from './soundcloudStream';
import {
  downloadAndCacheYtAudio,
  findCachedYtDiskFile,
  isVideoUnavailableErr,
} from './youtubeDiskCache';
import { observeStreamResolveMs, recordYtResolverSource } from '@/lib/observability/metrics';

/**
 * Stream a complete `200 OK` audio file OR a continuous `206 Partial Content` range (`bytes=<start>-`
 * or oversized closed range `> 512 KB`) by sequentially fetching closed 512 KB byte ranges
 * (`bytes=0-524287`, `bytes=524288-1048575`, ...) with zero full-file RAM buffering and exact
 * `Content-Length` / `Content-Range`. Avoids both YouTube's ~20 KB/s un-ranged `200 OK` throttling
 * and iOS AVFoundation stalls caused by truncating open-ended Range responses at 512 KB.
 */
async function tryChunkedFullAudioResponse(
  stream: ResolvedYtStream,
  corsHeaders: Record<string, string>,
  signal: AbortSignal,
  preferMp4 = false,
  rangeSpec?: ContinuousRangeRequest | null,
  cachedHead?: CachedYtHeadChunk | null
): Promise<
  | { response: Response }
  | {
      is403: boolean;
      canFallbackUnranged: boolean;
      invalidReason: string;
      status?: number;
      contentRange?: string | null;
    }
> {
  if (signal.aborted) {
    return {
      is403: false,
      canFallbackUnranged: false,
      invalidReason: 'Client aborted before chunked stream',
    };
  }

  const isPartialRangeMode = Boolean(rangeSpec);
  const startByte = rangeSpec ? rangeSpec.start : 0;
  const requestedEndByte = rangeSpec ? rangeSpec.requestedEnd : null;

  const resolvedAt = stream.resolvedAt ?? 0;
  const primaryUrlMeta = extractYtStreamItagAndClen(stream.url);
  const expectedPrimaryClen = primaryUrlMeta.clen
    ? Number.parseInt(primaryUrlMeta.clen, 10)
    : NaN;
  const hasExpectedPrimaryClen =
    Number.isSafeInteger(expectedPrimaryClen) && expectedPrimaryClen > 0;
  const fastStartStrictlyMatchesPrimary = isByteIdenticalFastStartUrl(
    stream.url,
    stream.fastStartUrl
  );

  const canUseFastStartForRange = (rangeStart: number, rangeEnd: number): boolean => {
    if (!fastStartStrictlyMatchesPrimary || !stream.fastStartUrl) return false;
    if (stream.source !== 'yt-dlp') return false;
    if (resolvedAt > 0 && Date.now() - resolvedAt >= FAST_START_WINDOW_MS) return false;
    return rangeStart >= 0 && rangeEnd >= rangeStart;
  };

  const tryFastStartChunkOnce = async (
    chunkStart: number,
    chunkEnd: number,
    expectedTotal: number | null,
    fetchSignal: AbortSignal
  ): Promise<Response | null> => {
    if (!fastStartStrictlyMatchesPrimary || !stream.fastStartUrl) return null;
    const fastChunkEnd = Math.min(chunkEnd, chunkStart + MAX_UPSTREAM_RANGE_CHUNK_BYTES - 1);
    const fastRangeStr = `bytes=${chunkStart}-${fastChunkEnd}`;
    try {
      const fastRes = await ytFetch(
        stream.fastStartUrl,
        {
          method: 'GET',
          headers: buildYtUpstreamRequestHeaders(stream.headers, fastRangeStr),
          redirect: 'follow',
          signal: fetchSignal,
        },
        { useProxy: Boolean(stream.viaProxy) }
      );
      const fastParsedRange = parseContentRangeHeader(fastRes.headers.get('content-range'));
      const fastRawMime = fastRes.headers.get('content-type');
      const fastNormMime = fastRawMime?.split(';')[0].trim().toLowerCase();
      const fastMimeOk =
        isAcceptedAudioContentType(fastRawMime) &&
        (!preferMp4 ||
          !fastNormMime ||
          fastNormMime === 'application/octet-stream' ||
          isIosCompatibleAudio(fastNormMime, null));
      const fastRangeOk = Boolean(
        fastRes.status === 206 &&
          fastRes.body &&
          fastParsedRange &&
          fastParsedRange.start === chunkStart &&
          fastParsedRange.total <= MAX_CHUNKED_FULL_STREAM_BYTES &&
          (expectedTotal === null || fastParsedRange.total === expectedTotal)
      );
      if (fastMimeOk && fastRangeOk) {
        return fastRes;
      }
      fastRes.body?.cancel().catch(() => {});
    } catch (fastErr) {
      if (fetchSignal.aborted) {
        throw fastErr;
      }
    }
    return null;
  };

  const fetchPrimaryRangeWithActivationRetry = async (
    chunkStart: number,
    chunkEnd: number,
    expectedTotal: number | null,
    fetchSignal: AbortSignal,
    alreadyTriedFastStart: boolean
  ): Promise<Response> => {
    const rangeStr = `bytes=${chunkStart}-${chunkEnd}`;
    const maxActivationRetries =
      stream.source === 'yt-dlp' && resolvedAt > 0 && Date.now() - resolvedAt < 6500 ? 3 : 0;
    let fastFallbackTried = alreadyTriedFastStart;

    for (let activationAttempt = 0; ; activationAttempt++) {
      const res = await ytFetch(
        stream.url,
        {
          method: 'GET',
          headers: buildYtUpstreamRequestHeaders(stream.headers, rangeStr),
          redirect: 'follow',
          signal: fetchSignal,
        },
        { useProxy: Boolean(stream.viaProxy) }
      );

      // If TVHTML5 returns 403 and we have a byte-identical WEB_CREATOR URL not yet tried for this chunk,
      // serve immediately from WEB_CREATOR instead of sleeping 3.65s for TVHTML5 activation.
      if (res.status === 403 && !fastFallbackTried && !fetchSignal.aborted) {
        fastFallbackTried = true;
        const fastFallback = await tryFastStartChunkOnce(
          chunkStart,
          chunkEnd,
          expectedTotal,
          fetchSignal
        );
        if (fastFallback) {
          res.body?.cancel().catch(() => {});
          return fastFallback;
        }
      }

      // Fresh TVHTML5 URLs take ~3.0-3.7s to activate on googlevideo edge nodes.
      const isFreshActivation403 =
        res.status === 403 && activationAttempt < maxActivationRetries && !fetchSignal.aborted;

      if (!isFreshActivation403) {
        return res;
      }

      const ageMs = Date.now() - resolvedAt;
      const waitMs =
        activationAttempt === 0
          ? Math.max(450, 3650 - ageMs)
          : activationAttempt === 1
            ? 700
            : 950;
      if (ageMs + waitMs > 7200) {
        return res;
      }

      res.body?.cancel().catch(() => {});
      await sleepAbortable(waitMs, fetchSignal);
    }
  };

  const fetchRangeChunk = async (
    chunkStart: number,
    chunkEnd: number,
    expectedTotal: number | null,
    fetchSignal: AbortSignal
  ): Promise<Response> => {
    let triedFastStart = false;
    if (canUseFastStartForRange(chunkStart, chunkEnd) && stream.fastStartUrl) {
      triedFastStart = true;
      const fastHit = await tryFastStartChunkOnce(
        chunkStart,
        chunkEnd,
        expectedTotal,
        fetchSignal
      );
      if (fastHit) {
        return fastHit;
      }
    }

    return await fetchPrimaryRangeWithActivationRetry(
      chunkStart,
      chunkEnd,
      expectedTotal,
      fetchSignal,
      triedFastStart
    );
  };

  let finalContentType: string;
  let totalSize: number;
  let targetEnd: number;
  let bytesTargetOffset: number;
  let expectedResponseLength: number;
  let firstBytes: Uint8Array;
  let extractedTrackDurationSec: number | null = null;
  let firstReader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  const canServeInitialFromHeadCache = Boolean(
    cachedHead &&
      startByte < cachedHead.data.byteLength &&
      startByte < cachedHead.totalSize
  );

  const HEAD_CACHE_SLICE_BYTES = 65_536; // 64 KB progressive pacing from RAM cache (avoids speculative upstream fetch if iOS cancels at 131 KB)
  let headCacheCursor = 0;
  let headCacheEndExclusive = 0;

  if (canServeInitialFromHeadCache && cachedHead) {
    finalContentType = cachedHead.contentType;
    totalSize = cachedHead.totalSize;
    targetEnd =
      requestedEndByte !== null ? Math.min(requestedEndByte, totalSize - 1) : totalSize - 1;
    bytesTargetOffset = targetEnd + 1;
    expectedResponseLength = bytesTargetOffset - startByte;
    headCacheEndExclusive = Math.min(cachedHead.data.byteLength, bytesTargetOffset);
    const initialEnd = Math.min(headCacheEndExclusive, startByte + HEAD_CACHE_SLICE_BYTES);
    firstBytes = new Uint8Array(
      cachedHead.data.buffer,
      cachedHead.data.byteOffset + startByte,
      initialEnd - startByte
    );
    headCacheCursor = initialEnd;
    extractedTrackDurationSec = cachedHead.durationSec;
  } else {
    const firstChunkEnd =
      requestedEndByte !== null
        ? Math.min(startByte + FULL_STREAM_CHUNK_BYTES - 1, requestedEndByte)
        : startByte + FULL_STREAM_CHUNK_BYTES - 1;

    const firstRes = await fetchRangeChunk(
      startByte,
      firstChunkEnd,
      hasExpectedPrimaryClen ? expectedPrimaryClen : null,
      signal
    );

    if (firstRes.status === 416) {
      const contentRange = firstRes.headers.get('content-range');
      firstRes.body?.cancel().catch(() => {});
      return {
        is403: false,
        canFallbackUnranged: false,
        status: 416,
        contentRange,
        invalidReason: 'Upstream status 416',
      };
    }

    // If upstream ignored Range and served a full 200 OK payload directly (only valid for startByte === 0)
    if (firstRes.status === 200 && !isPartialRangeMode) {
      const preparedFull = await prepareValidatedAudioProxyResponse(
        firstRes,
        stream.mimeType || 'audio/mp4',
        corsHeaders,
        { preferMp4, signal }
      );
      if ('response' in preparedFull) {
        return { response: preparedFull.response };
      }
      return {
        is403: /\b403\b/.test(preparedFull.invalidReason),
        canFallbackUnranged: false,
        invalidReason: preparedFull.invalidReason,
      };
    }

    if (firstRes.status !== 206) {
      firstRes.body?.cancel().catch(() => {});
      const is403 = firstRes.status === 403;
      return {
        is403,
        canFallbackUnranged: !is403 && !isPartialRangeMode,
        invalidReason: `Chunked stream upstream status ${firstRes.status}`,
      };
    }

    const rawContentType = firstRes.headers.get('content-type');
    if (!isAcceptedAudioContentType(rawContentType)) {
      firstRes.body?.cancel().catch(() => {});
      return {
        is403: false,
        canFallbackUnranged: false,
        invalidReason: `Chunked stream unsupported Content-Type: ${rawContentType || 'missing'}`,
      };
    }
    const normalizedChunkMime = rawContentType?.split(';')[0].trim().toLowerCase();
    if (
      preferMp4 &&
      normalizedChunkMime &&
      normalizedChunkMime !== 'application/octet-stream' &&
      !isIosCompatibleAudio(normalizedChunkMime, null)
    ) {
      firstRes.body?.cancel().catch(() => {});
      return {
        is403: false,
        canFallbackUnranged: false,
        invalidReason: `Chunked stream incompatible iOS Content-Type: ${normalizedChunkMime}`,
      };
    }

    const parsedRange = parseContentRangeHeader(firstRes.headers.get('content-range'));
    if (
      !parsedRange ||
      parsedRange.start !== startByte ||
      startByte >= parsedRange.total ||
      parsedRange.total > MAX_CHUNKED_FULL_STREAM_BYTES
    ) {
      firstRes.body?.cancel().catch(() => {});
      return {
        is403: false,
        canFallbackUnranged: !isPartialRangeMode,
        invalidReason: `Chunked stream invalid Content-Range: ${firstRes.headers.get('content-range') || 'missing'}`,
      };
    }

    if (!firstRes.body) {
      return {
        is403: false,
        canFallbackUnranged: !isPartialRangeMode,
        invalidReason: 'Chunked stream response has no body stream',
      };
    }

    firstReader = firstRes.body.getReader();
    let initialChunk: Uint8Array | null | 'timeout';
    try {
      initialChunk = await readFirstNonEmptyChunkWithTimeout(
        firstReader,
        FIRST_CHUNK_READ_TIMEOUT_MS
      );
    } catch (readErr) {
      firstReader.cancel().catch(() => {});
      const detail = readErr instanceof Error ? readErr.message : String(readErr || 'read error');
      return {
        is403: false,
        canFallbackUnranged: false,
        invalidReason: `Chunked stream first-chunk failed: ${detail}`,
      };
    }

    if (initialChunk === 'timeout' || !initialChunk || initialChunk.byteLength === 0) {
      firstReader.cancel().catch(() => {});
      return {
        is403: false,
        canFallbackUnranged: false,
        invalidReason:
          initialChunk === 'timeout'
            ? `Chunked stream first-chunk timed out`
            : 'Chunked stream returned 0-byte audio stream',
      };
    }

    if (looksLikeTextOrMarkupPayload(initialChunk)) {
      firstReader.cancel().catch(() => {});
      return {
        is403: false,
        canFallbackUnranged: false,
        invalidReason: 'Chunked stream returned non-audio payload',
      };
    }

    const normalizedMime = rawContentType?.split(';')[0].trim().toLowerCase();
    finalContentType =
      normalizedMime && normalizedMime !== 'application/octet-stream'
        ? normalizedMime
        : stream.mimeType || 'audio/mp4';

    totalSize = parsedRange.total;
    targetEnd =
      requestedEndByte !== null ? Math.min(requestedEndByte, totalSize - 1) : totalSize - 1;
    bytesTargetOffset = targetEnd + 1;
    expectedResponseLength = bytesTargetOffset - startByte;

    let leadingChunk = initialChunk;
    if (startByte === 0 && finalContentType.includes('mp4')) {
      if (leadingChunk.byteLength < expectedResponseLength) {
        leadingChunk = await bufferLeadingMp4MoovIfNeeded(leadingChunk, firstReader);
      }
      const mp4Norm = normalizeLeadingYoutubeMp4Chunk(leadingChunk, preferMp4);
      leadingChunk = mp4Norm.chunk;
      extractedTrackDurationSec = mp4Norm.durationSec;
    }
    firstBytes =
      leadingChunk.byteLength > expectedResponseLength
        ? leadingChunk.subarray(0, expectedResponseLength)
        : leadingChunk;
  }

  const streamAbort = new AbortController();
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = firstReader;
  let currentOffset = startByte;
  let currentChunkStart = startByte;
  let retryOffset = -1;
  let retryAttemptsAtOffset = 0;
  let cancelled = false;
  let abortListenerAttached = false;
  let safe: SafeStreamController<Uint8Array> | null = null;

  const cancelActiveReader = () => {
    const r = activeReader;
    activeReader = null;
    if (r) {
      r.cancel().catch(() => {});
    }
  };

  const cleanupAbortListener = () => {
    if (abortListenerAttached) {
      signal.removeEventListener('abort', onExternalAbort);
      abortListenerAttached = false;
    }
  };

  const onExternalAbort = () => {
    cancelled = true;
    cleanupAbortListener();
    cancelActiveReader();
    if (!streamAbort.signal.aborted) {
      streamAbort.abort(signal.reason);
    }
    safe?.close();
  };

  if (signal.aborted) {
    cancelActiveReader();
    return {
      is403: false,
      canFallbackUnranged: false,
      invalidReason: 'Client aborted chunked stream',
    };
  }
  signal.addEventListener('abort', onExternalAbort, { once: true });
  abortListenerAttached = true;

  const chunkedStream = new ReadableStream<Uint8Array>({
    start(controller) {
      safe = createSafeStreamController(controller, () => {
        cleanupAbortListener();
        cancelActiveReader();
        if (!streamAbort.signal.aborted) {
          streamAbort.abort();
        }
      });
      if (cancelled || signal.aborted || streamAbort.signal.aborted) {
        safe.close();
        return;
      }
      currentOffset += firstBytes.byteLength;
      if (!safe.enqueue(firstBytes)) return;
      if (currentOffset >= bytesTargetOffset) {
        safe.close();
      }
    },
    async pull() {
      if (!safe || safe.isClosed()) return;

      const canRetryCurrentOffset = (): boolean => {
        if (cancelled || signal.aborted || streamAbort.signal.aborted || safe?.isClosed()) {
          return false;
        }
        if (retryOffset !== currentOffset) {
          retryOffset = currentOffset;
          retryAttemptsAtOffset = 0;
        }
        return retryAttemptsAtOffset < 1;
      };

      const waitBeforeRetry = async (): Promise<void> => {
        retryAttemptsAtOffset += 1;
        await sleepAbortable(CHUNK_TRANSIENT_RETRY_DELAY_MS, streamAbort.signal);
      };

      try {
        while (true) {
          if (cancelled || signal.aborted || streamAbort.signal.aborted || safe.isClosed()) {
            safe.close();
            return;
          }

          if (currentOffset >= bytesTargetOffset) {
            safe.close();
            return;
          }

          if (canServeInitialFromHeadCache && cachedHead && headCacheCursor < headCacheEndExclusive) {
            const nextEnd = Math.min(headCacheEndExclusive, headCacheCursor + HEAD_CACHE_SLICE_BYTES);
            const slice = new Uint8Array(
              cachedHead.data.buffer,
              cachedHead.data.byteOffset + headCacheCursor,
              nextEnd - headCacheCursor
            );
            headCacheCursor = nextEnd;
            currentOffset += slice.byteLength;
            if (!safe.enqueue(slice)) return;
            if (currentOffset >= bytesTargetOffset) {
              safe.close();
            }
            return;
          }

          if (activeReader) {
            let readResult: ReadableStreamReadResult<Uint8Array>;
            try {
              readResult = await activeReader.read();
            } catch (readErr) {
              cancelActiveReader();
              if (canRetryCurrentOffset()) {
                await waitBeforeRetry();
                continue;
              }
              throw readErr;
            }

            if (!readResult.done) {
              const value = readResult.value;
              if (value && value.byteLength > 0) {
                const remaining = bytesTargetOffset - currentOffset;
                const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
                currentOffset += slice.byteLength;
                if (retryOffset !== -1 && currentOffset > retryOffset) {
                  retryOffset = -1;
                  retryAttemptsAtOffset = 0;
                }
                if (!safe.enqueue(slice)) return;
                if (currentOffset >= bytesTargetOffset) {
                  safe.close();
                }
                return;
              }
              continue;
            }

            activeReader = null;
            if (currentOffset >= bytesTargetOffset) {
              safe.close();
              return;
            }
            if (currentOffset === currentChunkStart) {
              if (canRetryCurrentOffset()) {
                await waitBeforeRetry();
                continue;
              }
              safe.error(
                new Error(`Chunked upstream returned empty chunk at offset ${currentOffset}`)
              );
              return;
            }
          }

          const chunkStart = currentOffset;
          const chunkEnd = Math.min(chunkStart + FULL_STREAM_CHUNK_BYTES - 1, targetEnd);
          const rangeStr = `bytes=${chunkStart}-${chunkEnd}`;
          currentChunkStart = chunkStart;

          let nextRes: Response;
          try {
            nextRes = await fetchRangeChunk(chunkStart, chunkEnd, totalSize, streamAbort.signal);
          } catch (fetchErr) {
            if (canRetryCurrentOffset()) {
              await waitBeforeRetry();
              continue;
            }
            throw fetchErr;
          }

          if (nextRes.status !== 206 || !nextRes.body) {
            nextRes.body?.cancel().catch(() => {});
            if (canRetryCurrentOffset()) {
              await waitBeforeRetry();
              continue;
            }
            safe.error(
              new Error(`Chunked upstream failed for ${rangeStr}: status ${nextRes.status}`)
            );
            return;
          }

          const nextRangeMeta = parseContentRangeHeader(nextRes.headers.get('content-range'));
          if (
            nextRangeMeta &&
            (nextRangeMeta.start !== chunkStart || nextRangeMeta.total !== totalSize)
          ) {
            nextRes.body.cancel().catch(() => {});
            if (canRetryCurrentOffset()) {
              await waitBeforeRetry();
              continue;
            }
            safe.error(
              new Error(
                `Chunked upstream misaligned Content-Range: expected ${chunkStart}/${totalSize}, got ${nextRangeMeta.start}/${nextRangeMeta.total}`
              )
            );
            return;
          }

          if (cancelled || signal.aborted || streamAbort.signal.aborted || safe.isClosed()) {
            nextRes.body.cancel().catch(() => {});
            safe.close();
            return;
          }

          activeReader = nextRes.body.getReader();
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
      cleanupAbortListener();
      if (!streamAbort.signal.aborted) {
        streamAbort.abort(reason);
      }
      return r ? r.cancel(reason).catch(() => {}) : Promise.resolve();
    },
  });

  const responseHeaders = new Headers(corsHeaders);
  responseHeaders.set('Accept-Ranges', 'bytes');
  responseHeaders.set('Cache-Control', 'public, max-age=3600, no-transform');
  responseHeaders.set('Content-Type', finalContentType);
  responseHeaders.set('Content-Encoding', 'identity');
  setKnownStreamContentLength(responseHeaders, expectedResponseLength);
  if (isPartialRangeMode) {
    responseHeaders.set('Content-Range', `bytes ${startByte}-${targetEnd}/${totalSize}`);
  } else {
    responseHeaders.set('X-Audio-Bytes', totalSize.toString());
  }
  if (extractedTrackDurationSec && extractedTrackDurationSec > 0) {
    responseHeaders.set('X-Track-Duration', extractedTrackDurationSec.toString());
  }
  mergeVaryRange(responseHeaders, preferMp4);

  return {
    response: new Response(chunkedStream, {
      status: isPartialRangeMode ? 206 : 200,
      headers: responseHeaders,
    }),
  };
}

export interface YoutubeStreamRequestParams {
  id: string;
  searchParams: URLSearchParams;
  corsHeaders: Record<string, string>;
  clientRange: string | null;
  isDownload: boolean;
  quality: 'high' | 'low';
  title?: string;
  artist?: string;
}

export async function handleYoutubeStreamRequest(
  req: NextRequest,
  params: YoutubeStreamRequestParams
): Promise<Response> {
  const { id, searchParams, corsHeaders, clientRange, isDownload, quality, title, artist } = params;

  if (!isValidYtVideoId(id)) {
    return corsJson({ error: 'Invalid YouTube video ID' }, { status: 400 }, req);
  }

  const unavailableResponse = () => {
    recordRecentStreamFailure(req, 'youtube', id, 410);
    return corsJson(
      { error: 'Track unavailable on YouTube', code: 'VIDEO_UNAVAILABLE' },
      { status: 410 },
      req
    );
  };

  const liveStreamResponse = () => {
    recordRecentStreamFailure(req, 'youtube', id, 422);
    return corsJson(
      { error: 'Live streams are not supported', code: 'LIVE_STREAM_UNSUPPORTED' },
      { status: 422 },
      req
    );
  };

  const preferMp4 = isIosOrSafariRequest(req, searchParams);

  // Fast path: if this dead YouTube track was recently mapped to a verified SoundCloud fallback,
  // serve subsequent Range chunks & seeks from SoundCloud in 0ms without re-hitting YouTube.
  const mappedScId = getCachedYoutubeToScFallback(id);
  if (mappedScId) {
    const mappedRes = await serveSoundCloudTrackStream(mappedScId, req, corsHeaders, {
      clientRange,
      isDownload,
      preferMp4,
      extraHeaders: { 'X-Stream-Fallback': 'soundcloud' },
    });
    if (mappedRes) {
      return mappedRes;
    }
    deleteCachedYoutubeToScFallback(id);
  }

  let scFallbackAttempted = false;
  let speculativeScPromise: Promise<{ track: SoundCloudNormalizedTrack; score: number } | null> | null =
    null;

  const tryYoutubeSoundCloudFallback = async (): Promise<Response | null> => {
    if (scFallbackAttempted || req.signal.aborted || (!title && !artist)) return null;
    scFallbackAttempted = true;
    try {
      const match = speculativeScPromise
        ? await speculativeScPromise
        : await findBestSoundCloudMatch(title || '', artist || '', 0, {
            timeoutMs: 3200,
            signal: req.signal,
            minScore: 48,
          });
      if (!match) return null;
      const scRes = await serveSoundCloudTrackStream(match.track.scTrackId, req, corsHeaders, {
        clientRange,
        isDownload,
        preferMp4,
        extraHeaders: { 'X-Stream-Fallback': 'soundcloud' },
      });
      if (!scRes) {
        deleteCachedYoutubeToScFallback(id);
        return null;
      }
      setCachedYoutubeToScFallback(id, match.track.scTrackId);
      recordYtResolverSource('sc_fallback');
      console.info(
        `[SC FALLBACK] YouTube ${id} -> SoundCloud sc-${match.track.scTrackId} (score=${match.score})`
      );
      return scRes;
    } catch {
      return null;
    }
  };

  const unavailableWithSoundCloudFallback = async (): Promise<Response> => {
    const scRecovered = await tryYoutubeSoundCloudFallback();
    if (scRecovered) return scRecovered;
    return unavailableResponse();
  };

  const downloadWithMirrorFallback = async (
    initialTargetId: string,
    canFallbackToMirror = true
  ): Promise<Response> => {
    try {
      const cachedPath = findCachedYtDiskFile(initialTargetId, preferMp4);
      if (cachedPath) {
        return await streamFile(cachedPath, req);
      }
      const downloadedPath = await downloadAndCacheYtAudio(
        initialTargetId,
        `https://www.youtube.com/watch?v=${initialTargetId}`,
        req.signal,
        preferMp4
      );
      return await streamFile(downloadedPath, req);
    } catch (dlErr) {
      if (!isVideoUnavailableErr(dlErr)) {
        throw dlErr;
      }
      if (canFallbackToMirror && initialTargetId === id && (title || artist)) {
        const mirrorRes = await resolveYtStream(id, {
          title,
          artist,
          signal: req.signal,
          preferMp4,
        });
        if (mirrorRes?.mirrorId && !mirrorRes.unavailable) {
          return await downloadWithMirrorFallback(mirrorRes.mirrorId, false);
        }
      }
      return await unavailableWithSoundCloudFallback();
    }
  };

  const knownMirrorId = getMirrorVideoId(id);
  let effectiveId = knownMirrorId || id;

  if (isYtVideoLive(id) || isYtVideoLive(effectiveId)) {
    return liveStreamResponse();
  }

  // Fast path: serve immediately if already cached on disk (original or resolved mirror)
  const cachedDiskFile =
    findCachedYtDiskFile(effectiveId, preferMp4) ||
    (effectiveId !== id ? findCachedYtDiskFile(id, preferMp4) : null);
  if (cachedDiskFile) {
    return await streamFile(cachedDiskFile, req);
  }

  const timeoutResponse = () => {
    recordRecentStreamFailure(req, 'youtube', id, 504, '5');
    return corsJson(
      { error: 'Upstream resolver timed out. Please retry shortly.', code: 'RESOLVER_TIMEOUT' },
      { status: 504, headers: { 'Retry-After': '5' } },
      req
    );
  };

  // Explicit Offline Download Mode (?download=1): reuse cached/resolved direct URL as 200 OK
  // first so auto-cache never spawns a redundant full disk yt-dlp alongside active playback.
  if (isDownload) {
    const cachedDirect =
      getCachedYtStream(effectiveId, quality, preferMp4) ||
      (effectiveId !== id ? getCachedYtStream(id, quality, preferMp4) : null);

    let directForDownload: ResolvedYtStream | null = cachedDirect;
    if (!directForDownload) {
      if (await checkYtVideoIsLive(effectiveId)) {
        return liveStreamResponse();
      }
      const resolvedForDl = await resolveYtStream(id, {
        title,
        artist,
        quality,
        signal: req.signal,
        probeRange: null,
        preferMp4,
        skipMirror: Boolean(title || artist),
      });
      if (resolvedForDl?.isLive) {
        return liveStreamResponse();
      }
      if (resolvedForDl?.unavailable) {
        return await unavailableWithSoundCloudFallback();
      }
      if (resolvedForDl?.timedOut) {
        return timeoutResponse();
      }
      if (resolvedForDl?.url) {
        effectiveId = resolvedForDl.mirrorId || effectiveId;
        directForDownload = resolvedForDl;
      }
    }

    const tryServeFullDownloadStream = async (
      stream: ResolvedYtStream,
      targetId: string
    ): Promise<{ response: Response } | { is403: boolean }> => {
      // Always stream YouTube full downloads via sequential closed 512 KB Range chunks FIRST
      // to bypass YouTube's ~20 KB/s un-ranged 200 OK throttling and provide exact Content-Length.
      const chunked = await tryChunkedFullAudioResponse(
        stream,
        corsHeaders,
        req.signal,
        preferMp4
      );
      if ('response' in chunked) {
        return { response: chunked.response };
      }

      // Fallback to normal un-ranged GET ONLY if upstream did not support valid 206 on chunk 0
      if (chunked.canFallbackUnranged && !req.signal.aborted) {
        const upstreamRes = await ytFetch(
          stream.url,
          {
            method: 'GET',
            headers: buildYtUpstreamRequestHeaders(stream.headers),
            redirect: 'follow',
            signal: req.signal,
          },
          { useProxy: Boolean(stream.viaProxy) }
        );
        const prepared = await prepareValidatedAudioProxyResponse(
          upstreamRes,
          stream.mimeType || 'audio/mp4',
          corsHeaders,
          { preferMp4, signal: req.signal }
        );
        if ('response' in prepared && prepared.response.status === 200) {
          return { response: prepared.response };
        }
        if ('response' in prepared) {
          prepared.response.body?.cancel().catch(() => {});
          invalidateYtStream(targetId);
          return { is403: false };
        }
        const unranged403 = /\b403\b/.test(prepared.invalidReason);
        if (stream.source === 'innertube' && unranged403 && stream.cached !== true) {
          markYtVideoInnertube403(targetId, stream.usedCookies === true);
          if (targetId !== id) {
            markYtVideoInnertube403(id, false);
          }
        } else {
          invalidateYtStream(targetId);
          if (targetId !== id) invalidateYtStream(id);
        }
        return { is403: unranged403 };
      }

      if (stream.source === 'innertube' && chunked.is403 && stream.cached !== true) {
        markYtVideoInnertube403(targetId, stream.usedCookies === true);
        if (targetId !== id) {
          markYtVideoInnertube403(id, false);
        }
      } else {
        invalidateYtStream(targetId);
        if (targetId !== id) invalidateYtStream(id);
      }
      return { is403: chunked.is403 };
    };

    if (directForDownload?.url && !req.signal.aborted) {
      try {
        const firstDl = await tryServeFullDownloadStream(directForDownload, effectiveId);
        if ('response' in firstDl) {
          return firstDl.response;
        }
        // If a cached URL returned 403 (e.g. expired yt-dlp or Innertube URL), refresh ONCE before disk yt-dlp
        if (
          firstDl.is403 &&
          directForDownload.cached === true &&
          !req.signal.aborted
        ) {
          const refreshedDl = await resolveYtStream(effectiveId, {
            title,
            artist,
            quality,
            signal: req.signal,
            forceRefresh: true,
            preferMp4,
          });
          if (refreshedDl?.isLive) return liveStreamResponse();
          if (refreshedDl?.unavailable) return await unavailableWithSoundCloudFallback();
          if (refreshedDl?.timedOut) return timeoutResponse();
          if (refreshedDl?.url) {
            effectiveId = refreshedDl.mirrorId || effectiveId;
            const retryDl = await tryServeFullDownloadStream(refreshedDl, effectiveId);
            if ('response' in retryDl) {
              return retryDl.response;
            }
          }
        } else if (
          firstDl.is403 &&
          directForDownload.source === 'innertube' &&
          directForDownload.cached !== true &&
          !req.signal.aborted
        ) {
          const fallbackDl = await resolveYtStream(effectiveId, {
            title,
            artist,
            quality,
            signal: req.signal,
            bypassCache: true,
            skipInnertube: true,
            forceYtDlp: true,
            skipAnonymous: true,
            preferMp4,
          });
          if (fallbackDl?.isLive) return liveStreamResponse();
          if (fallbackDl?.unavailable) return await unavailableWithSoundCloudFallback();
          if (fallbackDl?.timedOut) return timeoutResponse();
          if (fallbackDl?.url) {
            effectiveId = fallbackDl.mirrorId || effectiveId;
            const retryDl = await tryServeFullDownloadStream(fallbackDl, effectiveId);
            if ('response' in retryDl) {
              return retryDl.response;
            }
          }
        }
      } catch (dlProxyErr) {
        if (req.signal.aborted) {
          throw dlProxyErr;
        }
        invalidateYtStream(effectiveId);
      }
    }

    if (req.signal.aborted) {
      return new Response(null, { status: 499, headers: corsHeaders });
    }
    // Fast SoundCloud fallback BEFORE slow yt-dlp disk download when YouTube URL extraction failed
    if (title || artist) {
      const scRecovered = await tryYoutubeSoundCloudFallback();
      if (scRecovered) return scRecovered;
    }
    if (await checkYtVideoIsLive(effectiveId)) {
      return liveStreamResponse();
    }
    recordYtdlpFallback();
    return await downloadWithMirrorFallback(effectiveId);
  }

  // Clamp open-ended (`bytes=0-`, `bytes=<start>-`) and oversized (`> 1 MB`) browser ranges
  // into closed chunks so both Layer 2 probe and upstream proxy match what googlevideo accepts.
  const upstreamRange = clampUpstreamRangeHeader(clientRange);

  // Direct stream proxy via Innertube / cached resolver + Smart Mirror fallback.
  // If YouTube hasn't answered after 2.5s and title+artist are known, launch a lightweight
  // speculative SoundCloud search in the background (1 HTTP GET, 0 CPU, never blocks YouTube)
  // so fallback saves ~1.5s if YouTube turns out unavailable.
  const speculativeScAbort = new AbortController();
  const onReqAbortSpeculative = () => speculativeScAbort.abort(req.signal.reason);
  if (!req.signal.aborted) {
    req.signal.addEventListener('abort', onReqAbortSpeculative, { once: true });
  }
  const speculativeTimer =
    title && artist && !req.signal.aborted
      ? setTimeout(() => {
          if (req.signal.aborted || speculativeScAbort.signal.aborted) return;
          speculativeScPromise = findBestSoundCloudMatch(title, artist, 0, {
            timeoutMs: 3200,
            signal: speculativeScAbort.signal,
            minScore: 48,
          }).catch(() => null);
        }, 2500)
      : null;

  let resolved: Awaited<ReturnType<typeof resolveYtStream>>;
  const resolveStartedAt = Date.now();
  try {
    resolved = await resolveYtStream(id, {
      title,
      artist,
      quality,
      signal: req.signal,
      probeRange: upstreamRange,
      preferMp4,
      skipMirror: Boolean(title || artist),
    });
  } finally {
    if (speculativeTimer) clearTimeout(speculativeTimer);
    req.signal.removeEventListener('abort', onReqAbortSpeculative);
  }
  observeStreamResolveMs('youtube', Date.now() - resolveStartedAt);
  if (resolved?.url) {
    recordYtResolverSource(resolved.source === 'yt-dlp' ? 'daemon' : 'innertube');
  } else if (!resolved?.isLive && !req.signal.aborted) {
    recordYtResolverSource('failed');
  }

  if (resolved?.url || resolved?.isLive) {
    speculativeScAbort.abort();
    speculativeScPromise = null;
  }
  if (resolved?.isLive) {
    return liveStreamResponse();
  }
  if (resolved?.unavailable) {
    return await unavailableWithSoundCloudFallback();
  }
  if (resolved?.timedOut) {
    speculativeScAbort.abort();
    // Do NOT fall through to Step C disk download when yt-dlp already timed out
    return timeoutResponse();
  }

  effectiveId = resolved?.mirrorId || effectiveId;
  if (effectiveId !== id) {
    const mirrorDiskFile = findCachedYtDiskFile(effectiveId, preferMp4);
    if (mirrorDiskFile) {
      return await streamFile(mirrorDiskFile, req);
    }
  }

  let pendingCookieAlertReason: string | null = null;

  if (resolved?.url) {
    const tryProxyResolvedStream = async (
      stream: ResolvedYtStream,
      targetId: string
    ): Promise<{ response: Response } | { is403: boolean }> => {
      // Use the exact same allowlisted header builder and clamped closed Range as Layer 2 probe
      // (User-Agent, Accept, Accept-Language, Accept-Encoding: identity, Origin, Referer + Range).
      const fetchHeaders = buildYtUpstreamRequestHeaders(stream.headers, upstreamRange);

      try {
        // Un-ranged GET (!upstreamRange) OR open-ended / oversized Range (`bytes=<start>-` or >512 KB)
        // uses a single continuous stream stitched from safe 512 KB upstream chunks:
        // - Avoids YouTube's ~20 KB/s un-ranged throttling
        // - Eliminates iOS AVFoundation stalls caused by artificially closing open-ended 206 at 512 KB
        // - Reuses the 512 KB normalized head-chunk RAM cache (< 1 ms) for iOS's 4-5 startup Range probes
        const continuousRangeSpec = upstreamRange
          ? parseContinuousRangeRequest(clientRange, MAX_UPSTREAM_RANGE_CHUNK_BYTES)
          : null;

        let cachedHead = getCachedYtHeadChunk(targetId, stream, preferMp4);
        const isTwoByteProbe = isTwoByteRangeProbe(clientRange);
        if (preferMp4 && !cachedHead && !req.signal.aborted && isTwoByteProbe) {
          // Fast path for iOS Safari's initial `Range: bytes=0-1` probe:
          // resolve on the VERY FIRST ~4-16 KB TCP packet (~80-120 ms) while the same
          // upstream `bytes=0-524287` connection drains the rest of the 512 KB head into RAM.
          const early = await warmYtHeadChunkEarlyHeader(targetId, stream, true, req.signal);
          if (early && early.leadingBytes.byteLength >= 2 && early.totalSize >= 2) {
            const twoBytes = Uint8Array.from(early.leadingBytes.subarray(0, 2));
            const probeHeaders = new Headers(corsHeaders);
            probeHeaders.set('Accept-Ranges', 'bytes');
            probeHeaders.set('Cache-Control', 'public, max-age=3600, no-transform');
            probeHeaders.set('Content-Type', early.contentType);
            probeHeaders.set('Content-Encoding', 'identity');
            setKnownStreamContentLength(probeHeaders, 2);
            probeHeaders.set('Content-Range', `bytes 0-1/${early.totalSize}`);
            if (early.durationSec && early.durationSec > 0) {
              probeHeaders.set('X-Track-Duration', String(early.durationSec));
            }
            mergeVaryRange(probeHeaders, preferMp4);
            return {
              response: new Response(twoBytes, {
                status: 206,
                headers: probeHeaders,
              }),
            };
          }
        } else if (
          preferMp4 &&
          !cachedHead &&
          !req.signal.aborted &&
          continuousRangeSpec &&
          continuousRangeSpec.start === 0
        ) {
          // Warm or join the in-flight 512 KB head fetch so 0-EOF, 147456-EOF, 311296-EOF all hit RAM
          cachedHead = await warmYtHeadChunk(targetId, stream, true, req.signal);
        }

        // Instant < 1 ms RAM (or live-warming singleflight) response for closed ranges inside the first 512 KB
        if (!continuousRangeSpec && upstreamRange) {
          const closedHit = parseClosedByteRange(upstreamRange);
          if (closedHit) {
            const { start: rStart, end: rEndRaw } = closedHit;
            if (cachedHead && rStart < cachedHead.totalSize) {
              const rEnd = Math.min(rEndRaw, cachedHead.totalSize - 1);
              if (rEnd < cachedHead.data.byteLength) {
                const slice = Uint8Array.from(cachedHead.data.subarray(rStart, rEnd + 1));
                const hitHeaders = new Headers(corsHeaders);
                hitHeaders.set('Accept-Ranges', 'bytes');
                hitHeaders.set('Cache-Control', 'public, max-age=3600, no-transform');
                hitHeaders.set('Content-Type', cachedHead.contentType);
                hitHeaders.set('Content-Encoding', 'identity');
                setKnownStreamContentLength(hitHeaders, slice.byteLength);
                hitHeaders.set('Content-Range', `bytes ${rStart}-${rEnd}/${cachedHead.totalSize}`);
                if (cachedHead.durationSec && cachedHead.durationSec > 0) {
                  hitHeaders.set('X-Track-Duration', String(cachedHead.durationSec));
                }
                mergeVaryRange(hitHeaders, preferMp4);
                return {
                  response: new Response(slice, {
                    status: 206,
                    headers: hitHeaders,
                  }),
                };
              }
            } else if (!cachedHead && rEndRaw < YT_HEAD_CHUNK_BYTES && !req.signal.aborted) {
              const liveSlice = await readYtHeadRangeIfWarming(
                targetId,
                stream,
                preferMp4,
                rStart,
                rEndRaw,
                req.signal
              );
              if (liveSlice) {
                const hitHeaders = new Headers(corsHeaders);
                hitHeaders.set('Accept-Ranges', 'bytes');
                hitHeaders.set('Cache-Control', 'public, max-age=3600, no-transform');
                hitHeaders.set('Content-Type', liveSlice.contentType);
                hitHeaders.set('Content-Encoding', 'identity');
                setKnownStreamContentLength(hitHeaders, liveSlice.data.byteLength);
                hitHeaders.set(
                  'Content-Range',
                  `bytes ${rStart}-${rStart + liveSlice.data.byteLength - 1}/${liveSlice.totalSize}`
                );
                if (liveSlice.durationSec && liveSlice.durationSec > 0) {
                  hitHeaders.set('X-Track-Duration', String(liveSlice.durationSec));
                }
                mergeVaryRange(hitHeaders, preferMp4);
                return {
                  response: new Response(Uint8Array.from(liveSlice.data), {
                    status: 206,
                    headers: hitHeaders,
                  }),
                };
              }
            }
          }
        }

        if ((!upstreamRange || continuousRangeSpec) && !req.signal.aborted) {
          const chunked = await tryChunkedFullAudioResponse(
            stream,
            corsHeaders,
            req.signal,
            preferMp4,
            continuousRangeSpec,
            cachedHead
          );
          if ('response' in chunked) {
            return { response: chunked.response };
          }
          if (chunked.status === 416) {
            const rangeErrHeaders = new Headers(corsHeaders);
            if (chunked.contentRange) {
              rangeErrHeaders.set('Content-Range', chunked.contentRange);
            }
            mergeVaryRange(rangeErrHeaders, preferMp4);
            return { response: new Response(null, { status: 416, headers: rangeErrHeaders }) };
          }
          if (!chunked.canFallbackUnranged) {
            const invalidReason = chunked.invalidReason;
            const is403 = chunked.is403;
            console.warn(
              `[YT STREAM] Rejected chunked ${continuousRangeSpec ? 'range' : 'full'} stream for ${targetId} (source=${stream.source}, cached=${Boolean(stream.cached)}, proxy=${Boolean(stream.viaProxy)}, cookies=${Boolean(stream.usedCookies)}): ${invalidReason}`
            );
            if (stream.usedCookies === true && is403) {
              pendingCookieAlertReason = `googlevideo 403 on cookie stream ${targetId}: ${invalidReason}`;
            }
            if (is403 && stream.source === 'innertube' && stream.cached !== true) {
              markYtVideoInnertube403(targetId, stream.usedCookies === true);
              if (targetId !== id) {
                markYtVideoInnertube403(id, false);
              }
            } else {
              invalidateYtStream(targetId);
              invalidateYtHeadChunk(targetId);
              if (targetId !== id) {
                invalidateYtStream(id);
                invalidateYtHeadChunk(id);
              }
            }
            return { is403 };
          }
        }

        let failedPrepared: Exclude<
          Awaited<ReturnType<typeof prepareValidatedAudioProxyResponse>>,
          { response: Response }
        > | null = null;
        const resolvedAt = stream.resolvedAt ?? 0;
        const closedRange = parseClosedByteRange(upstreamRange);
        const rangeStart = closedRange ? closedRange.start : null;
        const rangeEnd = closedRange ? closedRange.end : null;
        const isFreshYtDlpStream =
          stream.source === 'yt-dlp' &&
          (resolvedAt === 0 || Date.now() - resolvedAt < FAST_START_WINDOW_MS);
        const primaryUrlMeta = extractYtStreamItagAndClen(stream.url);
        const fastStartStrictlyMatchesPrimary = isByteIdenticalFastStartUrl(
          stream.url,
          stream.fastStartUrl
        );
        const useFastStart =
          fastStartStrictlyMatchesPrimary &&
          isFreshYtDlpStream &&
          rangeStart !== null &&
          rangeEnd !== null;

        // Instant t+0s playback across all offsets (<= 512 KB chunks) ONLY when fastStartUrl (WEB_CREATOR)
        // has strictly identical itag + clen to stream.url (TVHTML5), preventing MP4 moov/stco corruption.
        // Never return synthetic/placeholder bytes for Range: bytes=0-1; always serve real upstream bytes.
        if (useFastStart && stream.fastStartUrl && rangeStart !== null && rangeEnd !== null) {
          try {
            const fastEnd = Math.min(
              rangeEnd,
              rangeStart + MAX_UPSTREAM_RANGE_CHUNK_BYTES - 1
            );
            const fastRange = `bytes=${rangeStart}-${fastEnd}`;
            const fastFetchHeaders =
              fastRange === upstreamRange
                ? fetchHeaders
                : buildYtUpstreamRequestHeaders(stream.headers, fastRange);
            const fastRes = await ytFetch(
              stream.fastStartUrl,
              {
                method: 'GET',
                headers: fastFetchHeaders,
                redirect: 'follow',
                signal: req.signal,
              },
              { useProxy: Boolean(stream.viaProxy) }
            );
            const fastParsedRange = parseContentRangeHeader(
              fastRes.headers.get('content-range')
            );
            const expectedTotalBytes = primaryUrlMeta.clen
              ? Number.parseInt(primaryUrlMeta.clen, 10)
              : NaN;
            const fastTotalMismatchesPrimary = Boolean(
              fastParsedRange &&
                Number.isSafeInteger(expectedTotalBytes) &&
                expectedTotalBytes > 0 &&
                fastParsedRange.total !== expectedTotalBytes
            );
            if (fastTotalMismatchesPrimary) {
              fastRes.body?.cancel().catch(() => {});
            } else {
              const fastPrepared = await prepareValidatedAudioProxyResponse(
                fastRes,
                stream.mimeType || 'audio/mp4',
                corsHeaders,
                { requestedRange: fastRange, preferMp4, signal: req.signal }
              );
              if ('response' in fastPrepared) {
                return { response: fastPrepared.response };
              }
            }
          } catch (fastErr: unknown) {
            if (req.signal.aborted) {
              throw fastErr;
            }
          }
        }

        const maxActivationRetries =
          stream.source === 'yt-dlp' && resolvedAt > 0 && Date.now() - resolvedAt < 6500
            ? 3
            : 0;

        for (let activationAttempt = 0; ; activationAttempt++) {
          const upstreamRes = await ytFetch(
            stream.url,
            {
              method: 'GET',
              headers: fetchHeaders,
              redirect: 'follow',
              signal: req.signal,
            },
            { useProxy: Boolean(stream.viaProxy) }
          );

          const candidate = await prepareValidatedAudioProxyResponse(
            upstreamRes,
            stream.mimeType || 'audio/mp4',
            corsHeaders,
            { requestedRange: upstreamRange, preferMp4, signal: req.signal }
          );
          if ('response' in candidate) {
            return { response: candidate.response };
          }
          failedPrepared = candidate;

          // Fast TVHTML5 URLs take ~3.0-3.7s to activate on googlevideo edge nodes.
          // Retry the SAME URL instead of invalidating and re-resolving back into t+0s 403.
          const isFreshActivation403 =
            activationAttempt < maxActivationRetries &&
            /\b403\b/.test(candidate.invalidReason) &&
            !req.signal.aborted;

          if (!isFreshActivation403) {
            break;
          }

          const ageMs = Date.now() - resolvedAt;
          const waitMs =
            activationAttempt === 0
              ? Math.max(450, 3650 - ageMs)
              : activationAttempt === 1
                ? 700
                : 950;
          if (ageMs + waitMs > 7200) {
            break;
          }
          await sleepAbortable(waitMs, req.signal);
        }

        const prepared = failedPrepared!;

        // Upstream 416 (out-of-bounds seek): forward directly without evicting a healthy cached URL or running Step C
        if (prepared.status === 416) {
          const rangeErrHeaders = new Headers(corsHeaders);
          if (prepared.contentRange) {
            rangeErrHeaders.set('Content-Range', prepared.contentRange);
          }
          mergeVaryRange(rangeErrHeaders);
          return { response: new Response(null, { status: 416, headers: rangeErrHeaders }) };
        }

        const invalidReason = prepared.invalidReason;
        const is403 = /\b403\b/.test(invalidReason);

        const rangeLabel =
          clientRange && clientRange !== upstreamRange
            ? `${upstreamRange || 'none'} (client=${clientRange})`
            : upstreamRange || 'none';
        console.warn(
          `[YT STREAM] Rejected upstream payload for ${targetId} (source=${stream.source}, cached=${Boolean(stream.cached)}, proxy=${Boolean(stream.viaProxy)}, cookies=${Boolean(stream.usedCookies)}, range=${rangeLabel}): ${invalidReason}`
        );
        // Defer cookie degradation alert: NEVER alert for anonymous streams (usedCookies !== true),
        // and suppress the alert if fallback subsequently recovers the audio stream.
        if (stream.usedCookies === true && is403) {
          pendingCookieAlertReason = `googlevideo 403 on cookie stream ${targetId}: ${invalidReason}`;
        }
        if (is403 && stream.source === 'innertube' && stream.cached !== true) {
          // Only pin the 15-minute per-video skip & bump the Layer 2 circuit-breaker when a
          // FRESHLY resolved Innertube URL gets 403; stale cached URLs get 1 fast Layer 2 refresh first.
          markYtVideoInnertube403(targetId, stream.usedCookies === true);
          if (targetId !== id) {
            markYtVideoInnertube403(id, false);
          }
        } else {
          invalidateYtStream(targetId);
          invalidateYtHeadChunk(targetId);
          if (targetId !== id) {
            invalidateYtStream(id);
            invalidateYtHeadChunk(id);
          }
        }
        return { is403 };
      } catch (fetchErr: unknown) {
        if (req.signal.aborted) {
          throw fetchErr;
        }
        const errObj = fetchErr as {
          code?: string;
          message?: string;
          cause?: { code?: string; message?: string };
        };
        const errMsg =
          [errObj?.code, errObj?.message, errObj?.cause?.code, errObj?.cause?.message]
            .filter(Boolean)
            .join(' | ') || String(fetchErr || '');
        if (stream.viaProxy && isProxyConnectionError(errMsg)) {
          recordProxyConnectFailure(errMsg);
        }
        invalidateYtStream(targetId);
        if (targetId !== id) {
          invalidateYtStream(id);
        }
        console.warn(`[YT STREAM] Direct fetch error for ${targetId}:`, errMsg);
        return { is403: false };
      }
    };

    const firstTry = await tryProxyResolvedStream(resolved, effectiveId);
    if ('response' in firstTry) {
      return firstTry.response;
    }

    // Gentle 403 self-heal:
    // 1. If a CACHED Innertube URL returned 403 (e.g. expired), re-resolve ONCE via Layer 2
    //    (`forceRefresh: true`, WITHOUT `skipInnertube`) in ~0.5-1s. If Layer 2 fails probe
    //    `bytes=524288-525311`, `resolveYtStream` automatically falls through to Layer 3 (`yt-dlp`).
    // 2. Only fall back explicitly to Layer 3 (`skipInnertube: true, forceYtDlp: true`) when a
    //    FRESH Innertube (or anonymous) URL gets 403.
    let shouldFallbackToYtDlp =
      firstTry.is403 &&
      (resolved.source === 'innertube' || resolved.usedCookies !== true) &&
      !req.signal.aborted;

    if (
      firstTry.is403 &&
      resolved.source === 'innertube' &&
      resolved.cached === true &&
      !req.signal.aborted
    ) {
      const refreshedResolved = await resolveYtStream(effectiveId, {
        title,
        artist,
        quality,
        signal: req.signal,
        forceRefresh: true,
        probeRange: upstreamRange,
        preferMp4,
      });
      if (refreshedResolved?.isLive) {
        return liveStreamResponse();
      }
      if (refreshedResolved?.unavailable) {
        return unavailableResponse();
      }
      if (refreshedResolved?.timedOut) {
        return timeoutResponse();
      }
      if (refreshedResolved?.url) {
        effectiveId = refreshedResolved.mirrorId || effectiveId;
        const refreshTry = await tryProxyResolvedStream(refreshedResolved, effectiveId);
        if ('response' in refreshTry) {
          return refreshTry.response;
        }
        // Only escalate to explicit yt-dlp fallback if the refreshed URL was still Innertube 403
        // (if forceRefresh already fell through to yt-dlp and failed, avoid running yt-dlp twice).
        shouldFallbackToYtDlp =
          refreshTry.is403 && refreshedResolved.source === 'innertube' && !req.signal.aborted;
      } else {
        shouldFallbackToYtDlp = false;
      }
    }

    if (shouldFallbackToYtDlp) {
      const fallbackResolved = await resolveYtStream(effectiveId, {
        title,
        artist,
        quality,
        signal: req.signal,
        bypassCache: true,
        skipInnertube: true,
        forceYtDlp: true,
        skipAnonymous: true,
        preferMp4,
      });
      if (fallbackResolved?.isLive) {
        return liveStreamResponse();
      }
      if (fallbackResolved?.unavailable) {
        return await unavailableWithSoundCloudFallback();
      }
      if (fallbackResolved?.timedOut) {
        return timeoutResponse();
      }
      if (fallbackResolved?.url) {
        effectiveId = fallbackResolved.mirrorId || effectiveId;
        const retryTry = await tryProxyResolvedStream(fallbackResolved, effectiveId);
        if ('response' in retryTry) {
          return retryTry.response;
        }
      }
    }
  }

  // Fast Smart Fallback: when YouTube stream extraction returned no playable URL (e.g. "No playable
  // stream URL extracted") or upstream failed, recover via SoundCloud BEFORE stalling in Step C yt-dlp.
  if (!req.signal.aborted && (title || artist)) {
    const scRecovered = await tryYoutubeSoundCloudFallback();
    if (scRecovered) return scRecovered;
  }

  // Disk cache fallback via singleflight yt-dlp download (uses mirrorId when a mirror was resolved)
  if (req.signal.aborted) {
    return new Response(null, { status: 499, headers: corsHeaders });
  }
  invalidateYtStream(effectiveId);
  if (isYtVideoUnavailable(effectiveId)) {
    return await unavailableWithSoundCloudFallback();
  }
  if (await checkYtVideoIsLive(effectiveId)) {
    return liveStreamResponse();
  }
  recordYtdlpFallback(false);
  try {
    return await downloadWithMirrorFallback(effectiveId);
  } catch (diskErr) {
    if (
      pendingCookieAlertReason &&
      !req.signal.aborted &&
      !isYtDlpAbortError(diskErr) &&
      !isYtDlpBusyError(diskErr) &&
      !isVideoUnavailableErr(diskErr)
    ) {
      recordCookieAuthDegradation(pendingCookieAlertReason);
    }
    if (!req.signal.aborted && !isYtDlpAbortError(diskErr)) {
      const scRecovered = await tryYoutubeSoundCloudFallback();
      if (scRecovered) return scRecovered;
    }
    throw diskErr;
  }
}
