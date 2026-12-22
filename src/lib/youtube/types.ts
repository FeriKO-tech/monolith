// ECHOLITH - YouTube Stream Resolver Types, Constants, Pure Error Classifiers & Async Helpers
import type { Innertube, Types } from 'youtubei.js';
import {
  isAbortLikeError,
  isTransientNetworkError,
  type SelectedCookieSlot,
} from '../cookiePool';
import {
  buildYtStreamCacheKey,
  isHeAacStreamUrl,
  isIosCompatibleAudio,
  shouldCacheYtStreamForKey,
  type YtStreamQuality,
} from '../ytCacheKey';

export {
  buildYtStreamCacheKey,
  isHeAacStreamUrl,
  isIosCompatibleAudio,
  shouldCacheYtStreamForKey,
  type YtStreamQuality,
};

export const YT_VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

export function isValidYtVideoId(id: string | null | undefined): id is string {
  return Boolean(id && YT_VIDEO_ID_REGEX.test(id));
}

export interface ResolveYtOptions {
  title?: string;
  artist?: string;
  quality?: YtStreamQuality;
  signal?: AbortSignal;
  allowYtDlp?: boolean;
  onlyIfInnertubeReady?: boolean;
  skipAnonymous?: boolean;
  skipInnertube?: boolean;
  bypassCache?: boolean;
  forceRefresh?: boolean;
  forceYtDlp?: boolean;
  /** Optional caller Range header (preserved for API compatibility). */
  probeRange?: string | null;
  /** Enforce iOS/Safari-compatible audio/mp4 (m4a / AAC) formats only; never return webm/opus. */
  preferMp4?: boolean;
  /** Skip YouTube mirror search on unavailable so caller can run faster SoundCloud fallback first. */
  skipMirror?: boolean;
}

export interface ResolvedYtStream {
  url: string;
  ext: string;
  mimeType: string;
  headers: Record<string, string>;
  expiresAt: number;
  resolvedAt?: number;
  fastStartUrl?: string;
  source: 'innertube' | 'yt-dlp';
  cached?: boolean;
  viaProxy?: boolean;
  usedCookies?: boolean;
  mirrorId?: string;
  unavailable?: false;
  isLive?: false;
  timedOut?: false;
}

export interface UnavailableYtStream {
  unavailable: true;
  isLive?: false;
  timedOut?: false;
  url?: undefined;
  source?: undefined;
  mirrorId?: string;
}

export interface LiveYtStream {
  isLive: true;
  unavailable?: false;
  timedOut?: false;
  url?: undefined;
  source?: undefined;
  mirrorId?: undefined;
}

export interface TimedOutYtStream {
  timedOut: true;
  unavailable?: false;
  isLive?: false;
  url?: undefined;
  source?: undefined;
  mirrorId?: undefined;
}

export type ResolveYtStreamResult =
  | ResolvedYtStream
  | UnavailableYtStream
  | LiveYtStream
  | TimedOutYtStream;

export interface MirrorCacheEntry {
  targetId: string;
  expiresAt: number;
}

export interface DirectResolveOutcome {
  stream: ResolvedYtStream | null;
  unavailable: boolean;
  unavailableTtlMs?: number;
  daemonAlreadyTried?: boolean;
  isLive?: boolean;
  timedOut?: boolean;
  transientNetwork?: boolean;
  anonHitLoginRequired?: boolean;
}

export interface PoTokenCacheEntry {
  token: string;
  expiresAt: number;
}

export interface AuthSessionMetaEntry {
  dataSyncId: string | null;
  visitorData: string | null;
  cookieFingerprint: string;
  expiresAt: number;
}

export interface PotSemaphoreWaiter {
  resolve: () => void;
  reject: (err: Error) => void;
}

export interface InflightDirectJob {
  key: string;
  promise: Promise<DirectResolveOutcome>;
  controller: AbortController;
  waiters: number;
  graceAbortTimer: ReturnType<typeof setTimeout> | null;
  settled: boolean;
}

