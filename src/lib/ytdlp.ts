// MONOLITH — Bounded yt-dlp Process Runner (Semaphore Queue, OOM Guard, Hard SIGKILL Timeout)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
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

const DAEMON_PYTHON_PATH = '/opt/ytdlp/bin/python3';
const DAEMON_SCRIPT_DOCKER_PATH = '/app/scripts/ytdlp-daemon.py';
const DAEMON_MAX_REQUESTS = 40;
const DAEMON_MAX_RSS_MB = 130;
const DAEMON_MAX_LINE_BYTES = 4 * 1024 * 1024;
const DAEMON_GRACEFUL_KILL_MS = 1_500;

interface YtDlpDaemonInstance {
  child: ChildProcessWithoutNullStreams;
  pid: number | null;
  detached: boolean;
  requestCount: number;
  lineBuffer: string;
  stderrTail: string;
  alive: boolean;
  onLine: ((line: string) => void) | null;
  onExit: ((err: Error) => void) | null;
}

const globalYtDlpState = globalThis as typeof globalThis & {
  __monolithYtDlpSemaphore?: YtDlpSemaphoreState;
  __monolithYtDlpDaemon?: YtDlpDaemonInstance | null;
  __monolithYtDlpDaemonSeq?: number;
  __monolithYtDlpDaemonWarmAttempted?: boolean;
};

