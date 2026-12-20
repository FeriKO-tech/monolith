import { NextRequest } from 'next/server';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  createSafeStreamController,
  parseContinuousRangeRequest,
  wrapNodeReadStreamSafely,
  type ContinuousRangeRequest,
  type SafeStreamController,
} from '@/lib/safeReadableStream';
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
  extractYtStreamItagAndClen,
  getCachedYtStream,
  getMirrorVideoId,
  getStickyCookieSlot,
  invalidateYtStream,
  isAnonAuthGateError,
  isAnonPassAllowedNow,
  isByteIdenticalFastStartUrl,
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
import { detectLeadingMp4MoovEnd, normalizeLeadingYoutubeMp4Chunk } from '@/lib/mp4IosFix';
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
  getCachedSoundCloudDurationSec,
  invalidateSoundCloudStream,
  isValidSoundCloudTrackId,
  resolveSoundCloudStream,
  type ResolvedSoundCloudStream,
  type SoundCloudNormalizedTrack,
} from '@/lib/soundcloud';
import {
  formatHlsByteRangeHeader,
  sliceBufferForHttpRange,
  type HlsMediaSegment,
} from '@/lib/soundcloudHls';
import {
  assembleSoundCloudHlsToDisk,
  fetchSoundCloudHlsMedia,
  findOrAwaitCachedScFile,
  SC_DESKTOP_UA,
  scCdnFetch,
} from '@/lib/soundcloudHlsCache';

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

const ytToScFallbackCache = new Map<string, { scTrackId: string; expiresAt: number }>();
const YT_TO_SC_FALLBACK_TTL_MS = 30 * 60 * 1000;
const YT_TO_SC_FALLBACK_MAX = 200;

function getCachedYoutubeToScFallback(ytId: string): string | null {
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

function setCachedYoutubeToScFallback(ytId: string, scTrackId: string): void {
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

function buildBufferAudioResponse(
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

async function serveSoundCloudTrackStream(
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

  let resolved: ResolvedSoundCloudStream | null = await resolveSoundCloudStream(scTrackId, {
    signal: req.signal,
  });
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
        ? '140/bestaudio[ext=m4a][acodec^=mp4a.40.2]/bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/141/139'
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

const FIRST_CHUNK_READ_TIMEOUT_MS = 15_000;
const MAX_UPSTREAM_RANGE_CHUNK_BYTES = 524_288; // 512 KB max chunk (1 MB gets HTTP 403 on WEB_CREATOR)
// Byte-identical WEB_CREATOR fastStartUrl serves all offsets in <= 512 KB chunks at t+0s
// while TVHTML5 completes its ~3.5s googlevideo edge activation (8s window gives safe margin).
const FAST_START_WINDOW_MS = 8_000;
const FULL_STREAM_CHUNK_BYTES = MAX_UPSTREAM_RANGE_CHUNK_BYTES; // 512 KB sequential chunks for full 200 OK downloads
const CHUNK_TRANSIENT_RETRY_DELAY_MS = 250;
const MAX_CHUNKED_FULL_STREAM_BYTES = 100 * 1024 * 1024; // 100 MB safety guard

/**
 * Sets both standard `Content-Length` and internal `X-Stream-Content-Length` mirror so
 * `scripts/server-entry.mjs` can restore exact fixed-length framing after Next.js 16's
 * App Router `sendResponse` strips `Content-Length` (required by iOS AppleCoreMedia on 206).
 */
function setKnownStreamContentLength(
  headers: Headers,
  byteLength: number | string | null | undefined
): void {
  if (byteLength === null || byteLength === undefined) return;
  const str = typeof byteLength === 'number' ? String(byteLength) : byteLength.trim();
  if (!/^\d+$/.test(str)) return;
  headers.set('Content-Length', str);
  headers.set('X-Stream-Content-Length', str);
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

async function bufferLeadingMp4MoovIfNeeded(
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

async function prepareValidatedAudioProxyResponse(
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

  const contentRangeHeader = upstreamRes.headers.get('content-range');
  const parsedRangeHeader = parseContentRangeHeader(contentRangeHeader);
  const startsAtByteZero =
    upstreamRes.status === 200 ||
    (parsedRangeHeader !== null && parsedRangeHeader.start === 0) ||
    Boolean(options?.requestedRange && /^bytes\s*=\s*0\s*-/i.test(options.requestedRange.trim()));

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

  if (provider === 'soundcloud') {
    if (!isValidSoundCloudTrackId(id)) {
      return new Response(null, { status: 400, headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
    }
    return new Response(null, { status: 200, headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
  }

  if (provider === 'youtube') {
    if (!isValidYtVideoId(id)) {
      return new Response(null, { status: 400, headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
    }
    if (getCachedYoutubeToScFallback(id)) {
      return new Response(null, { status: 200, headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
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
        corsHeaders,
        { signal: req.signal }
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

    // 1.5 SOUNDCLOUD NATIVE STREAM (Progressive MP3 + Zero-FFmpeg HLS MP3)
    if (provider === 'soundcloud') {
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
      recordRecentStreamFailure(req, provider, id, 502);
      return corsJson(
        { error: 'SoundCloud audio stream unavailable', code: 'SOUNDCLOUD_UNAVAILABLE' },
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
        ytToScFallbackCache.delete(id);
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
            ytToScFallbackCache.delete(id);
            return null;
          }
          setCachedYoutubeToScFallback(id, match.track.scTrackId);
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
          return await unavailableWithSoundCloudFallback();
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

      // Step B: Direct Stream Proxy via Innertube / cached resolver + Smart Mirror Fallback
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
            const isTwoByteProbe = Boolean(
              clientRange && /^bytes\s*=\s*0\s*-\s*1$/i.test(clientRange.trim())
            );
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
              const closedHit = upstreamRange.match(/^bytes=(\d+)-(\d+)$/i);
              if (closedHit) {
                const rStart = Number.parseInt(closedHit[1], 10);
                const rEndRaw = Number.parseInt(closedHit[2], 10);
                if (
                  Number.isSafeInteger(rStart) &&
                  Number.isSafeInteger(rEndRaw) &&
                  rStart >= 0 &&
                  rEndRaw >= rStart
                ) {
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
            const closedRangeMatch = upstreamRange?.match(/^bytes=(\d+)-(\d+)$/i);
            const rangeStart = closedRangeMatch ? Number.parseInt(closedRangeMatch[1], 10) : null;
            const rangeEnd = closedRangeMatch ? Number.parseInt(closedRangeMatch[2], 10) : null;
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
              rangeEnd !== null &&
              Number.isSafeInteger(rangeStart) &&
              Number.isSafeInteger(rangeEnd) &&
              rangeStart >= 0 &&
              rangeEnd >= rangeStart;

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
              } catch (fastErr: any) {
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

            let invalidReason = prepared.invalidReason;
            let is403 = /\b403\b/.test(invalidReason);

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

      // Step C: Reliable disk cache fallback (uses mirrorId when a mirror was resolved)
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
