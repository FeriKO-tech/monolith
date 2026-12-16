import { NextRequest } from 'next/server';
import { Readable } from 'stream';
import { execFile } from 'child_process';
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
  findBestSoundCloudMatch,
  getCachedSoundCloudDurationSec,
  invalidateSoundCloudStream,
  isValidSoundCloudTrackId,
  resolveSoundCloudStream,
  type ResolvedSoundCloudStream,
} from '@/lib/soundcloud';
import {
  detectAudioStreamContainer,
  formatHlsByteRangeHeader,
  parseHlsPlaylist,
  type DetectedAudioContainer,
  type HlsMediaSegment,
} from '@/lib/soundcloudHls';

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

const SC_CACHE_DIR = path.join(os.tmpdir(), 'monolith-sc-cache');
const MAX_SC_DISK_CACHE_FILES = 15;
const MAX_SC_DISK_CACHE_BYTES = 120 * 1024 * 1024; // 120 MB hard cap for HLS->MP3 iOS/Range cache
const MAX_SC_HLS_ASSEMBLE_BYTES = 45 * 1024 * 1024; // 45 MB single track guard
const SC_DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
try {
  if (!fs.existsSync(SC_CACHE_DIR)) {
    fs.mkdirSync(SC_CACHE_DIR, { recursive: true });
  }
} catch (e) {
  console.warn('[SC CACHE] Could not initialize cache directory:', e);
}

interface SharedScAssembleJob {
  promise: Promise<string>;
  controller: AbortController;
  waiters: number;
}

const SC_HLS_DOWNLOAD_CONCURRENCY = 4;
const SC_FFMPEG_REMUX_TIMEOUT_MS = 8_000;
const SC_CACHED_EXTS = ['.m4a', '.mp3', '.ogg'] as const;

const scHlsAssembleJobs = new Map<string, SharedScAssembleJob>();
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

function cleanOldScCacheFiles(): void {
  try {
    const files = fs.readdirSync(SC_CACHE_DIR);
    if (files.length === 0) return;

    const nowMs = Date.now();
    const stats: { fullPath: string; mtime: number; size: number }[] = [];

    for (const name of files) {
      const fullPath = path.join(SC_CACHE_DIR, name);
      try {
        const st = fs.statSync(fullPath);
        if (!st.isFile()) continue;

        // Clean stale temp files left by aborted jobs (> 5 minutes old)
        if (name.endsWith('.tmp') || name.endsWith('.raw')) {
          if (nowMs - st.mtimeMs > 5 * 60 * 1000) {
            fs.unlinkSync(fullPath);
          }
          continue;
        }

        if (SC_CACHED_EXTS.some((ext) => name.endsWith(ext))) {
          stats.push({ fullPath, mtime: st.mtimeMs, size: st.size });
        }
      } catch {}
    }

    let totalBytes = stats.reduce((sum, f) => sum + f.size, 0);
    if (stats.length <= MAX_SC_DISK_CACHE_FILES && totalBytes <= MAX_SC_DISK_CACHE_BYTES) {
      return;
    }
    stats.sort((a, b) => a.mtime - b.mtime);
    let remaining = stats.length;
    for (const f of stats) {
      if (remaining <= MAX_SC_DISK_CACHE_FILES && totalBytes <= MAX_SC_DISK_CACHE_BYTES) break;
      try {
        fs.unlinkSync(f.fullPath);
        remaining -= 1;
        totalBytes -= f.size;
      } catch {}
    }
  } catch {}
}

function findCachedScFile(scTrackId: string): string | null {
  for (const ext of SC_CACHED_EXTS) {
    const target = path.join(SC_CACHE_DIR, `${scTrackId}${ext}`);
    if (!fs.existsSync(target)) continue;
    try {
      const st = fs.statSync(target);
      if (st.size > 1024) {
        const now = new Date();
        fs.utimesSync(target, now, now);
        return target;
      }
    } catch {}
  }
  return null;
}

interface ParsedSoundCloudHlsMedia {
  initSegment: HlsMediaSegment | null;
  segments: HlsMediaSegment[];
}