function killProcessGroup(
  child: { kill: (signal?: NodeJS.Signals | number) => boolean },
  childPid: number | null,
  useDetachedGroup: boolean
): void {
  // Kill the entire process group (-pid) on Linux/macOS so spawned JS challenge solvers
  // (e.g. `node --experimental-permission`) never survive after yt-dlp times out, aborts, or exits.
  if (useDetachedGroup && childPid !== null && childPid > 0) {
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
}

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

      const killChildGroup = () => {
        killProcessGroup(child, childPid, useDetachedGroup);
      };

      const forceKill = () => {
        killChildGroup();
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
          killChildGroup();
        }
      });

      child.on('close', (code) => {
        if (useDetachedGroup) {
          killChildGroup();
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

export interface ResolveYtStreamViaDaemonOptions {
  url: string;
  cookieFile?: string | null;
  potBaseUrl?: string | null;
  proxyUrl?: string | null;
  format: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  slotOverride?: SelectedCookieSlot | null;
  skipCookies?: boolean;
}

export interface DaemonResolvedYtStream {
  url: string;
  ext: string;
  http_headers: Record<string, unknown>;
  fastStartUrl?: string;
  rssMb: number;
  viaDaemon: boolean;
  isLive?: false;
}

export interface DaemonLiveYtStream {
  isLive: true;
  url?: undefined;
  ext?: undefined;
  http_headers?: undefined;
  rssMb: number;
  viaDaemon: boolean;
}

export type ResolveYtStreamViaDaemonResult = DaemonResolvedYtStream | DaemonLiveYtStream | null;

function resolveDaemonBinaries(): { pythonBin: string; scriptPath: string } | null {
  if (process.platform === 'win32') {
    return null;
  }
  const pythonBin = process.env.YTDLP_DAEMON_PYTHON?.trim() || DAEMON_PYTHON_PATH;
  const scriptCandidates = [
    process.env.YTDLP_DAEMON_SCRIPT?.trim(),
    DAEMON_SCRIPT_DOCKER_PATH,
    path.join(process.cwd(), 'scripts', 'ytdlp-daemon.py'),
  ].filter((p): p is string => Boolean(p));

  try {
    if (!fs.existsSync(/*turbopackIgnore: true*/ pythonBin)) {
      return null;
    }
    for (const candidate of scriptCandidates) {
      if (fs.existsSync(/*turbopackIgnore: true*/ candidate)) {
        return { pythonBin, scriptPath: candidate };
      }
    }
  } catch {
    return null;
  }
  return null;
}

function destroyDaemonHard(daemon: YtDlpDaemonInstance | null | undefined): void {
  if (!daemon) return;
  daemon.alive = false;
  daemon.onLine = null;
  daemon.onExit = null;
  if (globalYtDlpState.__monolithYtDlpDaemon === daemon) {
    globalYtDlpState.__monolithYtDlpDaemon = null;
  }
  killProcessGroup(daemon.child, daemon.pid, daemon.detached);
  try {
    daemon.child.stdin.destroy();
  } catch {}
  try {
    daemon.child.stdout.destroy();
  } catch {}
  try {
    daemon.child.stderr.destroy();
  } catch {}
}

function recycleDaemonBetweenRequests(daemon: YtDlpDaemonInstance, reason: string): void {
  if (globalYtDlpState.__monolithYtDlpDaemon === daemon) {
    globalYtDlpState.__monolithYtDlpDaemon = null;
  }
  if (!daemon.alive) return;
  daemon.alive = false;
  daemon.onLine = null;
  daemon.onExit = null;
  console.log(`[YTDLP DAEMON] Recycling worker (${reason})`);
  try {
    daemon.child.stdin.end();
  } catch {}
  const timer = setTimeout(() => {
    killProcessGroup(daemon.child, daemon.pid, daemon.detached);
  }, DAEMON_GRACEFUL_KILL_MS);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
}

/**
 * Gracefully terminates the active persistent yt-dlp Python daemon (if running):
 * closes stdin + sends SIGTERM, waits up to `timeoutMs`, then escalates to SIGKILL.
 */
export async function shutdownYtDlpDaemon(
  timeoutMs = DAEMON_GRACEFUL_KILL_MS
): Promise<{ hadDaemon: boolean; killedBy: 'none' | 'sigterm' | 'sigkill' }> {
  const daemon = globalYtDlpState.__monolithYtDlpDaemon;
  globalYtDlpState.__monolithYtDlpDaemon = null;

  if (!daemon || !daemon.alive || daemon.child.exitCode !== null || daemon.child.killed) {
    return { hadDaemon: false, killedBy: 'none' };
  }

  daemon.alive = false;
  daemon.onLine = null;
  daemon.onExit = null;

  try {
    daemon.child.stdin.end();
  } catch {}

  if (daemon.detached && daemon.pid !== null && daemon.pid > 0) {
    try {
      process.kill(-daemon.pid, 'SIGTERM');
    } catch {
      try {
        daemon.child.kill('SIGTERM');
      } catch {}
    }
  } else {
    try {
      daemon.child.kill('SIGTERM');
    } catch {}
  }

  const exitedGracefully = await new Promise<boolean>((resolve) => {
    if (daemon.child.exitCode !== null) {
      resolve(true);
      return;
    }
    let settled = false;
    const onExit = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      daemon.child.removeListener('exit', onExit);
      resolve(false);
    }, Math.max(200, timeoutMs));
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    daemon.child.once('exit', onExit);
  });

  if (exitedGracefully) {
    return { hadDaemon: true, killedBy: 'sigterm' };
  }

  killProcessGroup(daemon.child, daemon.pid, daemon.detached);
  try {
    daemon.child.stdin.destroy();
  } catch {}
  try {
    daemon.child.stdout.destroy();
  } catch {}
  try {
    daemon.child.stderr.destroy();
  } catch {}

  return { hadDaemon: true, killedBy: 'sigkill' };
}

function getOrSpawnDaemon(pythonBin: string, scriptPath: string): YtDlpDaemonInstance {
  const existing = globalYtDlpState.__monolithYtDlpDaemon;
  if (existing && existing.alive && !existing.child.killed && existing.child.exitCode === null) {
    return existing;
  }
  if (existing) {
    destroyDaemonHard(existing);
  }

  const useDetachedGroup = process.platform !== 'win32';
  const child = spawn(/*turbopackIgnore: true*/ pythonBin, ['-u', scriptPath], {
    windowsHide: true,
    detached: useDetachedGroup,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pid = typeof child.pid === 'number' && child.pid > 0 ? child.pid : null;

  const instance: YtDlpDaemonInstance = {
    child,
    pid,
    detached: useDetachedGroup,
    requestCount: 0,
    lineBuffer: '',
    stderrTail: '',
    alive: true,
    onLine: null,
    onExit: null,
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    if (!instance.alive) return;
    instance.lineBuffer += chunk;
    if (instance.lineBuffer.length > DAEMON_MAX_LINE_BYTES) {
      const handler = instance.onExit;
      destroyDaemonHard(instance);
      handler?.(new Error('yt-dlp daemon protocol line exceeded max buffer'));
      return;
    }
    let nlIdx = instance.lineBuffer.indexOf('\n');
    while (nlIdx !== -1) {
      const line = instance.lineBuffer.slice(0, nlIdx).trim();
      instance.lineBuffer = instance.lineBuffer.slice(nlIdx + 1);
      if (line && instance.onLine) {
        instance.onLine(line);
      }
      nlIdx = instance.lineBuffer.indexOf('\n');
    }
  });

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    instance.stderrTail = (instance.stderrTail + chunk).slice(-2048);
    for (const rawLine of chunk.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.startsWith('[ytdlp-daemon]')) {
        console.warn(`[YTDLP DAEMON] ${line.slice(0, 260)}`);
      }
    }
  });

  child.stdin.on('error', (err) => {
    const handler = instance.onExit;
    destroyDaemonHard(instance);
    handler?.(err);
  });

  child.on('error', (err) => {
    const handler = instance.onExit;
    destroyDaemonHard(instance);
    handler?.(err);
  });

  child.on('exit', (code, sig) => {
    const tail = instance.stderrTail.trim().slice(-300);
    const handler = instance.onExit;
    instance.alive = false;
    instance.onLine = null;
    instance.onExit = null;
    if (globalYtDlpState.__monolithYtDlpDaemon === instance) {
      globalYtDlpState.__monolithYtDlpDaemon = null;
    }
    if (useDetachedGroup) {
      killProcessGroup(child, pid, useDetachedGroup);
    }
    handler?.(
      new Error(
        `yt-dlp daemon exited unexpectedly (code=${code ?? 'null'}, signal=${sig ?? 'null'})${tail ? `: ${tail}` : ''}`
      )
    );
  });

  globalYtDlpState.__monolithYtDlpDaemon = instance;
  return instance;
}

