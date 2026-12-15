import { NextRequest } from 'next/server';
import { Readable } from 'stream';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { corsJson, corsOptionsResponse, enforceCors, getCorsHeaders } from '@/lib/cors';
import { getClientIp, guardApiRequest, peekRateLimit, RATE_LIMITS } from '@/lib/rateLimit';
import { isSafePublicHttpsUrl } from '@/lib/requestGuard';
import {
  getDefaultYtDlpTimeoutMs,
  isYtDlpAbortError,
  isYtDlpBusyError,
  runYtDlp,
} from '@/lib/ytdlp';
import {
  classifyCookieError,
  reportCookieSlotSuccess,
} from '@/lib/cookiePool';
import {
  buildYtUpstreamRequestHeaders,
  checkYtVideoIsLive,
  getCachedYtStream,
  getMirrorVideoId,
  getStickyCookieSlot,
  invalidateYtStream,
  isAnonAuthGateError,
  isAnonPassAllowedNow,
  isFatalVideoUnavailableError,
  isIosCompatibleAudio,
  isProxyConnectionError,
  isValidYtVideoId,
  isYtProxyUsableNow,
  isYtVideoLive,
  isYtVideoUnavailable,
  markYtVideoInnertube403,
  markYtVideoUnavailable,
  recordCookieAuthDegradation,
  recordProxyConnectFailure,
  recordStreamError,
  recordYtdlpFallback,
  type ResolvedYtStream,
  resolveYtStream,
  rotateStickyCookieSlot,
} from '@/lib/yt-stream-resolver';
import { getYtProxyUrl, ytFetch } from '@/lib/ytProxy';

class VideoUnavailableError extends Error {
  readonly videoId: string;
  constructor(videoId: string, detail?: string) {
    super(detail || `Video ${videoId} unavailable on YouTube`);
    this.name = 'VideoUnavailableError';
    this.videoId = videoId;
  }
}

function isVideoUnavailableErr(err: unknown): boolean {
  return (
    err instanceof VideoUnavailableError ||
    (Boolean(err) &&
      typeof err === 'object' &&
      (err as { name?: string }).name === 'VideoUnavailableError')
  );
}

const CACHE_DIR = path.join(os.tmpdir(), 'monolith-yt-cache');
try {
  if (!fs.existsSync(CACHE_DIR)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  }
} catch (e) {
  console.warn('[YT CACHE] Could not initialize cache directory:', e);
}

interface SharedDownloadJob {
  promise: Promise<string>;
  controller: AbortController;
  waiters: number;
}

const downloadJobs = new Map<string, SharedDownloadJob>();

