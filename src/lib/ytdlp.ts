// MONOLITH — Bounded yt-dlp Process Runner (Semaphore Queue, OOM Guard, Hard SIGKILL Timeout)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  getLegacyCookiesPath,
  SelectedCookieSlot,
  selectNextCookieSlot,
} from './cookiePool';

const WINDOWS_YTDLP_CANDIDATES = [
  'C:\\Users\\sasal\\AppData\\Local\\Programs\\Python\\Python313\\Scripts\\yt-dlp.exe',
  'yt-dlp.exe',
  'yt-dlp',
];

export const MAX_CONCURRENT_YTDLP = 1;
const MAX_QUEUED_YTDLP = 4;
const YTDLP_QUEUE_WAIT_TIMEOUT_MS = 30_000;
const DEFAULT_YTDLP_TIMEOUT_MS = 45_000;
const DEFAULT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;

export class YtDlpBusyError extends Error {
  readonly status = 503;
  constructor(message = 'Server busy: yt-dlp worker queue is full. Try again in a moment.') {
    super(message);
    this.name = 'YtDlpBusyError';
  }
}

export function isYtDlpBusyError(err: unknown): boolean {
  return (
    err instanceof YtDlpBusyError ||
    (Boolean(err) &&
      typeof err === 'object' &&
      (err as { name?: string }).name === 'YtDlpBusyError')
  );
}

interface SemaphoreWaiter {
  resolve: () => void;
  reject: (err: Error) => void;
}

interface YtDlpSemaphoreState {
  activeCount: number;
  queue: SemaphoreWaiter[];
  totalExecuted: number;
  totalRejectedBusy: number;
  totalTimeouts: number;
}

const globalYtDlpState = globalThis as typeof globalThis & {
  __monolithYtDlpSemaphore?: YtDlpSemaphoreState;
};

function getSemaphoreState(): YtDlpSemaphoreState {
  if (!globalYtDlpState.__monolithYtDlpSemaphore) {
    globalYtDlpState.__monolithYtDlpSemaphore = {
      activeCount: 0,
      queue: [],
      totalExecuted: 0,
      totalRejectedBusy: 0,
      totalTimeouts: 0,
    };
  }
  return globalYtDlpState.__monolithYtDlpSemaphore;
}

export function getMaxConcurrentYtDlp(): number {
  return MAX_CONCURRENT_YTDLP;
}

export function getDefaultYtDlpTimeoutMs(): number {
  const parsed = Number.parseInt(process.env.YTDLP_TIMEOUT_MS || '', 10);
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.max(2000, Math.min(600_000, parsed));
  }
  return DEFAULT_YTDLP_TIMEOUT_MS;
}

export function getYtDlpPoolTelemetry(): {
  active: number;
  queued: number;
  maxConcurrency: number;
  maxQueue: number;
  totalExecuted: number;
  totalRejectedBusy: number;
  totalTimeouts: number;
} {
  const s = getSemaphoreState();
  return {
    active: s.activeCount,
    queued: s.queue.length,
    maxConcurrency: getMaxConcurrentYtDlp(),
    maxQueue: MAX_QUEUED_YTDLP,
    totalExecuted: s.totalExecuted,
    totalRejectedBusy: s.totalRejectedBusy,
    totalTimeouts: s.totalTimeouts,
  };
}

export function isYtDlpAbortError(err: unknown): boolean {
  if (!err) return false;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('aborted') ||
    msg.includes('aborterror') ||
    (typeof err === 'object' && (err as { name?: string }).name === 'AbortError')
  );
}

