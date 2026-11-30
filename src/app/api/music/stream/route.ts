import { NextRequest } from 'next/server';
import { Readable } from 'stream';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { corsJson, corsOptionsResponse, getCorsHeaders } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { getDefaultYtDlpTimeoutMs, isYtDlpBusyError, runYtDlp } from '@/lib/ytdlp';
import {
  classifyCookieError,
  getAvailableCookieSlotCount,
  reportCookieSlotFailure,
  reportCookieSlotSuccess,
  selectNextCookieSlot,
} from '@/lib/cookiePool';
import {
  checkYtVideoIsLive,
  getMirrorVideoId,
  invalidateInnertubeSlot,
  invalidateYtStream,
  isFatalVideoUnavailableError,
  isValidYtVideoId,
  isYtVideoLive,
  isYtVideoUnavailable,
  markYtVideoUnavailable,
  recordStreamError,
  recordYtdlpFallback,
  resolveYtStream,
} from '@/lib/yt-stream-resolver';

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

const downloadJobs = new Map<string, Promise<string>>();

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

function cleanOldCacheFiles(maxFiles = 30) {
  try {
    const files = fs.readdirSync(CACHE_DIR);
    if (files.length <= maxFiles) return;

    const fileStats = files
      .map((name) => {
        const fullPath = path.join(CACHE_DIR, name);
        try {
          return { fullPath, mtime: fs.statSync(fullPath).mtimeMs };
        } catch {
          return null;
        }
      })
      .filter(Boolean) as { fullPath: string; mtime: number }[];

    fileStats.sort((a, b) => a.mtime - b.mtime);
    const toRemove = fileStats.slice(0, fileStats.length - maxFiles);
    for (const f of toRemove) {
      try {
        fs.unlinkSync(f.fullPath);
      } catch {}
    }
  } catch (err) {
    console.warn('[YT CACHE CLEANUP ERROR]', err);
  }
}

async function downloadAndCacheYtAudio(id: string, watchUrl: string): Promise<string> {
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

  const inflight = downloadJobs.get(id);
  if (inflight) return inflight;

  const job = (async () => {
    const outTemplate = path.join(CACHE_DIR, `${id}.%(ext)s`);
    const baseArgs = [
      '--force-ipv4',
      '--no-playlist',
      '--no-warnings',
      '-f',
      'bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio',
      '-o',
      outTemplate,
      watchUrl,
    ];

    const maxSlotAttempts = Math.min(3, Math.max(1, getAvailableCookieSlotCount()));
    const triedSlots = new Set<string>();
    let lastError: unknown = null;

    for (let attempt = 0; attempt < maxSlotAttempts; attempt++) {
      const slot = selectNextCookieSlot(triedSlots);
      if (slot) triedSlots.add(slot.id);

      try {
        await runYtDlp(baseArgs, {
          timeoutMs: getDefaultYtDlpTimeoutMs(),
          slotOverride: slot,
        });
        reportCookieSlotSuccess(slot?.id);
        break;
      } catch (err) {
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
        if (severity && slot && !slot.isLegacy) {
          reportCookieSlotFailure(slot.id, msg, severity);
          invalidateInnertubeSlot(slot.id);
          continue;
        }
        throw err;
      }
    }

    const downloaded = findCachedFile(id);
    if (!downloaded) {
      throw lastError instanceof Error
        ? lastError
        : new Error(`Failed to find downloaded file for ${id} in ${CACHE_DIR}`);
    }

    cleanOldCacheFiles(30);
    return downloaded;
  })();

  downloadJobs.set(id, job);
  try {
    return await job;
  } finally {
    downloadJobs.delete(id);
  }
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

  // Full file request (status 200) — e.g. offline download (?download=1) with exact Content-Length
  const fileBuffer = await fs.promises.readFile(filePath);
  return new Response(new Uint8Array(fileBuffer), {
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
    // 1. AUDIUS STREAM
    if (provider === 'audius') {
      const targetStreamUrl = `https://discoveryprovider.audius.co/v1/tracks/${id}/stream?app_name=MONOLITH`;
      const fetchHeaders: HeadersInit = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Accept: '*/*',
      };
      if (clientRange && !isDownload) {
        fetchHeaders['Range'] = clientRange;
      }

      const upstreamRes = await fetch(targetStreamUrl, {
        headers: fetchHeaders,
        redirect: 'follow',
        signal: req.signal,
      });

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
            `https://www.youtube.com/watch?v=${initialTargetId}`
          );
          return await streamFile(downloadedPath, req);
        } catch (dlErr) {
          if (!isVideoUnavailableErr(dlErr)) {
            throw dlErr;
          }
          if (canFallbackToMirror && initialTargetId === id && (title || artist)) {
            const mirrorRes = await resolveYtStream(id, { title, artist });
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

      // Fast Offline Download Mode: skip throttled GoogleVideo fetch when download=1 or no Range header
      if (isDownload || !clientRange) {
        if (await checkYtVideoIsLive(effectiveId)) {
          return liveStreamResponse();
        }
        if (effectiveId === id && isYtVideoUnavailable(id)) {
          const mirrorRes = await resolveYtStream(id, { title, artist });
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

      // Step B: Direct Range-proxy via Innertube / cached resolver + Smart Mirror Fallback
      const resolved = await resolveYtStream(id, { title, artist, quality });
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

      if (resolved?.url) {
        const fetchHeaders: HeadersInit = { ...resolved.headers, Range: clientRange };

        try {
          const upstreamRes = await fetch(resolved.url, {
            headers: fetchHeaders,
            redirect: 'follow',
            signal: req.signal,
          });

          const prepared = await prepareValidatedAudioProxyResponse(
            upstreamRes,
            resolved.mimeType || 'audio/mp4',
            corsHeaders
          );
          if ('response' in prepared) {
            return prepared.response;
          }

          console.warn(
            `[YT STREAM] Rejected upstream payload for ${effectiveId}: ${prepared.invalidReason}`
          );
          invalidateYtStream(effectiveId);
        } catch (fetchErr: any) {
          if (req.signal.aborted) {
            throw fetchErr;
          }
          invalidateYtStream(effectiveId);
          console.warn(
            `[YT STREAM] Direct fetch error for ${effectiveId}:`,
            fetchErr?.message || fetchErr
          );
        }
      }

      // Step C: Reliable disk cache fallback (uses mirrorId when a mirror was resolved)
      invalidateYtStream(effectiveId);
      if (isYtVideoUnavailable(effectiveId)) {
        return unavailableResponse();
      }
      recordYtdlpFallback(true);
      return await downloadWithMirrorFallback(effectiveId);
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
    if (!req.signal?.aborted) {
      recordStreamError(err?.message || 'Internal stream proxy error');
    }
    console.error('[STREAM ERROR] Internal proxy error:', err?.message || err);
    return corsJson({ error: 'Audio stream unavailable from YouTube upstream' }, { status: 503 }, req);
  }
}