async function fetchSoundCloudHlsMedia(
  m3u8Url: string,
  signal: AbortSignal,
  depth = 0
): Promise<ParsedSoundCloudHlsMedia | null> {
  if (depth > 2) return null;
  const safePlaylist = isSafePublicHttpsUrl(m3u8Url);
  if (!safePlaylist) return null;

  const res = await fetch(safePlaylist.toString(), {
    headers: { 'User-Agent': SC_DESKTOP_UA, Accept: '*/*' },
    redirect: 'follow',
    signal,
  });
  if (!res.ok) {
    try {
      await res.body?.cancel();
    } catch {}
    console.warn(`[SC HLS] Playlist fetch failed (status=${res.status}, depth=${depth})`);
    return null;
  }

  const text = await res.text();
  const effectiveBaseUrl =
    res.url && isSafePublicHttpsUrl(res.url) ? res.url : safePlaylist.toString();
  const validatePublicUrl = (u: string): string | null =>
    isSafePublicHttpsUrl(u)?.toString() ?? null;

  const parsed = parseHlsPlaylist(text, effectiveBaseUrl, validatePublicUrl);
  if (parsed.kind === 'master') {
    for (const variant of parsed.variants.slice(0, 3)) {
      if (signal.aborted) return null;
      const subMedia = await fetchSoundCloudHlsMedia(variant.url, signal, depth + 1);
      if (subMedia && subMedia.segments.length > 0) {
        return subMedia;
      }
    }
    return null;
  }

  return parsed.segments.length > 0
    ? { initSegment: parsed.initSegment, segments: parsed.segments }
    : null;
}

async function fetchSingleHlsSegmentBuffer(
  seg: HlsMediaSegment,
  signal: AbortSignal
): Promise<Buffer> {
  const headers: Record<string, string> = {
    'User-Agent': SC_DESKTOP_UA,
    Accept: '*/*',
  };
  if (seg.byteRange) {
    headers['Range'] = formatHlsByteRangeHeader(seg.byteRange);
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal.aborted) {
      throw new DOMException('SoundCloud HLS download aborted', 'AbortError');
    }
    const perSegController = new AbortController();
    const onOuterAbort = () => perSegController.abort(signal.reason);
    signal.addEventListener('abort', onOuterAbort, { once: true });
    const timer = setTimeout(() => {
      perSegController.abort(new DOMException('HLS segment timed out', 'TimeoutError'));
    }, 10_000);

    try {
      const res = await fetch(seg.url, {
        headers,
        signal: perSegController.signal,
      });
      if (!res.ok) {
        try {
          await res.body?.cancel();
        } catch {}
        if (attempt === 0 && !signal.aborted) {
          await sleepAbortable(200, signal);
          continue;
        }
        throw new Error(`HLS segment status ${res.status}`);
      }
      const ab = await res.arrayBuffer();
      return Buffer.from(ab);
    } catch (err) {
      if (signal.aborted) throw err;
      if (attempt === 0) {
        await sleepAbortable(200, signal);
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onOuterAbort);
    }
  }

  throw new Error('HLS segment download exhausted retries');
}

/**
 * Zero-CPU stream-copy remux (NEVER re-encodes audio; strictly `-c copy`, hard 8s timeout).
 */