export interface MonolithYtState {
  cache: Map<string, ResolvedYtStream>;
  unavailableCache: Map<string, number>;
  liveCache: Map<string, number>;
  nonLiveCache: Map<string, number>;
  innertubeSkipCache: Map<string, number>;
  mirrorMap: Map<string, MirrorCacheEntry>;
  inflight: Map<string, InflightDirectJob>;
  mirrorInflight: Map<string, Promise<ResolveYtStreamResult | null>>;
  innertubeBySlot: Map<string, Promise<Innertube>>;
  innertubeCookieFingerprintBySlot: Map<string, string>;
  authSessionMetaBySlot: Map<string, AuthSessionMetaEntry>;
  authSessionMetaInflight: Map<string, Promise<AuthSessionMetaEntry>>;
  authInnertubeFailureStreak: number;
  authInnertubeCooldownUntil: number;
  layer2WarmAttempted: boolean;
  anonInnertubePromise: Promise<Innertube> | null;
  anonInnertubeReady: boolean;
  anonInnertubeViaProxy: boolean;
  anonInnertubeCooldownUntil: number;
  proxyCooldownUntil: number;
  anonLoginRequiredStreak: number;
  anonLoginCooldownUntil: number;
  cacheGeneration: number;
  lightInnertubePromise: Promise<Innertube> | null;
  innertubeInitLock: Promise<Innertube> | null;
  innertubeInitCooldownUntil: number;
  innertubeReadySlotKey: string | null;
  activeSlotIndex: number;
  stickySlot: SelectedCookieSlot | null;
  poTokenCache: Map<string, PoTokenCacheEntry>;
  poTokenInflight: Map<string, Promise<string | null>>;
  potActiveCount: number;
  potQueue: PotSemaphoreWaiter[];
  consecutiveBgutilFailures: number;
}

export interface MonolithResolverStats {
  startedAt: number;
  innertubeHits: number;
  ytdlpFallbacks: number;
  streamErrors: number;
  lastError: string | null;
  lastErrorAt: number | null;
}

export interface MonolithResolverTelemetry extends MonolithResolverStats {
  streamCacheSize: number;
  recommendCacheSize: number;
  cookiesExists: boolean;
  cookiesUpdatedAt: number | null;
  cookiesSizeBytes: number;
  memoryMb: number;
}

export type NDecipherStatus = 'deciphered' | 'unchanged';

export interface DecipherFormatOptions {
  /** Must be `true` for all Layer 2 web/TV clients (WEB_CREATOR, WEB, TV). */
  forceDecipher?: boolean;
  videoId?: string;
  client?: string;
  /** Strictly restrict selection to audio/mp4 (m4a / AAC) for iOS/Safari compatibility. */
  preferMp4?: boolean;
}

