import { NextRequest } from 'next/server';
import { Readable } from 'stream';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { corsJson, corsOptionsResponse, getCorsHeaders } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { isYtDlpBusyError, runYtDlp } from '@/lib/ytdlp';
import {
  classifyCookieError,
  getAvailableCookieSlotCount,
  reportCookieSlotFailure,
  reportCookieSlotSuccess,
  selectNextCookieSlot,
} from '@/lib/cookiePool';
import {
  invalidateInnertubeSlot,
  invalidateYtStream,
  isValidYtVideoId,
  recordStreamError,
  recordYtdlpFallback,
  resolveYtStream,
} from '@/lib/yt-stream-resolver';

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
          timeoutMs: 20_000,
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

  if (!provider || !id) {
    return corsJson({ error: 'Missing provider or id' }, { status: 400 }, req);
  }

  const corsHeaders = getCorsHeaders(req);
  const clientRange = req.headers.get('range');
  const ytWatchUrl = `https://www.youtube.com/watch?v=${id}`;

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

      if (upstreamRes.ok || upstreamRes.status === 206) {
        const responseHeaders = new Headers(corsHeaders);
        responseHeaders.set('Accept-Ranges', 'bytes');
        responseHeaders.set('Cache-Control', 'public, max-age=3600');
        responseHeaders.set('Content-Type', upstreamRes.headers.get('content-type') || 'audio/mpeg');

        const contentLength = upstreamRes.headers.get('content-length');
        if (contentLength) responseHeaders.set('Content-Length', contentLength);

        const contentRange = upstreamRes.headers.get('content-range');
        if (contentRange) responseHeaders.set('Content-Range', contentRange);

        return new Response(upstreamRes.body, {
          status: upstreamRes.status,
          headers: responseHeaders,
        });
      }

      return corsJson(
        { error: `Audius upstream returned status ${upstreamRes.status}` },
        { status: 503 },
        req
      );
    }

    // 2. YOUTUBE STREAM
    if (provider === 'youtube') {
      if (!isValidYtVideoId(id)) {
        return corsJson({ error: 'Invalid YouTube video ID' }, { status: 400 }, req);
      }

      // Step A: Serve immediately if cached on disk
      const cachedDiskFile = findCachedFile(id);
      if (cachedDiskFile) {
        return await streamFile(cachedDiskFile, req);
      }

      // Fast Offline Download Mode: skip throttled GoogleVideo fetch when download=1 or no Range header
      if (isDownload || !clientRange) {
        recordYtdlpFallback();
        const downloadedPath = await downloadAndCacheYtAudio(id, ytWatchUrl);
        return await streamFile(downloadedPath, req);
      }

      // Step B: Direct Range-proxy via Innertube / cached resolver for low-latency start & seek
      const resolved = await resolveYtStream(id);
      if (resolved?.url) {
        const fetchHeaders: HeadersInit = { ...resolved.headers, Range: clientRange };

        try {
          const upstreamRes = await fetch(resolved.url, {
            headers: fetchHeaders,
            redirect: 'follow',
            signal: req.signal,
          });

          if (upstreamRes.ok || upstreamRes.status === 206) {
            const responseHeaders = new Headers(corsHeaders);
            responseHeaders.set('Accept-Ranges', 'bytes');
            responseHeaders.set('Cache-Control', 'public, max-age=3600');
            responseHeaders.set(
              'Content-Type',
              upstreamRes.headers.get('content-type') || resolved.mimeType || 'audio/webm'
            );

            const contentLength = upstreamRes.headers.get('content-length');
            if (contentLength) responseHeaders.set('Content-Length', contentLength);

            const contentRange = upstreamRes.headers.get('content-range');
            if (contentRange) responseHeaders.set('Content-Range', contentRange);

            return new Response(upstreamRes.body, {
              status: upstreamRes.status,
              headers: responseHeaders,
            });
          }

          upstreamRes.body?.cancel().catch(() => {});
          if (upstreamRes.status === 403 || upstreamRes.status === 410) {
            invalidateYtStream(id);
          }
        } catch (fetchErr: any) {
          if (req.signal.aborted) {
            throw fetchErr;
          }
          invalidateYtStream(id);
          console.warn(`[YT STREAM] Direct fetch error for ${id}:`, fetchErr?.message || fetchErr);
        }
      }

      // Step C: Reliable disk cache fallback
      invalidateYtStream(id);
      recordYtdlpFallback(true);
      const downloadedPath = await downloadAndCacheYtAudio(id, ytWatchUrl);
      return await streamFile(downloadedPath, req);
    }

    return corsJson({ error: `Unsupported provider: ${provider}` }, { status: 400 }, req);
  } catch (err: any) {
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