async function acquireYtDlpSlot(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new Error('Aborted before yt-dlp queue acquire');
  }

  const state = getSemaphoreState();
  const maxConc = getMaxConcurrentYtDlp();

  if (state.activeCount < maxConc) {
    state.activeCount += 1;
    return;
  }

  if (state.queue.length >= MAX_QUEUED_YTDLP) {
    state.totalRejectedBusy += 1;
    throw new YtDlpBusyError();
  }

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanupListener = () => {
      clearTimeout(waitTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    const removeFromQueue = () => {
      const idx = state.queue.indexOf(waiter);
      if (idx !== -1) {
        state.queue.splice(idx, 1);
      }
    };

    const waiter: SemaphoreWaiter = {
      resolve: () => {
        if (settled) {
          // Waiter already aborted/timed out right as slot was transferred — hand it back cleanly
          releaseYtDlpSlot();
          return;
        }
        settled = true;
        cleanupListener();
        resolve();
      },
      reject: (err: Error) => {
        if (settled) return;
        settled = true;
        cleanupListener();
        reject(err);
      },
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanupListener();
      removeFromQueue();
      reject(new Error('Request aborted while waiting in yt-dlp queue'));
    };

    const waitTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanupListener();
      removeFromQueue();
      state.totalRejectedBusy += 1;
      reject(
        new YtDlpBusyError(
          `Server busy: yt-dlp worker queue wait timed out after ${Math.round(YTDLP_QUEUE_WAIT_TIMEOUT_MS / 1000)}s.`
        )
      );
    }, YTDLP_QUEUE_WAIT_TIMEOUT_MS);

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    state.queue.push(waiter);
  });
}

function releaseYtDlpSlot(): void {
  const state = getSemaphoreState();
  const next = state.queue.shift();
  if (next) {
    // Transfer active slot directly to next waiter so activeCount never drops below ceiling prematurely
    next.resolve();
    return;
  }
  state.activeCount = Math.max(0, state.activeCount - 1);
}

/**
 * Resolve a writable cookies path for yt-dlp (copies read-only bind-mounted cookies to /tmp).
 */
export function getWritableCookiesPath(sourceOverride?: string): string | null {
  const cookiesPath = sourceOverride?.trim() || getLegacyCookiesPath();
  if (!cookiesPath) return null;

  try {
    if (
      !fs.existsSync(/*turbopackIgnore: true*/ cookiesPath) ||
      !fs.statSync(/*turbopackIgnore: true*/ cookiesPath).isFile()
    ) {
      return null;
    }

    try {
      fs.accessSync(/*turbopackIgnore: true*/ cookiesPath, fs.constants.W_OK);
      return cookiesPath;
    } catch {
      const tmpCookiesDir = path.join(os.tmpdir(), 'monolith-ytdlp');
      fs.mkdirSync(/*turbopackIgnore: true*/ tmpCookiesDir, { recursive: true, mode: 0o700 });
      const fileSlug = path.basename(cookiesPath).replace(/[^a-zA-Z0-9._-]/g, '_') || 'cookies.txt';
      const tmpCookiesPath = path.join(tmpCookiesDir, fileSlug);
      const srcStat = fs.statSync(/*turbopackIgnore: true*/ cookiesPath);
      const currentUid = typeof process.geteuid === 'function' ? process.geteuid() : null;
      let needsCopy = true;
      try {
        const dstStat = fs.statSync(/*turbopackIgnore: true*/ tmpCookiesPath);
        const sameOwner = currentUid === null || dstStat.uid === currentUid;
        if (sameOwner && dstStat.size === srcStat.size && dstStat.mtimeMs >= srcStat.mtimeMs) {
          needsCopy = false;
        }
      } catch {
        // Temp cookies file does not exist yet
      }
      if (needsCopy) {
        try {
          fs.unlinkSync(/*turbopackIgnore: true*/ tmpCookiesPath);
        } catch {
          // Ignore if destination does not exist yet
        }
        const content = fs.readFileSync(/*turbopackIgnore: true*/ cookiesPath);
        fs.writeFileSync(/*turbopackIgnore: true*/ tmpCookiesPath, content, { mode: 0o600 });
        fs.chmodSync(/*turbopackIgnore: true*/ tmpCookiesPath, 0o600);
      }
      return tmpCookiesPath;
    }
  } catch {
    return null;
  }
}

/**
 * Resolve the yt-dlp binary path using YTDLP_PATH or platform defaults.
 */
export function getYtDlpPath(): string {
  const configuredPath = process.env.YTDLP_PATH?.trim();
  if (configuredPath) {
    return configuredPath;
  }

  if (process.platform === 'win32') {
    for (const candidate of WINDOWS_YTDLP_CANDIDATES) {
      try {
        if (fs.existsSync(/*turbopackIgnore: true*/ candidate)) {
          return candidate;
        }
      } catch {
        // Try next candidate if path cannot be inspected
      }
    }
  }

  return 'yt-dlp';
}