async function resolveViaCliFallback(
  options: ResolveYtStreamViaDaemonOptions
): Promise<ResolveYtStreamViaDaemonResult> {
  const cliArgs: string[] = [
    '--js-runtimes',
    'node',
    '--cache-dir',
    process.platform === 'win32' ? path.join(os.tmpdir(), 'yt-dlp-cache') : '/tmp/yt-dlp-cache',
    '--force-ipv4',
    '--no-playlist',
    '--no-warnings',
    '-f',
    options.format,
    '--print',
    '%(url)s\t%(ext)s\t%(http_headers)j',
    options.url,
  ];
  const { stdout } = await runYtDlp(cliArgs, {
    timeoutMs: options.timeoutMs ?? getDefaultYtDlpTimeoutMs(),
    maxBuffer: 4 * 1024 * 1024,
    slotOverride: options.slotOverride,
    skipCookies: options.skipCookies ?? !options.cookieFile,
    proxyUrl: options.proxyUrl || undefined,
    signal: options.signal,
  });

  const firstLine = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.startsWith('http'));
  if (!firstLine) return null;

  const parts = firstLine.split('\t');
  const finalUrl = parts[0]?.trim();
  if (!finalUrl || !finalUrl.startsWith('http')) return null;
  const ext = parts[1]?.trim() || 'm4a';
  const rawHeaders = parts.length > 2 ? parts.slice(2).join('\t').trim() : '';
  let httpHeaders: Record<string, unknown> = {};
  if (rawHeaders && rawHeaders !== 'NA' && rawHeaders !== 'null' && rawHeaders.startsWith('{')) {
    try {
      const parsed = JSON.parse(rawHeaders);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        httpHeaders = parsed as Record<string, unknown>;
      }
    } catch {
      httpHeaders = {};
    }
  }
  return {
    url: finalUrl,
    ext,
    http_headers: httpHeaders,
    rssMb: 0,
    viaDaemon: false,
  };
}