function isIosOrSafariRequest(req: NextRequest, searchParams: URLSearchParams): boolean {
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

function findCachedFile(id: string, preferMp4 = false): string | null {
  const supportedExts = preferMp4 ? ['.m4a', '.mp3'] : ['.m4a', '.webm', '.mp3', '.opus'];
  for (const ext of supportedExts) {
    const p = path.join(CACHE_DIR, `${id}${ext}`);
    if (fs.existsSync(p)) {
      try {
        const stat = fs.statSync(p);
        if (stat.size > 1024) return p;
      } catch {}
    }
  }
  return null;
}

const MAX_DISK_CACHE_FILES = 30;
const MAX_DISK_CACHE_BYTES = 250 * 1024 * 1024; // 250 MB hard cap on /tmp cache
const AUDIUS_TRACK_ID_RE = /^[a-zA-Z0-9_-]{4,32}$/;
const MAX_AUDIUS_REDIRECTS = 3;

function cleanOldCacheFiles(
  maxFiles = MAX_DISK_CACHE_FILES,
  maxTotalBytes = MAX_DISK_CACHE_BYTES
) {
  try {
    const files = fs.readdirSync(CACHE_DIR);
    if (files.length === 0) return;

    const fileStats = files
      .map((name) => {
        const fullPath = path.join(CACHE_DIR, name);
        try {
          const st = fs.statSync(fullPath);
          if (!st.isFile()) return null;
          return { fullPath, mtime: st.mtimeMs, size: st.size };
        } catch {
          return null;
        }
      })
      .filter(Boolean) as { fullPath: string; mtime: number; size: number }[];

    let totalBytes = fileStats.reduce((sum, f) => sum + f.size, 0);
    if (fileStats.length <= maxFiles && totalBytes <= maxTotalBytes) {
      return;
    }

    // Oldest files first (LRU by mtimeMs)
    fileStats.sort((a, b) => a.mtime - b.mtime);

    let remainingCount = fileStats.length;
    for (const f of fileStats) {
      if (remainingCount <= maxFiles && totalBytes <= maxTotalBytes) {
        break;
      }
      try {
        fs.unlinkSync(f.fullPath);
        remainingCount -= 1;
        totalBytes -= f.size;
      } catch {}
    }
  } catch (err) {
    console.warn('[YT CACHE CLEANUP ERROR]', err);
  }
}

function cleanupPartFilesForId(id: string): void {
  try {
    const files = fs.readdirSync(CACHE_DIR);
    const prefix = `${id}.`;
    for (const name of files) {
      if (name.startsWith(prefix) && (name.endsWith('.part') || name.includes('.part-'))) {
        try {
          fs.unlinkSync(path.join(CACHE_DIR, name));
        } catch {}
      }
    }
  } catch {}
}

async function downloadAndCacheYtAudio(
  id: string,
  watchUrl: string,
  signal?: AbortSignal,
  preferMp4 = false
): Promise<string> {
  const existing = findCachedFile(id, preferMp4);
  if (existing) {
    try {
      const now = new Date();
      fs.utimesSync(existing, now, now);
    } catch {}
    return existing;
  }

  if (isYtVideoUnavailable(id)) {
    throw new VideoUnavailableError(id);
  }

  if (signal?.aborted) {
    throw new Error('Request aborted before download');
  }

  const jobKey = preferMp4 ? `${id}:mp4` : id;

  const attachWaiter = (shared: SharedDownloadJob): Promise<string> => {
    shared.waiters += 1;
    if (!signal) {
      return shared.promise.finally(() => {
        shared.waiters = Math.max(0, shared.waiters - 1);
      });
    }
    return new Promise<string>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        signal.removeEventListener('abort', onAbort);
        shared.waiters = Math.max(0, shared.waiters - 1);
        if (shared.waiters <= 0 && !shared.controller.signal.aborted) {
          if (downloadJobs.get(jobKey) === shared) {
            downloadJobs.delete(jobKey);
          }
          shared.controller.abort();
        }
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('Request aborted during download'));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      shared.promise.then(
        (val) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          shared.waiters = Math.max(0, shared.waiters - 1);
          resolve(val);
        },
        (err) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          shared.waiters = Math.max(0, shared.waiters - 1);
          reject(err);
        }
      );
    });
  };

  const inflight = downloadJobs.get(jobKey);
  if (inflight) return attachWaiter(inflight);

  const sharedController = new AbortController();
  const jobPromise = (async () => {
    try {
      const outTemplate = path.join(CACHE_DIR, `${id}.%(ext)s`);
      const formatArg = preferMp4
        ? 'bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/140/139'
        : 'bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio';
      const baseArgs = [
        '--force-ipv4',
        '--no-playlist',
        '--no-warnings',
        '--max-filesize',
        '50M',
        '-f',
        formatArg,
        '-o',
        outTemplate,
        watchUrl,
      ];

      let downloadedAnon = false;
      let lastError: unknown = null;

      // Try anonymous download via YT_PROXY (WARP) first without cookies
      if (isYtProxyUsableNow() && isAnonPassAllowedNow()) {
        const proxyUrl = getYtProxyUrl();
        if (proxyUrl) {
          try {
            await runYtDlp(baseArgs, {
              timeoutMs: getDefaultYtDlpTimeoutMs(),
              skipCookies: true,
              proxyUrl,
              signal: sharedController.signal,
            });
            downloadedAnon = true;
          } catch (err) {
            if (sharedController.signal.aborted || isYtDlpAbortError(err)) {
              throw err;
            }
            if (isYtDlpBusyError(err)) {
              throw err;
            }
            lastError = err;
            const msg = err instanceof Error ? err.message : String(err);
            if (isProxyConnectionError(msg)) {
              recordProxyConnectFailure(msg);
            } else if (!isAnonAuthGateError(msg) && isFatalVideoUnavailableError(msg)) {
              markYtVideoUnavailable(id);
              throw new VideoUnavailableError(id, msg);
            }
            cleanupPartFilesForId(id);
          }
        }
      }

      if (!downloadedAnon) {
        // Strictly max 1 cookie slot attempt per request to protect MAX_CONCURRENT_YTDLP = 1
        if (sharedController.signal.aborted) {
          throw new Error('Request aborted during download');
        }
        const slot = getStickyCookieSlot();

        try {
          await runYtDlp(baseArgs, {
            timeoutMs: getDefaultYtDlpTimeoutMs(),
            slotOverride: slot,
            skipCookies: !slot,
            signal: sharedController.signal,
          });
          if (slot) {
            reportCookieSlotSuccess(slot.id);
          }
        } catch (err) {
          if (sharedController.signal.aborted || isYtDlpAbortError(err)) {
            throw err;
          }
          if (isYtDlpBusyError(err)) {
            throw err;
          }
          lastError = err;
          const msg = err instanceof Error ? err.message : String(err);
          if (isFatalVideoUnavailableError(msg)) {
            markYtVideoUnavailable(id);
            throw new VideoUnavailableError(id, msg);
          }
          const severity = classifyCookieError(msg);
          if (severity && slot) {
            if (!slot.isLegacy) {
              rotateStickyCookieSlot(slot, msg, severity);
            }
            recordCookieAuthDegradation(`yt-dlp disk download cookie failure on ${id}: ${msg}`);
          }
          throw err;
        }
      }

      const downloaded = findCachedFile(id, preferMp4);
      if (!downloaded) {
        throw lastError instanceof Error
          ? lastError
          : new Error(`Failed to find downloaded file for ${id} in ${CACHE_DIR}`);
      }

      cleanOldCacheFiles(MAX_DISK_CACHE_FILES, MAX_DISK_CACHE_BYTES);
      return downloaded;
    } catch (err) {
      cleanupPartFilesForId(id);
      throw err;
    }
  })();

  // Prevent unhandledRejection if all waiters abort and sharedController kills yt-dlp
  jobPromise.catch(() => {});

  const sharedJob: SharedDownloadJob = {
    promise: jobPromise,
    controller: sharedController,
    waiters: 0,
  };
  downloadJobs.set(jobKey, sharedJob);
  jobPromise
    .finally(() => {
      if (downloadJobs.get(jobKey) === sharedJob) {
        downloadJobs.delete(jobKey);
      }
    })
    .catch(() => {});
  return attachWaiter(sharedJob);
}

