// ECHOLITH - Validated Audio Proxy Responses, Disk Streaming, Headers & Failure Tracking
import { NextRequest } from 'next/server';
import fs from 'fs';
import path from 'path';
import {
  createSafeStreamController,
  wrapNodeReadStreamSafely,
  type SafeStreamController,
} from '@/lib/safeReadableStream';
import { getCorsHeaders } from '@/lib/cors';
import { getClientIp } from '@/lib/rateLimit';
import { isIosCompatibleAudio } from '@/lib/yt-stream-resolver';
import { detectLeadingMp4MoovEnd, normalizeLeadingYoutubeMp4Chunk } from '@/lib/mp4IosFix';
import { sliceBufferForHttpRange } from '@/lib/soundcloudHls';
import {
  FIRST_CHUNK_READ_TIMEOUT_MS,
  isTwoByteRangeProbe,
  isZeroStartByteRange,
  parseContentRangeHeader,
  parseSingleByteRange,
} from './rangeUtils';

/**
 * Sets both standard `Content-Length` and internal `X-Stream-Content-Length` mirror so
 * `scripts/server-entry.mjs` can restore exact fixed-length framing after Next.js 16's
 * App Router `sendResponse` strips `Content-Length` (required by iOS AppleCoreMedia on 206).
 */
export function setKnownStreamContentLength(
  headers: Headers,
  byteLength: number | string | null | undefined
): void {
  if (byteLength === null || byteLength === undefined) return;
  const str = typeof byteLength === 'number' ? String(byteLength) : byteLength.trim();
  if (!/^\d+$/.test(str)) return;
  headers.set('Content-Length', str);
  headers.set('X-Stream-Content-Length', str);
}

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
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

export function isIosOrSafariRequest(req: NextRequest, searchParams: URLSearchParams): boolean {
  const compat = (searchParams.get('compat') || '').trim().toLowerCase();
  if (compat === 'ios' || compat === 'safari' || compat === 'mp4') {
    return true;
  }
  const ua = req.headers.get('user-agent') || '';
  if (/iP(?:hone|ad|od)|CFNetwork|AppleCoreMedia/i.test(ua)) {
    return true;
  }
  return (
    /Safari\//i.test(ua) &&
    !/(?:Chrome|Chromium|CriOS|Edg|EdgiOS|EdgA|Android|Firefox|FxiOS|OPR|OPiOS|Brave|Vivaldi)/i.test(
      ua
    )
  );
}

export function mergeVaryRange(baseHeaders: Headers, includeUserAgent = false): void {
  const existing = baseHeaders.get('Vary') || '';
  const parts = existing
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.some((p) => p.toLowerCase() === 'range')) {
    parts.push('Range');
  }
  if (includeUserAgent && !parts.some((p) => p.toLowerCase() === 'user-agent')) {
    parts.push('User-Agent');
  }
  baseHeaders.set('Vary', parts.join(', '));
}

export function isAcceptedAudioContentType(rawHeader: string | null): boolean {
  if (!rawHeader) return false;
  const normalized = rawHeader.split(';')[0].trim().toLowerCase();
  if (!normalized) return false;
  return normalized.startsWith('audio/') || normalized === 'application/octet-stream';
}