const FLAGS_WITH_VALUE = new Set([
  '--js-runtimes',
  '--cache-dir',
  '--extractor-args',
  '--cookies',
  '--paths',
  '--print',
  '-f',
  '--format',
  '-o',
  '--output',
  '--user-agent',
  '--referer',
  '--proxy',
  '--max-filesize',
  '--playlist-end',
]);

/**
 * Append safe default flags, PO-token provider and Round-Robin (or fallback) cookies flags to yt-dlp arguments.
 */
export function buildYtDlpArgs(
  baseArgs: string[],
  slotOverride?: SelectedCookieSlot | null,
  options?: {
    allowPlaylist?: boolean;
    skipYouTubeExtras?: boolean;
    proxyUrl?: string;
    skipCookies?: boolean;
  }
): { args: string[]; slot: SelectedCookieSlot | null } {
  const sanitizedBaseArgs: string[] = [];
  let expectFlagValue = false;
  let pastEndOfOptions = false;

  for (const arg of baseArgs) {
    if (pastEndOfOptions || expectFlagValue) {
      sanitizedBaseArgs.push(arg);
      expectFlagValue = false;
      continue;
    }
    if (arg === '--') {
      pastEndOfOptions = true;
      sanitizedBaseArgs.push(arg);
      continue;
    }
    if (arg === '-v' || arg === '--verbose') {
      continue;
    }
    if (FLAGS_WITH_VALUE.has(arg)) {
      expectFlagValue = true;
    }
    sanitizedBaseArgs.push(arg);
  }

  const prefixArgs: string[] = [];

  if (!sanitizedBaseArgs.includes('--force-ipv4') && !sanitizedBaseArgs.includes('-4')) {
    prefixArgs.push('--force-ipv4');
  }
  if (
    !options?.allowPlaylist &&
    !sanitizedBaseArgs.includes('--no-playlist') &&
    !sanitizedBaseArgs.includes('--yes-playlist') &&
    !sanitizedBaseArgs.includes('--flat-playlist')
  ) {
    prefixArgs.push('--no-playlist');
  }
  if (!sanitizedBaseArgs.includes('--no-warnings')) {
    prefixArgs.push('--no-warnings');
  }

  const cleanProxy = options?.proxyUrl?.trim();
  if (cleanProxy && !sanitizedBaseArgs.includes('--proxy')) {
    prefixArgs.push('--proxy', cleanProxy);
  }

  if (options?.skipYouTubeExtras) {
    return {
      args: [...prefixArgs, ...sanitizedBaseArgs],
      slot: null,
    };
  }

  if (!sanitizedBaseArgs.includes('--js-runtimes')) {
    prefixArgs.push('--js-runtimes', 'node');
  }
  if (!sanitizedBaseArgs.includes('--cache-dir')) {
    prefixArgs.push(
      '--cache-dir',
      process.platform === 'win32' ? path.join(os.tmpdir(), 'yt-dlp-cache') : '/tmp/yt-dlp-cache'
    );
  }

  const potBaseUrl = process.env.YTDLP_POT_BASE_URL?.trim();
  if (potBaseUrl) {
    prefixArgs.push('--extractor-args', `youtubepot-bgutilhttp:base_url=${potBaseUrl}`);
  }

  if (options?.skipCookies) {
    return {
      args: [...prefixArgs, ...sanitizedBaseArgs],
      slot: null,
    };
  }

  const slot = slotOverride !== undefined ? slotOverride : selectNextCookieSlot();
  const writableCookies = slot?.filePath
    ? getWritableCookiesPath(slot.filePath)
    : getWritableCookiesPath();
  if (writableCookies) {
    prefixArgs.push('--cookies', writableCookies);
  }

  return {
    args: [...prefixArgs, ...sanitizedBaseArgs],
    slot,
  };
}

/**
 * Execute yt-dlp inside the concurrency semaphore (MAX_CONCURRENT_YTDLP = 1) with configurable timeout (default 45s) + process-group SIGKILL protection.
 */
