// ECHOLITH - Shared SoundCloud HLS Disk Cache, Concurrency-12 Keep-Alive Assembler & Zero-FFmpeg fMP4
// Backed by globalThis so stream/route.ts, prefetch/route.ts, and resolve-track/route.ts share
// a single in-flight singleflight map, keep-alive undici Agent, and bounded /tmp/monolith-sc-cache/ LRU.

import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Agent } from 'undici';
import { fetchWithUndiciDispatcher } from '@/lib/undiciFetch';
import { isSafePublicHttpsUrl } from '@/lib/requestGuard';
import { detectLeadingMp4MoovEnd, normalizeLeadingYoutubeMp4Chunk } from '@/lib/mp4IosFix';
import {
  resolveSoundCloudStream,
  type ResolvedSoundCloudStream,
} from '@/lib/soundcloud';
import {
  buildScFfmpegRemuxArgs,
  buildScTempOutputFilename,
  detectAudioStreamContainer,
  formatHlsByteRangeHeader,
  parseHlsPlaylist,
  SC_HLS_DOWNLOAD_CONCURRENCY,
  shouldRunFfmpegRemuxForSoundCloudHls,
  type DetectedAudioContainer,
  type HlsMediaSegment,
  type ScFfmpegOutputFormat,
} from '@/lib/soundcloudHls';

export const SC_CACHE_DIR = path.join(os.tmpdir(), 'monolith-sc-cache');
export const MAX_SC_DISK_CACHE_FILES = 15;
export const MAX_SC_DISK_CACHE_BYTES = 120 * 1024 * 1024; // 120 MB hard cap
export const MAX_SC_CACHE_FILE_BYTES = 45 * 1024 * 1024; // 45 MB single track guard
export const MAX_SC_PREWARM_CONCURRENT_HLS = 2;
const SC_FFMPEG_REMUX_TIMEOUT_MS = 8_000;
const SC_CACHED_EXTS = ['.m4a', '.mp3', '.ogg'] as const;

export const SC_DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

try {
  if (!fs.existsSync(SC_CACHE_DIR)) {
    fs.mkdirSync(SC_CACHE_DIR, { recursive: true });
  }
} catch (e) {
  console.warn('[SC CACHE] Could not initialize cache directory:', e);
}

export interface AssembledSoundCloudHlsResult {
  filePath: string;
  contentType: string;
  /**
   * Transient Buffer returned ONLY to the immediate callers of the zero-ffmpeg assembly
   * so the first response serves directly from RAM before background disk persistence completes.
   * Never retained in any long-lived cache Map; immediately eligible for GC after response/write.
   */
  buffer?: Buffer;
}

interface SharedScAssembleJob {
  promise: Promise<AssembledSoundCloudHlsResult>;
  controller: AbortController;
  waiters: number;
}

interface ScHlsGlobalState {
  assembleJobs: Map<string, SharedScAssembleJob>;
  pendingDiskWrites: Map<string, Promise<string | null>>;
  httpAgent: Agent | null;
}

const globalScHls = globalThis as typeof globalThis & {
  __monolithScHlsCache?: ScHlsGlobalState;
};

function getScHlsState(): ScHlsGlobalState {
  if (!globalScHls.__monolithScHlsCache) {
    globalScHls.__monolithScHlsCache = {
      assembleJobs: new Map(),
      pendingDiskWrites: new Map(),
      httpAgent: null,
    };
  }
  return globalScHls.__monolithScHlsCache;
}

function isSoundCloudCdnHost(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'soundcloud.cloud' ||
      host.endsWith('.soundcloud.cloud') ||
      host === 'sndcdn.com' ||
      host.endsWith('.sndcdn.com') ||
      host === 'soundcloud.com' ||
      host.endsWith('.soundcloud.com')
    );
  } catch {
    return false;
  }
}

export function getScKeepAliveAgent(): Agent {
  const state = getScHlsState();
  if (!state.httpAgent) {
    state.httpAgent = new Agent({
      keepAliveTimeout: 15_000,
      keepAliveMaxTimeout: 30_000,
      connections: 16,
      connect: { timeout: 8_000 },
    });
  }
  return state.httpAgent;
}

export function scCdnFetch(url: string, init?: RequestInit): Promise<Response> {
  if (isSoundCloudCdnHost(url)) {
    return fetchWithUndiciDispatcher(url, init, getScKeepAliveAgent());
  }
  return fetch(url, init);
}

