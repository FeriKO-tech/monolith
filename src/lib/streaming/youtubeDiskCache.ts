// ECHOLITH - YouTube Disk Cache (/tmp/monolith-yt-cache) & Shared Singleflight yt-dlp Downloader
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  getDefaultYtDlpTimeoutMs,
  isYtDlpAbortError,
  isYtDlpBusyError,
  runYtDlp,
} from '@/lib/ytdlp';
import { classifyCookieError, reportCookieSlotSuccess } from '@/lib/cookiePool';
import {
  getStickyCookieSlot,
  isAnonAuthGateError,
  isAnonPassAllowedNow,
  isFatalVideoUnavailableError,
  isProxyConnectionError,
  isYtProxyUsableNow,
  isYtVideoUnavailable,
  markYtVideoUnavailable,
  recordCookieAuthDegradation,
  recordProxyConnectFailure,
  rotateStickyCookieSlot,
} from '@/lib/yt-stream-resolver';
import { getYtProxyUrl } from '@/lib/ytProxy';

export class VideoUnavailableError extends Error {
  readonly videoId: string;
  constructor(videoId: string, detail?: string) {
    super(detail || `Video ${videoId} unavailable on YouTube`);
    this.name = 'VideoUnavailableError';
    this.videoId = videoId;
  }
}

export function isVideoUnavailableErr(err: unknown): boolean {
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

const MAX_DISK_CACHE_FILES = 30;
const MAX_DISK_CACHE_BYTES = 250 * 1024 * 1024; // 250 MB hard cap on /tmp cache

export function findCachedYtDiskFile(id: string, preferMp4 = false): string | null {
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

function cleanOldCacheFiles(
  maxFiles = MAX_DISK_CACHE_FILES,
  maxTotalBytes = MAX_DISK_CACHE_BYTES
): void {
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

export async function downloadAndCacheYtAudio(
  id: string,
  watchUrl: string,
  signal?: AbortSignal,
  preferMp4 = false
): Promise<string> {
  const existing = findCachedYtDiskFile(id, preferMp4);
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

      const downloaded = findCachedYtDiskFile(id, preferMp4);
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