function runFfmpegCopyRemux(
  inputPath: string,
  outputPath: string,
  container: DetectedAudioContainer,
  signal: AbortSignal
): Promise<void> {
  const args =
    container === 'mpegts' || container === 'adts'
      ? [
          '-y',
          '-nostdin',
          '-loglevel',
          'error',
          '-i',
          inputPath,
          '-c',
          'copy',
          '-bsf:a',
          'aac_adtstoasc',
          '-vn',
          '-movflags',
          '+faststart',
          outputPath,
        ]
      : [
          '-y',
          '-nostdin',
          '-loglevel',
          'error',
          '-i',
          inputPath,
          '-c',
          'copy',
          '-vn',
          '-movflags',
          '+faststart',
          outputPath,
        ];

  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Remux aborted', 'AbortError'));
      return;
    }
    const child = execFile(
      'ffmpeg',
      args,
      { timeout: SC_FFMPEG_REMUX_TIMEOUT_MS, windowsHide: true, maxBuffer: 512 * 1024 },
      (err, _stdout, stderr) => {
        signal.removeEventListener('abort', onAbort);
        if (err) {
          const detail = (stderr || err.message || 'ffmpeg remux failed').trim();
          reject(Object.assign(new Error(detail), { code: (err as NodeJS.ErrnoException).code }));
          return;
        }
        resolve();
      }
    );

    const onAbort = () => {
      try {
        child.kill('SIGKILL');
      } catch {}
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function assembleSoundCloudHlsToDisk(
  scTrackId: string,
  media: ParsedSoundCloudHlsMedia,
  options: { mimeType: string; signal?: AbortSignal }
): Promise<string> {
  const existing = findCachedScFile(scTrackId);
  if (existing) return existing;

  let shared = scHlsAssembleJobs.get(scTrackId);
  if (!shared) {
    const jobController = new AbortController();
    const jobEntry: SharedScAssembleJob = {
      controller: jobController,
      waiters: 0,
      promise: Promise.resolve(''),
    };

    const runAssembly = async (): Promise<string> => {
      const nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const rawTmpPath = path.join(SC_CACHE_DIR, `${scTrackId}.${nonce}.raw`);
      const remuxTmpPath = path.join(SC_CACHE_DIR, `${scTrackId}.${nonce}.m4a.tmp`);
      const outStream = fs.createWriteStream(rawTmpPath);
      const tasks: HlsMediaSegment[] = media.initSegment
        ? [media.initSegment, ...media.segments]
        : [...media.segments];

      let totalBytes = 0;
      const headChunks: Buffer[] = [];
      let headLen = 0;

      try {
        // Download in ordered batches with bounded concurrency=4 for fast ~0.5-1.0s assembly
        for (let i = 0; i < tasks.length; i += SC_HLS_DOWNLOAD_CONCURRENCY) {
          if (jobController.signal.aborted) {
            throw new DOMException('SoundCloud HLS assembly aborted', 'AbortError');
          }
          const batch = tasks.slice(i, i + SC_HLS_DOWNLOAD_CONCURRENCY);
          const buffers = await Promise.all(
            batch.map((seg) => fetchSingleHlsSegmentBuffer(seg, jobController.signal))
          );

          for (const segBuf of buffers) {
            if (!segBuf || segBuf.byteLength === 0) continue;
            if (headLen < 256) {
              const need = Math.min(segBuf.byteLength, 256 - headLen);
              headChunks.push(segBuf.subarray(0, need));
              headLen += need;
            }
            totalBytes += segBuf.byteLength;
            if (totalBytes > MAX_SC_HLS_ASSEMBLE_BYTES) {
              throw new Error('SoundCloud HLS track exceeds 45 MB limit');
            }
            if (!outStream.write(segBuf)) {
              await new Promise<void>((resolve, reject) => {
                outStream.once('drain', resolve);
                outStream.once('error', reject);
              });
            }
          }
        }

        await new Promise<void>((resolve, reject) => {
          outStream.end(() => resolve());
          outStream.once('error', reject);
        });

        if (totalBytes < 1024) {
          throw new Error('Assembled SoundCloud HLS payload too small');
        }

        const headBytes = Buffer.concat(headChunks, headLen);
        const detectedContainer = detectAudioStreamContainer(
          headBytes,
          Boolean(media.initSegment)
        );
        const lowerMime = (options.mimeType || '').toLowerCase();
        const needsM4aRemux =
          lowerMime.includes('mp4') ||
          detectedContainer === 'fmp4' ||
          detectedContainer === 'mpegts' ||
          detectedContainer === 'adts';

        let finalPath: string;

        if (needsM4aRemux) {
          finalPath = path.join(SC_CACHE_DIR, `${scTrackId}.m4a`);
          let remuxOk = false;
          try {
            await runFfmpegCopyRemux(
              rawTmpPath,
              remuxTmpPath,
              detectedContainer,
              jobController.signal
            );
            if (fs.existsSync(remuxTmpPath) && fs.statSync(remuxTmpPath).size > 1024) {
              remuxOk = true;
            }
          } catch (remuxErr) {
            const detail = remuxErr instanceof Error ? remuxErr.message : String(remuxErr);
            console.warn(
              `[SC HLS REMUX] ffmpeg -c copy failed for ${scTrackId} (container=${detectedContainer}): ${detail}`
            );
          }

          if (remuxOk) {
            try {
              if (fs.existsSync(rawTmpPath)) fs.unlinkSync(rawTmpPath);
            } catch {}
            fs.renameSync(remuxTmpPath, finalPath);
          } else {
            try {
              if (fs.existsSync(remuxTmpPath)) fs.unlinkSync(remuxTmpPath);
            } catch {}
            // Graceful fallback when ffmpeg is unavailable on local dev machine:
            // fMP4 (with init map / ftyp) is directly playable as audio/mp4.
            if (detectedContainer === 'fmp4') {
              fs.renameSync(rawTmpPath, finalPath);
            } else {
              throw new Error(
                `Cannot serve un-remuxed ${detectedContainer} stream as audio/mp4 without ffmpeg`
              );
            }
          }
        } else if (lowerMime.includes('ogg') || detectedContainer === 'ogg') {
          finalPath = path.join(SC_CACHE_DIR, `${scTrackId}.ogg`);
          fs.renameSync(rawTmpPath, finalPath);
        } else {
          finalPath = path.join(SC_CACHE_DIR, `${scTrackId}.mp3`);
          fs.renameSync(rawTmpPath, finalPath);
        }

        cleanOldScCacheFiles();
        return finalPath;
      } catch (err) {
        try {
          outStream.destroy();
        } catch {}
        try {
          if (fs.existsSync(rawTmpPath)) fs.unlinkSync(rawTmpPath);
        } catch {}
        try {
          if (fs.existsSync(remuxTmpPath)) fs.unlinkSync(remuxTmpPath);
        } catch {}
        throw err;
      } finally {
        if (scHlsAssembleJobs.get(scTrackId) === jobEntry) {
          scHlsAssembleJobs.delete(scTrackId);
        }
      }
    };

    jobEntry.promise = runAssembly();
    scHlsAssembleJobs.set(scTrackId, jobEntry);
    shared = jobEntry;
  }

  shared.waiters += 1;
  const callerSignal = options.signal;

  if (!callerSignal) {
    try {
      return await shared.promise;
    } finally {
      shared.waiters = Math.max(0, shared.waiters - 1);
    }
  }

  return await new Promise<string>((resolve, reject) => {
    let settled = false;
    const finishWaiter = () => {
      if (settled) return;
      settled = true;
      callerSignal.removeEventListener('abort', onCallerAbort);
      shared!.waiters = Math.max(0, shared!.waiters - 1);
      if (shared!.waiters === 0 && !shared!.controller.signal.aborted) {
        shared!.controller.abort(callerSignal.reason);
      }
    };

    const onCallerAbort = () => {
      finishWaiter();
      reject(new DOMException('Client aborted SoundCloud HLS assembly', 'AbortError'));
    };

    if (callerSignal.aborted) {
      onCallerAbort();
      return;
    }
    callerSignal.addEventListener('abort', onCallerAbort, { once: true });

    shared!.promise.then(
      (filePath) => {
        if (settled) return;
        settled = true;
        callerSignal.removeEventListener('abort', onCallerAbort);
        shared!.waiters = Math.max(0, shared!.waiters - 1);
        resolve(filePath);
      },
      (err) => {
        if (settled) return;
        settled = true;
        callerSignal.removeEventListener('abort', onCallerAbort);
        shared!.waiters = Math.max(0, shared!.waiters - 1);
        reject(err);
      }
    );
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

  const onAbort = () => {
    cleanupAbort();
    cancelReader();
    if (!streamAbort.signal.aborted) {
      streamAbort.abort(signal.reason);
    }
  };

  if (!signal.aborted) {
    signal.addEventListener('abort', onAbort, { once: true });
    abortAttached = true;
  } else {
    streamAbort.abort(signal.reason);
  }

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        while (true) {
          if (cancelled || signal.aborted || streamAbort.signal.aborted) {
            cleanupAbort();
            cancelReader();
            if (!cancelled) controller.error(new Error('Client aborted SoundCloud HLS stream'));
            return;
          }

          if (activeReader) {
            const { done, value } = await activeReader.read();
            if (!done) {
              if (value && value.byteLength > 0) {
                controller.enqueue(value);
                return;
              }
              continue;
            }
            activeReader = null;
          }

          if (segIndex >= segments.length) {
            cleanupAbort();
            controller.close();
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
              const candidate = await fetch(seg.url, {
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
            cleanupAbort();
            controller.error(new Error(`Failed to fetch SoundCloud HLS segment ${segIndex}`));
            return;
          }

          activeReader = segRes.body.getReader();
        }
      } catch (err) {
        cleanupAbort();
        cancelReader();
        if (!cancelled) {
          controller.error(err);
        }
      }
    },
    cancel(reason) {
      cancelled = true;
      cleanupAbort();
      const r = activeReader;
      activeReader = null;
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

  // Serve directly from compact HLS disk cache (.m4a / .mp3 / .ogg) if already assembled
  const cachedDiskFile = findCachedScFile(scTrackId);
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

      const upstreamRes = await fetch(safeUrl.toString(), {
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
        { requestedRange: options.isDownload ? null : options.clientRange }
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
        const assembledPath = await assembleSoundCloudHlsToDisk(scTrackId, media, {
          mimeType: resolved.mimeType,
          signal: req.signal,
        });
        const fileRes = await streamFile(assembledPath, req);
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
const FAST_START_MAX_END_BYTES = 1_048_576; // 1 MB (~64s AAC 128 kbps) served via WEB_CREATOR in <= 512 KB chunks
const FULL_STREAM_CHUNK_BYTES = MAX_UPSTREAM_RANGE_CHUNK_BYTES; // 512 KB sequential chunks for full 200 OK downloads
const CHUNK_TRANSIENT_RETRY_DELAY_MS = 250;
const MAX_CHUNKED_FULL_STREAM_BYTES = 100 * 1024 * 1024; // 100 MB safety guard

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
 * Stream a complete `200 OK` audio file by sequentially fetching closed 512 KB byte ranges
 * (`bytes=0-524287`, `bytes=524288-1048575`, ...) with zero full-file RAM buffering and
 * exact `Content-Length` from the initial `Content-Range`. Avoids YouTube's ~20 KB/s
 * un-ranged `200 OK` throttling and handles fresh TVHTML5 activation windows + transient chunk retries.
 */
async function tryChunkedFullAudioResponse(
  stream: ResolvedYtStream,
  corsHeaders: Record<string, string>,
  signal: AbortSignal,
  preferMp4 = false
): Promise<
  | { response: Response }
  | { is403: boolean; canFallbackUnranged: boolean; invalidReason: string }
> {
  if (signal.aborted) {
    return {
      is403: false,
      canFallbackUnranged: false,
      invalidReason: 'Client aborted before chunked stream',
    };
  }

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
    if (resolvedAt > 0 && Date.now() - resolvedAt >= 4_200) return false;
    return rangeStart >= 0 && rangeEnd >= rangeStart && rangeEnd < FAST_START_MAX_END_BYTES;
  };

  const fetchPrimaryRangeWithActivationRetry = async (
    rangeStr: string,
    fetchSignal: AbortSignal
  ): Promise<Response> => {
    const maxActivationRetries =
      stream.source === 'yt-dlp' && resolvedAt > 0 && Date.now() - resolvedAt < 6500 ? 3 : 0;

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
    const rangeStr = `bytes=${chunkStart}-${chunkEnd}`;

    if (canUseFastStartForRange(chunkStart, chunkEnd) && stream.fastStartUrl) {
      try {
        const fastRes = await ytFetch(
          stream.fastStartUrl,
          {
            method: 'GET',
            headers: buildYtUpstreamRequestHeaders(stream.headers, rangeStr),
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
    }

    return await fetchPrimaryRangeWithActivationRetry(rangeStr, fetchSignal);
  };

  const firstRes = await fetchRangeChunk(
    0,
    FULL_STREAM_CHUNK_BYTES - 1,
    hasExpectedPrimaryClen ? expectedPrimaryClen : null,
    signal
  );

  // If upstream ignored Range and served a full 200 OK payload directly, validate & return as-is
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
      canFallbackUnranged: false,
      invalidReason: preparedFull.invalidReason,
    };
  }

  if (firstRes.status !== 206) {
    firstRes.body?.cancel().catch(() => {});
    const is403 = firstRes.status === 403;
    return {
      is403,
      canFallbackUnranged: !is403,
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
  if (!parsedRange || parsedRange.start !== 0 || parsedRange.total > MAX_CHUNKED_FULL_STREAM_BYTES) {
    firstRes.body?.cancel().catch(() => {});
    return {
      is403: false,
      canFallbackUnranged: true,
      invalidReason: `Chunked stream invalid Content-Range: ${firstRes.headers.get('content-range') || 'missing'}`,
    };
  }

  if (!firstRes.body) {
    return {
      is403: false,
      canFallbackUnranged: true,
      invalidReason: 'Chunked stream response has no body stream',
    };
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

  const totalSize = parsedRange.total;
  let leadingChunk = initialChunk;
  if (leadingChunk.byteLength < totalSize) {
    leadingChunk = await bufferLeadingMp4MoovIfNeeded(leadingChunk, firstReader);
  }
  const mp4Norm = normalizeLeadingYoutubeMp4Chunk(leadingChunk, preferMp4);
  const firstBytes =
    mp4Norm.chunk.byteLength > totalSize
      ? mp4Norm.chunk.subarray(0, totalSize)
      : mp4Norm.chunk;

  const streamAbort = new AbortController();
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = firstReader;
  let bytesEmitted = 0;
  let currentChunkStart = 0;
  let retryOffset = -1;
  let retryAttemptsAtOffset = 0;
  let cancelled = false;
  let abortListenerAttached = false;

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
    cleanupAbortListener();
    cancelActiveReader();
    if (!streamAbort.signal.aborted) {
      streamAbort.abort(signal.reason);
    }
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
      bytesEmitted += firstBytes.byteLength;
      controller.enqueue(firstBytes);
      if (bytesEmitted >= totalSize) {
        cleanupAbortListener();
        cancelActiveReader();
        controller.close();
      }
    },
    async pull(controller) {
      const canRetryCurrentOffset = (): boolean => {
        if (cancelled || signal.aborted || streamAbort.signal.aborted) return false;
        if (retryOffset !== bytesEmitted) {
          retryOffset = bytesEmitted;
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
          if (cancelled || signal.aborted || streamAbort.signal.aborted) {
            cleanupAbortListener();
            cancelActiveReader();
            if (!cancelled) {
              controller.error(new Error('Client aborted chunked stream'));
            }
            return;
          }

          if (bytesEmitted >= totalSize) {
            cleanupAbortListener();
            cancelActiveReader();
            controller.close();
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
                const remaining = totalSize - bytesEmitted;
                const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
                bytesEmitted += slice.byteLength;
                if (retryOffset !== -1 && bytesEmitted > retryOffset) {
                  retryOffset = -1;
                  retryAttemptsAtOffset = 0;
                }
                controller.enqueue(slice);
                return;
              }
              continue;
            }

            activeReader = null;
            if (bytesEmitted >= totalSize) {
              cleanupAbortListener();
              controller.close();
              return;
            }
            if (bytesEmitted === currentChunkStart) {
              if (canRetryCurrentOffset()) {
                await waitBeforeRetry();
                continue;
              }
              cleanupAbortListener();
              controller.error(
                new Error(`Chunked upstream returned empty chunk at offset ${bytesEmitted}`)
              );
              return;
            }
          }

          const chunkStart = bytesEmitted;
          const chunkEnd = Math.min(chunkStart + FULL_STREAM_CHUNK_BYTES - 1, totalSize - 1);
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
            cleanupAbortListener();
            controller.error(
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
            cleanupAbortListener();
            controller.error(
              new Error(
                `Chunked upstream misaligned Content-Range: expected ${chunkStart}/${totalSize}, got ${nextRangeMeta.start}/${nextRangeMeta.total}`
              )
            );
            return;
          }

          activeReader = nextRes.body.getReader();
        }
      } catch (err) {
        cleanupAbortListener();
        cancelActiveReader();
        if (!cancelled) {
          controller.error(err);
        }
      }
    },
    cancel(reason) {
      cancelled = true;
      cleanupAbortListener();
      const r = activeReader;
      activeReader = null;
      if (!streamAbort.signal.aborted) {
        streamAbort.abort(reason);
      }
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
  responseHeaders.set('X-Audio-Bytes', totalSize.toString());
  if (mp4Norm.durationSec && mp4Norm.durationSec > 0) {
    responseHeaders.set('X-Track-Duration', mp4Norm.durationSec.toString());
  }
  mergeVaryRange(responseHeaders, preferMp4);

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
    attachAbortCleanup(fileStream, req.signal);

    const headers = new Headers(corsHeaders);
    headers.set('Content-Range', `bytes ${start}-${chunkEnd}/${fileSize}`);
    headers.set('Accept-Ranges', 'bytes');
    headers.set('Content-Length', chunkSize.toString());
    headers.set('X-Audio-Bytes', fileSize.toString());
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
  headers.set('X-Audio-Bytes', fileSize.toString());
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
    if (contentLengthHeader) {
      responseHeaders.set('Content-Length', contentLengthHeader);
      if (upstreamRes.status === 200) {
        responseHeaders.set('X-Audio-Bytes', contentLengthHeader);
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
      const tryYoutubeSoundCloudFallback = async (): Promise<Response | null> => {
        if (scFallbackAttempted || req.signal.aborted || (!title && !artist)) return null;
        scFallbackAttempted = true;
        try {
          const match = await findBestSoundCloudMatch(title || '', artist || '', 0, {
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
              { preferMp4 }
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
        return await unavailableWithSoundCloudFallback();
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

          try {
            // Any un-ranged YouTube GET (!upstreamRange) immediately uses sequential closed 512 KB chunks
            // to bypass YouTube's ~20 KB/s un-ranged 200 OK throttling and expose exact Content-Length.
            if (!upstreamRange && !req.signal.aborted) {
              const chunked = await tryChunkedFullAudioResponse(
                stream,
                corsHeaders,
                req.signal,
                preferMp4
              );
              if ('response' in chunked) {
                return { response: chunked.response };
              }
              if (!chunked.canFallbackUnranged) {
                const invalidReason = chunked.invalidReason;
                const is403 = chunked.is403;
                console.warn(
                  `[YT STREAM] Rejected chunked full stream for ${targetId} (source=${stream.source}, cached=${Boolean(stream.cached)}, proxy=${Boolean(stream.viaProxy)}, cookies=${Boolean(stream.usedCookies)}): ${invalidReason}`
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
                  if (targetId !== id) {
                    invalidateYtStream(id);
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
              stream.source === 'yt-dlp' && (resolvedAt === 0 || Date.now() - resolvedAt < 4_200);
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
              rangeStart < FAST_START_MAX_END_BYTES &&
              rangeEnd >= rangeStart;

            // Instant t+0s playback up to 1 MB (<= 512 KB chunks) ONLY when fastStartUrl (WEB_CREATOR)
            // has strictly identical itag + clen to stream.url (TVHTML5), preventing MP4 moov/stco corruption.
            // Never return synthetic/placeholder bytes for Range: bytes=0-1; always serve real upstream bytes.
            if (useFastStart && stream.fastStartUrl && rangeStart !== null && rangeEnd !== null) {
              try {
                const fastEnd = Math.min(
                  rangeEnd,
                  rangeStart + MAX_UPSTREAM_RANGE_CHUNK_BYTES - 1,
                  FAST_START_MAX_END_BYTES - 1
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
                    { requestedRange: fastRange, preferMp4 }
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