// Capacity, TTL, and Timeout Constants (sized for 1 GB RAM / 1/8 OCPU Oracle VPS)
export const MAX_CACHE_ENTRIES = 300;
export const MAX_UNAVAILABLE_ENTRIES = 500;
export const MAX_MIRROR_ENTRIES = 500;
export const MAX_INNERTUBE_INSTANCES = 2;
export const MAX_AUTH_INNERTUBE_INSTANCES = Math.max(1, MAX_INNERTUBE_INSTANCES - 1);
export const INNERTUBE_LIGHT_INIT_TIMEOUT_MS = 5000;
export const INNERTUBE_PLAYER_INIT_TIMEOUT_MS = 25_000;
export const ANON_INNERTUBE_INIT_TIMEOUT_MS = 14_000;
export const ANON_INNERTUBE_FETCH_TIMEOUT_MS = 12_000;
export const AUTH_INNERTUBE_FETCH_TIMEOUT_MS = 12_000;
export const AUTH_SESSION_META_TIMEOUT_MS = 8_000;
export const AUTH_SESSION_META_SWITCHER_TIMEOUT_MS = 5_000;
export const AUTH_SESSION_META_MAX_BYTES = 384 * 1024;
export const AUTH_SESSION_META_TTL_MS = 3 * 60 * 60 * 1000;
export const AUTH_SESSION_META_PARTIAL_TTL_MS = 30 * 60 * 1000;
export const AUTH_SESSION_META_EMPTY_TTL_MS = 10 * 60 * 1000;
export const AUTH_STREAM_PROBE_TIMEOUT_MS = 4_000;
export const AUTH_INNERTUBE_FAILURE_THRESHOLD = 3;
export const AUTH_INNERTUBE_COOLDOWN_MS = 5 * 60 * 1000;
export const INNERTUBE_INIT_FAILURE_COOLDOWN_MS = 30_000;
export const PROXY_FAILURE_COOLDOWN_MS = 30_000;
export const ANON_LOGIN_COOLDOWN_MS = 60 * 60 * 1000;
export const ANON_LOGIN_STREAK_THRESHOLD = 2;
export const FALLBACK_TTL_MS = 4 * 60 * 60 * 1000;
export const UNAVAILABLE_TTL_MS = 30 * 60 * 1000;
export const SHORT_UNAVAILABLE_TTL_MS = 30 * 60 * 1000;
export const INNERTUBE_403_SKIP_TTL_MS = 15 * 60 * 1000;
export const MIRROR_TTL_MS = 6 * 60 * 60 * 1000;
export const MIRROR_SEARCH_TIMEOUT_MS = 5000;
export const MIN_MIRROR_DURATION_SEC = 25;
export const MAX_MIRROR_DURATION_SEC = 12 * 60;
export const EXPIRE_SAFETY_MARGIN_MS = 5 * 60 * 1000;
export const INFLIGHT_ABORT_GRACE_MS = 6_000;
export const POT_TIMEOUT_MS = 15_000;
export const POT_WAIT_TIMEOUT_MS = 10_000;
export const MAX_POT_QUEUE = 6;
export const POT_CACHE_TTL_MS = 25 * 60 * 1000;
export const MAX_POT_CACHE_ENTRIES = 300;
export const MAX_CONCURRENT_POT_REQUESTS = 2;
export const POT_RETRY_DELAY_MS = 800;
export const BGUTIL_ALERT_CONSECUTIVE_THRESHOLD = 3;
export const BGUTIL_ALERT_COOLDOWN_MS = 20 * 60 * 1000;
export const TRANSIENT_RETRY_DELAY_MS = 350;

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const TV_USER_AGENT = 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version';

export const AUTH_INNERTUBE_CLIENT_CANDIDATES: Types.InnerTubeClient[] = [
  'WEB_CREATOR',
  'WEB',
  'TV',
];

export const MOBILE_CLIENTS_NO_COOKIES = new Set<string>([
  'ANDROID',
  'ANDROID_VR',
  'IOS',
  'YTMUSIC_ANDROID',
  'ANDROID_MUSIC',
  'YTSTUDIO_ANDROID',
  'ANDROID_CREATOR',
  'VISIONOS',
]);

export const MOBILE_CLIENT_NAME_IDS_NO_COOKIES = new Set<string>([
  '3',
  '5',
  '14',
  '21',
  '28',
  '101',
]);

export const AUTH_ALLOWED_YT_HOSTS = new Set<string>([
  'www.youtube.com',
  'music.youtube.com',
  'm.youtube.com',
  'youtubei.googleapis.com',
]);

export const PLACEHOLDER_ARTIST_RE =
  /^(?:shared track|youtube audio|youtube creator|youtube artist)$/i;
export const PLACEHOLDER_TITLE_RE = /^YouTube Stream \([a-zA-Z0-9_-]{11}\)$/i;

const HARD_UNAVAILABLE_PATTERNS = [
  'private video',
  'this video is private',
  'not available in your country',
  'video has been removed',
  'has been removed by the uploader',
  'members-only',
  'members only',
];

const FATAL_UNAVAILABLE_PATTERNS = [
  ...HARD_UNAVAILABLE_PATTERNS,
  'video unavailable',
  'this video is not available',
  'video is not available',
];