export function getActiveSoundCloudHlsJobCount(): number {
  return getScHlsState().assembleJobs.size;
}

export function hasInflightSoundCloudHlsJob(scTrackId: string): boolean {
  return getScHlsState().assembleJobs.has(scTrackId);
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  if (signal.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function cleanOldScCacheFiles(): void {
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

        // Clean stale temporary files (.raw, .tmp, .tmp.m4a, .tmp.mp3, .tmp.ogg) > 5 minutes old
        if (name.endsWith('.tmp') || name.endsWith('.raw') || name.includes('.tmp.')) {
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

export function findCachedScFile(scTrackId: string): string | null {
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

/**
 * If a background atomic disk write for `scTrackId` is mid-flight (~20-50ms after memory fast-serve),
 * await it so subsequent Range requests immediately read from disk without re-downloading.
 */
export async function findOrAwaitCachedScFile(scTrackId: string): Promise<string | null> {
  const existing = findCachedScFile(scTrackId);
  if (existing) return existing;

  const pendingWrite = getScHlsState().pendingDiskWrites.get(scTrackId);
  if (pendingWrite) {
    const writtenPath = await pendingWrite.catch(() => null);
    if (writtenPath && fs.existsSync(writtenPath)) {
      return writtenPath;
    }
    return findCachedScFile(scTrackId);
  }
  return null;
}

function contentTypeForScExt(ext: 'm4a' | 'mp3' | 'ogg'): string {
  if (ext === 'mp3') return 'audio/mpeg';
  if (ext === 'ogg') return 'audio/ogg';
  return 'audio/mp4';
}

function contentTypeForScPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.ogg') return 'audio/ogg';
  return 'audio/mp4';
}

function persistScBufferToDiskInBackground(
  scTrackId: string,
  ext: 'm4a' | 'mp3' | 'ogg',
  nonce: string,
  buffer: Buffer
): string {
  const finalPath = path.join(SC_CACHE_DIR, `${scTrackId}.${ext}`);
  const tmpPath = path.join(SC_CACHE_DIR, buildScTempOutputFilename(scTrackId, nonce, ext));
  const { pendingDiskWrites } = getScHlsState();

  const writeJob: Promise<string | null> = (async (): Promise<string | null> => {
    try {
      await fs.promises.writeFile(tmpPath, buffer);
      await fs.promises.rename(tmpPath, finalPath);
      cleanOldScCacheFiles();
      return finalPath;
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {}
      console.warn(`[SC CACHE] Background disk write failed for ${scTrackId}:`, err);
      return null;
    }
  })();

  pendingDiskWrites.set(scTrackId, writeJob);
  void writeJob.finally(() => {
    if (pendingDiskWrites.get(scTrackId) === writeJob) {
      pendingDiskWrites.delete(scTrackId);
    }
  });
  return finalPath;
}

export interface ParsedSoundCloudHlsMedia {
  initSegment: HlsMediaSegment | null;
  segments: HlsMediaSegment[];
}

export async function fetchSoundCloudHlsMedia(
  m3u8Url: string,
  signal?: AbortSignal,
  depth = 0
): Promise<ParsedSoundCloudHlsMedia | null> {
  if (depth > 2) return null;
  const safePlaylist = isSafePublicHttpsUrl(m3u8Url);
  if (!safePlaylist) return null;

  const res = await scCdnFetch(safePlaylist.toString(), {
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
      if (signal?.aborted) return null;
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
      const res = await scCdnFetch(seg.url, {
        headers,
        signal: perSegController.signal,
      });
      if (!res.ok) {
        try {
          await res.body?.cancel();
        } catch {}
        if (attempt === 0 && !signal.aborted) {
          await sleepAbortable(150, signal);
          continue;
        }
        throw new Error(`HLS segment status ${res.status}`);
      }
      const ab = await res.arrayBuffer();
      return Buffer.from(ab);
    } catch (err) {
      if (signal.aborted) throw err;
      if (attempt === 0) {
        await sleepAbortable(150, signal);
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

function runFfmpegCopyRemux(
  inputPath: string,
  outputPath: string,
  container: DetectedAudioContainer,
  format: ScFfmpegOutputFormat,
  signal: AbortSignal
): Promise<void> {
  const args = buildScFfmpegRemuxArgs(inputPath, outputPath, container, format);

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

/**
 * Downloads HLS segments with concurrency=12 over reusable undici keep-alive Agent:
 * - fMP4 / MP3 / OGG: ZERO ffmpeg! Applies optional ~0.2ms in-memory iOS moov patch on fMP4,
 *   returns `buffer` immediately for zero-I/O first-byte response, and persists to disk in background.
 * - MPEG-TS / ADTS ONLY: runs zero-CPU `ffmpeg -c copy -bsf:a aac_adtstoasc -movflags +faststart -f mp4`.
 */
export async function assembleSoundCloudHlsToDisk(
  scTrackId: string,
  media: ParsedSoundCloudHlsMedia,
  options: { mimeType: string; preferMp4?: boolean; signal?: AbortSignal }
): Promise<AssembledSoundCloudHlsResult> {
  const existing = await findOrAwaitCachedScFile(scTrackId);
  if (existing) {
    return { filePath: existing, contentType: contentTypeForScPath(existing) };
  }

  const { assembleJobs } = getScHlsState();
  let shared = assembleJobs.get(scTrackId);
  if (!shared) {
    const jobController = new AbortController();
    const jobEntry: SharedScAssembleJob = {
      controller: jobController,
      waiters: 0,
      promise: Promise.resolve({ filePath: '', contentType: 'audio/mp4' }),
    };

    const runAssembly = async (): Promise<AssembledSoundCloudHlsResult> => {
      const nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const rawTmpPath = path.join(SC_CACHE_DIR, `${scTrackId}.${nonce}.raw`);
      const remuxTmpPath = path.join(
        SC_CACHE_DIR,
        buildScTempOutputFilename(scTrackId, nonce, 'm4a')
      );
      const tasks: HlsMediaSegment[] = media.initSegment
        ? [media.initSegment, ...media.segments]
        : [...media.segments];

      const orderedBuffers: Buffer[] = [];
      let totalBytes = 0;

      try {
        // Ordered concurrent batches (concurrency = 12) over keep-alive TLS sockets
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
            totalBytes += segBuf.byteLength;
            if (totalBytes > MAX_SC_CACHE_FILE_BYTES) {
              orderedBuffers.length = 0;
              jobController.abort(new Error('SoundCloud HLS track exceeds 45 MB limit'));
              throw new Error('SoundCloud HLS track exceeds 45 MB limit');
            }
            orderedBuffers.push(segBuf);
          }
        }

        if (totalBytes < 1024 || orderedBuffers.length === 0) {
          throw new Error('Assembled SoundCloud HLS payload too small');
        }

        const finalBuffer = Buffer.concat(orderedBuffers, totalBytes);
        orderedBuffers.length = 0;

        const headBytes = finalBuffer.subarray(0, Math.min(256, finalBuffer.byteLength));
        const detectedContainer = detectAudioStreamContainer(
          headBytes,
          Boolean(media.initSegment)
        );
        const lowerMime = (options.mimeType || '').toLowerCase();

        // ONLY MPEG-TS and raw ADTS require ffmpeg `-c copy -bsf:a aac_adtstoasc -f mp4`.
        // fMP4 (`ftyp` / `#EXT-X-MAP`), MP3, and OGG skip ffmpeg completely (0 CPU, 0 errors!).
        if (shouldRunFfmpegRemuxForSoundCloudHls(detectedContainer)) {
          await fs.promises.writeFile(rawTmpPath, finalBuffer);
          const finalPath = path.join(SC_CACHE_DIR, `${scTrackId}.m4a`);
          await runFfmpegCopyRemux(
            rawTmpPath,
            remuxTmpPath,
            detectedContainer,
            'mp4',
            jobController.signal
          );
          if (!fs.existsSync(remuxTmpPath) || fs.statSync(remuxTmpPath).size <= 1024) {
            throw new Error(`ffmpeg remux produced empty file for ${scTrackId}`);
          }
          try {
            if (fs.existsSync(rawTmpPath)) fs.unlinkSync(rawTmpPath);
          } catch {}
          fs.renameSync(remuxTmpPath, finalPath);
          cleanOldScCacheFiles();
          return { filePath: finalPath, contentType: 'audio/mp4' };
        }

        // Zero-ffmpeg path: fMP4, MP3, or OGG
        let targetExt: 'm4a' | 'mp3' | 'ogg';
        if (detectedContainer === 'fmp4' || lowerMime.includes('mp4') || Boolean(media.initSegment)) {
          targetExt = 'm4a';
          // Optional ~0.2ms in-memory iOS moov duration normalizer on fMP4 init box (zero CPU)
          if (options.preferMp4) {
            try {
              const moovEnd = detectLeadingMp4MoovEnd(finalBuffer);
              if (moovEnd && moovEnd <= finalBuffer.byteLength) {
                const patched = normalizeLeadingYoutubeMp4Chunk(
                  finalBuffer.subarray(0, moovEnd)
                );
                if (patched.modified && patched.chunk.byteLength === moovEnd) {
                  finalBuffer.set(patched.chunk, 0);
                }
              }
            } catch {}
          }
        } else if (detectedContainer === 'ogg' || lowerMime.includes('ogg')) {
          targetExt = 'ogg';
        } else {
          targetExt = 'mp3';
        }

        // Persist atomically to /tmp/monolith-sc-cache in parallel without blocking first byte
        const finalPath = persistScBufferToDiskInBackground(
          scTrackId,
          targetExt,
          nonce,
          finalBuffer
        );

        return {
          filePath: finalPath,
          contentType: contentTypeForScExt(targetExt),
          buffer: finalBuffer,
        };
      } catch (err) {
        orderedBuffers.length = 0;
        try {
          if (fs.existsSync(rawTmpPath)) fs.unlinkSync(rawTmpPath);
        } catch {}
        try {
          if (fs.existsSync(remuxTmpPath)) fs.unlinkSync(remuxTmpPath);
        } catch {}
        throw err;
      } finally {
        if (assembleJobs.get(scTrackId) === jobEntry) {
          assembleJobs.delete(scTrackId);
        }
      }
    };

    jobEntry.promise = runAssembly();
    assembleJobs.set(scTrackId, jobEntry);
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

  return await new Promise<AssembledSoundCloudHlsResult>((resolve, reject) => {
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
      (result) => {
        if (settled) return;
        settled = true;
        callerSignal.removeEventListener('abort', onCallerAbort);
        shared!.waiters = Math.max(0, shared!.waiters - 1);
        resolve(result);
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

/**
 * Lightweight prewarm for SoundCloud tracks (used by /api/music/prefetch and /api/music/resolve-track).
 * - Already on disk: returns instant `{ ok: true, cached: true, diskHit: true }`.
 * - Progressive: warms resolveSoundCloudStream() CDN URL in memory (~150ms).
 * - HLS: warms resolveSoundCloudStream() AND fires background singleflight assembly into
 *   `/tmp/monolith-sc-cache/` strictly when active HLS downloads < 2.
 */
export async function prewarmSoundCloudTrack(
  scTrackId: string,
  options?: { signal?: AbortSignal; allowHlsAssembly?: boolean; preferMp4?: boolean }
): Promise<{
  ok: boolean;
  cached?: boolean;
  diskHit?: boolean;
  protocol?: 'progressive' | 'hls';
}> {
  if (findCachedScFile(scTrackId)) {
    return { ok: true, cached: true, diskHit: true, protocol: 'hls' };
  }

  let resolved: ResolvedSoundCloudStream | null = null;
  try {
    resolved = await resolveSoundCloudStream(scTrackId, { signal: options?.signal });
  } catch {
    return { ok: false };
  }
  if (!resolved) return { ok: false };

  if (resolved.protocol === 'progressive') {
    return { ok: true, cached: Boolean(resolved.cached), protocol: 'progressive' };
  }

  // HLS track: trigger singleflight background assembly into /tmp/monolith-sc-cache ONLY when < 2 jobs active
  const { assembleJobs } = getScHlsState();
  const canAssembleInBackground =
    options?.allowHlsAssembly !== false &&
    !assembleJobs.has(scTrackId) &&
    assembleJobs.size < MAX_SC_PREWARM_CONCURRENT_HLS;

  if (canAssembleInBackground) {
    const streamUrl = resolved.url;
    const mimeType = resolved.mimeType;
    const preferMp4 = Boolean(options?.preferMp4);
    void (async () => {
      try {
        const bgController = new AbortController();
        const timer = setTimeout(() => bgController.abort(), 15_000);
        try {
          const media = await fetchSoundCloudHlsMedia(streamUrl, bgController.signal);
          if (media && media.segments.length > 0 && !bgController.signal.aborted) {
            await assembleSoundCloudHlsToDisk(scTrackId, media, {
              mimeType,
              preferMp4,
              signal: bgController.signal,
            });
          }
        } finally {
          clearTimeout(timer);
        }
      } catch {
        // Background prewarm fails silently
      }
    })();
  }

  return { ok: true, cached: Boolean(resolved.cached), protocol: 'hls' };
}