function attachAbortCleanup(fileStream: fs.ReadStream, signal: AbortSignal): void {
  const onAbort = () => {
    try {
      fileStream.destroy();
    } catch {}
  };
  if (signal.aborted) {
    onAbort();
    return;
  }
  signal.addEventListener('abort', onAbort, { once: true });
  const cleanup = () => {
    signal.removeEventListener('abort', onAbort);
  };
  fileStream.once('close', cleanup);
  fileStream.once('end', cleanup);
  fileStream.once('error', cleanup);
}

const FIRST_CHUNK_READ_TIMEOUT_MS = 15_000;
const MAX_UPSTREAM_RANGE_CHUNK_BYTES = 524_288; // 512 KB max chunk (1 MB gets HTTP 403 on WEB_CREATOR)
const FULL_STREAM_CHUNK_BYTES = MAX_UPSTREAM_RANGE_CHUNK_BYTES; // 512 KB sequential chunks for 200 OK fallback
const MAX_CHUNKED_FULL_STREAM_BYTES = 100 * 1024 * 1024; // 100 MB safety guard

/**
 * Clamp open-ended (`bytes=<start>-`) or oversized (`> 512 KB`) client Range headers
 * into closed 512 KB chunks (`bytes=${start}-${start + 524287}`) for all offsets so
 * `googlevideo.com` reliably returns `206 Partial Content` instead of `HTTP 403`.
 */
function clampUpstreamRangeHeader(clientRange: string | null): string | null {
  const trimmed = clientRange?.replace(/[\r\n]+/g, ' ').trim();
  if (!trimmed) return null;

  const openMatch = trimmed.match(/^bytes\s*=\s*(\d+)\s*-\s*$/i);
  if (openMatch) {
    const start = Number.parseInt(openMatch[1], 10);
    if (!Number.isSafeInteger(start) || start < 0) return trimmed;
    return `bytes=${start}-${start + MAX_UPSTREAM_RANGE_CHUNK_BYTES - 1}`;
  }

  const closedMatch = trimmed.match(/^bytes\s*=\s*(\d+)\s*-\s*(\d+)\s*$/i);
  if (closedMatch) {
    const start = Number.parseInt(closedMatch[1], 10);
    const end = Number.parseInt(closedMatch[2], 10);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
      return trimmed;
    }
    if (end - start + 1 > MAX_UPSTREAM_RANGE_CHUNK_BYTES) {
      return `bytes=${start}-${start + MAX_UPSTREAM_RANGE_CHUNK_BYTES - 1}`;
    }
    return `bytes=${start}-${end}`;
  }

  return trimmed;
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

/**
 * Stream a complete `200 OK` audio file by sequentially fetching closed 512 KB byte ranges
 * (`bytes=0-524287`, `bytes=524288-1048575`, ...) with zero full-file RAM buffering.
 * Used when `googlevideo.com` rejects an un-ranged full `GET` with `HTTP 403`.
 */