const ANON_AGE_OR_VIDEO_GATE_PATTERNS = [
  'age_verification_required',
  'confirm your age',
  'age-restricted',
  'age restricted',
  'age verification',
  'inappropriate for some users',
  'content_check_required',
  'members-only',
  'members only',
  'private video',
  'this video is private',
  'sign in to view',
  'unplayable',
  'video unavailable',
  'this video is not available',
  'video is not available',
  'not available in your country',
];

export function isFatalVideoUnavailableError(message?: string | null): boolean {
  const msg = (message || '').toLowerCase();
  if (!msg) return false;
  return FATAL_UNAVAILABLE_PATTERNS.some((pat) => msg.includes(pat));
}

export function isHardFatalUnavailableError(message?: string | null): boolean {
  const msg = (message || '').toLowerCase();
  if (!msg) return false;
  return HARD_UNAVAILABLE_PATTERNS.some((pat) => msg.includes(pat));
}

export function isNoPlayableStreamExtractionError(message?: string | null): boolean {
  const msg = (message || '').toLowerCase();
  if (!msg) return false;
  return (
    msg.includes('no playable stream url extracted') ||
    msg.includes('no playable stream') ||
    msg.includes('requested format is not available')
  );
}

/**
 * Guard against spawning an 18-second cold `Innertube.create` (`base.js` parse on 1/8 OCPU)
 * when `ytdlp-daemon` already failed on a dead/unextractable video in direct mode (`YT_PROXY=off`).
 */
export function shouldSkipColdLayer2AfterDaemonFailure(params: {
  ytProxyEnabled: boolean;
  authLayerReady: boolean;
  daemonUnavailable: boolean;
  daemonTimedOut: boolean;
  daemonEmpty: boolean;
}): boolean {
  if (params.daemonTimedOut) return true;
  if (params.daemonUnavailable && (!params.ytProxyEnabled || !params.authLayerReady)) {
    return true;
  }
  if (!params.ytProxyEnabled && !params.authLayerReady && params.daemonEmpty) {
    return true;
  }
  return false;
}

export function isProxyConnectionError(message?: string | null): boolean {
  const msg = (message || '').toLowerCase();
  if (!msg) return false;
  return (
    msg.includes('econnrefused') ||
    msg.includes('ehostunreach') ||
    msg.includes('enotfound') ||
    msg.includes('enetunreach') ||
    msg.includes('eai_again') ||
    msg.includes('tunneling socket could not be established') ||
    msg.includes('unable to connect to proxy') ||
    msg.includes('proxyerror')
  );
}

export function isAnonAgeOrVideoGateError(message?: string | null): boolean {
  const msg = (message || '').toLowerCase();
  if (!msg) return false;
  return ANON_AGE_OR_VIDEO_GATE_PATTERNS.some((pat) => msg.includes(pat));
}

export function isAnonIpBotBlockError(message?: string | null): boolean {
  const msg = (message || '').toLowerCase();
  if (!msg || isAnonAgeOrVideoGateError(msg)) return false;
  return (
    msg.includes('login_required') ||
    msg.includes('sign in to confirm') ||
    msg.includes("confirm you're not a bot") ||
    msg.includes('confirm you\u2019re not a bot')
  );
}

export function isAnonAuthGateError(message?: string | null): boolean {
  const msg = (message || '').toLowerCase();
  if (!msg) return false;
  return (
    msg.includes('login_required') ||
    msg.includes('age_verification_required') ||
    msg.includes('sign in to confirm') ||
    msg.includes("confirm you're not a bot") ||
    msg.includes('confirm you\u2019re not a bot') ||
    msg.includes('confirm your age') ||
    msg.includes('age-restricted') ||
    msg.includes('age restricted') ||
    msg.includes('inappropriate for some users') ||
    msg.includes('sign in to view')
  );
}

export function isConfirmedCookieRefreshError(message?: string | null): boolean {
  const msg = (message || '').toLowerCase();
  if (!msg) return false;
  if (
    isAbortLikeError(msg) ||
    msg.includes('video unavailable') ||
    msg.includes('this video is not available') ||
    msg.includes('video is not available') ||
    msg.includes('fetch failed') ||
    msg.includes('und_err_socket') ||
    msg.includes('other side closed') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('socket hang up')
  ) {
    return false;
  }
  return (
    msg.includes('login_required') ||
    msg.includes('sign in to confirm') ||
    msg.includes("confirm you're not a bot") ||
    msg.includes('confirm you\u2019re not a bot') ||
    /\b(?:http|status(?:\s+code)?|error)?\s*403\b/.test(msg)
  );
}

