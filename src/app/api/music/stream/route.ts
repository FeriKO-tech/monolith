import { NextRequest } from 'next/server';
import { Readable } from 'stream';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { corsJson, corsOptionsResponse, getCorsHeaders } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { isSafePublicHttpsUrl } from '@/lib/requestGuard';
import {
  getDefaultYtDlpTimeoutMs,
  isYtDlpAbortError,
  isYtDlpBusyError,
  runYtDlp,
} from '@/lib/ytdlp';
import {
  classifyCookieError,
  getAvailableCookieSlotCount,
  reportCookieSlotSuccess,
} from '@/lib/cookiePool';
import {
  checkYtVideoIsLive,
  getMirrorVideoId,
  getStickyCookieSlot,
  invalidateYtStream,
  isAnonAuthGateError,
  isAnonPassAllowedNow,
  isFatalVideoUnavailableError,
  isProxyConnectionError,
  isValidYtVideoId,
  isYtProxyUsableNow,
  isYtVideoLive,
  isYtVideoUnavailable,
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

function findCachedFile(id: string): string | null {
  const supportedExts = ['.m4a', '.webm', '.mp3', '.opus'];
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
  signal?: AbortSignal
): Promise<string> {
  const existing = findCachedFile(id);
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
          if (downloadJobs.get(id) === shared) {
            downloadJobs.delete(id);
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

  const inflight = downloadJobs.get(id);
  if (inflight) return attachWaiter(inflight);

  const sharedController = new AbortController();
  const jobPromise = (async () => {
    try {
      const outTemplate = path.join(CACHE_DIR, `${id}.%(ext)s`);
      const baseArgs = [
        '--force-ipv4',
        '--no-playlist',
        '--no-warnings',
        '--max-filesize',
        '50M',
        '-f',
        'bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio',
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
        const maxSlotAttempts = getAvailableCookieSlotCount() > 1 ? 2 : 1;
        let deferredCookieAlert: string | null = null;

        for (let attempt = 0; attempt < maxSlotAttempts; attempt++) {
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
            // Recovered via yt-dlp — suppress any deferred cookie alert from an earlier slot
            deferredCookieAlert = null;
            break;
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
              deferredCookieAlert = `yt-dlp disk download cookie failure on ${id}: ${msg}`;
              if (!slot.isLegacy && attempt + 1 < maxSlotAttempts) {
                continue;
              }
            }
            if (deferredCookieAlert) {
              recordCookieAuthDegradation(deferredCookieAlert);
            }
            throw err;
          }
        }

        if (deferredCookieAlert) {
          recordCookieAuthDegradation(deferredCookieAlert);
        }
      }

      const downloaded = findCachedFile(id);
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
  downloadJobs.set(id, sharedJob);
  jobPromise
    .finally(() => {
      if (downloadJobs.get(id) === sharedJob) {
        downloadJobs.delete(id);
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
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

    if (isNaN(start) || start >= fileSize) {
      return new Response(null, {
        status: 416,
        headers: {
          ...corsHeaders,
          'Content-Range': `bytes */${fileSize}`,
        },
      });
    }

    const chunkEnd = Math.min(end, fileSize - 1);
    const chunkSize = chunkEnd - start + 1;
    const fileStream = fs.createReadStream(filePath, { start, end: chunkEnd });
    attachAbortCleanup(fileStream, req.signal);

    return new Response(Readable.toWeb(fileStream) as ReadableStream, {
      status: 206,
      headers: {
        ...corsHeaders,
        'Content-Range': `bytes ${start}-${chunkEnd}/${fileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize.toString(),
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=86400, no-transform',
      },
    });
  }

  // Full file request (status 200) — streamed via ReadStream (zero full-file RAM buffering)
  const fileStream = fs.createReadStream(filePath);
  attachAbortCleanup(fileStream, req.signal);

  return new Response(Readable.toWeb(fileStream) as ReadableStream, {
    status: 200,
    headers: {
      ...corsHeaders,
      'Accept-Ranges': 'bytes',
      'Content-Length': fileSize.toString(),
      'Content-Type': contentType,
      'Content-Encoding': 'identity',
      'Cache-Control': 'public, max-age=86400, no-transform',
    },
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

async function prepareValidatedAudioProxyResponse(
  upstreamRes: Response,
  fallbackContentType: string,
  corsHeaders: Record<string, string>
): Promise<{ response: Response } | { invalidReason: string }> {
  if (!upstreamRes.ok && upstreamRes.status !== 206) {
    upstreamRes.body?.cancel().catch(() => {});
    return { invalidReason: `Upstream status ${upstreamRes.status}` };
  }

  const rawContentType = upstreamRes.headers.get('content-type');
  if (!isAcceptedAudioContentType(rawContentType)) {
    upstreamRes.body?.cancel().catch(() => {});
    return {
      invalidReason: `Unsupported upstream Content-Type: ${rawContentType || 'missing'}`,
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
  const firstRead = await reader.read();
  if (firstRead.done || !firstRead.value || firstRead.value.byteLength === 0) {
    reader.cancel().catch(() => {});
    return { invalidReason: 'Upstream returned 0-byte audio stream' };
  }

  if (looksLikeTextOrMarkupPayload(firstRead.value)) {
    reader.cancel().catch(() => {});
    return { invalidReason: 'Upstream returned non-audio text/HTML/JSON payload' };
  }

  const firstChunk = firstRead.value;
  const validatedStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(firstChunk);
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        if (value && value.byteLength > 0) {
          controller.enqueue(value);
        }
      } catch (err) {
        controller.error(err);
      }
    },
    cancel(reason) {
      return reader.cancel(reason).catch(() => {});
    },
  });

  const normalizedMime = rawContentType?.split(';')[0].trim().toLowerCase();
  const finalContentType =
    normalizedMime && normalizedMime !== 'application/octet-stream'
      ? normalizedMime
      : fallbackContentType;

  const responseHeaders = new Headers(corsHeaders);
  responseHeaders.set('Accept-Ranges', 'bytes');
  responseHeaders.set('Cache-Control', 'public, max-age=3600, no-transform');
  responseHeaders.set('Content-Type', finalContentType);

  if (contentLengthHeader) responseHeaders.set('Content-Length', contentLengthHeader);

  const contentRange = upstreamRes.headers.get('content-range');
  if (contentRange) responseHeaders.set('Content-Range', contentRange);

  return {
    response: new Response(validatedStream, {
      status: upstreamRes.status,
      headers: responseHeaders,
    }),
  };
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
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

  const corsHeaders = getCorsHeaders(req);
  const clientRange = req.headers.get('range');
  const unavailableResponse = () =>
    corsJson(
      { error: 'Track unavailable on YouTube', code: 'VIDEO_UNAVAILABLE' },
      { status: 410 },
      req
    );

  const liveStreamResponse = () =>
    corsJson(
      { error: 'Live streams are not supported', code: 'LIVE_STREAM_UNSUPPORTED' },
      { status: 422 },
      req
    );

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

      const downloadWithMirrorFallback = async (
        initialTargetId: string,
        canFallbackToMirror = true
      ): Promise<Response> => {
        try {
          const cachedPath = findCachedFile(initialTargetId);
          if (cachedPath) {
            return await streamFile(cachedPath, req);
          }
          const downloadedPath = await downloadAndCacheYtAudio(
            initialTargetId,
            `https://www.youtube.com/watch?v=${initialTargetId}`,
            req.signal
          );
          return await streamFile(downloadedPath, req);
        } catch (dlErr) {
          if (!isVideoUnavailableErr(dlErr)) {
            throw dlErr;
          }
          if (canFallbackToMirror && initialTargetId === id && (title || artist)) {
            const mirrorRes = await resolveYtStream(id, { title, artist, signal: req.signal });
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
        findCachedFile(effectiveId) || (effectiveId !== id ? findCachedFile(id) : null);
      if (cachedDiskFile) {
        return await streamFile(cachedDiskFile, req);
      }

      // Explicit Offline Download Mode (?download=1 only — normal GET without Range proxies directly)
      if (isDownload) {
        if (await checkYtVideoIsLive(effectiveId)) {
          return liveStreamResponse();
        }
        if (effectiveId === id && isYtVideoUnavailable(id)) {
          const mirrorRes = await resolveYtStream(id, { title, artist, signal: req.signal });
          if (mirrorRes?.isLive) {
            return liveStreamResponse();
          }
          if (mirrorRes?.unavailable || !mirrorRes?.mirrorId) {
            return unavailableResponse();
          }
          effectiveId = mirrorRes.mirrorId;
        }
        recordYtdlpFallback();
        return await downloadWithMirrorFallback(effectiveId);
      }

      // Step B: Direct Stream Proxy via Innertube / cached resolver + Smart Mirror Fallback
      const resolved = await resolveYtStream(id, {
        title,
        artist,
        quality,
        signal: req.signal,
      });
      if (resolved?.isLive) {
        return liveStreamResponse();
      }
      if (resolved?.unavailable) {
        return unavailableResponse();
      }

      effectiveId = resolved?.mirrorId || effectiveId;
      if (effectiveId !== id) {
        const mirrorDiskFile = findCachedFile(effectiveId);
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
          const fetchHeaders: HeadersInit = clientRange
            ? { ...stream.headers, Range: clientRange }
            : { ...stream.headers };

          try {
            const upstreamRes = await ytFetch(
              stream.url,
              {
                headers: fetchHeaders,
                redirect: 'follow',
                signal: req.signal,
              },
              { useProxy: Boolean(stream.viaProxy) }
            );

            const prepared = await prepareValidatedAudioProxyResponse(
              upstreamRes,
              stream.mimeType || 'audio/mp4',
              corsHeaders
            );
            if ('response' in prepared) {
              return { response: prepared.response };
            }

            const is403 = /\b403\b/.test(prepared.invalidReason);
            console.warn(
              `[YT STREAM] Rejected upstream payload for ${targetId} (source=${stream.source}, proxy=${Boolean(stream.viaProxy)}, cookies=${Boolean(stream.usedCookies)}): ${prepared.invalidReason}`
            );
            // Defer cookie degradation alert: NEVER alert for anonymous streams (usedCookies !== true),
            // and suppress the alert if fallback yt-dlp subsequently recovers the audio stream.
            if (stream.usedCookies === true && is403) {
              pendingCookieAlertReason = `googlevideo 403 on cookie stream ${targetId}: ${prepared.invalidReason}`;
            }
            invalidateYtStream(targetId);
            if (targetId !== id) {
              invalidateYtStream(id);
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

        // Self-heal once on HTTP 403 from Innertube (anonymous ANDROID_VR) or any anonymous stream:
        // cache is already invalidated above — force yt-dlp fallback so the user gets audio on the first try
        // without firing a false Telegram cookie-refresh alert.
        if (
          firstTry.is403 &&
          (resolved.source === 'innertube' || resolved.usedCookies !== true) &&
          !req.signal.aborted
        ) {
          const fallbackResolved = await resolveYtStream(effectiveId, {
            title,
            artist,
            quality,
            signal: req.signal,
            bypassCache: true,
            forceYtDlp: true,
          });
          if (fallbackResolved?.isLive) {
            return liveStreamResponse();
          }
          if (fallbackResolved?.unavailable) {
            return unavailableResponse();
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
      return corsJson(
        { error: 'Track unavailable on YouTube', code: 'VIDEO_UNAVAILABLE' },
        { status: 410 },
        req
      );
    }
    if (isYtDlpBusyError(err)) {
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
    console.error('[STREAM ERROR] Internal proxy error:', err?.message || err);
    return corsJson({ error: 'Audio stream unavailable from YouTube upstream' }, { status: 503 }, req);
  }
}