/**
 * Resolve a direct YouTube stream URL using the persistent warm Python yt-dlp daemon
 * under the shared MAX_CONCURRENT_YTDLP = 1 semaphore.
 * Transparently falls back to CLI runYtDlp() when the daemon binary/script is unavailable (e.g. Windows dev).
 */
export async function resolveYtStreamViaDaemon(
  options: ResolveYtStreamViaDaemonOptions
): Promise<ResolveYtStreamViaDaemonResult> {
  const binaries = resolveDaemonBinaries();
  if (!binaries) {
    return resolveViaCliFallback(options);
  }

  await acquireYtDlpSlot(options.signal);

  const state = getSemaphoreState();
  state.totalExecuted += 1;

  try {
    if (options.signal?.aborted) {
      throw new Error('Aborted before yt-dlp daemon request');
    }

    const timeoutMs = Math.max(2000, options.timeoutMs ?? getDefaultYtDlpTimeoutMs());
    const cookieFile = options.skipCookies
      ? null
      : options.cookieFile
        ? getWritableCookiesPath(options.cookieFile)
        : options.slotOverride?.filePath
          ? getWritableCookiesPath(options.slotOverride.filePath)
          : getWritableCookiesPath();
    const potBaseUrl =
      options.potBaseUrl !== undefined
        ? options.potBaseUrl?.trim() || null
        : process.env.YTDLP_POT_BASE_URL?.trim() || null;
    const proxyUrl = options.proxyUrl?.trim() || null;

    const reqId = (globalYtDlpState.__monolithYtDlpDaemonSeq =
      ((globalYtDlpState.__monolithYtDlpDaemonSeq || 0) % 1_000_000_000) + 1);
    const daemon = getOrSpawnDaemon(binaries.pythonBin, binaries.scriptPath);

    interface DaemonWireResponse {
      id?: unknown;
      ok?: unknown;
      mode?: unknown;
      url?: unknown;
      ext?: unknown;
      http_headers?: unknown;
      fastStartUrl?: unknown;
      error?: unknown;
      isLive?: unknown;
      rssMb?: unknown;
    }

    const wire = await new Promise<DaemonWireResponse>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(killTimer);
        if (options.signal) {
          options.signal.removeEventListener('abort', onAbort);
        }
        if (daemon.onLine === onLine) daemon.onLine = null;
        if (daemon.onExit === onExit) daemon.onExit = null;
      };
      const finish = (err?: Error, response?: DaemonWireResponse) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) {
          reject(err);
        } else {
          resolve(response || {});
        }
      };

      const onAbort = () => {
        destroyDaemonHard(daemon);
        finish(new Error('Request aborted during yt-dlp daemon execution'));
      };

      const onExit = (err: Error) => {
        finish(err);
      };

      const onLine = (line: string) => {
        let parsed: DaemonWireResponse;
        try {
          parsed = JSON.parse(line) as DaemonWireResponse;
        } catch {
          destroyDaemonHard(daemon);
          finish(new Error(`yt-dlp daemon protocol error: invalid JSON (${line.slice(0, 120)})`));
          return;
        }
        if (parsed.id !== reqId) {
          destroyDaemonHard(daemon);
          finish(
            new Error(
              `yt-dlp daemon protocol error: mismatched response id (expected ${reqId}, got ${String(parsed.id)})`
            )
          );
          return;
        }
        finish(undefined, parsed);
      };

      daemon.onLine = onLine;
      daemon.onExit = onExit;

      if (options.signal) {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      const killTimer = setTimeout(() => {
        state.totalTimeouts += 1;
        destroyDaemonHard(daemon);
        finish(new Error(`yt-dlp timed out after ${Math.round(timeoutMs / 1000)}s (SIGKILL)`));
      }, timeoutMs);

      const payload = JSON.stringify({
        id: reqId,
        url: options.url,
        cookieFile,
        potBaseUrl,
        proxyUrl,
        format: options.format,
      });

      try {
        daemon.child.stdin.write(`${payload}\n`);
      } catch (writeErr) {
        destroyDaemonHard(daemon);
        finish(writeErr instanceof Error ? writeErr : new Error(String(writeErr)));
      }
    });

    const rssMb = typeof wire.rssMb === 'number' && Number.isFinite(wire.rssMb) ? wire.rssMb : 0;
    if (wire.mode === 'ydl_fallback') {
      console.warn(`[YTDLP DAEMON] Resolved via ydl_fallback (rssMb=${rssMb}) for ${options.url}`);
    }
    daemon.requestCount += 1;

    // Preventive worker recycle BETWEEN requests (never aborts the completed response)
    if (daemon.requestCount >= DAEMON_MAX_REQUESTS) {
      recycleDaemonBetweenRequests(daemon, `requests=${daemon.requestCount}, rssMb=${rssMb}`);
    } else if (rssMb > DAEMON_MAX_RSS_MB) {
      recycleDaemonBetweenRequests(daemon, `rssMb=${rssMb} > ${DAEMON_MAX_RSS_MB}`);
    }

    if (wire.isLive === true) {
      return { isLive: true, rssMb, viaDaemon: true };
    }

    if (wire.ok !== true) {
      const errDetail =
        typeof wire.error === 'string' && wire.error.trim()
          ? wire.error.trim()
          : 'yt-dlp daemon extraction failed';
      throw new Error(`yt-dlp failed: ${errDetail}`);
    }

    const streamUrl = typeof wire.url === 'string' ? wire.url.trim() : '';
    if (!streamUrl.startsWith('http')) {
      return null;
    }

    const ext = typeof wire.ext === 'string' && wire.ext.trim() ? wire.ext.trim() : 'm4a';
    const httpHeaders =
      wire.http_headers && typeof wire.http_headers === 'object' && !Array.isArray(wire.http_headers)
        ? (wire.http_headers as Record<string, unknown>)
        : {};

    return {
      url: streamUrl,
      ext,
      http_headers: httpHeaders,
      rssMb,
      fastStartUrl:
        typeof wire.fastStartUrl === 'string' && wire.fastStartUrl.startsWith('http')
          ? wire.fastStartUrl
          : undefined,
      viaDaemon: true,
    };
  } finally {
    releaseYtDlpSlot();
  }
}