export function looksLikeTextOrMarkupPayload(chunk: Uint8Array): boolean {
  if (chunk.byteLength === 0) return true;
  const sampleLen = Math.min(chunk.byteLength, 96);
  const head = new TextDecoder('utf-8', { fatal: false })
    .decode(chunk.subarray(0, sampleLen))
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

export async function readFirstNonEmptyChunkWithTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs: number
): Promise<Uint8Array | null | 'timeout'> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;
  const timeoutPromise = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve('timeout');
    }, timeoutMs);
  });

  const readLoop = (async (): Promise<Uint8Array | null> => {
    while (!timedOut) {
      const { done, value } = await reader.read();
      if (done) return null;
      if (value && value.byteLength > 0) return value;
    }
    return null;
  })();
  readLoop.catch(() => {});

  try {
    return await Promise.race([readLoop, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function readExactPrefixBytes(
  initialChunk: Uint8Array,
  reader: ReadableStreamDefaultReader<Uint8Array>,
  targetLen: number
): Promise<Uint8Array> {
  if (initialChunk.byteLength >= targetLen) {
    return initialChunk.slice(0, targetLen);
  }
  const out = new Uint8Array(targetLen);
  let filled = 0;
  out.set(initialChunk, 0);
  filled += initialChunk.byteLength;
  while (filled < targetLen) {
    const next = await readFirstNonEmptyChunkWithTimeout(reader, FIRST_CHUNK_READ_TIMEOUT_MS);
    if (!next || next === 'timeout') break;
    const take = Math.min(targetLen - filled, next.byteLength);
    out.set(next.subarray(0, take), filled);
    filled += take;
  }
  return out.slice(0, filled);
}

export async function bufferLeadingMp4MoovIfNeeded(
  initialChunk: Uint8Array,
  reader: ReadableStreamDefaultReader<Uint8Array>
): Promise<Uint8Array> {
  let buffered = initialChunk;
  if (buffered.byteLength < 64) {
    const parts: Uint8Array[] = [buffered];
    let total = buffered.byteLength;
    while (total < 64) {
      const next = await readFirstNonEmptyChunkWithTimeout(reader, FIRST_CHUNK_READ_TIMEOUT_MS);
      if (!next || next === 'timeout') break;
      parts.push(next);
      total += next.byteLength;
    }
    if (parts.length > 1) {
      const merged = new Uint8Array(total);
      let off = 0;
      for (const p of parts) {
        merged.set(p, off);
        off += p.byteLength;
      }
      buffered = merged;
    }
  }

  const moovEnd = detectLeadingMp4MoovEnd(buffered);
  if (!moovEnd || buffered.byteLength >= moovEnd) {
    return buffered;
  }

  const parts: Uint8Array[] = [buffered];
  let total = buffered.byteLength;
  while (total < moovEnd) {
    const next = await readFirstNonEmptyChunkWithTimeout(reader, FIRST_CHUNK_READ_TIMEOUT_MS);
    if (!next || next === 'timeout') break;
    parts.push(next);
    total += next.byteLength;
  }
  const merged = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    merged.set(p, off);
    off += p.byteLength;
  }
  return merged;
}

export function buildBufferAudioResponse(
  buf: Buffer,
  contentType: string,
  clientRange: string | null,
  isDownload: boolean,
  corsHeaders: Record<string, string>,
  durationSec: number,
  extraHeaders?: Record<string, string>
): Response {
  const effectiveRange = isDownload ? null : clientRange;
  const sliced = sliceBufferForHttpRange(buf, effectiveRange);

  if (sliced.status === 416) {
    const errHeaders = new Headers(corsHeaders);
    errHeaders.set('Content-Range', sliced.contentRange || `bytes */${sliced.totalSize}`);
    mergeVaryRange(errHeaders);
    return new Response(null, { status: 416, headers: errHeaders });
  }

  const bodyBytes = sliced.body || buf;
  const headers = new Headers(corsHeaders);
  headers.set('Accept-Ranges', 'bytes');
  setKnownStreamContentLength(headers, bodyBytes.byteLength);
  headers.set('X-Audio-Bytes', String(sliced.totalSize));
  headers.set('Content-Type', contentType || 'audio/mp4');
  headers.set('Content-Encoding', 'identity');
  headers.set('Cache-Control', 'public, max-age=86400, no-transform');
  if (sliced.status === 206 && sliced.contentRange) {
    headers.set('Content-Range', sliced.contentRange);
  }
  if (durationSec > 0) {
    headers.set('X-Track-Duration', String(durationSec));
  }
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
  }
  mergeVaryRange(headers);

  // Copy only the requested slice when 206 so the full parent Buffer can be GC'd right after response
  const responsePayload =
    sliced.status === 206 ? Uint8Array.from(bodyBytes) : bodyBytes;

  return new Response(responsePayload as unknown as BodyInit, {
    status: sliced.status,
    headers,
  });
}

export async function streamFile(filePath: string, req: NextRequest): Promise<Response> {
  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const ext = path.extname(filePath).toLowerCase();

  let contentType = 'audio/mp4';
  if (ext === '.webm') contentType = 'audio/webm';
  else if (ext === '.mp3') contentType = 'audio/mpeg';
  else if (ext === '.opus') contentType = 'audio/opus';
  else if (ext === '.ogg') contentType = 'audio/ogg';

  const corsHeaders = getCorsHeaders(req);
  const range = req.headers.get('range');

  if (range) {
    const parsedRange = parseSingleByteRange(range, fileSize);
    if (!parsedRange) {
      const errHeaders = new Headers(corsHeaders);
      errHeaders.set('Content-Range', `bytes */${fileSize}`);
      mergeVaryRange(errHeaders);
      return new Response(null, { status: 416, headers: errHeaders });
    }

    const { start, end: chunkEnd } = parsedRange;
    const chunkSize = chunkEnd - start + 1;
    const fileStream = fs.createReadStream(filePath, { start, end: chunkEnd });

    const headers = new Headers(corsHeaders);
    headers.set('Content-Range', `bytes ${start}-${chunkEnd}/${fileSize}`);
    headers.set('Accept-Ranges', 'bytes');
    setKnownStreamContentLength(headers, chunkSize);
    headers.set('X-Audio-Bytes', fileSize.toString());
    headers.set('Content-Type', contentType);
    headers.set('Content-Encoding', 'identity');
    headers.set('Cache-Control', 'public, max-age=86400, no-transform');
    mergeVaryRange(headers);

    return new Response(wrapNodeReadStreamSafely(fileStream, req.signal), {
      status: 206,
      headers,
    });
  }

  // Full file request (status 200) — streamed via ReadStream (zero full-file RAM buffering)
  const fileStream = fs.createReadStream(filePath);

  const headers = new Headers(corsHeaders);
  headers.set('Accept-Ranges', 'bytes');
  setKnownStreamContentLength(headers, fileSize);
  headers.set('X-Audio-Bytes', fileSize.toString());
  headers.set('Content-Type', contentType);
  headers.set('Content-Encoding', 'identity');
  headers.set('Cache-Control', 'public, max-age=86400, no-transform');
  mergeVaryRange(headers);

  return new Response(wrapNodeReadStreamSafely(fileStream, req.signal), {
    status: 200,
    headers,
  });
}

export async function prepareValidatedAudioProxyResponse(
  upstreamRes: Response,
  fallbackContentType: string,
  corsHeaders: Record<string, string>,
  options?: { requestedRange?: string | null; preferMp4?: boolean; signal?: AbortSignal }
): Promise<
  | { response: Response }
  | { invalidReason: string; status?: number; contentRange?: string | null }
> {
  if (upstreamRes.status === 416) {
    const contentRange = upstreamRes.headers.get('content-range');
    upstreamRes.body?.cancel().catch(() => {});
    return {
      invalidReason: 'Upstream status 416',
      status: 416,
      contentRange,
    };
  }

  if (!upstreamRes.ok && upstreamRes.status !== 206) {
    upstreamRes.body?.cancel().catch(() => {});
    return {
      invalidReason: `Upstream status ${upstreamRes.status}`,
      status: upstreamRes.status,
    };
  }

  const rawContentType = upstreamRes.headers.get('content-type');
  if (!isAcceptedAudioContentType(rawContentType)) {
    upstreamRes.body?.cancel().catch(() => {});
    return {
      invalidReason: `Unsupported upstream Content-Type: ${rawContentType || 'missing'}`,
    };
  }
  const preNormalizedMime = rawContentType?.split(';')[0].trim().toLowerCase();
  if (
    options?.preferMp4 &&
    preNormalizedMime &&
    preNormalizedMime !== 'application/octet-stream' &&
    !isIosCompatibleAudio(preNormalizedMime, null)
  ) {
    upstreamRes.body?.cancel().catch(() => {});
    return {
      invalidReason: `Incompatible upstream Content-Type for iOS/Safari: ${preNormalizedMime}`,
    };
  }

  const contentLengthHeader = upstreamRes.headers.get('content-length');
  if (contentLengthHeader !== null && Number(contentLengthHeader) === 0) {
    upstreamRes.body?.cancel().catch(() => {});
    return { invalidReason: 'Upstream returned Content-Length: 0' };
  }

  if (!upstreamRes.body) {
    return { invalidReason: 'Upstream response has no body stream' };
  }

  const reader = upstreamRes.body.getReader();
  let firstChunk: Uint8Array | null | 'timeout';
  try {
    firstChunk = await readFirstNonEmptyChunkWithTimeout(reader, FIRST_CHUNK_READ_TIMEOUT_MS);
  } catch (readErr) {
    reader.cancel().catch(() => {});
    const detail = readErr instanceof Error ? readErr.message : String(readErr || 'read error');
    return { invalidReason: `Upstream first-chunk read failed: ${detail}` };
  }

  if (firstChunk === 'timeout') {
    reader.cancel().catch(() => {});
    return {
      invalidReason: `Upstream first-chunk read timed out after ${Math.round(FIRST_CHUNK_READ_TIMEOUT_MS / 1000)}s`,
    };
  }

  if (!firstChunk || firstChunk.byteLength === 0) {
    reader.cancel().catch(() => {});
    return { invalidReason: 'Upstream returned 0-byte audio stream' };
  }

  if (looksLikeTextOrMarkupPayload(firstChunk)) {
    reader.cancel().catch(() => {});
    return { invalidReason: 'Upstream returned non-audio text/HTML/JSON payload' };
  }

  const normalizedMime = rawContentType?.split(';')[0].trim().toLowerCase();
  const finalContentType =
    normalizedMime && normalizedMime !== 'application/octet-stream'
      ? normalizedMime
      : options?.preferMp4
      ? 'audio/mp4'
      : fallbackContentType;

  // Strict Safari / AppleCoreMedia `Range: bytes=0-1` probe compliance:
  // always reply with HTTP 206, Content-Type (audio/mp4 on iOS), Accept-Ranges: bytes,
  // Content-Length: 2, and Content-Range: bytes 0-1/<total> (even if upstream widens or omits Content-Length).
  const isSafariTwoByteProbe = isTwoByteRangeProbe(options?.requestedRange);
  if (isSafariTwoByteProbe) {
    const parsedUpstreamRange = parseContentRangeHeader(upstreamRes.headers.get('content-range'));
    const parsedFullLength =
      upstreamRes.status === 200 && contentLengthHeader
        ? Number.parseInt(contentLengthHeader, 10)
        : NaN;
    const totalSize =
      parsedUpstreamRange && parsedUpstreamRange.start === 0 && parsedUpstreamRange.total >= 2
        ? parsedUpstreamRange.total
        : Number.isSafeInteger(parsedFullLength) && parsedFullLength >= 2
        ? parsedFullLength
        : null;

    if (totalSize !== null) {
      let probeBytes: Uint8Array;
      try {
        probeBytes = await readExactPrefixBytes(firstChunk, reader, 2);
      } finally {
        reader.cancel().catch(() => {});
      }
      if (probeBytes.byteLength === 2) {
        const probeHeaders = new Headers(corsHeaders);
        probeHeaders.set('Accept-Ranges', 'bytes');
        probeHeaders.set('Cache-Control', 'public, max-age=3600, no-transform');
        probeHeaders.set('Content-Type', finalContentType);
        probeHeaders.set('Content-Encoding', 'identity');
        probeHeaders.set('Content-Length', '2');
        probeHeaders.set('Content-Range', `bytes 0-1/${totalSize}`);
        mergeVaryRange(probeHeaders, Boolean(options?.preferMp4));
        return {
          response: new Response(Buffer.from(probeBytes), {
            status: 206,
            headers: probeHeaders,
          }),
        };
      }
      return { invalidReason: 'Upstream returned fewer than 2 bytes for bytes=0-1 probe' };
    }
  }

  const contentRangeHeader = upstreamRes.headers.get('content-range');
  const parsedRangeHeader = parseContentRangeHeader(contentRangeHeader);
  const startsAtByteZero =
    upstreamRes.status === 200 ||
    (parsedRangeHeader !== null && parsedRangeHeader.start === 0) ||
    isZeroStartByteRange(options?.requestedRange);

  let initialChunk = firstChunk;
  let extractedTrackDurationSec: number | null = null;
  if (startsAtByteZero && finalContentType.includes('mp4')) {
    initialChunk = await bufferLeadingMp4MoovIfNeeded(initialChunk, reader);
    const mp4Norm = normalizeLeadingYoutubeMp4Chunk(initialChunk, Boolean(options?.preferMp4));
    initialChunk = mp4Norm.chunk;
    extractedTrackDurationSec = mp4Norm.durationSec;
  }

  const abortSignal = options?.signal;
  let safe: SafeStreamController<Uint8Array> | null = null;
  let readerReleased = false;
  let abortAttached = false;

  const cancelUpstreamReader = (reason?: unknown) => {
    if (readerReleased) return Promise.resolve();
    readerReleased = true;
    return reader.cancel(reason).catch(() => {});
  };

  const cleanupAbort = () => {
    if (abortAttached && abortSignal) {
      abortSignal.removeEventListener('abort', onSignalAbort);
      abortAttached = false;
    }
  };

  const onSignalAbort = () => {
    cleanupAbort();
    void cancelUpstreamReader(abortSignal?.reason);
    safe?.close();
  };

  if (abortSignal) {
    if (abortSignal.aborted) {
      void cancelUpstreamReader(abortSignal.reason);
    } else {
      abortSignal.addEventListener('abort', onSignalAbort, { once: true });
      abortAttached = true;
    }
  }

  const validatedStream = new ReadableStream<Uint8Array>({
    start(controller) {
      safe = createSafeStreamController(controller, () => {
        cleanupAbort();
        void cancelUpstreamReader();
      });
      if (abortSignal?.aborted) {
        safe.close();
        return;
      }
      safe.enqueue(initialChunk);
    },
    async pull() {
      if (!safe || safe.isClosed()) return;
      try {
        while (true) {
          if (abortSignal?.aborted || safe.isClosed()) {
            safe.close();
            return;
          }
          const { done, value } = await reader.read();
          if (done) {
            readerReleased = true;
            safe.close();
            return;
          }
          if (value && value.byteLength > 0) {
            safe.enqueue(value);
            return;
          }
        }
      } catch (err) {
        if (abortSignal?.aborted || safe.isClosed()) {
          safe.close();
          return;
        }
        safe.error(err);
      }
    },
    cancel(reason) {
      safe?.markClosed();
      cleanupAbort();
      return cancelUpstreamReader(reason);
    },
  });

  const responseHeaders = new Headers(corsHeaders);
  responseHeaders.set('Accept-Ranges', 'bytes');
  responseHeaders.set('Cache-Control', 'public, max-age=3600, no-transform');
  responseHeaders.set('Content-Type', finalContentType);
  mergeVaryRange(responseHeaders, Boolean(options?.preferMp4));

  const upstreamEncoding = upstreamRes.headers.get('content-encoding')?.trim().toLowerCase();
  if (!upstreamEncoding || upstreamEncoding === 'identity') {
    responseHeaders.set('Content-Encoding', 'identity');
    const exactKnownLen =
      contentLengthHeader ||
      (upstreamRes.status === 206 && parsedRangeHeader
        ? String(parsedRangeHeader.end - parsedRangeHeader.start + 1)
        : null);
    if (exactKnownLen) {
      setKnownStreamContentLength(responseHeaders, exactKnownLen);
      if (upstreamRes.status === 200) {
        responseHeaders.set('X-Audio-Bytes', exactKnownLen);
      }
    }
  }

  if (extractedTrackDurationSec && extractedTrackDurationSec > 0) {
    responseHeaders.set('X-Track-Duration', extractedTrackDurationSec.toString());
  }

  if (contentRangeHeader) responseHeaders.set('Content-Range', contentRangeHeader);

  return {
    response: new Response(validatedStream, {
      status: upstreamRes.status,
      headers: responseHeaders,
    }),
  };
}

export interface RecentStreamFailureEntry {
  status: number;
  retryAfter?: string;
  at: number;
}

const RECENT_FAILURE_TTL_MS = 15_000;
const MAX_RECENT_FAILURE_ENTRIES = 256;
const recentStreamFailures = new Map<string, RecentStreamFailureEntry>();

export function buildStreamStatusKey(req: NextRequest, provider: string, id: string): string {
  return `${getClientIp(req)}:${provider}:${id}`;
}

export function clearRecentStreamFailure(req: NextRequest, provider: string, id: string): void {
  recentStreamFailures.delete(buildStreamStatusKey(req, provider, id));
}

export function recordRecentStreamFailure(
  req: NextRequest,
  provider: string,
  id: string,
  status: number,
  retryAfter?: string
): void {
  const key = buildStreamStatusKey(req, provider, id);
  const now = Date.now();
  recentStreamFailures.delete(key);
  recentStreamFailures.set(key, { status, retryAfter, at: now });
  if (recentStreamFailures.size > MAX_RECENT_FAILURE_ENTRIES) {
    const oldestKey = recentStreamFailures.keys().next().value;
    if (oldestKey) recentStreamFailures.delete(oldestKey);
  }
}

export function getRecentStreamFailure(
  req: NextRequest,
  provider: string,
  id: string
): RecentStreamFailureEntry | null {
  const key = buildStreamStatusKey(req, provider, id);
  const entry = recentStreamFailures.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > RECENT_FAILURE_TTL_MS) {
    recentStreamFailures.delete(key);
    return null;
  }
  return entry;
}