async function tryChunkedFullAudioResponse(
  stream: ResolvedYtStream,
  corsHeaders: Record<string, string>,
  signal: AbortSignal,
  preferMp4 = false
): Promise<{ response: Response } | { is403: boolean; invalidReason: string }> {
  const firstRange = `bytes=0-${FULL_STREAM_CHUNK_BYTES - 1}`;
  const firstRes = await ytFetch(
    stream.url,
    {
      method: 'GET',
      headers: buildYtUpstreamRequestHeaders(stream.headers, firstRange),
      redirect: 'follow',
      signal,
    },
    { useProxy: Boolean(stream.viaProxy) }
  );

  // If upstream directly served a full 200 OK payload, validate & return as-is
  if (firstRes.status === 200) {
    const preparedFull = await prepareValidatedAudioProxyResponse(
      firstRes,
      stream.mimeType || 'audio/mp4',
      corsHeaders,
      { preferMp4 }
    );
    if ('response' in preparedFull) {
      return { response: preparedFull.response };
    }
    return {
      is403: /\b403\b/.test(preparedFull.invalidReason),
      invalidReason: preparedFull.invalidReason,
    };
  }

  if (firstRes.status !== 206) {
    firstRes.body?.cancel().catch(() => {});
    return {
      is403: firstRes.status === 403,
      invalidReason: `Chunked fallback upstream status ${firstRes.status}`,
    };
  }

  const rawContentType = firstRes.headers.get('content-type');
  if (!isAcceptedAudioContentType(rawContentType)) {
    firstRes.body?.cancel().catch(() => {});
    return {
      is403: false,
      invalidReason: `Chunked fallback unsupported Content-Type: ${rawContentType || 'missing'}`,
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
      invalidReason: `Chunked fallback incompatible iOS Content-Type: ${normalizedChunkMime}`,
    };
  }

  const parsedRange = parseContentRangeHeader(firstRes.headers.get('content-range'));
  if (!parsedRange || parsedRange.start !== 0 || parsedRange.total > MAX_CHUNKED_FULL_STREAM_BYTES) {
    firstRes.body?.cancel().catch(() => {});
    return {
      is403: false,
      invalidReason: `Chunked fallback invalid Content-Range: ${firstRes.headers.get('content-range') || 'missing'}`,
    };
  }

  if (!firstRes.body) {
    return { is403: false, invalidReason: 'Chunked fallback response has no body stream' };
  }

  const firstReader = firstRes.body.getReader();
  let initialChunk: Uint8Array | null | 'timeout';
  try {
    initialChunk = await readFirstNonEmptyChunkWithTimeout(
      firstReader,
      FIRST_CHUNK_READ_TIMEOUT_MS
    );
  } catch (readErr) {
    firstReader.cancel().catch(() => {});
    const detail = readErr instanceof Error ? readErr.message : String(readErr || 'read error');
    return { is403: false, invalidReason: `Chunked fallback first-chunk failed: ${detail}` };
  }

  if (initialChunk === 'timeout' || !initialChunk || initialChunk.byteLength === 0) {
    firstReader.cancel().catch(() => {});
    return {
      is403: false,
      invalidReason:
        initialChunk === 'timeout'
          ? `Chunked fallback first-chunk timed out`
          : 'Chunked fallback returned 0-byte audio stream',
    };
  }

  if (looksLikeTextOrMarkupPayload(initialChunk)) {
    firstReader.cancel().catch(() => {});
    return { is403: false, invalidReason: 'Chunked fallback returned non-audio payload' };
  }

  const totalSize = parsedRange.total;
  const firstBytes =
    initialChunk.byteLength > totalSize ? initialChunk.subarray(0, totalSize) : initialChunk;

  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = firstReader;
  let bytesEmitted = 0;
  let currentChunkStart = 0;
  let emptyRetries = 0;
  let cancelled = false;

  const chunkedStream = new ReadableStream<Uint8Array>({
    start(controller) {
      bytesEmitted += firstBytes.byteLength;
      controller.enqueue(firstBytes);
      if (bytesEmitted >= totalSize) {
        activeReader?.cancel().catch(() => {});
        activeReader = null;
        controller.close();
      }
    },
    async pull(controller) {
      try {
        while (true) {
          if (cancelled || signal.aborted) {
            if (activeReader) {
              const r = activeReader;
              activeReader = null;
              await r.cancel().catch(() => {});
            }
            if (!cancelled) {
              controller.error(new Error('Client aborted chunked stream'));
            }
            return;
          }

          if (bytesEmitted >= totalSize) {
            if (activeReader) {
              const r = activeReader;
              activeReader = null;
              await r.cancel().catch(() => {});
            }
            controller.close();
            return;
          }

          if (activeReader) {
            const { done, value } = await activeReader.read();
            if (!done) {
              if (value && value.byteLength > 0) {
                const remaining = totalSize - bytesEmitted;
                const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
                bytesEmitted += slice.byteLength;
                emptyRetries = 0;
                controller.enqueue(slice);
                return;
              }
              continue;
            }
            activeReader = null;
            if (bytesEmitted >= totalSize) {
              controller.close();
              return;
            }
            if (bytesEmitted === currentChunkStart) {
              emptyRetries += 1;
              if (emptyRetries > 1) {
                controller.error(
                  new Error(`Chunked upstream returned empty chunk at offset ${bytesEmitted}`)
                );
                return;
              }
            }
          }

          const chunkStart = bytesEmitted;
          const chunkEnd = Math.min(chunkStart + FULL_STREAM_CHUNK_BYTES - 1, totalSize - 1);
          const rangeStr = `bytes=${chunkStart}-${chunkEnd}`;
          currentChunkStart = chunkStart;

          const nextRes = await ytFetch(
            stream.url,
            {
              method: 'GET',
              headers: buildYtUpstreamRequestHeaders(stream.headers, rangeStr),
              redirect: 'follow',
              signal,
            },
            { useProxy: Boolean(stream.viaProxy) }
          );

          if (nextRes.status !== 206 || !nextRes.body) {
            nextRes.body?.cancel().catch(() => {});
            controller.error(
              new Error(`Chunked upstream failed for ${rangeStr}: status ${nextRes.status}`)
            );
            return;
          }

          const nextRangeMeta = parseContentRangeHeader(nextRes.headers.get('content-range'));
          if (nextRangeMeta && nextRangeMeta.start !== chunkStart) {
            nextRes.body.cancel().catch(() => {});
            controller.error(
              new Error(
                `Chunked upstream misaligned Content-Range: expected start ${chunkStart}, got ${nextRangeMeta.start}`
              )
            );
            return;
          }

          activeReader = nextRes.body.getReader();
        }
      } catch (err) {
        if (activeReader) {
          const r = activeReader;
          activeReader = null;
          await r.cancel().catch(() => {});
        }
        if (!cancelled) {
          controller.error(err);
        }
      }
    },
    cancel(reason) {
      cancelled = true;
      const r = activeReader;
      activeReader = null;
      return r ? r.cancel(reason).catch(() => {}) : Promise.resolve();
    },
  });

  const normalizedMime = rawContentType?.split(';')[0].trim().toLowerCase();
  const finalContentType =
    normalizedMime && normalizedMime !== 'application/octet-stream'
      ? normalizedMime
      : stream.mimeType || 'audio/mp4';

  const responseHeaders = new Headers(corsHeaders);
  responseHeaders.set('Accept-Ranges', 'bytes');
  responseHeaders.set('Cache-Control', 'public, max-age=3600, no-transform');
  responseHeaders.set('Content-Type', finalContentType);
  responseHeaders.set('Content-Encoding', 'identity');
  responseHeaders.set('Content-Length', totalSize.toString());
  mergeVaryRange(responseHeaders);

  return {
    response: new Response(chunkedStream, {
      status: 200,
      headers: responseHeaders,
    }),
  };
}