export async function runYtDlp(
  baseArgs: string[],
  options?: {
    timeoutMs?: number;
    maxBuffer?: number;
    slotOverride?: SelectedCookieSlot | null;
    signal?: AbortSignal;
    allowPlaylist?: boolean;
    skipYouTubeExtras?: boolean;
    proxyUrl?: string;
    skipCookies?: boolean;
  }
): Promise<{ stdout: string; stderr: string; slotUsed: SelectedCookieSlot | null }> {
  await acquireYtDlpSlot(options?.signal);

  const state = getSemaphoreState();
  state.totalExecuted += 1;

  try {
    const ytDlp = getYtDlpPath();
    const { args, slot } = buildYtDlpArgs(baseArgs, options?.slotOverride, {
      allowPlaylist: options?.allowPlaylist,
      skipYouTubeExtras: options?.skipYouTubeExtras,
      proxyUrl: options?.proxyUrl,
      skipCookies: options?.skipCookies,
    });
    const timeoutMs = Math.max(2000, options?.timeoutMs ?? getDefaultYtDlpTimeoutMs());
    const maxBuffer = options?.maxBuffer ?? DEFAULT_MAX_BUFFER_BYTES;

    const result = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      if (options?.signal?.aborted) {
        reject(new Error('Aborted before yt-dlp launch'));
        return;
      }

      const useDetachedGroup = process.platform !== 'win32';
      const child = spawn(/*turbopackIgnore: true*/ ytDlp, args, {
        windowsHide: true,
        detached: useDetachedGroup,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const childPid = typeof child.pid === 'number' && child.pid > 0 ? child.pid : null;

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let totalStdout = 0;
      let totalStderr = 0;
      let settled = false;
      let timedOut = false;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        if (options?.signal && abortHandler) {
          options.signal.removeEventListener('abort', abortHandler);
        }
        if (err) {
          reject(err);
        } else {
          resolve({
            stdout: Buffer.concat(stdoutChunks).toString('utf8'),
            stderr: Buffer.concat(stderrChunks).toString('utf8'),
          });
        }
      };

      const killProcessGroup = () => {
        // Kill the entire process group (-pid) on Linux/macOS so spawned JS challenge solvers
        // (e.g. `node --experimental-permission`) never survive after yt-dlp times out, aborts, or exits.
        if (useDetachedGroup && childPid !== null) {
          try {
            process.kill(-childPid, 'SIGKILL');
          } catch {
            try {
              child.kill('SIGKILL');
            } catch {}
          }
        } else {
          try {
            child.kill('SIGKILL');
          } catch {}
        }
      };

      const forceKill = () => {
        killProcessGroup();
        try {
          child.stdout?.destroy();
        } catch {}
        try {
          child.stderr?.destroy();
        } catch {}
      };

      const abortHandler = () => {
        forceKill();
        finish(new Error('Request aborted during yt-dlp execution'));
      };

      if (options?.signal) {
        options.signal.addEventListener('abort', abortHandler, { once: true });
      }

      const killTimer = setTimeout(() => {
        timedOut = true;
        state.totalTimeouts += 1;
        forceKill();
        finish(new Error(`yt-dlp timed out after ${Math.round(timeoutMs / 1000)}s (SIGKILL)`));
      }, timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => {
        totalStdout += chunk.length;
        if (totalStdout > maxBuffer) {
          forceKill();
          finish(new Error('yt-dlp stdout maxBuffer exceeded'));
          return;
        }
        stdoutChunks.push(chunk);
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        totalStderr += chunk.length;
        if (totalStderr <= 512 * 1024) {
          stderrChunks.push(chunk);
        }
      });

      child.on('error', (err) => {
        forceKill();
        finish(err);
      });

      child.on('exit', () => {
        // Reap any lingering descendant processes (e.g. `node --experimental-permission`) left in the PGID
        if (useDetachedGroup) {
          killProcessGroup();
        }
      });

      child.on('close', (code) => {
        if (useDetachedGroup) {
          killProcessGroup();
        }
        if (settled) return;
        const stderrText = Buffer.concat(stderrChunks).toString('utf8');
        if (timedOut) {
          finish(new Error(`yt-dlp timed out after ${Math.round(timeoutMs / 1000)}s (SIGKILL)`));
          return;
        }
        if (code !== 0) {
          const detail = stderrText.trim().slice(-400) || `exit code ${code}`;
          finish(new Error(`yt-dlp failed (${code}): ${detail}`));
          return;
        }
        finish();
      });
    });

    return {
      stdout: result.stdout,
      stderr: result.stderr,
      slotUsed: slot,
    };
  } finally {
    releaseYtDlpSlot();
  }
}