export function isAnonTimeoutOrAbortError(err: unknown, message: string): boolean {
  const name =
    err && typeof err === 'object' && typeof (err as { name?: unknown }).name === 'string'
      ? (err as { name: string }).name.toLowerCase()
      : '';
  const msg = message.toLowerCase();
  return (
    name === 'timeouterror' ||
    name === 'aborterror' ||
    msg.includes('timeouterror') ||
    msg.includes('aborterror') ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('aborted') ||
    msg.includes('und_err_headers_timeout') ||
    msg.includes('und_err_body_timeout') ||
    msg.includes('und_err_connect_timeout')
  );
}

export function isAnonNetworkOrTimeoutError(err: unknown, message: string): boolean {
  const msg = message.toLowerCase();
  if (!msg && !err) return false;
  return (
    isProxyConnectionError(msg) ||
    isTransientNetworkError(msg) ||
    isAnonTimeoutOrAbortError(err, msg) ||
    msg.includes('und_err_socket') ||
    msg.includes('other side closed') ||
    msg.includes('econnrefused') ||
    msg.includes('fetch failed') ||
    msg.includes('terminated')
  );
}

export function isLiveInnertubeInfo(info: unknown): boolean {
  if (!info || typeof info !== 'object') return false;
  const obj = info as Record<string, unknown>;
  const basic =
    obj.basic_info && typeof obj.basic_info === 'object'
      ? (obj.basic_info as Record<string, unknown>)
      : undefined;
  const playability =
    obj.playability_status && typeof obj.playability_status === 'object'
      ? (obj.playability_status as Record<string, unknown>)
      : undefined;
  return Boolean(
    basic?.is_live === true ||
      basic?.is_live_content === true ||
      basic?.isLive === true ||
      basic?.isLiveContent === true ||
      basic?.is_upcoming === true ||
      obj.isLive === true ||
      obj.isLiveContent === true ||
      obj.is_live === true ||
      obj.is_live_content === true ||
      playability?.live_streamability != null
  );
}

export function extractErrorMessage(err: unknown): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  let current: unknown = err;

  for (let depth = 0; depth < 4 && current; depth++) {
    if (typeof current === 'string') {
      const trimmed = current.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        parts.push(trimmed);
      }
      break;
    }
    if (typeof current !== 'object') {
      const str = String(current).trim();
      if (str && !seen.has(str)) {
        seen.add(str);
        parts.push(str);
      }
      break;
    }

    const obj = current as {
      name?: unknown;
      code?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    const code = typeof obj.code === 'string' ? obj.code.trim() : '';
    const message = typeof obj.message === 'string' ? obj.message.trim() : '';
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';

    if (code && !seen.has(code)) {
      seen.add(code);
      parts.push(code);
    }
    if (message && !seen.has(message)) {
      seen.add(message);
      parts.push(message);
    } else if (!message && name && !seen.has(name)) {
      seen.add(name);
      parts.push(name);
    }

    current = obj.cause;
  }

  return parts.join(' | ') || String(err);
}

export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

export function withInitTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export function waitForNullableWithAbort<T>(
  job: Promise<T | null>,
  signal?: AbortSignal
): Promise<T | null> {
  if (!signal) return job;
  if (signal.aborted) return Promise.resolve(null);
  return new Promise<T | null>((resolve) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      resolve(null);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    job.then(
      (val) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      () => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve(null);
      }
    );
  });
}

export function waitForNullableWithTimeoutAndAbort<T>(
  job: Promise<T | null>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<T | null> {
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise<T | null>((resolve) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(null);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(null);
    }, timeoutMs);
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    job.then(
      (val) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      },
      () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(null);
      }
    );
  });
}

export function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new Error('Request aborted'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('Request aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}