function mergeVaryRange(baseHeaders: Headers, includeUserAgent = false): void {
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

function parseSingleByteRange(
  rangeHeader: string,
  fileSize: number
): { start: number; end: number } | null {
  if (fileSize <= 0) return null;
  const match = rangeHeader.trim().match(/^bytes\s*=\s*(\d*)\s*-\s*(\d*)$/i);
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return null;

  let start: number;
  let end: number;

  if (!rawStart && rawEnd) {
    // Suffix byte range: e.g. `bytes=-500`
    const suffixLength = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return null;
    start = Math.max(0, fileSize - suffixLength);
    end = fileSize - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    end = rawEnd ? Number.parseInt(rawEnd, 10) : fileSize - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= fileSize) {
      return null;
    }
    if (end < start) return null;
    end = Math.min(end, fileSize - 1);
  }

  return { start, end };
}

async function streamFile(filePath: string, req: NextRequest): Promise<Response> {
  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const ext = path.extname(filePath).toLowerCase();

  let contentType = 'audio/mp4';
  if (ext === '.webm') contentType = 'audio/webm';
  else if (ext === '.mp3') contentType = 'audio/mpeg';
  else if (ext === '.opus') contentType = 'audio/opus';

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
    attachAbortCleanup(fileStream, req.signal);

    const headers = new Headers(corsHeaders);
    headers.set('Content-Range', `bytes ${start}-${chunkEnd}/${fileSize}`);
    headers.set('Accept-Ranges', 'bytes');
    headers.set('Content-Length', chunkSize.toString());
    headers.set('Content-Type', contentType);
    headers.set('Content-Encoding', 'identity');
    headers.set('Cache-Control', 'public, max-age=86400, no-transform');
    mergeVaryRange(headers);

    return new Response(Readable.toWeb(fileStream) as ReadableStream, {
      status: 206,
      headers,
    });
  }

  // Full file request (status 200) — streamed via ReadStream (zero full-file RAM buffering)
  const fileStream = fs.createReadStream(filePath);
  attachAbortCleanup(fileStream, req.signal);

  const headers = new Headers(corsHeaders);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Content-Length', fileSize.toString());
  headers.set('Content-Type', contentType);
  headers.set('Content-Encoding', 'identity');
  headers.set('Cache-Control', 'public, max-age=86400, no-transform');
  mergeVaryRange(headers);

  return new Response(Readable.toWeb(fileStream) as ReadableStream, {
    status: 200,
    headers,
  });
}

function isAcceptedAudioContentType(rawHeader: string | null): boolean {
  if (!rawHeader) return false;
  const normalized = rawHeader.split(';')[0].trim().toLowerCase();
  if (!normalized) return false;
  return normalized.startsWith('audio/') || normalized === 'application/octet-stream';
}

function looksLikeTextOrMarkupPayload(chunk: Uint8Array): boolean {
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

async function readFirstNonEmptyChunkWithTimeout(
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

async function readExactPrefixBytes(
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

async function prepareValidatedAudioProxyResponse(
  upstreamRes: Response,
  fallbackContentType: string,
  corsHeaders: Record<string, string>,
  options?: { requestedRange?: string | null; preferMp4?: boolean }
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
  const isSafariTwoByteProbe = Boolean(
    options?.requestedRange && /^bytes\s*=\s*0\s*-\s*1$/i.test(options.requestedRange.trim())
  );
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

  const initialChunk = firstChunk;
  const validatedStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(initialChunk);
    },
    async pull(controller) {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
            return;
          }
          if (value && value.byteLength > 0) {
            controller.enqueue(value);
            return;
          }
        }
      } catch (err) {
        controller.error(err);
      }
    },
    cancel(reason) {
      return reader.cancel(reason).catch(() => {});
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
    if (contentLengthHeader) responseHeaders.set('Content-Length', contentLengthHeader);
  }

  const contentRange = upstreamRes.headers.get('content-range');
  if (contentRange) responseHeaders.set('Content-Range', contentRange);

  return {
    response: new Response(validatedStream, {
      status: upstreamRes.status,
      headers: responseHeaders,
    }),
  };
}

interface RecentStreamFailureEntry {
  status: number;
  retryAfter?: string;
  at: number;
}

const RECENT_FAILURE_TTL_MS = 15_000;
const MAX_RECENT_FAILURE_ENTRIES = 256;
const recentStreamFailures = new Map<string, RecentStreamFailureEntry>();

function buildStreamStatusKey(req: NextRequest, provider: string, id: string): string {
  return `${getClientIp(req)}:${provider}:${id}`;
}