const DAEMON_WARMUP_DELAY_MS = 3_000;
const DAEMON_WARMUP_TIMEOUT_MS = 90_000;

/**
 * Idempotent fire-and-forget warmup of the persistent yt-dlp daemon (Python process + TVHTML5
 * player cache + in-memory Node JS solver) triggered once on container boot via `/api/health`.
 * Never blocks the caller, skips silently when the daemon is unavailable locally, and never throws.
 */
export function warmYtDlpDaemonOnce(): void {
  if (globalYtDlpState.__monolithYtDlpDaemonWarmAttempted) {
    return;
  }
  const binaries = resolveDaemonBinaries();
  if (!binaries) {
    globalYtDlpState.__monolithYtDlpDaemonWarmAttempted = true;
    return;
  }
  globalYtDlpState.__monolithYtDlpDaemonWarmAttempted = true;

  const timer = setTimeout(() => {
    void (async () => {
      const existing = globalYtDlpState.__monolithYtDlpDaemon;
      if (existing && existing.alive && !existing.child.killed && existing.child.exitCode === null) {
        return;
      }
      const pool = getSemaphoreState();
      if (pool.activeCount > 0 || pool.queue.length > 0) {
        return;
      }

      const start = Date.now();
      let acquired = false;
      try {
        await acquireYtDlpSlot();
        acquired = true;

        const alreadyAlive = globalYtDlpState.__monolithYtDlpDaemon;
        if (
          alreadyAlive &&
          alreadyAlive.alive &&
          !alreadyAlive.child.killed &&
          alreadyAlive.child.exitCode === null
        ) {
          return;
        }

        const slot = selectNextCookieSlot();
        const cookieFile = slot?.filePath
          ? getWritableCookiesPath(slot.filePath)
          : getWritableCookiesPath();
        const potBaseUrl = process.env.YTDLP_POT_BASE_URL?.trim() || null;

        const reqId = (globalYtDlpState.__monolithYtDlpDaemonSeq =
          ((globalYtDlpState.__monolithYtDlpDaemonSeq || 0) % 1_000_000_000) + 1);
        const daemon = getOrSpawnDaemon(binaries.pythonBin, binaries.scriptPath);

        interface DaemonWarmupWireResponse {
          id?: unknown;
          ok?: unknown;
          warmed?: unknown;
          playerId?: unknown;
          sts?: unknown;
          rssMb?: unknown;
        }

        const wire = await new Promise<DaemonWarmupWireResponse>((resolve, reject) => {
          let settled = false;
          const cleanup = () => {
            clearTimeout(killTimer);
            if (daemon.onLine === onLine) daemon.onLine = null;
            if (daemon.onExit === onExit) daemon.onExit = null;
          };
          const finish = (err?: Error, response?: DaemonWarmupWireResponse) => {
            if (settled) return;
            settled = true;
            cleanup();
            if (err) {
              reject(err);
            } else {
              resolve(response || {});
            }
          };

          const onExit = (err: Error) => {
            finish(err);
          };

          const onLine = (line: string) => {
            let parsed: DaemonWarmupWireResponse;
            try {
              parsed = JSON.parse(line) as DaemonWarmupWireResponse;
            } catch {
              destroyDaemonHard(daemon);
              finish(new Error(`yt-dlp daemon warmup invalid JSON (${line.slice(0, 120)})`));
              return;
            }
            if (parsed.id !== reqId) {
              destroyDaemonHard(daemon);
              finish(
                new Error(
                  `yt-dlp daemon warmup mismatched response id (expected ${reqId}, got ${String(parsed.id)})`
                )
              );
              return;
            }
            finish(undefined, parsed);
          };

          daemon.onLine = onLine;
          daemon.onExit = onExit;

          const killTimer = setTimeout(() => {
            destroyDaemonHard(daemon);
            finish(
              new Error(
                `yt-dlp daemon warmup timed out after ${Math.round(DAEMON_WARMUP_TIMEOUT_MS / 1000)}s`
              )
            );
          }, DAEMON_WARMUP_TIMEOUT_MS);
          if (typeof killTimer.unref === 'function') {
            killTimer.unref();
          }

          const payload = JSON.stringify({
            id: reqId,
            action: 'warmup',
            cookieFile,
            potBaseUrl,
          });

          try {
            daemon.child.stdin.write(`${payload}\n`);
          } catch (writeErr) {
            destroyDaemonHard(daemon);
            finish(writeErr instanceof Error ? writeErr : new Error(String(writeErr)));
          }
        });

        const rssMb = typeof wire.rssMb === 'number' && Number.isFinite(wire.rssMb) ? wire.rssMb : 0;
        console.log(
          `[YTDLP DAEMON] Background warmup completed (warmed=${wire.warmed === true}, playerId=${typeof wire.playerId === 'string' ? wire.playerId : ''}, rssMb=${rssMb}) in ${Date.now() - start}ms`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[YTDLP DAEMON] Background warmup skipped/failed: ${msg}`);
      } finally {
        if (acquired) {
          releaseYtDlpSlot();
        }
      }
    })();
  }, DAEMON_WARMUP_DELAY_MS);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }
}