function recordRecentStreamFailure(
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

function getRecentStreamFailure(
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

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * Lightweight non-blocking HEAD status probe so clients can distinguish HTTP 429 / 503 / 410
 * from audio decoder errors without triggering upstream YouTube resolution or yt-dlp.
 */
export async function HEAD(req: NextRequest) {
  const corsError = enforceCors(req);
  if (corsError) return corsError;

  const corsHeaders = getCorsHeaders(req);
  const rateLimited = peekRateLimit(req, 'stream', RATE_LIMITS.stream);
  if (rateLimited) {
    const headers = new Headers(corsHeaders);
    const retryAfter = rateLimited.headers.get('Retry-After');
    if (retryAfter) headers.set('Retry-After', retryAfter);
    headers.set('Cache-Control', 'no-store');
    return new Response(null, { status: 429, headers });
  }

  const { searchParams } = new URL(req.url);
  const provider = searchParams.get('provider')?.toLowerCase() || '';
  const id = searchParams.get('id') || '';
  if (!provider || !id) {
    return new Response(null, { status: 400, headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
  }

  const recentFailure = getRecentStreamFailure(req, provider, id);
  if (recentFailure) {
    const headers = new Headers(corsHeaders);
    if (recentFailure.retryAfter) headers.set('Retry-After', recentFailure.retryAfter);
    headers.set('Cache-Control', 'no-store');
    return new Response(null, { status: recentFailure.status, headers });
  }

  if (provider === 'youtube') {
    if (!isValidYtVideoId(id)) {
      return new Response(null, { status: 400, headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
    }
    const effectiveId = getMirrorVideoId(id) || id;
    if (isYtVideoUnavailable(id) || isYtVideoUnavailable(effectiveId)) {
      return new Response(null, { status: 410, headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
    }
    if (isYtVideoLive(id) || isYtVideoLive(effectiveId)) {
      return new Response(null, { status: 422, headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
    }
  }

  return new Response(null, { status: 200, headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'stream', RATE_LIMITS.stream);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const provider = searchParams.get('provider')?.toLowerCase();
  const id = searchParams.get('id');
  const isDownload = searchParams.get('download') === '1';
  const quality = searchParams.get('quality') === 'low' ? 'low' : 'high';
  const title = searchParams.get('title')?.trim().slice(0, 120) || undefined;
  const artist = searchParams.get('artist')?.trim().slice(0, 120) || undefined;

  if (!provider || !id) {
    return corsJson({ error: 'Missing provider or id' }, { status: 400 }, req);
  }

  recentStreamFailures.delete(buildStreamStatusKey(req, provider, id));

  const corsHeaders = getCorsHeaders(req);
  const clientRange = req.headers.get('range');
  const unavailableResponse = () => {
    recordRecentStreamFailure(req, provider, id, 410);
    return corsJson(
      { error: 'Track unavailable on YouTube', code: 'VIDEO_UNAVAILABLE' },
      { status: 410 },
      req
    );
  };

  const liveStreamResponse = () => {
    recordRecentStreamFailure(req, provider, id, 422);
    return corsJson(
      { error: 'Live streams are not supported', code: 'LIVE_STREAM_UNSUPPORTED' },
      { status: 422 },
      req
    );
  };

  try {
    // 1. AUDIUS STREAM (Strict ID validation + SSRF-safe manual redirects)
    if (provider === 'audius') {
      if (!AUDIUS_TRACK_ID_RE.test(id)) {
        return corsJson({ error: 'Invalid Audius track ID' }, { status: 400 }, req);
      }

      let currentUrl = `https://discoveryprovider.audius.co/v1/tracks/${encodeURIComponent(id)}/stream?app_name=MONOLITH`;
      const fetchHeaders: HeadersInit = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Accept: '*/*',
      };
      if (clientRange && !isDownload) {
        fetchHeaders['Range'] = clientRange;
      }

      let upstreamRes: Response | null = null;
      for (let hop = 0; hop <= MAX_AUDIUS_REDIRECTS; hop++) {
        const res = await fetch(currentUrl, {
          headers: fetchHeaders,
          redirect: 'manual',
          signal: req.signal,
        });

        const location = res.headers.get('location');
        if (res.status >= 300 && res.status < 400 && location) {
          try {
            await res.body?.cancel();
          } catch {}
          if (hop >= MAX_AUDIUS_REDIRECTS) {
            return corsJson(
              { error: 'Too many redirects from Audius stream', code: 'TOO_MANY_REDIRECTS' },
              { status: 502 },
              req
            );
          }

          let nextUrlRaw: string;
          try {
            nextUrlRaw = new URL(location, currentUrl).toString();
          } catch {
            return corsJson(
              { error: 'Invalid redirect URL from Audius', code: 'UNSAFE_REDIRECT' },
              { status: 502 },
              req
            );
          }

          const safeNext = isSafePublicHttpsUrl(nextUrlRaw);
          if (!safeNext) {
            console.warn(`[AUDIUS STREAM] Blocked unsafe redirect target for ${id}`);
            return corsJson(
              { error: 'Blocked unsafe upstream redirect', code: 'UNSAFE_REDIRECT' },
              { status: 502 },
              req
            );
          }

          currentUrl = safeNext.toString();
          continue;
        }

        upstreamRes = res;
        break;
      }

      if (!upstreamRes) {
        return corsJson(
          { error: 'Failed to resolve Audius stream', code: 'INVALID_UPSTREAM_AUDIO' },
          { status: 502 },
          req
        );
      }

      const prepared = await prepareValidatedAudioProxyResponse(
        upstreamRes,
        'audio/mpeg',
        corsHeaders
      );
      if ('response' in prepared) {
        return prepared.response;
      }

      console.warn(`[AUDIUS STREAM] Invalid upstream payload for ${id}: ${prepared.invalidReason}`);
      return corsJson(
        {
          error: 'Upstream returned non-audio or empty stream',
          detail: prepared.invalidReason,
          code: 'INVALID_UPSTREAM_AUDIO',
        },
        { status: 502 },
        req
      );
    }

    // 2. YOUTUBE STREAM
    if (provider === 'youtube') {
      if (!isValidYtVideoId(id)) {
        return corsJson({ error: 'Invalid YouTube video ID' }, { status: 400 }, req);
      }

      const preferMp4 = isIosOrSafariRequest(req, searchParams);

      const downloadWithMirrorFallback = async (
        initialTargetId: string,
        canFallbackToMirror = true
      ): Promise<Response> => {
        try {
          const cachedPath = findCachedFile(initialTargetId, preferMp4);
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
          return unavailableResponse();
        }
      };

      const knownMirrorId = getMirrorVideoId(id);
      let effectiveId = knownMirrorId || id;

      if (isYtVideoLive(id) || isYtVideoLive(effectiveId)) {
        return liveStreamResponse();
      }

      // Step A: Serve immediately if cached on disk (original or resolved mirror)
      const cachedDiskFile =
        findCachedFile(effectiveId, preferMp4) ||
        (effectiveId !== id ? findCachedFile(id, preferMp4) : null);
      if (cachedDiskFile) {
        return await streamFile(cachedDiskFile, req);
      }

      const timeoutResponse = () => {
        recordRecentStreamFailure(req, provider, id, 504, '5');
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
          });
          if (resolvedForDl?.isLive) {
            return liveStreamResponse();
          }
          if (resolvedForDl?.unavailable) {
            return unavailableResponse();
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
            { preferMp4 }
          );
          if ('response' in prepared && prepared.response.status === 200) {
            return { response: prepared.response };
          }
          if ('response' in prepared) {
            prepared.response.body?.cancel().catch(() => {});
            return { is403: false };
          }
          if (/\b403\b/.test(prepared.invalidReason)) {
            // Direct un-ranged GET got 403 -> stream full 200 OK file via sequential closed 1 MB chunks
            const chunked = await tryChunkedFullAudioResponse(
              stream,
              corsHeaders,
              req.signal,
              preferMp4
            );
            if ('response' in chunked) {
              return { response: chunked.response };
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
          }
          invalidateYtStream(targetId);
          return { is403: false };
        };

        if (directForDownload?.url && !req.signal.aborted) {
          try {
            const firstDl = await tryServeFullDownloadStream(directForDownload, effectiveId);
            if ('response' in firstDl) {
              return firstDl.response;
            }
            // If a cached Layer 2 URL returned 403 (e.g. expired), refresh ONCE via Layer 2 before disk yt-dlp
            if (
              firstDl.is403 &&
              directForDownload.source === 'innertube' &&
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
              if (refreshedDl?.unavailable) return unavailableResponse();
              if (refreshedDl?.timedOut) return timeoutResponse();
              if (refreshedDl?.url) {
                effectiveId = refreshedDl.mirrorId || effectiveId;
                const retryDl = await tryServeFullDownloadStream(refreshedDl, effectiveId);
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
        if (await checkYtVideoIsLive(effectiveId)) {
          return liveStreamResponse();
        }
        recordYtdlpFallback();
        return await downloadWithMirrorFallback(effectiveId);
      }

      // Clamp open-ended (`bytes=0-`, `bytes=<start>-`) and oversized (`> 1 MB`) browser ranges
      // into closed chunks so both Layer 2 probe and upstream proxy match what googlevideo accepts.
      const upstreamRange = clampUpstreamRangeHeader(clientRange);

      // Step B: Direct Stream Proxy via Innertube / cached resolver + Smart Mirror Fallback
      const resolved = await resolveYtStream(id, {
        title,
        artist,
        quality,
        signal: req.signal,
        probeRange: upstreamRange,
        preferMp4,
      });
      if (resolved?.isLive) {
        return liveStreamResponse();
      }
      if (resolved?.unavailable) {
        return unavailableResponse();
      }
      if (resolved?.timedOut) {
        // Do NOT fall through to Step C disk download when yt-dlp already timed out
        return timeoutResponse();
      }

      effectiveId = resolved?.mirrorId || effectiveId;
      if (effectiveId !== id) {
        const mirrorDiskFile = findCachedFile(effectiveId, preferMp4);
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

          const sleepAbortable = (ms: number, signal?: AbortSignal): Promise<void> =>
            new Promise((resolve, reject) => {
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

          try {
            let failedPrepared: Exclude<
              Awaited<ReturnType<typeof prepareValidatedAudioProxyResponse>>,
              { response: Response }
            > | null = null;
            const resolvedAt = stream.resolvedAt ?? 0;
            const closedRangeMatch = upstreamRange?.match(/^bytes=(\d+)-(\d+)$/i);
            const rangeEnd = closedRangeMatch ? Number.parseInt(closedRangeMatch[2], 10) : null;
            const isSafariTwoByteProbe = Boolean(
              upstreamRange && /^bytes\s*=\s*0\s*-\s*1$/i.test(upstreamRange.trim())
            );
            const isFreshYtDlpStream =
              stream.source === 'yt-dlp' && (resolvedAt === 0 || Date.now() - resolvedAt < 4_200);
            const useFastStart =
              Boolean(stream.fastStartUrl) &&
              isFreshYtDlpStream &&
              rangeEnd !== null &&
              Number.isSafeInteger(rangeEnd) &&
              rangeEnd < MAX_UPSTREAM_RANGE_CHUNK_BYTES;

            const buildInstantSafariProbeFromClen = (): Response | null => {
              if (!isSafariTwoByteProbe || !isFreshYtDlpStream) return null;
              const mime = (stream.mimeType || '').toLowerCase();
              const isMp4Audio = preferMp4 || mime.includes('mp4') || stream.ext === 'm4a';
              if (!isMp4Audio) return null;
              const clenMatch = stream.url.match(/[?&]clen=(\d+)/);
              const totalSize = clenMatch ? Number.parseInt(clenMatch[1], 10) : NaN;
              if (!Number.isSafeInteger(totalSize) || totalSize < 2) return null;
              const probeHeaders = new Headers(corsHeaders);
              probeHeaders.set('Accept-Ranges', 'bytes');
              probeHeaders.set('Cache-Control', 'no-store');
              probeHeaders.set('Content-Type', preferMp4 ? 'audio/mp4' : stream.mimeType || 'audio/mp4');
              probeHeaders.set('Content-Encoding', 'identity');
              probeHeaders.set('Content-Length', '2');
              probeHeaders.set('Content-Range', `bytes 0-1/${totalSize}`);
              mergeVaryRange(probeHeaders, preferMp4);
              // ISO-BMFF MP4/M4A files start with a 32-bit big-endian ftyp box size (< 65536), so bytes 0..1 are 0x00 0x00.
              return new Response(new Uint8Array([0x00, 0x00]), {
                status: 206,
                headers: probeHeaders,
              });
            };

            // Instant t+0s playback for the first 512 KB via byte-identical WEB_CREATOR URL
            // while the full-track TVHTML5 URL completes its ~3.5s googlevideo activation window.
            // Chunks >= 512 KB skip WEB_CREATOR (which returns HTTP 403 at byte 524288) and go straight to TVHTML5.
            if (useFastStart && stream.fastStartUrl) {
              try {
                const fastRes = await ytFetch(
                  stream.fastStartUrl,
                  {
                    method: 'GET',
                    headers: fetchHeaders,
                    redirect: 'follow',
                    signal: req.signal,
                  },
                  { useProxy: Boolean(stream.viaProxy) }
                );
                const fastPrepared = await prepareValidatedAudioProxyResponse(
                  fastRes,
                  stream.mimeType || 'audio/mp4',
                  corsHeaders,
                  { requestedRange: upstreamRange, preferMp4 }
                );
                if ('response' in fastPrepared) {
                  return { response: fastPrepared.response };
                }
              } catch (fastErr: any) {
                if (req.signal.aborted) {
                  throw fastErr;
                }
              }
            }

            // If Safari sent Range: bytes=0-1 while TVHTML5 is still activating and fastStartUrl was unavailable/rejected,
            // answer the 2-byte probe immediately from known clen instead of sleeping 3.65s on TVHTML5.
            const instantProbeRes = buildInstantSafariProbeFromClen();
            if (instantProbeRes) {
              return { response: instantProbeRes };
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
                { requestedRange: upstreamRange, preferMp4 }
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

            let invalidReason = prepared.invalidReason;
            let is403 = /\b403\b/.test(invalidReason);

            // Un-ranged GET returning 403: serve full 200 OK file by sequentially streaming closed 1 MB chunks
            if (is403 && !upstreamRange && !req.signal.aborted) {
              const chunked = await tryChunkedFullAudioResponse(
              stream,
              corsHeaders,
              req.signal,
              preferMp4
            );
              if ('response' in chunked) {
                return { response: chunked.response };
              }
              invalidReason = chunked.invalidReason;
              is403 = chunked.is403;
            }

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
              if (targetId !== id) {
                invalidateYtStream(id);
              }
            }
            return { is403 };
          } catch (fetchErr: any) {
            if (req.signal.aborted) {
              throw fetchErr;
            }
            const errMsg =
              [
                fetchErr?.code,
                fetchErr?.message,
                fetchErr?.cause?.code,
                fetchErr?.cause?.message,
              ]
                .filter(Boolean)
                .join(' | ') || String(fetchErr || '');
            if (stream.viaProxy && isProxyConnectionError(errMsg)) {
              recordProxyConnectFailure(errMsg);
            }
            invalidateYtStream(targetId);
            if (targetId !== id) {
              invalidateYtStream(id);
            }
            console.warn(
              `[YT STREAM] Direct fetch error for ${targetId}:`,
              errMsg
            );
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
            return unavailableResponse();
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

      // Step C: Reliable disk cache fallback (uses mirrorId when a mirror was resolved)
      if (req.signal.aborted) {
        return new Response(null, { status: 499, headers: corsHeaders });
      }
      invalidateYtStream(effectiveId);
      if (isYtVideoUnavailable(effectiveId)) {
        return unavailableResponse();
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
        throw diskErr;
      }
    }

    return corsJson({ error: `Unsupported provider: ${provider}` }, { status: 400 }, req);
  } catch (err: any) {
    if (isVideoUnavailableErr(err)) {
      recordRecentStreamFailure(req, provider, id, 410);
      return corsJson(
        { error: 'Track unavailable on YouTube', code: 'VIDEO_UNAVAILABLE' },
        { status: 410 },
        req
      );
    }
    if (isYtDlpBusyError(err)) {
      recordRecentStreamFailure(req, provider, id, 503, '5');
      return corsJson(
        { error: 'Server busy: yt-dlp worker queue is full. Retry shortly.' },
        { status: 503, headers: { 'Retry-After': '5' } },
        req
      );
    }
    if (req.signal?.aborted || isYtDlpAbortError(err)) {
      return new Response(null, { status: 499, headers: corsHeaders });
    }
    recordStreamError(err?.message || 'Internal stream proxy error');
    recordRecentStreamFailure(req, provider, id, 503, '3');
    console.error('[STREAM ERROR] Internal proxy error:', err?.message || err);
    return corsJson(
      { error: 'Audio stream unavailable from YouTube upstream' },
      { status: 503, headers: { 'Retry-After': '3' } },
      req
    );
  }
}
