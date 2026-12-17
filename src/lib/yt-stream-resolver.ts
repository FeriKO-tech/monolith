import crypto from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import vm from 'node:vm';
import { ClientType, Innertube, Log, Platform, Types } from 'youtubei.js';
import ytSearch from 'yt-search';

try {
  // Prefer IPv4 on Oracle/cloud VPS to avoid IPv6 socket stalls & UND_ERR_SOCKET resets
  dns.setDefaultResultOrder?.('ipv4first');
} catch {
  // Ignore on runtimes without setDefaultResultOrder
}
import {
  getDefaultYtDlpTimeoutMs,
  getWritableCookiesPath,
  isYtDlpBusyError,
  resolveYtStreamViaDaemon,
} from './ytdlp';
import {
  buildYoutubeAuthorizationHeader,
  classifyCookieError,
  getLegacyCookiesPath,
  isAbortLikeError,
  isTransientNetworkError,
  parseYoutubeCookieHeaderFromFile,
  reportCookieSlotFailure,
  reportCookieSlotSuccess,
  SelectedCookieSlot,
  selectNextCookieSlot,
} from './cookiePool';
import {
  checkMemoryThresholdAndAlert,
  notifyTelegramAlert,
  recordYtDegradationEvent,
} from './telegramAlerts';
import { getYtProxyUrl, isYtProxyEnabled, resetYtProxyAgent, ytFetch } from './ytProxy';

export const YT_VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

export function isValidYtVideoId(id: string | null | undefined): id is string {
  return Boolean(id && YT_VIDEO_ID_REGEX.test(id));
}

export type YtStreamQuality = 'high' | 'low';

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

interface MirrorCacheEntry {
  targetId: string;
  expiresAt: number;
}

interface DirectResolveOutcome {
  stream: ResolvedYtStream | null;
  unavailable: boolean;
  unavailableTtlMs?: number;
  daemonAlreadyTried?: boolean;
  isLive?: boolean;
  timedOut?: boolean;
  transientNetwork?: boolean;
  anonHitLoginRequired?: boolean;
}

interface PoTokenCacheEntry {
  token: string;
  expiresAt: number;
}

interface AuthSessionMetaEntry {
  dataSyncId: string | null;
  visitorData: string | null;
  cookieFingerprint: string;
  expiresAt: number;
}

interface PotSemaphoreWaiter {
  resolve: () => void;
  reject: (err: Error) => void;
}

interface InflightDirectJob {
  key: string;
  promise: Promise<DirectResolveOutcome>;
  controller: AbortController;
  waiters: number;
  graceAbortTimer: ReturnType<typeof setTimeout> | null;
  settled: boolean;
}

interface MonolithYtState {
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

const MAX_CACHE_ENTRIES = 300;
const MAX_UNAVAILABLE_ENTRIES = 500;
const MAX_MIRROR_ENTRIES = 500;
// Strict RAM cap for 1 GB VPS: 1 anonymous ANDROID_VR + 1 authorized base.js parser = 2 max total
const MAX_INNERTUBE_INSTANCES = 2;
const MAX_AUTH_INNERTUBE_INSTANCES = Math.max(1, MAX_INNERTUBE_INSTANCES - 1);
const INNERTUBE_LIGHT_INIT_TIMEOUT_MS = 5000;
const INNERTUBE_PLAYER_INIT_TIMEOUT_MS = 25_000;
const ANON_INNERTUBE_INIT_TIMEOUT_MS = 14_000;
const ANON_INNERTUBE_FETCH_TIMEOUT_MS = 12_000;
const AUTH_INNERTUBE_FETCH_TIMEOUT_MS = 12_000;
const AUTH_SESSION_META_TIMEOUT_MS = 8_000;
const AUTH_SESSION_META_SWITCHER_TIMEOUT_MS = 5_000;
const AUTH_SESSION_META_MAX_BYTES = 384 * 1024;
const AUTH_SESSION_META_TTL_MS = 3 * 60 * 60 * 1000; // 3 hours when dataSyncId is resolved
const AUTH_SESSION_META_PARTIAL_TTL_MS = 30 * 60 * 1000; // 30 minutes when only visitorData is found
const AUTH_SESSION_META_EMPTY_TTL_MS = 10 * 60 * 1000; // 10 minutes on empty HTTP 200
const AUTH_STREAM_PROBE_TIMEOUT_MS = 4_000; // Fast first-byte probe before caching Layer 2 URL
const AUTH_INNERTUBE_FAILURE_THRESHOLD = 3;
const AUTH_INNERTUBE_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes pause after 3 consecutive Layer 2 failures
const INNERTUBE_INIT_FAILURE_COOLDOWN_MS = 30_000;
const PROXY_FAILURE_COOLDOWN_MS = 30_000;
const ANON_LOGIN_COOLDOWN_MS = 60 * 60 * 1000; // 60 minutes pause after 2 consecutive WARP LOGIN_REQUIRED hits
const ANON_LOGIN_STREAK_THRESHOLD = 2;
const FALLBACK_TTL_MS = 4 * 60 * 60 * 1000;
const UNAVAILABLE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const SHORT_UNAVAILABLE_TTL_MS = 5 * 60 * 1000; // 5 minutes for "No playable stream URL extracted"
const INNERTUBE_403_SKIP_TTL_MS = 15 * 60 * 1000; // 15 minutes per-video skip after post-probe 403
const MIRROR_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const MIRROR_SEARCH_TIMEOUT_MS = 5000;
const MIN_MIRROR_DURATION_SEC = 25;
const MAX_MIRROR_DURATION_SEC = 12 * 60;
const EXPIRE_SAFETY_MARGIN_MS = 5 * 60 * 1000;
const INFLIGHT_ABORT_GRACE_MS = 6_000; // Wait 6s after last waiter disconnects before SIGKILLing yt-dlp
const POT_TIMEOUT_MS = 15_000;
const POT_WAIT_TIMEOUT_MS = 10_000;
const MAX_POT_QUEUE = 6;
const POT_CACHE_TTL_MS = 25 * 60 * 1000; // 25 minutes
const MAX_POT_CACHE_ENTRIES = 300;
const MAX_CONCURRENT_POT_REQUESTS = 2;
const POT_RETRY_DELAY_MS = 800;
const BGUTIL_ALERT_CONSECUTIVE_THRESHOLD = 3;
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TV_USER_AGENT = 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version';
// Layer 2 clients: WEB_CREATOR strictly first (proven HTTP 206 including 18+ tracks in prod);
// WEB and TV run ONLY as fallbacks if WEB_CREATOR returns no valid audio stream.
// MWEB is omitted because it consistently returns muxed video/mp4 and fails audio probe.
// Mobile clients (ANDROID, ANDROID_VR, IOS) MUST NEVER receive web cookies.
const AUTH_INNERTUBE_CLIENT_CANDIDATES: Types.InnerTubeClient[] = [
  'WEB_CREATOR',
  'WEB',
  'TV',
];
const MOBILE_CLIENTS_NO_COOKIES = new Set<string>([
  'ANDROID',
  'ANDROID_VR',
  'IOS',
  'YTMUSIC_ANDROID',
  'ANDROID_MUSIC',
  'YTSTUDIO_ANDROID',
  'ANDROID_CREATOR',
  'VISIONOS',
]);
const MOBILE_CLIENT_NAME_IDS_NO_COOKIES = new Set<string>(['3', '5', '14', '21', '28', '101']);
const AUTH_ALLOWED_YT_HOSTS = new Set<string>([
  'www.youtube.com',
  'music.youtube.com',
  'm.youtube.com',
  'youtubei.googleapis.com',
]);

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

const PLACEHOLDER_ARTIST_RE =
  /^(?:shared track|youtube audio|youtube creator|youtube artist)$/i;
const PLACEHOLDER_TITLE_RE = /^YouTube Stream \([a-zA-Z0-9_-]{11}\)$/i;

export function isFatalVideoUnavailableError(message?: string | null): boolean {
  const msg = (message || '').toLowerCase();
  if (!msg) return false;
  return FATAL_UNAVAILABLE_PATTERNS.some((pat) => msg.includes(pat));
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

function isHardFatalUnavailableError(message?: string | null): boolean {
  const msg = (message || '').toLowerCase();
  if (!msg) return false;
  return HARD_UNAVAILABLE_PATTERNS.some((pat) => msg.includes(pat));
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

function isAnonAgeOrVideoGateError(message?: string | null): boolean {
  const msg = (message || '').toLowerCase();
  if (!msg) return false;
  return ANON_AGE_OR_VIDEO_GATE_PATTERNS.some((pat) => msg.includes(pat));
}

function isAnonIpBotBlockError(message?: string | null): boolean {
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

/**
 * Strict classifier for real `cookies.txt` refresh alerts.
 * Only matches genuine YouTube auth/403 rejections; ignores Video unavailable, socket drops, and aborts.
 */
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

export function recordCookieAuthDegradation(reason: string): void {
  if (isConfirmedCookieRefreshError(reason)) {
    recordYtDegradationEvent(reason);
  }
}

let isEvaluatorRegistered = false;
function ensureYoutubeJsEvaluator(): void {
  if (isEvaluatorRegistered) return;
  isEvaluatorRegistered = true;

  Platform.shim.eval = (data, env) => {
    // Contract for youtubei.js@18.3.0:
    // Player.js appends `getNsigProcessorFn(...)` (`return process(n, sp, s);` invoking
    // `exportedVars.nsigFunction`) onto `data.output` and also passes `env` (`{ n, sig, sp }`).
    // If an extractor snippet omits a top-level `return`, fall back to invoking
    // `exportedVars.nFunction(env.n)` / `exportedVars.sigFunction(env.sig)`.
    const fallbackProps: string[] = [];
    if (env && typeof env.n === 'string' && env.n.length > 0) {
      fallbackProps.push(
        `n: typeof exportedVars !== 'undefined' && typeof exportedVars.nFunction === 'function' ? exportedVars.nFunction(${JSON.stringify(env.n)}) : undefined`
      );
    }
    if (env && typeof env.sig === 'string' && env.sig.length > 0) {
      fallbackProps.push(
        `sig: typeof exportedVars !== 'undefined' && typeof exportedVars.sigFunction === 'function' ? exportedVars.sigFunction(${JSON.stringify(env.sig)}) : undefined`
      );
    }
    const envFallbackTail =
      fallbackProps.length > 0
        ? `\n  if (typeof exportedVars === 'object' && exportedVars !== null) {\n    return { ${fallbackProps.join(', ')} };\n  }`
        : '';

    // Only pass pure primitive/string/URL helpers across the realm boundary.
    // Typed arrays (Uint8Array / ArrayBuffer), location, navigator, crypto, performance,
    // TextEncoder, and TextDecoder are instantiated inside the VM realm so `instanceof`
    // checks inside YouTube's decipher script never fail across realms.
    const sandbox: Record<string, unknown> = {
      URL,
      URLSearchParams,
      atob: (input: string) => Buffer.from(String(input ?? ''), 'base64').toString('latin1'),
      btoa: (input: string) => Buffer.from(String(input ?? ''), 'latin1').toString('base64'),
      __encodeUtf8: (input: string): number[] =>
        Array.from(Buffer.from(String(input ?? ''), 'utf8')),
      __decodeUtf8: (bytes: number[]): string => Buffer.from(bytes).toString('utf8'),
      __randomBytes: (len: number): number[] => {
        const safeLen = Math.max(0, Math.min(65_536, Math.trunc(Number(len) || 0)));
        return Array.from(crypto.randomBytes(safeLen));
      },
      __randomUUID: () => crypto.randomUUID(),
      __perfNow: () => performance.now(),
      __perfOrigin: performance.timeOrigin,
      __userAgent: DEFAULT_USER_AGENT,
    };

    const wrapped = `(function() {
  const _g = globalThis;
  const _enc = _g.__encodeUtf8;
  const _dec = _g.__decodeUtf8;
  const _rnd = _g.__randomBytes;
  const _uuid = _g.__randomUUID;
  const _now = _g.__perfNow;
  const _origin = _g.__perfOrigin;
  const _ua = _g.__userAgent;
  delete _g.__encodeUtf8;
  delete _g.__decodeUtf8;
  delete _g.__randomBytes;
  delete _g.__randomUUID;
  delete _g.__perfNow;
  delete _g.__perfOrigin;
  delete _g.__userAgent;

  const _location = {
    href: 'https://www.youtube.com/watch',
    protocol: 'https:',
    host: 'www.youtube.com',
    hostname: 'www.youtube.com',
    port: '',
    pathname: '/watch',
    search: '',
    hash: '',
    origin: 'https://www.youtube.com',
    toString() { return this.href; }
  };
  const _navigator = {
    userAgent: _ua,
    language: 'en-US',
    languages: ['en-US', 'en'],
    platform: 'Win32',
    vendor: 'Google Inc.',
    hardwareConcurrency: 4
  };
  const _crypto = {
    getRandomValues(typedArray) {
      if (!typedArray || !ArrayBuffer.isView(typedArray)) {
        throw new TypeError('Expected an ArrayBufferView');
      }
      if (typedArray.byteLength > 65536) {
        throw new RangeError('QuotaExceededError: requested byteLength exceeds 65536');
      }
      const view = new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
      const bytes = _rnd(view.length);
      for (let i = 0; i < view.length; i++) view[i] = bytes[i];
      return typedArray;
    },
    randomUUID() { return _uuid(); }
  };
  const _performance = {
    now() { return _now(); },
    timeOrigin: _origin
  };
  class _TextEncoder {
    constructor() { this.encoding = 'utf-8'; }
    encode(input = '') {
      const bytes = _enc(String(input));
      const out = new Uint8Array(bytes.length);
      for (let i = 0; i < bytes.length; i++) out[i] = bytes[i];
      return out;
    }
    encodeInto(source = '', destination) {
      const encoded = this.encode(source);
      const written = Math.min(encoded.length, destination ? destination.length : 0);
      for (let i = 0; i < written; i++) destination[i] = encoded[i];
      return { read: String(source).length, written };
    }
  }
  class _TextDecoder {
    constructor(label = 'utf-8') { this.encoding = String(label || 'utf-8').toLowerCase(); }
    decode(input) {
      if (input == null) return '';
      const view = input instanceof ArrayBuffer
        ? new Uint8Array(input)
        : ArrayBuffer.isView(input)
          ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
          : null;
      if (!view) {
        throw new TypeError('Expected ArrayBuffer or ArrayBufferView');
      }
      const bytes = new Array(view.length);
      for (let i = 0; i < view.length; i++) bytes[i] = view[i];
      return _dec(bytes);
    }
  }
  const _noop = function() {};
  _g.location = _location;
  _g.navigator = _navigator;
  _g.crypto = _crypto;
  _g.performance = _performance;
  _g.TextEncoder = _TextEncoder;
  _g.TextDecoder = _TextDecoder;
  _g.document = { location: _location, URL: _location.href, cookie: '' };
  _g.console = { log: _noop, warn: _noop, error: _noop, info: _noop, debug: _noop };
  _g.window = _g;
  _g.self = _g;

  return (function() {
${data.output}${envFallbackTail}
  })();
})()`;

    let raw: unknown;
    try {
      raw = vm.runInNewContext(wrapped, sandbox, {
        timeout: 2500,
      });
    } catch (evalErr) {
      const detail = extractErrorMessage(evalErr);
      const stackLine =
        evalErr instanceof Error && evalErr.stack
          ? evalErr.stack.split(/\r?\n/).slice(0, 3).join(' | ')
          : '';
      console.warn(
        `[YT RESOLVER] Platform.shim.eval threw during base.js decipher: ${detail}${stackLine ? ` (${stackLine.slice(0, 260)})` : ''}`
      );
      throw evalErr;
    }

    // Clone primitives into host object so the VM context can be garbage-collected immediately
    if (raw && typeof raw === 'object') {
      const result: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
        if (
          typeof val === 'string' ||
          typeof val === 'number' ||
          typeof val === 'boolean' ||
          val === null ||
          val === undefined
        ) {
          result[key] = val;
        }
      }
      if (typeof result.n === 'string' && result.n.startsWith('enhanced_except_')) {
        console.warn(
          `[YT RESOLVER] Platform.shim.eval returned error n-param: ${result.n} (input n=${typeof env?.n === 'string' ? env.n : 'unknown'})`
        );
      }
      return result;
    }
    return raw as Types.EvalResult;
  };
}

const globalStore = globalThis as typeof globalThis & {
  __monolithYt?: MonolithYtState;
  __monolithStats?: MonolithResolverStats;
};

function getYtState(): MonolithYtState {
  if (!globalStore.__monolithYt) {
    globalStore.__monolithYt = {
      cache: new Map<string, ResolvedYtStream>(),
      unavailableCache: new Map<string, number>(),
      liveCache: new Map<string, number>(),
      nonLiveCache: new Map<string, number>(),
      innertubeSkipCache: new Map<string, number>(),
      mirrorMap: new Map<string, MirrorCacheEntry>(),
      inflight: new Map<string, InflightDirectJob>(),
      mirrorInflight: new Map<string, Promise<ResolveYtStreamResult | null>>(),
      innertubeBySlot: new Map<string, Promise<Innertube>>(),
      innertubeCookieFingerprintBySlot: new Map<string, string>(),
      authSessionMetaBySlot: new Map<string, AuthSessionMetaEntry>(),
      authSessionMetaInflight: new Map<string, Promise<AuthSessionMetaEntry>>(),
      authInnertubeFailureStreak: 0,
      authInnertubeCooldownUntil: 0,
      layer2WarmAttempted: false,
      anonInnertubePromise: null,
      anonInnertubeReady: false,
      anonInnertubeViaProxy: false,
      anonInnertubeCooldownUntil: 0,
      proxyCooldownUntil: 0,
      anonLoginRequiredStreak: 0,
      anonLoginCooldownUntil: 0,
      cacheGeneration: 0,
      lightInnertubePromise: null,
      innertubeInitLock: null,
      innertubeInitCooldownUntil: 0,
      innertubeReadySlotKey: null,
      activeSlotIndex: 0,
      stickySlot: null,
      poTokenCache: new Map<string, PoTokenCacheEntry>(),
      poTokenInflight: new Map<string, Promise<string | null>>(),
      potActiveCount: 0,
      potQueue: [],
      consecutiveBgutilFailures: 0,
    };
  } else {
    if (!globalStore.__monolithYt.unavailableCache) {
      globalStore.__monolithYt.unavailableCache = new Map<string, number>();
    }
    if (!globalStore.__monolithYt.liveCache) {
      globalStore.__monolithYt.liveCache = new Map<string, number>();
    }
    if (!globalStore.__monolithYt.nonLiveCache) {
      globalStore.__monolithYt.nonLiveCache = new Map<string, number>();
    }
    if (!globalStore.__monolithYt.innertubeSkipCache) {
      globalStore.__monolithYt.innertubeSkipCache = new Map<string, number>();
    }
    if (!globalStore.__monolithYt.mirrorMap) {
      globalStore.__monolithYt.mirrorMap = new Map<string, MirrorCacheEntry>();
    }
    if (!globalStore.__monolithYt.mirrorInflight) {
      globalStore.__monolithYt.mirrorInflight = new Map<
        string,
        Promise<ResolveYtStreamResult | null>
      >();
    }
    if (!globalStore.__monolithYt.poTokenCache) {
      globalStore.__monolithYt.poTokenCache = new Map<string, PoTokenCacheEntry>();
    }
    if (globalStore.__monolithYt.lightInnertubePromise === undefined) {
      globalStore.__monolithYt.lightInnertubePromise = null;
    }
    if (globalStore.__monolithYt.innertubeInitLock === undefined) {
      globalStore.__monolithYt.innertubeInitLock = null;
    }
    if (typeof globalStore.__monolithYt.innertubeInitCooldownUntil !== 'number') {
      globalStore.__monolithYt.innertubeInitCooldownUntil = 0;
    }
    if (globalStore.__monolithYt.innertubeReadySlotKey === undefined) {
      globalStore.__monolithYt.innertubeReadySlotKey = null;
    }
    if (typeof globalStore.__monolithYt.activeSlotIndex !== 'number') {
      globalStore.__monolithYt.activeSlotIndex = 0;
    }
    if (globalStore.__monolithYt.stickySlot === undefined) {
      globalStore.__monolithYt.stickySlot = null;
    }
    if (!globalStore.__monolithYt.poTokenInflight) {
      globalStore.__monolithYt.poTokenInflight = new Map<string, Promise<string | null>>();
    }
    if (typeof globalStore.__monolithYt.potActiveCount !== 'number') {
      globalStore.__monolithYt.potActiveCount = 0;
    }
    if (!Array.isArray(globalStore.__monolithYt.potQueue)) {
      globalStore.__monolithYt.potQueue = [];
    }
    if (typeof globalStore.__monolithYt.consecutiveBgutilFailures !== 'number') {
      globalStore.__monolithYt.consecutiveBgutilFailures = 0;
    }
    if (globalStore.__monolithYt.anonInnertubePromise === undefined) {
      globalStore.__monolithYt.anonInnertubePromise = null;
    }
    if (typeof globalStore.__monolithYt.anonInnertubeReady !== 'boolean') {
      globalStore.__monolithYt.anonInnertubeReady = false;
    }
    if (typeof globalStore.__monolithYt.anonInnertubeViaProxy !== 'boolean') {
      globalStore.__monolithYt.anonInnertubeViaProxy = false;
    }
    if (typeof globalStore.__monolithYt.anonInnertubeCooldownUntil !== 'number') {
      globalStore.__monolithYt.anonInnertubeCooldownUntil = 0;
    }
    if (typeof globalStore.__monolithYt.proxyCooldownUntil !== 'number') {
      globalStore.__monolithYt.proxyCooldownUntil = 0;
    }
    if (typeof globalStore.__monolithYt.anonLoginRequiredStreak !== 'number') {
      globalStore.__monolithYt.anonLoginRequiredStreak = 0;
    }
    if (typeof globalStore.__monolithYt.anonLoginCooldownUntil !== 'number') {
      globalStore.__monolithYt.anonLoginCooldownUntil = 0;
    }
    if (typeof globalStore.__monolithYt.cacheGeneration !== 'number') {
      globalStore.__monolithYt.cacheGeneration = 0;
    }
    if (!globalStore.__monolithYt.innertubeCookieFingerprintBySlot) {
      globalStore.__monolithYt.innertubeCookieFingerprintBySlot = new Map<string, string>();
    }
    if (!globalStore.__monolithYt.authSessionMetaBySlot) {
      globalStore.__monolithYt.authSessionMetaBySlot = new Map<string, AuthSessionMetaEntry>();
    }
    if (!globalStore.__monolithYt.authSessionMetaInflight) {
      globalStore.__monolithYt.authSessionMetaInflight = new Map<
        string,
        Promise<AuthSessionMetaEntry>
      >();
    }
    if (typeof globalStore.__monolithYt.authInnertubeFailureStreak !== 'number') {
      globalStore.__monolithYt.authInnertubeFailureStreak = 0;
    }
    if (typeof globalStore.__monolithYt.authInnertubeCooldownUntil !== 'number') {
      globalStore.__monolithYt.authInnertubeCooldownUntil = 0;
    }
    if (typeof globalStore.__monolithYt.layer2WarmAttempted !== 'boolean') {
      globalStore.__monolithYt.layer2WarmAttempted = false;
    }
  }
  return globalStore.__monolithYt;
}

function isLiveInnertubeInfo(info: unknown): boolean {
  if (!info || typeof info !== 'object') return false;
  const obj = info as Record<string, any>;
  const basic = obj.basic_info as Record<string, any> | undefined;
  const playability = obj.playability_status as Record<string, any> | undefined;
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

export function isYtVideoLive(videoId: string): boolean {
  if (!videoId) return false;
  const { liveCache } = getYtState();
  const expiresAt = liveCache.get(videoId);
  if (!expiresAt) return false;
  if (Date.now() > expiresAt) {
    liveCache.delete(videoId);
    return false;
  }
  return true;
}

export function markYtVideoLive(videoId: string): void {
  if (!videoId) return;
  const state = getYtState();
  if (state.liveCache.size >= MAX_UNAVAILABLE_ENTRIES) {
    const firstKey = state.liveCache.keys().next().value;
    if (firstKey) state.liveCache.delete(firstKey);
  }
  state.liveCache.set(videoId, Date.now() + UNAVAILABLE_TTL_MS);
  state.nonLiveCache.delete(videoId);
  state.cache.delete(videoId);
  state.cache.delete(`${videoId}:high`);
  state.cache.delete(`${videoId}:low`);
}

function markYtVideoNonLive(videoId: string): void {
  if (!videoId) return;
  const state = getYtState();
  if (state.nonLiveCache.size >= MAX_UNAVAILABLE_ENTRIES) {
    const firstKey = state.nonLiveCache.keys().next().value;
    if (firstKey) state.nonLiveCache.delete(firstKey);
  }
  state.nonLiveCache.set(videoId, Date.now() + UNAVAILABLE_TTL_MS);
}

/**
 * Lightweight Innertube check used before launching yt-dlp on non-ranged/download requests.
 */
export async function checkYtVideoIsLive(videoId: string): Promise<boolean> {
  if (!isValidYtVideoId(videoId)) return false;
  if (isYtVideoLive(videoId)) return true;

  const { nonLiveCache } = getYtState();
  const nonLiveExpiry = nonLiveCache.get(videoId);
  if (nonLiveExpiry && nonLiveExpiry > Date.now()) {
    return false;
  }

  try {
    const yt = await getLightInnertube();
    for (const client of ['WEB', 'IOS'] as Types.InnerTubeClient[]) {
      try {
        const info = await yt.getBasicInfo(videoId, { client });
        if (isLiveInnertubeInfo(info)) {
          markYtVideoLive(videoId);
          return true;
        }
        markYtVideoNonLive(videoId);
        return false;
      } catch (err) {
        const msg = extractErrorMessage(err);
        if (isTransientNetworkError(msg)) {
          invalidateLightInnertube();
        }
        // Try next lightweight client
      }
    }
  } catch {
    // Do not block playback if probe failed due to transient network error
  }
  return false;
}

function getStatsState(): MonolithResolverStats {
  if (!globalStore.__monolithStats) {
    globalStore.__monolithStats = {
      startedAt: Date.now(),
      innertubeHits: 0,
      ytdlpFallbacks: 0,
      streamErrors: 0,
      lastError: null,
      lastErrorAt: null,
    };
  }
  return globalStore.__monolithStats;
}

export function getCookiesFilePath(): string {
  return getLegacyCookiesPath();
}

function getPotBaseUrl(): string {
  return (process.env.YTDLP_POT_BASE_URL?.trim() || 'http://bgutil-provider:4416').replace(/\/+$/, '');
}

function computeExpiresAt(streamUrl: string): number {
  const now = Date.now();
  try {
    const parsed = new URL(streamUrl);
    const expireRaw = parsed.searchParams.get('expire');
    if (expireRaw) {
      const expireSec = Number.parseInt(expireRaw, 10);
      if (Number.isFinite(expireSec) && expireSec > 0) {
        const candidate = expireSec * 1000 - EXPIRE_SAFETY_MARGIN_MS;
        if (candidate > now) {
          return candidate;
        }
      }
    }
  } catch {
    // Fall back to default TTL on malformed URL
  }
  return now + FALLBACK_TTL_MS;
}

function evictIfNeeded<V>(map: Map<string, V>, maxEntries: number): void {
  while (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (!oldestKey) break;
    map.delete(oldestKey);
  }
}

function setCachedStream(videoId: string, entry: ResolvedYtStream): void {
  const { cache } = getYtState();
  if (cache.has(videoId)) {
    cache.delete(videoId);
  }
  evictIfNeeded(cache, MAX_CACHE_ENTRIES);
  cache.set(videoId, entry);
}

export function isYtVideoUnavailable(videoId: string): boolean {
  if (!videoId) return false;
  const { unavailableCache } = getYtState();
  const expiresAt = unavailableCache.get(videoId);
  if (!expiresAt) return false;
  if (Date.now() >= expiresAt) {
    unavailableCache.delete(videoId);
    return false;
  }
  return true;
}

export function markYtVideoUnavailable(
  videoId: string,
  ttlMs: number = UNAVAILABLE_TTL_MS
): void {
  if (!isValidYtVideoId(videoId)) return;
  const state = getYtState();
  state.cache.delete(videoId);
  state.cache.delete(`${videoId}:high`);
  state.cache.delete(`${videoId}:low`);
  state.cache.delete(`${videoId}:high:mp4`);
  state.cache.delete(`${videoId}:low:mp4`);
  if (state.unavailableCache.has(videoId)) {
    state.unavailableCache.delete(videoId);
  }
  evictIfNeeded(state.unavailableCache, MAX_UNAVAILABLE_ENTRIES);
  const safeTtlMs = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : UNAVAILABLE_TTL_MS;
  state.unavailableCache.set(videoId, Date.now() + safeTtlMs);
}

export function getMirrorVideoId(originalVideoId: string): string | null {
  if (!originalVideoId) return null;
  const { mirrorMap } = getYtState();
  const entry = mirrorMap.get(originalVideoId);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt || isYtVideoUnavailable(entry.targetId)) {
    mirrorMap.delete(originalVideoId);
    return null;
  }
  // Refresh LRU order
  mirrorMap.delete(originalVideoId);
  mirrorMap.set(originalVideoId, entry);
  return entry.targetId;
}

function setMirrorVideoId(originalVideoId: string, targetId: string): void {
  if (!isValidYtVideoId(originalVideoId) || !isValidYtVideoId(targetId) || originalVideoId === targetId) {
    return;
  }
  const { mirrorMap } = getYtState();
  if (mirrorMap.has(originalVideoId)) {
    mirrorMap.delete(originalVideoId);
  }
  evictIfNeeded(mirrorMap, MAX_MIRROR_ENTRIES);
  mirrorMap.set(originalVideoId, {
    targetId,
    expiresAt: Date.now() + MIRROR_TTL_MS,
  });
}

function withInitTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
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

export function buildYtStreamCacheKey(
  videoId: string,
  quality: YtStreamQuality = 'high',
  preferMp4 = false
): string {
  return preferMp4 ? `${videoId}:${quality}:mp4` : `${videoId}:${quality}`;
}

export function isIosCompatibleAudio(
  mimeType?: string | null,
  ext?: string | null
): boolean {
  const mime = (mimeType || '').split(';')[0].trim().toLowerCase();
  const cleanExt = (ext || '').trim().toLowerCase().replace(/^\./, '');
  if (mime.includes('webm') || mime.includes('opus') || mime.includes('ogg')) {
    return false;
  }
  if (cleanExt === 'webm' || cleanExt === 'opus' || cleanExt === 'ogg') {
    return false;
  }
  return (
    mime === 'audio/mp4' ||
    mime === 'audio/x-m4a' ||
    mime === 'audio/m4a' ||
    mime === 'audio/aac' ||
    mime === 'audio/mpeg' ||
    cleanExt === 'm4a' ||
    cleanExt === 'mp4' ||
    cleanExt === 'aac' ||
    cleanExt === 'mp3'
  );
}

export function isHeAacStreamUrl(rawUrl?: string | null): boolean {
  if (!rawUrl) return false;
  return /[?&]itag=139(?:&|$)/i.test(rawUrl);
}

export function extractYtStreamItagAndClen(rawUrl?: string | null): {
  itag: string | null;
  clen: string | null;
} {
  if (!rawUrl) return { itag: null, clen: null };
  try {
    const parsed = new URL(rawUrl);
    const itag = parsed.searchParams.get('itag')?.trim() || null;
    const clen = parsed.searchParams.get('clen')?.trim() || null;
    return { itag, clen };
  } catch {
    const itagMatch = rawUrl.match(/[?&]itag=(\d+)/i);
    const clenMatch = rawUrl.match(/[?&]clen=(\d+)/i);
    return {
      itag: itagMatch ? itagMatch[1] : null,
      clen: clenMatch ? clenMatch[1] : null,
    };
  }
}

export function isByteIdenticalFastStartUrl(
  primaryUrl?: string | null,
  fastStartUrl?: string | null
): boolean {
  if (!primaryUrl || !fastStartUrl) return false;
  const primaryMeta = extractYtStreamItagAndClen(primaryUrl);
  const fastMeta = extractYtStreamItagAndClen(fastStartUrl);
  if (!primaryMeta.itag || !primaryMeta.clen || !fastMeta.itag || !fastMeta.clen) {
    return false;
  }
  return primaryMeta.itag === fastMeta.itag && primaryMeta.clen === fastMeta.clen;
}

export function getCachedYtStream(
  videoId: string,
  quality: YtStreamQuality = 'high',
  preferMp4 = false
): ResolvedYtStream | null {
  if (!isValidYtVideoId(videoId)) return null;
  const { cache } = getYtState();
  const key = buildYtStreamCacheKey(videoId, quality, preferMp4);
  let entry = cache.get(key);
  let resolvedKey = key;
  if (!entry && preferMp4) {
    const sharedKey = buildYtStreamCacheKey(videoId, quality, false);
    const shared = cache.get(sharedKey);
    if (shared && isIosCompatibleAudio(shared.mimeType, shared.ext) && !isHeAacStreamUrl(shared.url)) {
      entry = shared;
      resolvedKey = sharedKey;
    }
  }
  if (!entry) return null;
  if (preferMp4 && !isIosCompatibleAudio(entry.mimeType, entry.ext)) {
    return null;
  }
  if (Date.now() >= entry.expiresAt) {
    cache.delete(resolvedKey);
    return null;
  }
  cache.delete(resolvedKey);
  cache.set(resolvedKey, entry);
  return { ...entry, cached: true };
}

export function hasCachedYtStream(
  videoId: string,
  quality: YtStreamQuality = 'high',
  preferMp4 = false
): boolean {
  return Boolean(getCachedYtStream(videoId, quality, preferMp4));
}

export function isYtProxyUsableNow(): boolean {
  if (!isYtProxyEnabled()) return false;
  return Date.now() >= getYtState().proxyCooldownUntil;
}

export function isAnonPassAllowedNow(): boolean {
  return Date.now() >= getYtState().anonLoginCooldownUntil;
}

export function isAuthInnertubeAllowedNow(): boolean {
  return Date.now() >= getYtState().authInnertubeCooldownUntil;
}

function isAnonTimeoutOrAbortError(err: unknown, message: string): boolean {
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

function isAnonNetworkOrTimeoutError(err: unknown, message: string): boolean {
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

function resetAnonSessionAndProxyAgent(useProxy: boolean): void {
  const state = getYtState();
  state.anonInnertubePromise = null;
  state.anonInnertubeReady = false;
  if (useProxy) {
    resetYtProxyAgent();
  }
}

export function recordProxyConnectFailure(detail?: string): void {
  const state = getYtState();
  const now = Date.now();
  const wasCoolingDown = state.proxyCooldownUntil > now;
  state.proxyCooldownUntil = now + PROXY_FAILURE_COOLDOWN_MS;
  if (state.anonInnertubeViaProxy) {
    state.anonInnertubePromise = null;
    state.anonInnertubeReady = false;
  }
  resetYtProxyAgent();
  if (!wasCoolingDown) {
    console.warn(
      `[YT RESOLVER] YT_PROXY unreachable (${(detail || 'connection error').slice(0, 120)}), bypassing proxy for 30s`
    );
  }
}

function recordAnonLoginRequiredHit(): void {
  const state = getYtState();
  // Always drop cached anonymous Innertube session so rotated WARP IP gets fresh visitorData/session
  state.anonInnertubePromise = null;
  state.anonInnertubeReady = false;
  state.anonLoginRequiredStreak += 1;
  if (state.anonLoginRequiredStreak >= ANON_LOGIN_STREAK_THRESHOLD) {
    state.anonLoginCooldownUntil = Date.now() + ANON_LOGIN_COOLDOWN_MS;
    state.anonLoginRequiredStreak = 0;
    console.warn(
      `[YT RESOLVER] Layer 1 anonymous pass hit IP-level LOGIN_REQUIRED ${ANON_LOGIN_STREAK_THRESHOLD}x in a row; pausing Layer 1 for ${Math.round(ANON_LOGIN_COOLDOWN_MS / 60_000)}m`
    );
  }
}

function recordAuthInnertubeSuccess(): void {
  const state = getYtState();
  state.authInnertubeFailureStreak = 0;
  state.authInnertubeCooldownUntil = 0;
}

function recordAuthInnertubeFailure(reason: string): void {
  const state = getYtState();
  state.authInnertubeFailureStreak += 1;
  if (state.authInnertubeFailureStreak >= AUTH_INNERTUBE_FAILURE_THRESHOLD) {
    state.authInnertubeCooldownUntil = Date.now() + AUTH_INNERTUBE_COOLDOWN_MS;
    state.authInnertubeFailureStreak = 0;
    console.warn(
      `[YT RESOLVER] Layer 2 (cookie Innertube) failed ${AUTH_INNERTUBE_FAILURE_THRESHOLD}x in a row (${reason.slice(0, 140)}); pausing Layer 2 for ${Math.round(AUTH_INNERTUBE_COOLDOWN_MS / 60_000)}m`
    );
  }
}

function isAnonLayerReady(): boolean {
  if (!isYtProxyEnabled() || !isYtProxyUsableNow()) return false;
  const state = getYtState();
  const now = Date.now();
  return (
    state.anonInnertubeReady &&
    state.anonInnertubeViaProxy === true &&
    Boolean(state.anonInnertubePromise) &&
    state.anonInnertubeCooldownUntil <= now &&
    state.anonLoginCooldownUntil <= now
  );
}

function isAuthLayerReady(): boolean {
  const state = getYtState();
  const now = Date.now();
  const readyKey = state.innertubeReadySlotKey;
  return Boolean(
    readyKey &&
      readyKey !== 'anonymous' &&
      state.innertubeBySlot.has(readyKey) &&
      state.innertubeInitCooldownUntil <= now &&
      state.authInnertubeCooldownUntil <= now
  );
}

export function isInnertubeReady(): boolean {
  return isAnonLayerReady() || isAuthLayerReady();
}

/**
 * Sticky active cookie slot: pins a single working slot (`activeSlotIndex`) across all requests
 * so Innertube does not carousel across slot1..slot4 and evict/re-parse base.js on every track.
 */
export function getStickyCookieSlot(): SelectedCookieSlot | null {
  const state = getYtState();
  if (state.stickySlot) {
    return state.stickySlot;
  }
  const picked = selectNextCookieSlot();
  state.stickySlot = picked;
  return picked;
}

/**
 * Switch away from the sticky slot ONLY on genuine auth/bot/403/429 cookie failures.
 */
export function rotateStickyCookieSlot(
  failedSlot: SelectedCookieSlot | null,
  reason: string,
  severity: NonNullable<ReturnType<typeof classifyCookieError>>
): SelectedCookieSlot | null {
  const state = getYtState();
  const excluded = new Set<string>();
  if (failedSlot) {
    excluded.add(failedSlot.id);
    if (!failedSlot.isLegacy) {
      reportCookieSlotFailure(failedSlot.id, reason, severity);
    }
    invalidateInnertubeSlot(failedSlot.id);
  }
  state.activeSlotIndex += 1;
  const nextSlot = selectNextCookieSlot(excluded) ?? selectNextCookieSlot();
  state.stickySlot = nextSlot;
  return nextSlot;
}

export function invalidateLightInnertube(): void {
  getYtState().lightInnertubePromise = null;
}

export async function getLightInnertube(): Promise<Innertube> {
  const state = getYtState();
  if (state.lightInnertubePromise) {
    return state.lightInnertubePromise;
  }

  Log.setLevel(Log.Level.ERROR);
  const creationPromise = withInitTimeout(
    Innertube.create({
      retrieve_player: false,
      generate_session_locally: true,
    }),
    INNERTUBE_LIGHT_INIT_TIMEOUT_MS,
    'Light Innertube init'
  ).catch((err) => {
    if (state.lightInnertubePromise === creationPromise) {
      state.lightInnertubePromise = null;
    }
    throw err;
  });

  // Prevent unhandledRejection if promise rejects with no active awaiting caller
  creationPromise.catch(() => {});
  state.lightInnertubePromise = creationPromise;
  return creationPromise;
}

export function invalidateInnertubeSlot(slotId?: string): void {
  const state = getYtState();
  if (slotId) {
    state.innertubeBySlot.delete(slotId);
    state.innertubeCookieFingerprintBySlot.delete(slotId);
    state.authSessionMetaBySlot.delete(slotId);
    for (const key of state.authSessionMetaInflight.keys()) {
      if (key.startsWith(`${slotId}:`)) {
        state.authSessionMetaInflight.delete(key);
      }
    }
    if (state.innertubeReadySlotKey === slotId) {
      state.innertubeReadySlotKey = null;
    }
    if (state.stickySlot?.id === slotId) {
      state.stickySlot = null;
    }
    return;
  }
  state.innertubeBySlot.clear();
  state.innertubeCookieFingerprintBySlot.clear();
  state.authSessionMetaBySlot.clear();
  state.authSessionMetaInflight.clear();
  state.lightInnertubePromise = null;
  state.innertubeReadySlotKey = null;
  state.stickySlot = null;
}

function hashCookieHeader(cookieHeader: string): string {
  return crypto.createHash('sha1').update(cookieHeader).digest('hex');
}

function getFreshStickyCookieSlot(): SelectedCookieSlot | null {
  const slot = getStickyCookieSlot();
  if (!slot) return null;
  const latestHeader = parseYoutubeCookieHeaderFromFile(slot.filePath);
  if (!latestHeader) {
    return slot.cookieHeader ? slot : null;
  }
  if (latestHeader !== slot.cookieHeader) {
    slot.cookieHeader = latestHeader;
    const state = getYtState();
    state.innertubeBySlot.delete(slot.id);
    state.innertubeCookieFingerprintBySlot.delete(slot.id);
    state.authSessionMetaBySlot.delete(slot.id);
    if (state.innertubeReadySlotKey === slot.id) {
      state.innertubeReadySlotKey = null;
    }
  }
  return slot;
}

function decodeJsonStringEscapes(raw: string): string {
  try {
    return JSON.parse(`"${raw.replace(/[\r\n]/g, '')}"`) as string;
  } catch {
    return raw;
  }
}

function extractDataSyncIdPrefix(raw?: string | null): string | null {
  if (!raw) return null;
  const prefix = raw.split('||')[0]?.trim() || '';
  return prefix.length > 0 ? prefix : null;
}

function isMobileClientRequest(headers: Headers, body: BodyInit | null | undefined): boolean {
  const clientNameId = headers.get('x-youtube-client-name')?.trim();
  if (clientNameId && MOBILE_CLIENT_NAME_IDS_NO_COOKIES.has(clientNameId)) {
    return true;
  }
  if (typeof body === 'string' && body.length > 0 && body.includes('"clientName"')) {
    const match = body.match(/"clientName"\s*:\s*"([^"]+)"/);
    if (match?.[1] && MOBILE_CLIENTS_NO_COOKIES.has(match[1].toUpperCase())) {
      return true;
    }
  }
  return false;
}

/**
 * Custom direct-IP fetch for Layer 2 authorized Innertube:
 * - Never routes cookies through YT_PROXY / WARP (`useProxy: false`).
 * - Never leaks web cookies or Authorization headers to mobile clients (ANDROID/ANDROID_VR/IOS).
 * - Injects deduplicated `Cookie`, full `Authorization` (`SAPISIDHASH` / `1PHASH` / `3PHASH`),
 *   matching `Origin` (`www.youtube.com` or `music.youtube.com`), and `X-Goog-AuthUser: 0`.
 */
function createAuthorizedYoutubeFetch(cookieHeader: string): typeof fetch {
  return (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;

    const mergedHeaders = new Headers(
      input instanceof Request ? input.headers : undefined
    );
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => {
        mergedHeaders.set(key, value);
      });
    }

    const body = init?.body;
    let parsedUrl: URL | null = null;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      parsedUrl = null;
    }

    const hostname = parsedUrl?.hostname.toLowerCase() || '';
    const pathname = parsedUrl?.pathname || '';
    const isStaticAsset =
      pathname.startsWith('/s/player/') || pathname === '/iframe_api';
    const isAuthEligibleHost =
      Boolean(hostname) && AUTH_ALLOWED_YT_HOSTS.has(hostname) && !isStaticAsset;

    if (isAuthEligibleHost && !isMobileClientRequest(mergedHeaders, body)) {
      const origin =
        hostname === 'music.youtube.com'
          ? 'https://music.youtube.com'
          : 'https://www.youtube.com';
      mergedHeaders.set('Cookie', cookieHeader);
      const authHeader = buildYoutubeAuthorizationHeader(cookieHeader, origin);
      if (authHeader) {
        mergedHeaders.set('Authorization', authHeader);
      }
      mergedHeaders.set('Origin', origin);
      mergedHeaders.set('X-Origin', origin);
      mergedHeaders.set('X-Goog-AuthUser', '0');
    } else if (isMobileClientRequest(mergedHeaders, body) || isStaticAsset) {
      mergedHeaders.delete('Cookie');
      mergedHeaders.delete('Authorization');
      mergedHeaders.delete('X-Goog-AuthUser');
      mergedHeaders.delete('X-Goog-PageId');
    }

    const signal = init?.signal ?? AbortSignal.timeout(AUTH_INNERTUBE_FETCH_TIMEOUT_MS);
    const nextInit: RequestInit = {
      method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
      ...init,
      headers: mergedHeaders,
      signal,
    };

    return ytFetch(parsedUrl ? parsedUrl.toString() : rawUrl, nextInit, { useProxy: false });
  };
}

async function readResponseTextPrefix(res: Response, maxBytes: number, stopPredicate?: (text: string) => boolean): Promise<string> {
  if (!res.body) {
    return (await res.text()).slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let totalBytes = 0;
  let text = '';
  try {
    while (totalBytes < maxBytes) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const remaining = maxBytes - totalBytes;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      totalBytes += slice.byteLength;
      text += decoder.decode(slice, { stream: true });
      if (stopPredicate?.(text)) {
        break;
      }
    }
    text += decoder.decode();
    return text;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

async function fetchAuthSessionMetaOnce(
  cookieHeader: string,
  cookieFingerprint: string
): Promise<{ entry: AuthSessionMetaEntry; cacheable: boolean }> {
  const origin = 'https://www.youtube.com';
  const authHeader = buildYoutubeAuthorizationHeader(cookieHeader, origin);
  const baseHeaders: Record<string, string> = {
    'User-Agent': DEFAULT_USER_AGENT,
    'Accept-Language': 'en-US,en;q=0.9',
    Cookie: cookieHeader,
    Origin: origin,
    'X-Goog-AuthUser': '0',
    ...(authHeader ? { Authorization: authHeader } : {}),
  };

  let dataSyncId: string | null = null;
  let visitorData: string | null = null;
  let sawOkResponse = false;

  const extractFromSnippet = (snippet: string): void => {
    if (!dataSyncId) {
      const dsidMatch = snippet.match(/"DATASYNC_ID"\s*:\s*"((?:[^"\\]|\\.)+)"/);
      if (dsidMatch?.[1]) {
        dataSyncId = extractDataSyncIdPrefix(decodeJsonStringEscapes(dsidMatch[1]));
      }
    }
    if (!visitorData) {
      const vdMatch =
        snippet.match(/"VISITOR_DATA"\s*:\s*"((?:[^"\\]|\\.)+)"/) ||
        snippet.match(/"visitorData"\s*:\s*"((?:[^"\\]|\\.)+)"/);
      if (vdMatch?.[1]) {
        const decoded = decodeJsonStringEscapes(vdMatch[1]).trim();
        if (decoded) visitorData = decoded;
      }
    }
  };

  try {
    const res = await ytFetch(
      `${origin}/`,
      {
        method: 'GET',
        headers: {
          ...baseHeaders,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(AUTH_SESSION_META_TIMEOUT_MS),
      },
      { useProxy: false }
    );
    if (res.ok) {
      sawOkResponse = true;
      const headChunk = await readResponseTextPrefix(
        res,
        AUTH_SESSION_META_MAX_BYTES,
        (acc) => {
          extractFromSnippet(acc);
          if (dataSyncId && visitorData) return true;
          return Boolean(visitorData && acc.includes('</head>'));
        }
      );
      extractFromSnippet(headChunk);
    } else {
      void res.body?.cancel().catch(() => {});
    }
  } catch {
    // Fall through to lightweight fallback / caller fallback
  }

  // Lightweight JSON fallback for dataSyncId if homepage <head> omitted DATASYNC_ID
  if (!dataSyncId && authHeader) {
    try {
      const swRes = await ytFetch(
        `${origin}/getAccountSwitcherEndpoint`,
        {
          method: 'GET',
          headers: {
            ...baseHeaders,
            Accept: 'application/json, text/plain, */*',
            Referer: `${origin}/`,
          },
          redirect: 'follow',
          signal: AbortSignal.timeout(AUTH_SESSION_META_SWITCHER_TIMEOUT_MS),
        },
        { useProxy: false }
      );
      if (swRes.ok) {
        sawOkResponse = true;
        const jsonPrefix = await readResponseTextPrefix(swRes, 128 * 1024, (acc) =>
          acc.includes('"datasyncIdToken"')
        );
        const tokenMatch = jsonPrefix.match(/"datasyncIdToken"\s*:\s*"((?:[^"\\]|\\.)+)"/);
        if (tokenMatch?.[1]) {
          dataSyncId = extractDataSyncIdPrefix(decodeJsonStringEscapes(tokenMatch[1]));
        }
      } else {
        void swRes.body?.cancel().catch(() => {});
      }
    } catch {
      // Non-fatal: bgutil will fall back to content_binding: videoId
    }
  }

  const now = Date.now();
  const ttl = dataSyncId
    ? AUTH_SESSION_META_TTL_MS
    : visitorData
      ? AUTH_SESSION_META_PARTIAL_TTL_MS
      : AUTH_SESSION_META_EMPTY_TTL_MS;

  return {
    entry: {
      dataSyncId,
      visitorData,
      cookieFingerprint,
      expiresAt: sawOkResponse ? now + ttl : 0,
    },
    cacheable: sawOkResponse,
  };
}

async function getAuthSessionMeta(
  slot: SelectedCookieSlot,
  signal?: AbortSignal
): Promise<AuthSessionMetaEntry> {
  const fingerprint = hashCookieHeader(slot.cookieHeader);
  const emptyEntry: AuthSessionMetaEntry = {
    dataSyncId: null,
    visitorData: null,
    cookieFingerprint: fingerprint,
    expiresAt: 0,
  };

  if (!slot.cookieHeader || signal?.aborted) {
    return emptyEntry;
  }

  const state = getYtState();
  const cached = state.authSessionMetaBySlot.get(slot.id);
  if (cached && cached.cookieFingerprint === fingerprint && Date.now() < cached.expiresAt) {
    return cached;
  }

  const inflightKey = `${slot.id}:${fingerprint}`;
  const existing = state.authSessionMetaInflight.get(inflightKey);
  if (existing) {
    return (await waitForNullableWithAbort(existing, signal)) ?? emptyEntry;
  }

  const job = (async (): Promise<AuthSessionMetaEntry> => {
    const { entry, cacheable } = await fetchAuthSessionMetaOnce(slot.cookieHeader, fingerprint);
    if (cacheable) {
      evictIfNeeded(state.authSessionMetaBySlot, 8);
      state.authSessionMetaBySlot.set(slot.id, entry);
    }
    return entry;
  })();

  job.catch(() => {});
  state.authSessionMetaInflight.set(inflightKey, job);
  job
    .finally(() => {
      if (state.authSessionMetaInflight.get(inflightKey) === job) {
        state.authSessionMetaInflight.delete(inflightKey);
      }
    })
    .catch(() => {});

  return (await waitForNullableWithAbort(job, signal)) ?? emptyEntry;
}

function enforceAuthInnertubeCapacity(state: MonolithYtState, maxAllowed: number): void {
  while (state.innertubeBySlot.size > maxAllowed) {
    const oldestKey = state.innertubeBySlot.keys().next().value;
    if (!oldestKey) break;
    state.innertubeBySlot.delete(oldestKey);
    state.innertubeCookieFingerprintBySlot.delete(oldestKey);
    if (state.innertubeReadySlotKey === oldestKey) {
      state.innertubeReadySlotKey = null;
    }
  }
}

async function waitForInnertubeInitLock(): Promise<void> {
  const state = getYtState();
  if (state.innertubeInitLock) {
    await state.innertubeInitLock.catch(() => {});
  }
}

async function getAnonInnertube(useProxy: boolean): Promise<Innertube> {
  const state = getYtState();
  if (state.anonInnertubePromise && state.anonInnertubeViaProxy === useProxy) {
    return state.anonInnertubePromise;
  }

  await waitForInnertubeInitLock();
  if (state.anonInnertubePromise && state.anonInnertubeViaProxy === useProxy) {
    return state.anonInnertubePromise;
  }

  const now = Date.now();
  if (state.anonInnertubeCooldownUntil > now) {
    const remSec = Math.max(1, Math.ceil((state.anonInnertubeCooldownUntil - now) / 1000));
    throw new Error(`Anonymous Innertube init cooldown active (${remSec}s remaining)`);
  }

  Log.setLevel(Log.Level.ERROR);

  const creationPromise = withInitTimeout(
    Innertube.create({
      client_type: ClientType.ANDROID_VR,
      fetch: (input, init) =>
        ytFetch(
          input,
          init?.signal
            ? init
            : { ...init, signal: AbortSignal.timeout(ANON_INNERTUBE_FETCH_TIMEOUT_MS) },
          { useProxy }
        ),
      retrieve_player: false,
      generate_session_locally: true,
    }),
    ANON_INNERTUBE_INIT_TIMEOUT_MS,
    'Anonymous ANDROID_VR Innertube init'
  ).then(
    (yt) => {
      if (state.anonInnertubePromise === creationPromise) {
        state.anonInnertubeReady = true;
        state.anonInnertubeCooldownUntil = 0;
      }
      return yt;
    },
    (err) => {
      if (state.anonInnertubePromise === creationPromise) {
        state.anonInnertubePromise = null;
        state.anonInnertubeReady = false;
      }
      const errMsg = extractErrorMessage(err);
      if (useProxy && isProxyConnectionError(errMsg)) {
        recordProxyConnectFailure(errMsg);
      } else if (isAnonNetworkOrTimeoutError(err, errMsg)) {
        resetAnonSessionAndProxyAgent(useProxy);
        state.anonInnertubeCooldownUntil = Date.now() + INNERTUBE_INIT_FAILURE_COOLDOWN_MS;
      }
      throw err;
    }
  );

  creationPromise.catch(() => {});
  enforceAuthInnertubeCapacity(state, MAX_AUTH_INNERTUBE_INSTANCES);
  state.anonInnertubePromise = creationPromise;
  state.anonInnertubeReady = false;
  state.anonInnertubeViaProxy = useProxy;
  state.innertubeInitLock = creationPromise;
  creationPromise
    .finally(() => {
      if (state.innertubeInitLock === creationPromise) {
        state.innertubeInitLock = null;
      }
    })
    .catch(() => {});

  return creationPromise;
}

export async function getInnertube(
  slotOverride?: SelectedCookieSlot | null,
  sessionMetaOverride?: AuthSessionMetaEntry | null
): Promise<Innertube> {
  const state = getYtState();
  const slot = slotOverride !== undefined ? slotOverride : getFreshStickyCookieSlot();
  const slotKey = slot?.id || 'anonymous';
  const cookieHeader = slot?.cookieHeader || undefined;
  const cookieFingerprint = cookieHeader ? hashCookieHeader(cookieHeader) : '';

  const existing = state.innertubeBySlot.get(slotKey);
  const existingFp = state.innertubeCookieFingerprintBySlot.get(slotKey) || '';
  if (existing && existingFp === cookieFingerprint) {
    return existing;
  }
  if (existing && existingFp !== cookieFingerprint) {
    state.innertubeBySlot.delete(slotKey);
    state.innertubeCookieFingerprintBySlot.delete(slotKey);
    if (state.innertubeReadySlotKey === slotKey) {
      state.innertubeReadySlotKey = null;
    }
  }

  // Global init lock: never run more than 1 Innertube.create concurrently on 1/8 OCPU
  await waitForInnertubeInitLock();
  const afterWait = state.innertubeBySlot.get(slotKey);
  const afterWaitFp = state.innertubeCookieFingerprintBySlot.get(slotKey) || '';
  if (afterWait && afterWaitFp === cookieFingerprint) {
    return afterWait;
  }

  const now = Date.now();
  if (state.innertubeInitCooldownUntil > now) {
    const remSec = Math.max(1, Math.ceil((state.innertubeInitCooldownUntil - now) / 1000));
    throw new Error(`Innertube init cooldown active (${remSec}s remaining)`);
  }

  // Resolve real authenticated visitorData before creating session so we never pair a random
  // locally-generated visitorData with a real logged-in cookie session.
  const sessionMeta =
    slot && cookieHeader
      ? (sessionMetaOverride ?? (await getAuthSessionMeta(slot)))
      : null;
  const hasRealVisitorData = Boolean(sessionMeta?.visitorData);

  Log.setLevel(Log.Level.ERROR);
  ensureYoutubeJsEvaluator();

  const creationPromise = withInitTimeout(
    Innertube.create({
      cookie: cookieHeader,
      visitor_data: sessionMeta?.visitorData || undefined,
      user_agent: DEFAULT_USER_AGENT,
      fetch: cookieHeader ? createAuthorizedYoutubeFetch(cookieHeader) : undefined,
      retrieve_player: true,
      retrieve_innertube_config: false,
      generate_session_locally: cookieHeader ? hasRealVisitorData : true,
    }),
    INNERTUBE_PLAYER_INIT_TIMEOUT_MS,
    'Innertube init'
  ).then(
    (yt) => {
      if (state.innertubeBySlot.get(slotKey) === creationPromise) {
        state.innertubeReadySlotKey = slotKey;
        state.innertubeInitCooldownUntil = 0;
        const exported = yt.session.player?.data?.exported || [];
        const playerId = yt.session.player?.player_id || 'none';
        const sts = yt.session.player?.signature_timestamp || 0;
        if (!exported.includes('nsigFunction')) {
          console.warn(
            `[YT RESOLVER] Innertube player initialized WITHOUT nsigFunction (slot=${slotKey}, playerId=${playerId}, sts=${sts}, exported=${exported.join(',') || 'none'})`
          );
        } else {
          console.log(
            `[YT RESOLVER] Innertube player ready (slot=${slotKey}, playerId=${playerId}, sts=${sts}, exported=${exported.join(',')})`
          );
        }
      }
      return yt;
    },
    (err) => {
      if (state.innertubeBySlot.get(slotKey) === creationPromise) {
        state.innertubeBySlot.delete(slotKey);
        state.innertubeCookieFingerprintBySlot.delete(slotKey);
      }
      if (state.innertubeReadySlotKey === slotKey) {
        state.innertubeReadySlotKey = null;
      }
      const errMsg = extractErrorMessage(err);
      const lower = errMsg.toLowerCase();
      if (
        isTransientNetworkError(errMsg) ||
        lower.includes('timed out') ||
        lower.includes('timeout')
      ) {
        state.innertubeInitCooldownUntil = Date.now() + INNERTUBE_INIT_FAILURE_COOLDOWN_MS;
      }
      throw err;
    }
  );

  // Attach silent handler before caching to prevent unhandledRejection when callers abort/detach
  creationPromise.catch(() => {});

  // Keep strictly at most 1 authorized base.js parser (+ 1 anonymous ANDROID_VR <= MAX_INNERTUBE_INSTANCES = 2)
  enforceAuthInnertubeCapacity(state, MAX_AUTH_INNERTUBE_INSTANCES - 1);

  state.innertubeBySlot.set(slotKey, creationPromise);
  state.innertubeCookieFingerprintBySlot.set(slotKey, cookieFingerprint);
  state.innertubeInitLock = creationPromise;
  creationPromise
    .finally(() => {
      if (state.innertubeInitLock === creationPromise) {
        state.innertubeInitLock = null;
      }
    })
    .catch(() => {});

  return creationPromise;
}

const BGUTIL_ALERT_COOLDOWN_MS = 20 * 60 * 1000;
const TRANSIENT_RETRY_DELAY_MS = 350;
const YTDLP_TRANSIENT_RETRY_DELAY_MS = 450;

/**
 * Extract full error text including nested undici/Node `cause` (code + message),
 * so errors like `TypeError: fetch failed` -> cause `UND_ERR_SOCKET: other side closed`
 * are classified accurately.
 */
function extractErrorMessage(err: unknown): string {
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

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<boolean> {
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

function recordBgutilFailureAndMaybeAlert(potBaseUrl: string, detail: string): void {
  const state = getYtState();
  state.consecutiveBgutilFailures += 1;
  if (state.consecutiveBgutilFailures < BGUTIL_ALERT_CONSECUTIVE_THRESHOLD) {
    return;
  }
  const msg =
    `⚠️ MONOLITH Node: bgutil-provider недоступен (${potBaseUrl})\n` +
    `Подряд неудачных попыток: ${state.consecutiveBgutilFailures}\n` +
    `Причина: ${detail.slice(0, 180)}\n` +
    `PO-токены временно не выдаются, возможна деградация стримов YouTube.`;
  void notifyTelegramAlert('bgutil_down', msg, BGUTIL_ALERT_COOLDOWN_MS);
}

function getCachedPoToken(videoId: string): string | null {
  const { poTokenCache } = getYtState();
  const entry = poTokenCache.get(videoId);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    poTokenCache.delete(videoId);
    return null;
  }
  // Refresh LRU recency
  poTokenCache.delete(videoId);
  poTokenCache.set(videoId, entry);
  return entry.token;
}

function setCachedPoToken(videoId: string, token: string): void {
  const { poTokenCache } = getYtState();
  if (poTokenCache.has(videoId)) {
    poTokenCache.delete(videoId);
  }
  evictIfNeeded(poTokenCache, MAX_POT_CACHE_ENTRIES);
  poTokenCache.set(videoId, {
    token,
    expiresAt: Date.now() + POT_CACHE_TTL_MS,
  });
}

async function acquirePotSlot(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new Error('Request aborted before PO-token semaphore');
  }
  const state = getYtState();
  if (state.potActiveCount < MAX_CONCURRENT_POT_REQUESTS) {
    state.potActiveCount += 1;
    return;
  }
  if (state.potQueue.length >= MAX_POT_QUEUE) {
    throw new Error('PO-token semaphore queue is full');
  }

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(waitTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const waiter: PotSemaphoreWaiter = {
      resolve: () => {
        if (settled) {
          releasePotSlot();
          return;
        }
        settled = true;
        cleanup();
        resolve();
      },
      reject: (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      },
    };
    const removeFromQueue = () => {
      const idx = state.potQueue.indexOf(waiter);
      if (idx !== -1) state.potQueue.splice(idx, 1);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      removeFromQueue();
      reject(new Error('Request aborted while waiting for PO-token slot'));
    };
    const waitTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      removeFromQueue();
      reject(new Error(`PO-token slot wait timed out after ${POT_WAIT_TIMEOUT_MS}ms`));
    }, POT_WAIT_TIMEOUT_MS);
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    state.potQueue.push(waiter);
  });
}

function releasePotSlot(): void {
  const state = getYtState();
  const next = state.potQueue.shift();
  if (next) {
    next.resolve();
    return;
  }
  state.potActiveCount = Math.max(0, state.potActiveCount - 1);
}

function isRetryablePotError(detail: string): boolean {
  const lower = detail.toLowerCase();
  return (
    lower.includes('econnrefused') ||
    lower.includes('und_err_socket') ||
    lower.includes('other side closed') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('fetch failed') ||
    lower.includes('socket hang up')
  );
}

async function fetchPoTokenOnce(
  contentBinding: string,
  potBaseUrl: string,
  signal?: AbortSignal
): Promise<{ token: string | null; retryable: boolean; aborted: boolean; detail: string }> {
  if (signal?.aborted) {
    return { token: null, retryable: false, aborted: true, detail: 'aborted' };
  }

  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort();
  if (signal) {
    signal.addEventListener('abort', onCallerAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, POT_TIMEOUT_MS);

  try {
    const res = await fetch(`${potBaseUrl}/get_pot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content_binding: contentBinding }),
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        token: null,
        retryable: res.status >= 500 || res.status === 429,
        aborted: false,
        detail: `HTTP ${res.status}`,
      };
    }

    const data = (await res.json()) as { poToken?: string; po_token?: string };
    const token = data?.poToken || data?.po_token;
    if (typeof token === 'string' && token.length > 0) {
      return { token, retryable: false, aborted: false, detail: '' };
    }
    return { token: null, retryable: false, aborted: false, detail: 'Empty poToken payload' };
  } catch (err) {
    if (signal?.aborted && !timedOut) {
      return { token: null, retryable: false, aborted: true, detail: 'aborted' };
    }
    const detail = timedOut
      ? `Timeout after ${Math.round(POT_TIMEOUT_MS / 1000)}s`
      : extractErrorMessage(err) || 'Connection failed';
    return {
      token: null,
      retryable: timedOut || isRetryablePotError(detail),
      aborted: false,
      detail,
    };
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener('abort', onCallerAbort);
    }
  }
}

function waitForNullableWithAbort<T>(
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

function waitForNullableWithTimeoutAndAbort<T>(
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

async function fetchPoToken(
  contentBinding: string,
  potBaseUrl: string,
  signal?: AbortSignal,
  cachePrefix = ''
): Promise<string | null> {
  if (!contentBinding || signal?.aborted) return null;

  const cacheKey = cachePrefix ? `${cachePrefix}${contentBinding}` : contentBinding;

  // 1. In-memory PO-token cache (25-minute TTL)
  const cached = getCachedPoToken(cacheKey);
  if (cached) return cached;

  // 2. In-flight deduplication per binding (bounded by 10s total wait timeout)
  const state = getYtState();
  const existing = state.poTokenInflight.get(cacheKey);
  if (existing) {
    return waitForNullableWithTimeoutAndAbort(existing, POT_WAIT_TIMEOUT_MS, signal);
  }

  const job = (async (): Promise<string | null> => {
    try {
      await acquirePotSlot();
    } catch {
      return null;
    }

    try {
      let lastDetail = 'Connection failed';
      for (let attempt = 0; attempt < 2; attempt++) {
        const res = await fetchPoTokenOnce(contentBinding, potBaseUrl);
        if (res.aborted) {
          return null;
        }
        if (res.token) {
          state.consecutiveBgutilFailures = 0;
          setCachedPoToken(cacheKey, res.token);
          return res.token;
        }
        lastDetail = res.detail;
        if (attempt === 0 && res.retryable) {
          const ok = await sleepWithAbort(POT_RETRY_DELAY_MS);
          if (!ok) return null;
          continue;
        }
        break;
      }

      recordBgutilFailureAndMaybeAlert(potBaseUrl, lastDetail);
      return null;
    } finally {
      releasePotSlot();
    }
  })();

  job.catch(() => {});
  state.poTokenInflight.set(cacheKey, job);
  job
    .finally(() => {
      if (state.poTokenInflight.get(cacheKey) === job) {
        state.poTokenInflight.delete(cacheKey);
      }
    })
    .catch(() => {});

  return waitForNullableWithTimeoutAndAbort(job, POT_WAIT_TIMEOUT_MS, signal);
}

function inferMimeAndExt(rawMime?: string, extHint?: string): { mimeType: string; ext: string } {
  const cleanMime = rawMime?.split(';')[0]?.trim().toLowerCase() || '';
  const hint = extHint?.trim().toLowerCase() || '';

  if (cleanMime.includes('mp4') || cleanMime.includes('m4a') || hint === 'm4a' || hint === 'mp4') {
    return { mimeType: 'audio/mp4', ext: 'm4a' };
  }
  if (cleanMime.includes('opus') || hint === 'opus') {
    return { mimeType: 'audio/opus', ext: 'opus' };
  }
  if (cleanMime.includes('mpeg') || hint === 'mp3') {
    return { mimeType: 'audio/mpeg', ext: 'mp3' };
  }
  return { mimeType: 'audio/webm', ext: 'webm' };
}

function setPoTokenOnUrl(rawUrl: string, poToken: string | null): string {
  if (!poToken) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    parsed.searchParams.set('pot', poToken);
    return parsed.toString();
  } catch {
    const stripped = rawUrl.replace(/([?&])pot=[^&]*&?/g, '$1').replace(/[?&]$/, '');
    return `${stripped}${stripped.includes('?') ? '&' : '?'}pot=${encodeURIComponent(poToken)}`;
  }
}

function appendPoTokenIfMissing(rawUrl: string, poToken: string | null): string {
  if (!poToken) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    const existing = parsed.searchParams.get('pot');
    if (!existing) {
      parsed.searchParams.set('pot', poToken);
    }
    return parsed.toString();
  } catch {
    return rawUrl.includes('pot=')
      ? rawUrl
      : `${rawUrl}${rawUrl.includes('?') ? '&' : '?'}pot=${encodeURIComponent(poToken)}`;
  }
}

function isPlayableHttpAudioUrl(rawUrl?: string | null): rawUrl is string {
  return Boolean(
    rawUrl &&
      rawUrl.startsWith('http') &&
      !rawUrl.includes('.m3u8') &&
      !rawUrl.includes('/manifest/hls')
  );
}

function getInvalidAudioStreamUrlReason(rawUrl?: string | null): string | null {
  if (!isPlayableHttpAudioUrl(rawUrl)) return 'non_playable_url';
  if (rawUrl.includes('sabr=1')) return 'sabr=1';
  if (rawUrl.includes('enhanced_except_')) return 'enhanced_except_';
  try {
    const parsed = new URL(rawUrl);
    if (parsed.searchParams.get('sabr') === '1') return 'sabr=1';
    const nParam = parsed.searchParams.get('n');
    if (nParam && nParam.includes('enhanced_except_')) return 'enhanced_except_';
  } catch {
    return 'malformed_url';
  }
  return null;
}

function rawFormatLooksSabr(format: {
  url?: string;
  signature_cipher?: string;
  cipher?: string;
}): boolean {
  const combined = `${format.url || ''}|${format.signature_cipher || ''}|${format.cipher || ''}`;
  return combined.includes('sabr=1') || combined.includes('sabr%3D1') || combined.includes('sabr%3d1');
}

function extractRawFormatNParam(format: {
  url?: string;
  signature_cipher?: string;
  cipher?: string;
}): string | null {
  try {
    if (format.url) {
      const n = new URL(format.url).searchParams.get('n');
      if (n) return n;
    }
    const cipherRaw = format.signature_cipher || format.cipher;
    if (cipherRaw) {
      const embeddedUrl = new URLSearchParams(cipherRaw).get('url');
      if (embeddedUrl) {
        const n = new URL(embeddedUrl).searchParams.get('n');
        if (n) return n;
      }
    }
  } catch {
    // Ignore malformed raw URL here; validation rejects it below
  }
  return null;
}

type NDecipherStatus = 'deciphered' | 'unchanged';

interface DecipherFormatOptions {
  /** Must be `true` for all Layer 2 web/TV clients (WEB_CREATOR, WEB, TV). */
  forceDecipher?: boolean;
  videoId?: string;
  client?: string;
  /** Strictly restrict selection to audio/mp4 (m4a / AAC) for iOS/Safari compatibility. */
  preferMp4?: boolean;
}

async function decipherFormatUrl(
  format: ReturnType<Awaited<ReturnType<Innertube['getBasicInfo']>>['chooseFormat']>,
  player: Innertube['session']['player'],
  options?: DecipherFormatOptions
): Promise<{ url: string; reason?: string; nStatus: NDecipherStatus }> {
  const forceDecipher = Boolean(options?.forceDecipher);
  const logTag = `${options?.videoId || 'unknown'}${options?.client ? ` (${options.client})` : ''}`;

  // Skipping decipher() is permitted ONLY for Layer 1 mobile ANDROID_VR (forceDecipher === false)
  if (!player) {
    if (forceDecipher) {
      console.warn(
        `[YT RESOLVER] Layer 2 n-decipher failed for ${logTag}: missing player instance`
      );
      return { url: '', reason: 'missing_player', nStatus: 'unchanged' };
    }
    const invalid = getInvalidAudioStreamUrlReason(format.url);
    return !invalid && format.url
      ? { url: format.url, nStatus: 'unchanged' }
      : { url: '', reason: invalid || 'missing_url', nStatus: 'unchanged' };
  }

  const nBefore = extractRawFormatNParam(format);

  // For Layer 2 web clients (WEB_CREATOR, WEB, TV), ALWAYS invoke `format.decipher(player)`
  // even when direct `format.url` is present so `n=` and `cver=` are never left raw/throttled.
  try {
    const deciphered = await format.decipher(player);
    let nAfter: string | null = null;
    try {
      nAfter = new URL(deciphered).searchParams.get('n');
    } catch {
      console.warn(
        `[YT RESOLVER] Layer 2 n-decipher failed for ${logTag}: malformed_url after decipher`
      );
      return { url: '', reason: 'malformed_url', nStatus: 'unchanged' };
    }

    if (nBefore) {
      if (!nAfter) {
        console.warn(
          `[YT RESOLVER] Layer 2 n-decipher failed for ${logTag}: missing_n_param (nBefore=${nBefore}, nAfter=null)`
        );
        return { url: '', reason: 'missing_n_param', nStatus: 'unchanged' };
      }
      if (nAfter.startsWith('enhanced_except_') || nAfter.includes('enhanced_except_')) {
        console.warn(
          `[YT RESOLVER] Layer 2 n-decipher failed for ${logTag}: enhanced_except_ (nBefore=${nBefore}, nAfter=${nAfter})`
        );
        return { url: '', reason: 'enhanced_except_', nStatus: 'unchanged' };
      }
      if (nAfter === nBefore) {
        console.warn(
          `[YT RESOLVER] Layer 2 n-decipher failed for ${logTag}: nBefore === nAfter (${nBefore})`
        );
        return { url: '', reason: 'unchanged_n_param', nStatus: 'unchanged' };
      }
    }

    const invalid = getInvalidAudioStreamUrlReason(deciphered);
    if (invalid) {
      if (invalid === 'enhanced_except_') {
        console.warn(
          `[YT RESOLVER] Layer 2 n-decipher failed for ${logTag}: enhanced_except_ in URL`
        );
      }
      return { url: '', reason: invalid, nStatus: 'unchanged' };
    }

    const nStatus: NDecipherStatus =
      nBefore && nAfter && nAfter !== nBefore ? 'deciphered' : 'unchanged';
    return { url: deciphered, nStatus };
  } catch (err) {
    const errMsg = extractErrorMessage(err);
    console.warn(`[YT RESOLVER] Layer 2 n-decipher failed for ${logTag}: ${errMsg}`);
    return { url: '', reason: errMsg, nStatus: 'unchanged' };
  }
}

interface PickAudioFormatResult {
  hit: {
    format: ReturnType<Awaited<ReturnType<Innertube['getBasicInfo']>>['chooseFormat']>;
    url: string;
    nStatus: NDecipherStatus;
  } | null;
  sawEnhancedExcept: boolean;
  sawBadNParam: boolean;
  sawSabr: boolean;
  lastError?: string;
}

async function pickAndDecipherAudioFormat(
  info: Awaited<ReturnType<Innertube['getBasicInfo']>>,
  player: Innertube['session']['player'],
  quality: YtStreamQuality,
  options?: DecipherFormatOptions
): Promise<PickAudioFormatResult> {
  type AudioFormat = ReturnType<Awaited<ReturnType<Innertube['getBasicInfo']>>['chooseFormat']>;
  const targetQuality = quality === 'low' ? 'bestefficiency' : 'best';
  const tried = new Set<AudioFormat>();
  let sawEnhancedExcept = false;
  let sawBadNParam = false;
  let sawSabr = false;
  let lastError: string | undefined;

  const tryFormat = async (
    candidate: AudioFormat | null | undefined
  ): Promise<{ format: AudioFormat; url: string; nStatus: NDecipherStatus } | null> => {
    if (!candidate || tried.has(candidate)) return null;
    tried.add(candidate);
    if (!candidate.url && !candidate.signature_cipher && !candidate.cipher) {
      return null;
    }
    if (candidate.has_video && candidate.mime_type?.toLowerCase().startsWith('video/')) {
      return null;
    }
    if (options?.preferMp4) {
      const candidateMime = (candidate.mime_type || '').toLowerCase();
      if (!candidateMime.includes('mp4') || candidateMime.includes('opus')) {
        return null;
      }
    }
    if (rawFormatLooksSabr(candidate)) {
      sawSabr = true;
      return null;
    }
    const res = await decipherFormatUrl(candidate, player, options);
    if (res.url) {
      return { format: candidate, url: res.url, nStatus: res.nStatus };
    }
    if (res.reason === 'sabr=1') {
      sawSabr = true;
    } else if (res.reason === 'enhanced_except_') {
      sawEnhancedExcept = true;
      sawBadNParam = true;
      lastError = 'enhanced_except_';
    } else if (
      res.reason === 'missing_n_param' ||
      res.reason === 'unchanged_n_param' ||
      res.reason === 'missing_player'
    ) {
      sawBadNParam = true;
      lastError = res.reason;
    } else if (res.reason) {
      lastError = res.reason;
    }
    return null;
  };

  // 1. Prefer widely compatible non-SABR audio containers (strictly mp4 only when preferMp4 is set for iOS/Safari)
  // On iOS/Safari, never let chooseFormat(quality='bestefficiency') select HE-AAC itag 139 (mp4a.40.5, 22kHz),
  // which causes 2x duration inflation in AppleCoreMedia; prefer AAC-LC itag 140 (mp4a.40.2, 44.1kHz).
  const preferredContainers = options?.preferMp4
    ? (['mp4'] as const)
    : (['mp4', 'webm', 'any'] as const);
  for (const preferredFmt of preferredContainers) {
    try {
      const candidate = info.chooseFormat({
        type: 'audio',
        quality: options?.preferMp4 ? 'best' : targetQuality,
        format: preferredFmt,
      });
      if (candidate?.is_type_otf) continue;
      if (
        options?.preferMp4 &&
        (candidate?.itag === 139 || (candidate?.mime_type || '').toLowerCase().includes('mp4a.40.5'))
      ) {
        continue;
      }
      const hit = await tryFormat(candidate);
      if (hit) return { hit, sawEnhancedExcept, sawBadNParam, sawSabr };
      if (sawBadNParam) {
        return { hit: null, sawEnhancedExcept, sawBadNParam, sawSabr, lastError };
      }
    } catch {
      // Try next container
    }
  }

  // 2. Direct scan fallback over adaptive_formats + formats (prioritizing non-SABR, non-OTF, itag 140 / 251 / audio-only)
  const allFormats = [
    ...(info.streaming_data?.adaptive_formats || []),
    ...(info.streaming_data?.formats || []),
  ].filter(
    (f): f is AudioFormat =>
      Boolean(f && f.has_audio && (f.url || f.signature_cipher || f.cipher))
  );

  if (allFormats.length === 0) {
    return { hit: null, sawEnhancedExcept, sawBadNParam, sawSabr, lastError };
  }

  const audioOnly = allFormats.filter((f) => !f.has_video);
  const nonSabrAudio = (audioOnly.length > 0 ? audioOnly : allFormats).filter((f) => {
    if (rawFormatLooksSabr(f)) {
      sawSabr = true;
      return false;
    }
    return true;
  });
  if (nonSabrAudio.length === 0) {
    return { hit: null, sawEnhancedExcept, sawBadNParam, sawSabr: true, lastError: 'sabr=1' };
  }

  const compatibleAudio = options?.preferMp4
    ? nonSabrAudio.filter((f) => {
        const mime = (f.mime_type || '').toLowerCase();
        return mime.includes('mp4') && !mime.includes('opus');
      })
    : nonSabrAudio;
  if (compatibleAudio.length === 0) {
    return {
      hit: null,
      sawEnhancedExcept,
      sawBadNParam,
      sawSabr,
      lastError: options?.preferMp4 ? 'no_mp4_audio_format' : lastError,
    };
  }

  const nonOtf = compatibleAudio.filter((f) => !f.is_type_otf);
  const pool = nonOtf.length > 0 ? nonOtf : compatibleAudio;
  // For iOS/Safari (preferMp4), strictly prioritize standard AAC-LC 44.1kHz (itag 140 / 141) over HE-AAC 139
  const preferredItags = options?.preferMp4
    ? [140, 141, 139]
    : quality === 'low'
    ? [249, 250, 139, 140, 251]
    : [140, 251, 250, 249];

  pool.sort((a, b) => {
    // Prefer direct URLs over ciphered formats when audio preference is equal
    const aOrig = a.is_dubbed ? 1 : 0;
    const bOrig = b.is_dubbed ? 1 : 0;
    if (aOrig !== bOrig) return aOrig - bOrig;

    if (options?.preferMp4) {
      const aHeAac = a.itag === 139 || (a.mime_type || '').toLowerCase().includes('mp4a.40.5') ? 1 : 0;
      const bHeAac = b.itag === 139 || (b.mime_type || '').toLowerCase().includes('mp4a.40.5') ? 1 : 0;
      if (aHeAac !== bHeAac) return aHeAac - bHeAac;
    }

    const aPref = preferredItags.indexOf(a.itag);
    const bPref = preferredItags.indexOf(b.itag);
    if (aPref !== -1 || bPref !== -1) {
      if (aPref === -1) return 1;
      if (bPref === -1) return -1;
      if (aPref !== bPref) return aPref - bPref;
    }
    const aDirect = a.url && !a.signature_cipher && !a.cipher ? 0 : 1;
    const bDirect = b.url && !b.signature_cipher && !b.cipher ? 0 : 1;
    if (aDirect !== bDirect) return aDirect - bDirect;
    return quality === 'low'
      ? (a.bitrate || 0) - (b.bitrate || 0)
      : (b.bitrate || 0) - (a.bitrate || 0);
  });

  for (const candidate of pool.slice(0, 6)) {
    const hit = await tryFormat(candidate);
    if (hit) return { hit, sawEnhancedExcept, sawBadNParam, sawSabr };
    if (sawBadNParam) {
      return { hit: null, sawEnhancedExcept, sawBadNParam, sawSabr, lastError };
    }
  }

  return { hit: null, sawEnhancedExcept, sawBadNParam, sawSabr, lastError };
}

/**
 * Single source of truth for upstream `googlevideo.com` request headers shared by
 * Layer 2 probe AND `/api/music/stream` proxy so both send byte-for-byte identical
 * allowlisted headers (never leaking Cookie, Authorization, or arbitrary browser headers).
 */
export function buildYtUpstreamRequestHeaders(
  streamHeaders?: Record<string, string> | null,
  rangeHeader?: string | null
): Record<string, string> {
  const result: Record<string, string> = {
    'User-Agent': DEFAULT_USER_AGENT,
    Accept: '*/*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Accept-Encoding': 'identity',
  };
  if (streamHeaders) {
    for (const [k, v] of Object.entries(streamHeaders)) {
      if (typeof v !== 'string') continue;
      const cleanVal = v.replace(/[\r\n]+/g, ' ').trim();
      if (!cleanVal) continue;
      const lower = k.trim().toLowerCase();
      if (lower === 'user-agent') result['User-Agent'] = cleanVal;
      else if (lower === 'accept') result['Accept'] = cleanVal;
      else if (lower === 'accept-language') result['Accept-Language'] = cleanVal;
      else if (lower === 'origin') result['Origin'] = cleanVal;
      else if (lower === 'referer') result['Referer'] = cleanVal;
      else if (lower === 'accept-encoding') result['Accept-Encoding'] = 'identity';
    }
  }
  const cleanRange = rangeHeader?.replace(/[\r\n]+/g, ' ').trim();
  if (cleanRange) {
    result['Range'] = cleanRange;
  }
  return result;
}

function buildAuthStreamHeaders(client: Types.InnerTubeClient): Record<string, string> {
  if (client === 'TV') {
    return buildYtUpstreamRequestHeaders({
      'User-Agent': TV_USER_AGENT,
      Accept: '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Accept-Encoding': 'identity',
      Origin: 'https://www.youtube.com',
      Referer: 'https://www.youtube.com/tv',
    });
  }
  return buildYtUpstreamRequestHeaders({
    'User-Agent': DEFAULT_USER_AGENT,
    Accept: '*/*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Accept-Encoding': 'identity',
    Origin: 'https://www.youtube.com',
    Referer: 'https://www.youtube.com/',
  });
}

const INITIAL_UPSTREAM_RANGE_BYTES = 524_288; // 512 KB for start === 0 (fast first-audio TTFB)
const MAX_UPSTREAM_RANGE_BYTES = 1_048_576; // 1 MB hard cap per closed upstream Range request
// 1 KB right past YouTube's 512 KB GVS PO-token enforcement boundary (`0:32` threshold)
const POT_THRESHOLD_PROBE_RANGE = `bytes=${INITIAL_UPSTREAM_RANGE_BYTES}-${INITIAL_UPSTREAM_RANGE_BYTES + 1023}`; // bytes=524288-525311
const SHORT_TRACK_PROBE_RANGE = 'bytes=0-1023';

/**
 * Clamp open-ended (`bytes=<start>-`) or oversized (`> 1 MB`) Range headers into closed
 * byte ranges so `googlevideo.com` responds with fast `206 Partial Content` instead of
 * rejecting open-ended `bytes=0-` with `HTTP 403`.
 *
 * - `bytes=0-`            -> `bytes=0-524287` (512 KB)
 * - `bytes=<start>-` (>0) -> `bytes=<start>-<start + 1048575>` (1 MB)
 * - `bytes=<s>-<e>` (>1M) -> `bytes=<s>-<s + 1048575>` (1 MB)
 * - smaller closed ranges -> preserved as-is (e.g. Safari `bytes=0-1`, `bytes=0-524287`)
 * - `null` / empty        -> `null`
 */
export function clampYtUpstreamRangeHeader(clientRange: string | null | undefined): string | null {
  const trimmed = clientRange?.replace(/[\r\n]+/g, ' ').trim();
  if (!trimmed) return null;

  const openMatch = trimmed.match(/^bytes\s*=\s*(\d+)\s*-\s*$/i);
  if (openMatch) {
    const start = Number.parseInt(openMatch[1], 10);
    if (!Number.isSafeInteger(start) || start < 0) return trimmed;
    const end =
      start === 0
        ? INITIAL_UPSTREAM_RANGE_BYTES - 1
        : start + MAX_UPSTREAM_RANGE_BYTES - 1;
    return `bytes=${start}-${end}`;
  }

  const closedMatch = trimmed.match(/^bytes\s*=\s*(\d+)\s*-\s*(\d+)\s*$/i);
  if (closedMatch) {
    const start = Number.parseInt(closedMatch[1], 10);
    const end = Number.parseInt(closedMatch[2], 10);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
      return trimmed;
    }
    if (end - start + 1 > MAX_UPSTREAM_RANGE_BYTES) {
      return `bytes=${start}-${start + MAX_UPSTREAM_RANGE_BYTES - 1}`;
    }
    return `bytes=${start}-${end}`;
  }

  return trimmed;
}

function parseTotalBytesFromContentRange(header: string | null): number | null {
  if (!header) return null;
  const match = header.match(/\/(\d+)$/);
  if (!match?.[1]) return null;
  const total = Number.parseInt(match[1], 10);
  return Number.isFinite(total) && total > 0 ? total : null;
}

async function runSingleAudioProbe(
  url: string,
  headers: Record<string, string>,
  rangeHeader: string | null,
  signal?: AbortSignal
): Promise<{
  ok: boolean;
  status: number;
  totalBytes: number | null;
  aborted?: boolean;
  reason?: string;
}> {
  if (signal?.aborted) {
    return { ok: false, status: 0, totalBytes: null, aborted: true, reason: 'aborted' };
  }

  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort();
  if (signal) {
    signal.addEventListener('abort', onCallerAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, AUTH_STREAM_PROBE_TIMEOUT_MS);

  try {
    const res = await ytFetch(
      url,
      {
        method: 'GET',
        headers: buildYtUpstreamRequestHeaders(headers, rangeHeader),
        redirect: 'follow',
        signal: controller.signal,
      },
      { useProxy: false }
    );

    const totalBytes = parseTotalBytesFromContentRange(res.headers.get('content-range'));
    const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const contentLengthRaw = res.headers.get('content-length');

    // Immediately cancel response body after inspecting headers so probing closed ranges
    // (e.g. bytes=0-524287) never downloads unnecessary payload bytes.
    void res.body?.cancel().catch(() => {});

    if (res.status !== 206 && res.status !== 200) {
      return { ok: false, status: res.status, totalBytes, reason: `HTTP ${res.status}` };
    }

    if (!contentType || (!contentType.startsWith('audio/') && contentType !== 'application/octet-stream')) {
      return {
        ok: false,
        status: res.status,
        totalBytes,
        reason: `unexpected content-type ${contentType || 'missing'}`,
      };
    }

    if (contentLengthRaw !== null && Number(contentLengthRaw) === 0) {
      return { ok: false, status: res.status, totalBytes, reason: 'Content-Length: 0' };
    }

    return { ok: true, status: res.status, totalBytes };
  } catch (err) {
    if (signal?.aborted && !timedOut) {
      return { ok: false, status: 0, totalBytes: null, aborted: true, reason: 'aborted' };
    }
    return {
      ok: false,
      status: 0,
      totalBytes: null,
      reason: timedOut
        ? `probe timeout (${AUTH_STREAM_PROBE_TIMEOUT_MS}ms)`
        : extractErrorMessage(err),
    };
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener('abort', onCallerAbort);
    }
  }
}

/**
 * Single fast GET probe right past YouTube's 512 KB GVS PO-token verification boundary
 * (`Range: bytes=524288-525311`, 1 KB). Falls back once to `Range: bytes=0-1023` only
 * for short tracks (< 512 KB) that reply `416 Range Not Satisfiable`.
 * Body reading is canceled immediately after validating status and `Content-Type`.
 */
async function probeAudioStreamUrl(
  url: string,
  headers: Record<string, string>,
  signal?: AbortSignal
): Promise<{ ok: boolean; status: number; aborted?: boolean; reason?: string }> {
  const primary = await runSingleAudioProbe(url, headers, POT_THRESHOLD_PROBE_RANGE, signal);
  if (primary.ok) {
    return { ok: true, status: primary.status };
  }

  // Track shorter than 512 KB -> fallback once to the first 1 KB
  if (primary.status === 416) {
    const shortProbe = await runSingleAudioProbe(url, headers, SHORT_TRACK_PROBE_RANGE, signal);
    if (shortProbe.ok) {
      return { ok: true, status: shortProbe.status };
    }
    return {
      ok: false,
      status: shortProbe.status,
      aborted: shortProbe.aborted,
      reason: shortProbe.reason
        ? `${shortProbe.reason} [range=${SHORT_TRACK_PROBE_RANGE}, after 416 at 524288]`
        : undefined,
    };
  }

  return {
    ok: false,
    status: primary.status,
    aborted: primary.aborted,
    reason: primary.reason ? `${primary.reason} [range=${POT_THRESHOLD_PROBE_RANGE}]` : undefined,
  };
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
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

async function resolveViaAnonAndroidVr(
  videoId: string,
  quality: YtStreamQuality,
  useProxy: boolean,
  signal?: AbortSignal,
  preferMp4 = false
): Promise<DirectResolveOutcome> {
  const layerStart = Date.now();
  let sawTransientNetwork = false;

  try {
    if (signal?.aborted) {
      return { stream: null, unavailable: false };
    }
    let yt = await raceWithAbort(getAnonInnertube(useProxy), signal);

    let info: Awaited<ReturnType<Innertube['getBasicInfo']>> | null = null;
    for (let netTry = 0; netTry < 2; netTry++) {
      try {
        info = await raceWithAbort(yt.getBasicInfo(videoId), signal);
        break;
      } catch (clientErr) {
        if (signal?.aborted) {
          return { stream: null, unavailable: false };
        }
        const msg = extractErrorMessage(clientErr);
        if (useProxy && isProxyConnectionError(msg)) {
          resetAnonSessionAndProxyAgent(useProxy);
          recordProxyConnectFailure(msg);
          return { stream: null, unavailable: false, transientNetwork: true };
        }
        if (isAnonNetworkOrTimeoutError(clientErr, msg)) {
          sawTransientNetwork = true;
          const isTimeout = isAnonTimeoutOrAbortError(clientErr, msg);
          resetAnonSessionAndProxyAgent(useProxy);
          // Retry once on fast dead keep-alive socket drops (e.g. right after WARP restart) using a fresh ProxyAgent;
          // skip retry on a full 12s timeout so the request fails over immediately.
          if (netTry === 0 && !isTimeout) {
            const ok = await sleepWithAbort(TRANSIENT_RETRY_DELAY_MS, signal);
            if (!ok) return { stream: null, unavailable: false };
            yt = await raceWithAbort(getAnonInnertube(useProxy), signal);
            continue;
          }
          console.warn(
            `[YT RESOLVER] Anonymous ANDROID_VR ${useProxy ? '(WARP)' : '(direct)'} ${isTimeout ? 'timeout' : 'network error'} for ${videoId}:`,
            msg
          );
          return { stream: null, unavailable: false, transientNetwork: true };
        }
        if (isAnonIpBotBlockError(msg)) {
          recordAnonLoginRequiredHit();
          return { stream: null, unavailable: false, anonHitLoginRequired: true };
        }
        return {
          stream: null,
          unavailable: false,
          transientNetwork: sawTransientNetwork,
          anonHitLoginRequired: isAnonAuthGateError(msg),
        };
      }
    }

    if (!info) {
      return { stream: null, unavailable: false, transientNetwork: sawTransientNetwork };
    }

    if (isLiveInnertubeInfo(info)) {
      markYtVideoLive(videoId);
      return { stream: null, unavailable: false, isLive: true };
    }
    markYtVideoNonLive(videoId);

    const playStatus = info.playability_status as
      | { status?: string; reason?: string }
      | undefined;
    const statusReason = [playStatus?.status, playStatus?.reason]
      .filter((s): s is string => Boolean(s && s !== 'OK'))
      .join(': ');

    const pickResult = await pickAndDecipherAudioFormat(
      info,
      yt.session.player,
      quality,
      preferMp4 ? { preferMp4: true } : undefined
    );
    if (pickResult.hit) {
      const { mimeType, ext } = inferMimeAndExt(pickResult.hit.format.mime_type);
      getYtState().anonLoginRequiredStreak = 0;
      const elapsedMs = Date.now() - layerStart;
      console.log(
        `[YT RESOLVER] Resolved ${videoId} via layer1 (ANDROID_VR, proxy=${useProxy}) in ${elapsedMs}ms`
      );
      return {
        stream: {
          url: pickResult.hit.url,
          ext,
          mimeType,
          headers: {
            'User-Agent': DEFAULT_USER_AGENT,
            Accept: '*/*',
            'Accept-Language': 'en-US,en;q=0.9',
          },
          expiresAt: computeExpiresAt(pickResult.hit.url),
          source: 'innertube',
          viaProxy: useProxy,
          usedCookies: false,
        },
        unavailable: false,
      };
    }

    // No playable format: count ONLY genuine IP-level bot/login blocks toward streak (and reset session);
    // age-gates, UNPLAYABLE, Video unavailable, and empty formats fall through cleanly to Layer 2 / Layer 3.
    const hitAuthGate = Boolean(statusReason && isAnonAuthGateError(statusReason));
    if (statusReason && isAnonIpBotBlockError(statusReason)) {
      recordAnonLoginRequiredHit();
    }
    return {
      stream: null,
      unavailable: false,
      transientNetwork: sawTransientNetwork,
      anonHitLoginRequired: hitAuthGate,
    };
  } catch (err) {
    if (signal?.aborted) {
      return { stream: null, unavailable: false };
    }
    const errMsg = extractErrorMessage(err);
    if (useProxy && isProxyConnectionError(errMsg)) {
      resetAnonSessionAndProxyAgent(useProxy);
      recordProxyConnectFailure(errMsg);
      return { stream: null, unavailable: false, transientNetwork: true };
    }
    if (isAnonNetworkOrTimeoutError(err, errMsg)) {
      resetAnonSessionAndProxyAgent(useProxy);
      console.warn(
        `[YT RESOLVER] Anonymous ANDROID_VR ${useProxy ? '(WARP)' : '(direct)'} network/timeout error for ${videoId}:`,
        errMsg
      );
      return { stream: null, unavailable: false, transientNetwork: true };
    }
    if (isAnonIpBotBlockError(errMsg)) {
      recordAnonLoginRequiredHit();
      return { stream: null, unavailable: false, anonHitLoginRequired: true };
    }
    const isCooldown = errMsg.toLowerCase().includes('cooldown');
    if (!isCooldown && !isAnonAgeOrVideoGateError(errMsg)) {
      console.warn(
        `[YT RESOLVER] Anonymous ANDROID_VR ${useProxy ? '(WARP)' : '(direct)'} error for ${videoId}:`,
        errMsg
      );
    }
    return {
      stream: null,
      unavailable: false,
      transientNetwork: isCooldown,
      anonHitLoginRequired: isAnonAuthGateError(errMsg),
    };
  }
}

/**
 * Layer 2: Authorized Innertube + deduplicated cookies + full SAPISIDHASH + bgutil PO-token
 * directly over server IP (NEVER via YT_PROXY, NEVER sending web cookies to mobile clients).
 */
async function resolveViaAuthInnertube(
  videoId: string,
  quality: YtStreamQuality,
  onlyIfReady = false,
  signal?: AbortSignal,
  _probeRange?: string | null,
  preferMp4 = false
): Promise<DirectResolveOutcome> {
  if (signal?.aborted || !isAuthInnertubeAllowedNow()) {
    return { stream: null, unavailable: false };
  }

  const slot = getFreshStickyCookieSlot();
  if (!slot || !slot.cookieHeader) {
    return { stream: null, unavailable: false };
  }

  const state = getYtState();
  if (onlyIfReady && (!isAuthLayerReady() || state.innertubeReadySlotKey !== slot.id)) {
    return { stream: null, unavailable: false };
  }

  const layerStart = Date.now();
  const potBaseUrl = getPotBaseUrl();

  let sessionMeta: AuthSessionMetaEntry;
  try {
    sessionMeta = await getAuthSessionMeta(slot, signal);
  } catch {
    if (signal?.aborted) return { stream: null, unavailable: false };
    sessionMeta = {
      dataSyncId: null,
      visitorData: null,
      cookieFingerprint: hashCookieHeader(slot.cookieHeader),
      expiresAt: 0,
    };
  }
  if (signal?.aborted) {
    return { stream: null, unavailable: false };
  }

  // Overlap Innertube player init (cached after 1st run) with cached account-level `dataSyncId`
  // PO-token fetch (used for `/player` `serviceIntegrityDimensions.poToken`, cached 25m across tracks).
  const ytTask = raceWithAbort(getInnertube(slot, sessionMeta), signal).then(
    (yt) => ({ ok: true as const, yt }),
    (err) => ({ ok: false as const, err })
  );
  const dataSyncIdPotTask = sessionMeta.dataSyncId
    ? fetchPoToken(sessionMeta.dataSyncId, potBaseUrl, signal, 'dsid:').catch(() => null)
    : Promise.resolve<string | null>(null);

  const [ytOutcome, dataSyncIdPoToken] = await Promise.all([ytTask, dataSyncIdPotTask]);
  if (signal?.aborted) {
    return { stream: null, unavailable: false };
  }

  // `videoId`-bound GVS PO-token (cached in `poTokenCache` by `videoId`, fetched in parallel
  // with `yt.getBasicInfo(videoId)` on `WEB_CREATOR` to avoid adding startup latency).
  let cachedVideoIdPoToken: string | null | undefined = undefined;

  if (!ytOutcome.ok) {
    const errMsg = extractErrorMessage(ytOutcome.err);
    if (isAbortLikeError(errMsg)) {
      return { stream: null, unavailable: false };
    }
    const isCooldown = errMsg.toLowerCase().includes('cooldown');
    if (!isCooldown) {
      console.warn(`[YT RESOLVER] Layer 2 Innertube init failed for ${videoId}:`, errMsg);
      recordAuthInnertubeFailure(`init: ${errMsg}`);
    }
    return { stream: null, unavailable: false, transientNetwork: true };
  }

  const yt = ytOutcome.yt;
  let lastFailureReason = '';
  let sawHardUnavailable = false;
  let webCreatorLoginRequired = false;
  let loginRequiredClients = 0;
  let triedClients = 0;
  let probeFailures = 0;

  for (const client of AUTH_INNERTUBE_CLIENT_CANDIDATES) {
    if (MOBILE_CLIENTS_NO_COOKIES.has(client.toUpperCase())) continue;
    if (signal?.aborted) {
      return { stream: null, unavailable: false };
    }

    triedClients += 1;
    // Keep cached `dataSyncId` token for `/player` (`serviceIntegrityDimensions.poToken`).
    const currentVideoPot: string | null | undefined = cachedVideoIdPoToken;
    const playerPoToken: string | null = dataSyncIdPoToken || currentVideoPot || null;
    type BasicVideoInfo = Awaited<ReturnType<Innertube['getBasicInfo']>>;
    const infoTask: Promise<
      { ok: true; value: BasicVideoInfo } | { ok: false; err: unknown }
    > = raceWithAbort(
      yt.getBasicInfo(videoId, {
        client,
        ...(playerPoToken ? { po_token: playerPoToken } : {}),
      }),
      signal
    ).then(
      (value) => ({ ok: true as const, value }),
      (err) => ({ ok: false as const, err })
    );

    // Fetch `content_binding: videoId` GVS PO-token in parallel with `getBasicInfo(videoId)`
    // (default for `WEB_CREATOR` because bytes >= 524288 require `videoId`-bound `&pot=`).
    const shouldFetchVideoPotInParallel: boolean =
      currentVideoPot === undefined && (client === 'WEB_CREATOR' || !dataSyncIdPoToken);
    const videoPotTask: Promise<string | null | undefined> = shouldFetchVideoPotInParallel
      ? fetchPoToken(videoId, potBaseUrl, signal).catch(() => null)
      : Promise.resolve<string | null | undefined>(currentVideoPot);

    const [infoOutcome, fetchedVideoPot] = await Promise.all([infoTask, videoPotTask]);
    if (shouldFetchVideoPotInParallel && !signal?.aborted) {
      cachedVideoIdPoToken = fetchedVideoPot ?? null;
    }

    if (signal?.aborted) {
      return { stream: null, unavailable: false };
    }
    if (!infoOutcome.ok) {
      const msg = extractErrorMessage(infoOutcome.err);
      if (isAbortLikeError(msg)) {
        return { stream: null, unavailable: false };
      }
      lastFailureReason = `${client}: ${msg}`;
      if (msg.toLowerCase().includes('login_required') || msg.toLowerCase().includes('unauthenticated')) {
        loginRequiredClients += 1;
        if (client === 'WEB_CREATOR') {
          webCreatorLoginRequired = true;
        }
      }
      continue;
    }
    const info = infoOutcome.value;

    if (isLiveInnertubeInfo(info)) {
      markYtVideoLive(videoId);
      return { stream: null, unavailable: false, isLive: true };
    }
    markYtVideoNonLive(videoId);

    const playStatus = info.playability_status as
      | { status?: string; reason?: string }
      | undefined;
    const status = (playStatus?.status || '').toUpperCase();
    const statusReason = [playStatus?.status, playStatus?.reason]
      .filter((s): s is string => Boolean(s && s !== 'OK'))
      .join(': ');

    if (statusReason && isHardFatalUnavailableError(statusReason)) {
      sawHardUnavailable = true;
      break;
    }

    if (status === 'LOGIN_REQUIRED') {
      loginRequiredClients += 1;
      if (client === 'WEB_CREATOR') {
        webCreatorLoginRequired = true;
      }
      lastFailureReason = `${client}: ${statusReason || 'LOGIN_REQUIRED'}`;
      continue;
    }

    const pickResult = await pickAndDecipherAudioFormat(info, yt.session.player, quality, {
      forceDecipher: true,
      videoId,
      client,
      preferMp4,
    });
    if (!pickResult.hit) {
      if (pickResult.sawEnhancedExcept || pickResult.sawBadNParam) {
        const nReason = pickResult.lastError || 'enhanced_except_';
        console.warn(
          `[YT RESOLVER] Layer 2 (${client}) rejected invalid n-param decipher (${nReason}) for ${videoId}; switching client`
        );
        lastFailureReason = `${client}: ${nReason}`;
      } else if (pickResult.sawSabr) {
        lastFailureReason = `${client}: sabr=1 only`;
      } else {
        lastFailureReason = `${client}: ${statusReason || pickResult.lastError || 'no playable audio format'}`;
      }
      continue;
    }

    // Default GVS `&pot=` binding on `googlevideo.com`:
    // - `WEB_CREATOR`: `videoId` token by default (required past byte 524288), fallback to `dataSyncId`.
    // - `WEB` / `TV`: `dataSyncId` token first, fallback to `videoId`.
    const preferVideoIdGvs = client === 'WEB_CREATOR';
    let primaryPot: string | null = null;
    let potBindingLabel: 'dataSyncId' | 'videoId' | 'none' = 'none';
    let alternatePot: string | null = null;
    let alternateLabel: 'dataSyncId' | 'videoId' | null = null;

    if (preferVideoIdGvs) {
      if (cachedVideoIdPoToken) {
        primaryPot = cachedVideoIdPoToken;
        potBindingLabel = 'videoId';
        if (dataSyncIdPoToken && dataSyncIdPoToken !== primaryPot) {
          alternatePot = dataSyncIdPoToken;
          alternateLabel = 'dataSyncId';
        }
      } else if (dataSyncIdPoToken) {
        primaryPot = dataSyncIdPoToken;
        potBindingLabel = 'dataSyncId';
      }
    } else if (dataSyncIdPoToken) {
      primaryPot = dataSyncIdPoToken;
      potBindingLabel = 'dataSyncId';
      if (cachedVideoIdPoToken && cachedVideoIdPoToken !== primaryPot) {
        alternatePot = cachedVideoIdPoToken;
        alternateLabel = 'videoId';
      }
    } else if (cachedVideoIdPoToken) {
      primaryPot = cachedVideoIdPoToken;
      potBindingLabel = 'videoId';
    }

    let finalUrl = primaryPot
      ? setPoTokenOnUrl(pickResult.hit.url, primaryPot)
      : appendPoTokenIfMissing(pickResult.hit.url, null);
    const invalidReason = getInvalidAudioStreamUrlReason(finalUrl);
    if (invalidReason) {
      lastFailureReason = `${client}: ${invalidReason}`;
      continue;
    }

    const streamHeaders = buildAuthStreamHeaders(client);
    let probe = await probeAudioStreamUrl(finalUrl, streamHeaders, signal);
    if (probe.aborted || signal?.aborted) {
      return { stream: null, unavailable: false };
    }

    // Bidirectional 1x swap retry on HTTP 403 at byte 524288:
    // `videoId` -> `dataSyncId` (if available) OR `dataSyncId` -> `videoId`, on the SAME URL.
    let triedSwapLabel: string = potBindingLabel;
    if (!probe.ok && probe.status === 403) {
      if (!alternatePot && potBindingLabel === 'dataSyncId' && cachedVideoIdPoToken === undefined) {
        cachedVideoIdPoToken = await fetchPoToken(videoId, potBaseUrl, signal).catch(() => null);
        if (signal?.aborted) {
          return { stream: null, unavailable: false };
        }
        if (cachedVideoIdPoToken && cachedVideoIdPoToken !== primaryPot) {
          alternatePot = cachedVideoIdPoToken;
          alternateLabel = 'videoId';
        }
      }
      if (alternatePot && alternateLabel) {
        const swappedUrl = setPoTokenOnUrl(pickResult.hit.url, alternatePot);
        const retryProbe = await probeAudioStreamUrl(swappedUrl, streamHeaders, signal);
        if (retryProbe.aborted || signal?.aborted) {
          return { stream: null, unavailable: false };
        }
        triedSwapLabel = `${potBindingLabel}->${alternateLabel}`;
        if (retryProbe.ok) {
          finalUrl = swappedUrl;
          probe = retryProbe;
          potBindingLabel = alternateLabel;
        } else {
          probe = retryProbe;
        }
      }
    }

    if (!probe.ok) {
      probeFailures += 1;
      lastFailureReason = `${client}: probe ${probe.reason || `HTTP ${probe.status}`} [pot=${triedSwapLabel}]`;
      console.warn(
        `[YT RESOLVER] Layer 2 (${client}) probe rejected ${videoId} [pot=${triedSwapLabel}]: ${probe.reason || `HTTP ${probe.status}`}`
      );
      if (probe.status === 403 && probeFailures >= 2) {
        break;
      }
      continue;
    }

    const { mimeType, ext } = inferMimeAndExt(pickResult.hit.format.mime_type);
    recordAuthInnertubeSuccess();
    reportCookieSlotSuccess(slot.id);
    const elapsedMs = Date.now() - layerStart;
    console.log(
      `[YT RESOLVER] Resolved ${videoId} via layer2 (${client}, proxy=false) in ${elapsedMs}ms [pot=${potBindingLabel}] [n=${pickResult.hit.nStatus}]`
    );
    return {
      stream: {
        url: finalUrl,
        ext,
        mimeType,
        headers: streamHeaders,
        expiresAt: computeExpiresAt(finalUrl),
        source: 'innertube',
        viaProxy: false,
        usedCookies: true,
      },
      unavailable: false,
    };
  }

  if (signal?.aborted) {
    return { stream: null, unavailable: false };
  }

  if (sawHardUnavailable) {
    return { stream: null, unavailable: true };
  }

  // Never let failed fallback attempts (WEB / TV) or isolated single-track errors evict the warm
  // WEB_CREATOR-ready Innertube instance (base.js). Only refresh session metadata / drop cache if
  // WEB_CREATOR itself and every tried client returned LOGIN_REQUIRED as the Layer 2 breaker trips.
  if (
    webCreatorLoginRequired &&
    triedClients > 0 &&
    loginRequiredClients === triedClients &&
    state.authInnertubeFailureStreak + 1 >= AUTH_INNERTUBE_FAILURE_THRESHOLD
  ) {
    state.authSessionMetaBySlot.delete(slot.id);
    state.innertubeBySlot.delete(slot.id);
    state.innertubeCookieFingerprintBySlot.delete(slot.id);
    if (state.innertubeReadySlotKey === slot.id) {
      state.innertubeReadySlotKey = null;
    }
  }

  recordAuthInnertubeFailure(lastFailureReason || 'no playable stream');
  return { stream: null, unavailable: false };
}

/**
 * Lightweight fire-and-forget pre-warming for Layer 2 (`dataSyncId` + `Innertube` base.js
 * for primary `WEB_CREATOR` client + account-bound GVS PO-token when available).
 * Runs at most once per process lifetime (or once again after `resetAnonymousResolver()`).
 */
export function warmLayer2ResolverOnce(): void {
  const state = getYtState();
  if (!isYtProxyEnabled()) {
    // Direct yt-dlp daemon mode (hybrid TVHTML5 + WEB_CREATOR fastStartUrl) is primary;
    // keep Layer 2 lazy to save ~20-30s boot CPU and V8 heap on 1/8 OCPU VPS.
    state.layer2WarmAttempted = true;
    return;
  }
  if (state.layer2WarmAttempted || !isAuthInnertubeAllowedNow()) {
    return;
  }
  state.layer2WarmAttempted = true;

  const timer = setTimeout(() => {
    void (async () => {
      const start = Date.now();
      try {
        if (!isAuthInnertubeAllowedNow()) return;
        const slot = getFreshStickyCookieSlot();
        if (!slot || !slot.cookieHeader) return;

        if (isAuthLayerReady() && state.innertubeReadySlotKey === slot.id) {
          return;
        }

        const sessionMeta = await getAuthSessionMeta(slot);
        const potTask = sessionMeta.dataSyncId
          ? fetchPoToken(sessionMeta.dataSyncId, getPotBaseUrl(), undefined, 'dsid:').catch(
              () => null
            )
          : Promise.resolve(null);

        await Promise.all([getInnertube(slot, sessionMeta), potTask]);
        console.log(
          `[YT RESOLVER] Layer 2 warmed in background (WEB_CREATOR ready, slot=${slot.label}, dataSyncId=${Boolean(sessionMeta.dataSyncId)}) in ${Date.now() - start}ms`
        );
      } catch (err) {
        console.warn(
          `[YT RESOLVER] Layer 2 background warmup failed (${Date.now() - start}ms):`,
          extractErrorMessage(err)
        );
      }
    })();
  }, 0);
  timer.unref?.();
}

async function resolveViaInnertube(
  videoId: string,
  quality: YtStreamQuality = 'high',
  onlyIfReady = false,
  skipAnonymous = false,
  signal?: AbortSignal,
  probeRange?: string | null,
  preferMp4 = false
): Promise<DirectResolveOutcome> {
  if (signal?.aborted) {
    return { stream: null, unavailable: false };
  }
  if (onlyIfReady && !isInnertubeReady()) {
    return { stream: null, unavailable: false };
  }

  let anonHitLoginRequired = false;
  let sawTransientNetwork = false;

  // Layer 1: Anonymous ANDROID_VR via YT_PROXY (WARP), zero cookies, retrieve_player: false.
  if (!skipAnonymous && isYtProxyEnabled() && isYtProxyUsableNow() && isAnonPassAllowedNow()) {
    const canRunAnon = !onlyIfReady || isAnonLayerReady();
    if (canRunAnon) {
      const layer1 = await resolveViaAnonAndroidVr(videoId, quality, true, signal, preferMp4);
      if (layer1.stream || layer1.isLive || layer1.unavailable) {
        return layer1;
      }
      anonHitLoginRequired = Boolean(layer1.anonHitLoginRequired);
      sawTransientNetwork = Boolean(layer1.transientNetwork);
    }
  }

  if (signal?.aborted) {
    return { stream: null, unavailable: false };
  }

  // Fast Layer 3 first: warm ytdlp-daemon (TVHTML5 + cached JS solver) avoids WEB_CREATOR 403 at ~1:04.
  const daemonFirst = await resolveViaYtDlp(
    videoId,
    quality,
    signal,
    skipAnonymous || anonHitLoginRequired || sawTransientNetwork,
    preferMp4
  );
  if (daemonFirst.stream || daemonFirst.isLive) {
    return {
      stream: daemonFirst.stream,
      unavailable: false,
      isLive: daemonFirst.isLive,
      daemonAlreadyTried: true,
    };
  }

  // Never trigger an 18-second cold Innertube.create (base.js parse on 1/8 OCPU) when
  // ytdlp-daemon already failed on a dead/unextractable video in direct mode (YT_PROXY=off).
  if (
    daemonFirst.unavailable ||
    shouldSkipColdLayer2AfterDaemonFailure({
      ytProxyEnabled: isYtProxyEnabled(),
      authLayerReady: isAuthLayerReady(),
      daemonUnavailable: Boolean(daemonFirst.unavailable),
      daemonTimedOut: Boolean(daemonFirst.timedOut),
      daemonEmpty: !daemonFirst.stream,
    })
  ) {
    return {
      stream: null,
      unavailable: Boolean(daemonFirst.unavailable),
      unavailableTtlMs: daemonFirst.unavailableTtlMs,
      timedOut: daemonFirst.timedOut,
      transientNetwork: sawTransientNetwork || Boolean(daemonFirst.transientNetwork),
      anonHitLoginRequired,
      daemonAlreadyTried: true,
    };
  }

  // Fallback Layer 2: Authorized Innertube + cookies + bgutil directly (ONLY when Layer 2 is already warm or proxy mode).
  if (isAuthInnertubeAllowedNow()) {
    const canRunAuth = !onlyIfReady || isAuthLayerReady();
    if (canRunAuth) {
      const layer2 = await resolveViaAuthInnertube(
        videoId,
        quality,
        onlyIfReady,
        signal,
        probeRange,
        preferMp4
      );
      if (layer2.stream || layer2.isLive || layer2.unavailable) {
        return { ...layer2, daemonAlreadyTried: true };
      }
      sawTransientNetwork = sawTransientNetwork || Boolean(layer2.transientNetwork);
    }
  }

  return {
    stream: null,
    unavailable: false,
    transientNetwork: sawTransientNetwork,
    anonHitLoginRequired,
    daemonAlreadyTried: true,
  };
}

async function resolveViaYtDlp(
  videoId: string,
  quality: YtStreamQuality = 'high',
  signal?: AbortSignal,
  skipAnonymous = false,
  preferMp4 = false
): Promise<DirectResolveOutcome> {
  if (signal?.aborted) {
    return { stream: null, unavailable: false };
  }
  // For iOS/Safari (preferMp4), strictly prioritize standard AAC-LC 44.1kHz itag 140 (mp4a.40.2)
  // even when quality === 'low', avoiding HE-AAC itag 139 (mp4a.40.5) unless 140 is unavailable.
  const formatSelector = preferMp4
    ? '140/bestaudio[ext=m4a][acodec^=mp4a.40.2][protocol^=http][protocol!*=m3u8]/bestaudio[ext=m4a][protocol^=http][protocol!*=m3u8]/bestaudio[acodec^=mp4a][protocol^=http][protocol!*=m3u8]/141/139'
    : quality === 'low'
      ? 'worstaudio[abr>=48][protocol^=http][protocol!*=m3u8]/bestaudio[abr<=80][protocol^=http][protocol!*=m3u8]/bestaudio[protocol^=http][protocol!*=m3u8]/bestaudio'
      : 'bestaudio[ext=m4a][protocol^=http][protocol!*=m3u8]/bestaudio[ext=webm][protocol^=http][protocol!*=m3u8]/bestaudio[protocol^=http][protocol!*=m3u8]/bestaudio';

  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const potBaseUrl = process.env.YTDLP_POT_BASE_URL?.trim() || null;

  const sanitizeYtDlpHeaders = (
    rawHeaders?: Record<string, unknown> | string | null
  ): Record<string, string> => {
    const defaults: Record<string, string> = {
      'User-Agent': DEFAULT_USER_AGENT,
      Accept: '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
    };
    if (!rawHeaders) {
      return defaults;
    }
    let parsed: Record<string, unknown> | null = null;
    if (typeof rawHeaders === 'string') {
      const trimmed = rawHeaders.trim();
      if (!trimmed || trimmed === 'NA' || trimmed === 'null' || !trimmed.startsWith('{')) {
        return defaults;
      }
      try {
        const obj = JSON.parse(trimmed);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          parsed = obj as Record<string, unknown>;
        }
      } catch {
        return defaults;
      }
    } else if (typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)) {
      parsed = rawHeaders;
    }
    if (!parsed) {
      return defaults;
    }

    const allowed = new Set(['user-agent', 'accept', 'accept-language', 'origin', 'referer']);
    const merged: Record<string, string> = { ...defaults };
    for (const [k, v] of Object.entries(parsed)) {
      const lower = k.trim().toLowerCase();
      if (!allowed.has(lower) || typeof v !== 'string') continue;
      const cleanVal = v.replace(/[\r\n]+/g, ' ').trim();
      if (!cleanVal || cleanVal.length > 512) continue;
      if (lower === 'user-agent') merged['User-Agent'] = cleanVal;
      else if (lower === 'accept') merged['Accept'] = cleanVal;
      else if (lower === 'accept-language') merged['Accept-Language'] = cleanVal;
      else if (lower === 'origin') merged['Origin'] = cleanVal;
      else if (lower === 'referer') merged['Referer'] = cleanVal;
    }
    return merged;
  };

  const buildResolvedStream = (
    rawUrl: string,
    extRaw: string,
    rawHeaders: Record<string, unknown> | undefined,
    viaProxy: boolean,
    usedCookies: boolean,
    rawFastStartUrl?: string
  ): ResolvedYtStream | null => {
    const finalUrl = rawUrl?.trim();
    if (!finalUrl || getInvalidAudioStreamUrlReason(finalUrl)) return null;
    const cleanFast = rawFastStartUrl?.trim();
    const fastStartUrl =
      cleanFast &&
      !getInvalidAudioStreamUrlReason(cleanFast) &&
      isByteIdenticalFastStartUrl(finalUrl, cleanFast)
        ? cleanFast
        : undefined;
    const { mimeType, ext } = inferMimeAndExt(undefined, extRaw);
    if (preferMp4 && !isIosCompatibleAudio(mimeType, ext)) {
      console.warn(
        `[YT RESOLVER] Rejecting non-iOS format (${mimeType}/${ext}) for ${videoId}`
      );
      return null;
    }
    return {
      url: finalUrl,
      ext,
      mimeType,
      headers: sanitizeYtDlpHeaders(rawHeaders),
      expiresAt: computeExpiresAt(finalUrl),
      resolvedAt: Date.now(),
      ...(fastStartUrl ? { fastStartUrl } : {}),
      source: 'yt-dlp',
      viaProxy,
      usedCookies,
    };
  };

  // Step 3a: Try yt-dlp anonymously via YT_PROXY + bgutil-provider WITHOUT --cookies
  if (!skipAnonymous && isYtProxyUsableNow() && isAnonPassAllowedNow()) {
    const proxyUrl = getYtProxyUrl();
    if (proxyUrl) {
      const anonStart = Date.now();
      try {
        const res = await resolveYtStreamViaDaemon({
          url: watchUrl,
          cookieFile: null,
          skipCookies: true,
          potBaseUrl,
          proxyUrl,
          format: formatSelector,
          timeoutMs: getDefaultYtDlpTimeoutMs(),
          signal,
        });
        if (res?.isLive) {
          markYtVideoLive(videoId);
          return { stream: null, unavailable: false, isLive: true };
        }
        const parsed = res?.url
          ? buildResolvedStream(res.url, res.ext, res.http_headers, true, false, res.fastStartUrl)
          : null;
        if (parsed) {
          getYtState().anonLoginRequiredStreak = 0;
          console.log(
            `[YT RESOLVER] Resolved ${videoId} via layer3 (ytdlp-daemon-anon, proxy=true) in ${Date.now() - anonStart}ms`
          );
          return { stream: parsed, unavailable: false };
        }
      } catch (err) {
        const errMsg = extractErrorMessage(err);
        if (isAbortLikeError(errMsg)) {
          return { stream: null, unavailable: false };
        }
        if (isYtDlpBusyError(err)) {
          throw err;
        }
        if (isProxyConnectionError(errMsg)) {
          recordProxyConnectFailure(errMsg);
        } else if (errMsg.toLowerCase().includes('timed out')) {
          // Do not immediately spawn a second yt-dlp + Node JS solver on a choked 1/8 OCPU VPS
          console.warn(`[YT RESOLVER] Anon yt-dlp (proxy) timed out for ${videoId}; aborting retry`);
          return { stream: null, unavailable: false, timedOut: true, transientNetwork: true };
        } else if (isAnonIpBotBlockError(errMsg)) {
          recordAnonLoginRequiredHit();
        } else if (!isAnonAgeOrVideoGateError(errMsg) && isFatalVideoUnavailableError(errMsg)) {
          console.warn(`[YT RESOLVER] Video unavailable via anon yt-dlp for ${videoId}:`, errMsg);
          return { stream: null, unavailable: true };
        } else {
          console.warn(`[YT RESOLVER] Anon yt-dlp (WARP) failed for ${videoId}:`, errMsg);
        }
      }
    }
  }

  // Step 2b: Fallback yt-dlp with ONE healthy slot from cookiePool + bgutil-provider (direct IP, viaProxy: false).
  // Uses warm persistent Python daemon on Linux (transparently falls back to CLI on Windows/dev).
  // Strictly max 1 attempt per track request to prevent CPU/RAM swap thrashing on 1/8 OCPU VPS.
  if (signal?.aborted) {
    return { stream: null, unavailable: false };
  }
  const slot = getStickyCookieSlot();
  const cookieFile = slot ? getWritableCookiesPath(slot.filePath) : null;
  const directStart = Date.now();
  try {
    const res = await resolveYtStreamViaDaemon({
      url: watchUrl,
      cookieFile,
      slotOverride: slot,
      skipCookies: !slot,
      potBaseUrl,
      proxyUrl: null,
      format: formatSelector,
      timeoutMs: getDefaultYtDlpTimeoutMs(),
      signal,
    });

    if (res?.isLive) {
      markYtVideoLive(videoId);
      return { stream: null, unavailable: false, isLive: true };
    }

    const parsed = res?.url
      ? buildResolvedStream(res.url, res.ext, res.http_headers, false, Boolean(slot), res.fastStartUrl)
      : null;
    if (!parsed) {
      return {
        stream: null,
        unavailable: !isYtProxyEnabled(),
        unavailableTtlMs: SHORT_UNAVAILABLE_TTL_MS,
        daemonAlreadyTried: true,
      };
    }

    if (slot) {
      reportCookieSlotSuccess(slot.id);
    }
    console.log(
      `[YT RESOLVER] Resolved ${videoId} via layer3 (ytdlp-daemon, proxy=false) in ${Date.now() - directStart}ms`
    );
    return { stream: parsed, unavailable: false, daemonAlreadyTried: true };
  } catch (err) {
    const errMsg = extractErrorMessage(err);
    if (isAbortLikeError(errMsg)) {
      return { stream: null, unavailable: false };
    }
    if (isYtDlpBusyError(err)) {
      throw err;
    }
    if (isFatalVideoUnavailableError(errMsg)) {
      console.warn(`[YT RESOLVER] Video unavailable via yt-dlp for ${videoId}:`, errMsg);
      return { stream: null, unavailable: true, daemonAlreadyTried: true };
    }
    if (isNoPlayableStreamExtractionError(errMsg)) {
      console.warn(
        `[YT RESOLVER] No playable stream extracted via yt-dlp for ${videoId}; marking short unavailable (5m):`,
        errMsg
      );
      return {
        stream: null,
        unavailable: true,
        unavailableTtlMs: SHORT_UNAVAILABLE_TTL_MS,
        daemonAlreadyTried: true,
      };
    }
    console.warn(
      `[YT RESOLVER] yt-dlp failed for ${videoId} (slot ${slot?.label || 'none'}):`,
      errMsg
    );

    const severity = classifyCookieError(errMsg);
    if (severity && slot) {
      if (!slot.isLegacy) {
        // Rotate sticky slot for the NEXT request without retrying another slot on this track
        rotateStickyCookieSlot(slot, errMsg, severity);
      }
      recordCookieAuthDegradation(`yt-dlp cookie failure on ${videoId}: ${errMsg}`);
    }
    const isTimeout = errMsg.toLowerCase().includes('timed out');
    if (isTimeout || isTransientNetworkError(errMsg)) {
      return {
        stream: null,
        unavailable: false,
        timedOut: isTimeout,
        transientNetwork: true,
        daemonAlreadyTried: true,
      };
    }
    return { stream: null, unavailable: false, daemonAlreadyTried: true };
  }
}

function attachToInflightDirectJob(
  entry: InflightDirectJob,
  signal?: AbortSignal
): Promise<DirectResolveOutcome> {
  if (signal?.aborted) {
    return Promise.resolve({ stream: null, unavailable: false });
  }
  // A new waiter joined within the 6s grace period — keep the warm yt-dlp job running!
  if (entry.graceAbortTimer) {
    clearTimeout(entry.graceAbortTimer);
    entry.graceAbortTimer = null;
  }
  entry.waiters += 1;
  let released = false;
  const release = (abortedByCaller: boolean) => {
    if (released) return;
    released = true;
    entry.waiters = Math.max(0, entry.waiters - 1);
    if (
      abortedByCaller &&
      entry.waiters === 0 &&
      !entry.settled &&
      !entry.controller.signal.aborted &&
      !entry.graceAbortTimer
    ) {
      entry.graceAbortTimer = setTimeout(() => {
        entry.graceAbortTimer = null;
        if (entry.waiters === 0 && !entry.settled && !entry.controller.signal.aborted) {
          // Synchronously remove from inflight BEFORE aborting so incoming requests never attach to an aborted job
          const { inflight } = getYtState();
          if (inflight.get(entry.key) === entry) {
            inflight.delete(entry.key);
          }
          entry.controller.abort();
        }
      }, INFLIGHT_ABORT_GRACE_MS);
    }
  };

  if (!signal) {
    return entry.promise.finally(() => release(false));
  }

  return new Promise<DirectResolveOutcome>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      release(true);
      resolve({ stream: null, unavailable: false });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    entry.promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        release(false);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        release(false);
        reject(err);
      }
    );
  });
}

async function resolveDirectYtStream(
  videoId: string,
  quality: YtStreamQuality = 'high',
  signal?: AbortSignal,
  allowYtDlp = true,
  onlyIfInnertubeReady = false,
  skipAnonymous = false,
  bypassCache = false,
  forceYtDlp = false,
  skipInnertube = false,
  probeRange?: string | null,
  preferMp4 = false
): Promise<DirectResolveOutcome> {
  const { cache, inflight } = getYtState();
  const cacheKey = buildYtStreamCacheKey(videoId, quality, preferMp4);
  const videoInnertubeSkipped = isYtVideoInnertubeSkipped(videoId);
  const effectiveSkipInnertube = skipInnertube || forceYtDlp || videoInnertubeSkipped;
  if (!bypassCache) {
    let resolvedCacheKey = cacheKey;
    let cached = cache.get(cacheKey);
    if (!cached && preferMp4) {
      const sharedKey = buildYtStreamCacheKey(videoId, quality, false);
      const shared = cache.get(sharedKey);
      if (shared && isIosCompatibleAudio(shared.mimeType, shared.ext) && !isHeAacStreamUrl(shared.url)) {
        cached = shared;
        resolvedCacheKey = sharedKey;
      }
    }
    if (cached) {
      if (Date.now() < cached.expiresAt) {
        const matchesConstraints =
          (!preferMp4 || isIosCompatibleAudio(cached.mimeType, cached.ext)) &&
          (!skipAnonymous || cached.usedCookies === true) &&
          (!effectiveSkipInnertube || cached.source === 'yt-dlp');
        if (matchesConstraints) {
          cache.delete(resolvedCacheKey);
          cache.set(resolvedCacheKey, cached);
          return { stream: { ...cached, cached: true }, unavailable: false };
        }
      } else {
        cache.delete(resolvedCacheKey);
      }
    }
  }

  if (isYtVideoUnavailable(videoId)) {
    return { stream: null, unavailable: true };
  }

  if (signal?.aborted) {
    return { stream: null, unavailable: false };
  }

  const effectiveAllowYtDlp = forceYtDlp || skipInnertube ? true : allowYtDlp;
  const effectiveSkipAnon = skipAnonymous || videoInnertubeSkipped;
  const fullJobKey = effectiveSkipInnertube
    ? `${cacheKey}:force-ytdlp${effectiveSkipAnon ? ':no-anon' : ''}`
    : effectiveSkipAnon
      ? `${cacheKey}:no-anon`
      : cacheKey;

  // Coalesce onto an already-running full playback resolve (prevents duplicate yt-dlp across Range requests
  // and ensures concurrent retries after an Innertube 403 attach to the active Layer 3 job).
  if (!bypassCache || effectiveSkipInnertube) {
    const existingFullJob = inflight.get(fullJobKey);
    if (existingFullJob && !existingFullJob.controller.signal.aborted) {
      return attachToInflightDirectJob(existingFullJob, signal);
    }
  }

  const prefetchKey = `${cacheKey}:no-ytdlp`;
  if (!effectiveSkipAnon && !bypassCache && !effectiveSkipInnertube) {
    const existingPrefetchJob = inflight.get(prefetchKey);
    if (existingPrefetchJob && !existingPrefetchJob.controller.signal.aborted) {
      const preResult = await attachToInflightDirectJob(existingPrefetchJob, signal);
      if (!effectiveAllowYtDlp || signal?.aborted || preResult.stream || preResult.unavailable || preResult.isLive) {
        return preResult;
      }
      const joinedFull = inflight.get(fullJobKey);
      if (joinedFull && !joinedFull.controller.signal.aborted) {
        return attachToInflightDirectJob(joinedFull, signal);
      }
    }
  }

  // Background prefetch strictly skips if Innertube is skipped for this video or not already warmed & ready
  if (onlyIfInnertubeReady && !forceYtDlp && !skipInnertube && (videoInnertubeSkipped || !isInnertubeReady())) {
    return { stream: null, unavailable: false };
  }

  const inflightKey = effectiveAllowYtDlp ? fullJobKey : prefetchKey;

  // Ref-counted AbortController: stays alive while any Range waiter is active, aborts yt-dlp once all waiters disconnect
  const jobController = new AbortController();
  const startGen = getYtState().cacheGeneration;
  const jobPromise = (async (): Promise<DirectResolveOutcome> => {
    const stats = getStatsState();
    if (isYtVideoLive(videoId)) {
      return { stream: null, unavailable: false, isLive: true };
    }

    let primary: DirectResolveOutcome | null = null;
    if (!effectiveSkipInnertube) {
      primary = await resolveViaInnertube(
        videoId,
        quality,
        onlyIfInnertubeReady,
        effectiveSkipAnon,
        jobController.signal,
        probeRange,
        preferMp4
      );
      if (primary.isLive) {
        markYtVideoLive(videoId);
        // Rejecting live streams is expected protection, NOT a server error
        return { stream: null, unavailable: false, isLive: true };
      }
      if (primary.stream) {
        stats.innertubeHits += 1;
        if (getYtState().cacheGeneration === startGen) {
          setCachedStream(cacheKey, primary.stream);
        }
        return { stream: primary.stream, unavailable: false };
      }
      if (primary.unavailable) {
        markYtVideoUnavailable(videoId, primary.unavailableTtlMs ?? UNAVAILABLE_TTL_MS);
        stats.streamErrors += 1;
        stats.lastError = `Video unavailable on YouTube for ${videoId}`;
        stats.lastErrorAt = Date.now();
        return { stream: null, unavailable: true };
      }
      if (primary.timedOut) {
        stats.streamErrors += 1;
        stats.lastError = `yt-dlp timed out resolving ${videoId}`;
        stats.lastErrorAt = Date.now();
        return { stream: null, unavailable: false, timedOut: true, transientNetwork: true };
      }
      if (primary.daemonAlreadyTried) {
        // Do NOT re-run resolveViaYtDlp a second time on the exact same video and cookie slot
        stats.streamErrors += 1;
        stats.lastError = `Stream resolution returned empty for ${videoId}`;
        stats.lastErrorAt = Date.now();
        return { stream: null, unavailable: false, transientNetwork: primary.transientNetwork };
      }
    }

    // Background prefetch mode: never spawn yt-dlp on weak 1/8 OCPU VPS
    if (!effectiveAllowYtDlp || jobController.signal.aborted) {
      return { stream: null, unavailable: false, transientNetwork: primary?.transientNetwork };
    }

    const skipAnonYtDlp =
      effectiveSkipAnon ||
      Boolean(primary?.anonHitLoginRequired) ||
      Boolean(primary?.transientNetwork);
    const fallback = await resolveViaYtDlp(
      videoId,
      quality,
      jobController.signal,
      skipAnonYtDlp,
      preferMp4
    );
    if (fallback.isLive) {
      markYtVideoLive(videoId);
      // Rejecting live streams is expected protection, NOT a server error
      return { stream: null, unavailable: false, isLive: true };
    }
    if (fallback.stream) {
      stats.ytdlpFallbacks += 1;
      if (getYtState().cacheGeneration === startGen) {
        setCachedStream(cacheKey, fallback.stream);
      }
      return { stream: fallback.stream, unavailable: false };
    }
    if (fallback.unavailable) {
      markYtVideoUnavailable(videoId, fallback.unavailableTtlMs ?? UNAVAILABLE_TTL_MS);
      stats.streamErrors += 1;
      stats.lastError = `Video unavailable on YouTube for ${videoId}`;
      stats.lastErrorAt = Date.now();
      return { stream: null, unavailable: true };
    }
    if (jobController.signal.aborted) {
      return { stream: null, unavailable: false };
    }
    if (fallback.timedOut) {
      stats.streamErrors += 1;
      stats.lastError = `yt-dlp timed out resolving ${videoId}`;
      stats.lastErrorAt = Date.now();
      return { stream: null, unavailable: false, timedOut: true, transientNetwork: true };
    }

    stats.streamErrors += 1;
    stats.lastError = `Stream resolution returned empty for ${videoId}`;
    stats.lastErrorAt = Date.now();
    return { stream: null, unavailable: false };
  })();

  // Always attach a silent rejection handler before storing in Map & on cleanup chain
  jobPromise.catch(() => {});
  const jobEntry: InflightDirectJob = {
    key: inflightKey,
    promise: jobPromise,
    controller: jobController,
    waiters: 0,
    graceAbortTimer: null,
    settled: false,
  };
  inflight.set(inflightKey, jobEntry);
  jobPromise
    .finally(() => {
      jobEntry.settled = true;
      if (jobEntry.graceAbortTimer) {
        clearTimeout(jobEntry.graceAbortTimer);
        jobEntry.graceAbortTimer = null;
      }
      if (inflight.get(inflightKey) === jobEntry) {
        inflight.delete(inflightKey);
      }
    })
    .catch(() => {});

  checkMemoryThresholdAndAlert();
  return attachToInflightDirectJob(jobEntry, signal);
}

async function runMirrorSearchWithTimeout(query: string): Promise<ytSearch.SearchResult | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), MIRROR_SEARCH_TIMEOUT_MS);
  });

  try {
    return await Promise.race([ytSearch(query), timeoutPromise]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function resolveMirrorForUnavailableVideo(
  originalVideoId: string,
  meta?: ResolveYtOptions
): Promise<ResolveYtStreamResult> {
  const { mirrorMap, mirrorInflight } = getYtState();

  const allowYtDlp = meta?.allowYtDlp !== false;
  const quality: YtStreamQuality = meta?.quality === 'low' ? 'low' : 'high';
  const preferMp4 = Boolean(meta?.preferMp4);
  const cachedTargetId = getMirrorVideoId(originalVideoId);
  if (cachedTargetId) {
    const cachedHit = await resolveDirectYtStream(
      cachedTargetId,
      quality,
      meta?.signal,
      allowYtDlp,
      false,
      false,
      false,
      false,
      false,
      undefined,
      preferMp4
    );
    if (cachedHit.stream) {
      return {
        ...cachedHit.stream,
        mirrorId: cachedTargetId,
        unavailable: false,
      };
    }
    if (cachedHit.unavailable) {
      mirrorMap.delete(originalVideoId);
    }
  }

  const rawTitle = meta?.title?.trim().slice(0, 120) || '';
  const rawArtist = meta?.artist?.trim().slice(0, 120) || '';
  const cleanTitle = rawTitle && !PLACEHOLDER_TITLE_RE.test(rawTitle) ? rawTitle : '';
  const cleanArtist = rawArtist && !PLACEHOLDER_ARTIST_RE.test(rawArtist) ? rawArtist : '';
  const searchQuery = [cleanArtist, cleanTitle].filter(Boolean).join(' ').slice(0, 120);

  if (!searchQuery) {
    return { unavailable: true };
  }

  const existingMirrorJob = mirrorInflight.get(originalVideoId);
  if (existingMirrorJob) {
    const res = await waitForNullableWithAbort(existingMirrorJob, meta?.signal);
    if (res) return res;
  }

  const mirrorJob = (async (): Promise<ResolveYtStreamResult> => {
    const searchRes = await runMirrorSearchWithTimeout(searchQuery);
    const videos = Array.isArray(searchRes?.videos) ? searchRes.videos : [];
    const candidates: string[] = [];
    const seenIds = new Set<string>([originalVideoId]);

    for (const v of videos) {
      const vid = v?.videoId;
      if (!isValidYtVideoId(vid) || seenIds.has(vid)) continue;
      if (isYtVideoUnavailable(vid)) continue;
      const dur = typeof v.seconds === 'number' ? v.seconds : 0;
      if (!Number.isFinite(dur) || dur < MIN_MIRROR_DURATION_SEC || dur > MAX_MIRROR_DURATION_SEC) {
        continue;
      }
      seenIds.add(vid);
      candidates.push(vid);
      if (candidates.length >= 2) break;
    }

    for (const candidateId of candidates) {
      const candidateOutcome = await resolveDirectYtStream(
        candidateId,
        quality,
        undefined,
        allowYtDlp,
        Boolean(meta?.onlyIfInnertubeReady),
        false,
        false,
        false,
        false,
        undefined,
        preferMp4
      );
      if (candidateOutcome.stream) {
        setMirrorVideoId(originalVideoId, candidateId);
        console.log(
          `[YT MIRROR] ${originalVideoId} -> ${candidateId} ("${searchQuery}")`
        );
        return {
          ...candidateOutcome.stream,
          mirrorId: candidateId,
          unavailable: false,
        };
      }
    }

    return { unavailable: true };
  })();

  mirrorJob.catch(() => {});
  mirrorInflight.set(originalVideoId, mirrorJob);
  mirrorJob
    .finally(() => {
      if (mirrorInflight.get(originalVideoId) === mirrorJob) {
        mirrorInflight.delete(originalVideoId);
      }
    })
    .catch(() => {});

  const resolvedMirror = await waitForNullableWithAbort(mirrorJob, meta?.signal);
  return resolvedMirror ?? { unavailable: true };
}

/**
 * Resolve a direct googlevideo audio URL for a YouTube video ID with negative cache,
 * Smart Mirror Fallback (via title/artist yt-search), and inflight deduplication.
 */
export async function resolveYtStream(
  videoId: string,
  meta?: ResolveYtOptions
): Promise<ResolveYtStreamResult | null> {
  if (!isValidYtVideoId(videoId)) return null;
  if (isYtVideoLive(videoId)) {
    return { isLive: true };
  }

  const quality: YtStreamQuality = meta?.quality === 'low' ? 'low' : 'high';
  const allowYtDlp = meta?.allowYtDlp !== false;
  const onlyIfInnertubeReady = Boolean(meta?.onlyIfInnertubeReady);
  const skipAnonymous = Boolean(meta?.skipAnonymous);
  const skipInnertube = Boolean(meta?.skipInnertube);
  const bypassCache = Boolean(meta?.bypassCache || meta?.forceRefresh);
  const forceYtDlp = Boolean(meta?.forceYtDlp);
  const preferMp4 = Boolean(meta?.preferMp4);
  const directOutcome = await resolveDirectYtStream(
    videoId,
    quality,
    meta?.signal,
    allowYtDlp,
    onlyIfInnertubeReady,
    skipAnonymous,
    bypassCache,
    forceYtDlp,
    skipInnertube,
    meta?.probeRange,
    preferMp4
  );
  if (directOutcome.isLive) {
    return { isLive: true };
  }
  if (directOutcome.timedOut) {
    return { timedOut: true };
  }
  if (directOutcome.stream) {
    return {
      ...directOutcome.stream,
      cached: Boolean(directOutcome.stream.cached),
      unavailable: false,
    };
  }

  if (directOutcome.unavailable && !onlyIfInnertubeReady && !meta?.skipMirror) {
    return resolveMirrorForUnavailableVideo(videoId, meta);
  }
  if (directOutcome.unavailable) {
    return { unavailable: true };
  }

  return null;
}

/**
 * Evict a cached stream URL (e.g. after upstream 403/410 rejection).
 */
export function invalidateYtStream(videoId: string): void {
  if (!videoId) return;
  const cache = getYtState().cache;
  cache.delete(videoId);
  cache.delete(`${videoId}:high`);
  cache.delete(`${videoId}:low`);
  cache.delete(`${videoId}:high:mp4`);
  cache.delete(`${videoId}:low:mp4`);
}

export function isYtVideoInnertubeSkipped(videoId: string): boolean {
  if (!videoId) return false;
  const { innertubeSkipCache } = getYtState();
  const expiresAt = innertubeSkipCache.get(videoId);
  if (!expiresAt) return false;
  if (Date.now() >= expiresAt) {
    innertubeSkipCache.delete(videoId);
    return false;
  }
  return true;
}

/**
 * Record an upstream HTTP 403 on an Innertube stream returned to `/api/music/stream`.
 * Immediately evicts the cached URL and pins a 15-minute per-video skip so concurrent
 * Range retries or subsequent requests go straight to Layer 3 (`ytdlp-daemon`) instead
 * of looping HTTP 403 in `WEB_CREATOR`.
 */
export function markYtVideoInnertube403(videoId: string, countTowardLayer2Breaker = false): void {
  if (!videoId) return;
  invalidateYtStream(videoId);
  const alreadySkipped = isYtVideoInnertubeSkipped(videoId);
  const { innertubeSkipCache } = getYtState();
  if (innertubeSkipCache.has(videoId)) {
    innertubeSkipCache.delete(videoId);
  }
  evictIfNeeded(innertubeSkipCache, MAX_UNAVAILABLE_ENTRIES);
  innertubeSkipCache.set(videoId, Date.now() + INNERTUBE_403_SKIP_TTL_MS);
  if (countTowardLayer2Breaker && !alreadySkipped) {
    recordAuthInnertubeFailure(`stream proxy HTTP 403 for ${videoId}`);
  }
}

export function recordYtdlpFallback(_isDegradation = false): void {
  getStatsState().ytdlpFallbacks += 1;
}

export function recordStreamError(message: string): void {
  if (/live stream rejected/i.test(message)) {
    return;
  }
  const stats = getStatsState();
  stats.streamErrors += 1;
  stats.lastError = message.slice(0, 300);
  stats.lastErrorAt = Date.now();
}

/**
 * Instant reset for anonymous ANDROID_VR / WARP resolver state without container restart
 * (e.g. triggered right after WARP IP rotation via POST /api/admin/resolver-reset).
 */
export function resetAnonymousResolver(): void {
  const state = getYtState();
  // Reset Layer 1 (anonymous ANDROID_VR / WARP) circuit-breaker & session
  state.anonLoginCooldownUntil = 0;
  state.anonLoginRequiredStreak = 0;
  state.anonInnertubePromise = null;
  state.anonInnertubeReady = false;
  state.anonInnertubeViaProxy = false;
  state.anonInnertubeCooldownUntil = 0;
  state.proxyCooldownUntil = 0;
  // Reset Layer 2 (cookie Innertube) circuit-breaker and allow one fresh background warmup
  state.authInnertubeCooldownUntil = 0;
  state.authInnertubeFailureStreak = 0;
  state.innertubeInitCooldownUntil = 0;
  state.layer2WarmAttempted = false;
  state.cacheGeneration += 1;
  state.cache.clear();
  state.innertubeSkipCache.clear();
  resetYtProxyAgent();
  console.log(
    '[YT RESOLVER] Reset Layer 1 & Layer 2 circuit-breakers, anonymous session, proxy agent, and stream cache'
  );
}

export function resetInnertubeAndStreamCache(slotId?: string): void {
  const state = getYtState();
  if (slotId) {
    invalidateInnertubeSlot(slotId);
    return;
  }
  state.innertubeBySlot.clear();
  state.innertubeCookieFingerprintBySlot.clear();
  state.authSessionMetaBySlot.clear();
  state.authSessionMetaInflight.clear();
  state.authInnertubeFailureStreak = 0;
  state.authInnertubeCooldownUntil = 0;
  state.layer2WarmAttempted = false;
  state.anonInnertubePromise = null;
  state.anonInnertubeReady = false;
  state.anonInnertubeViaProxy = false;
  state.anonInnertubeCooldownUntil = 0;
  state.proxyCooldownUntil = 0;
  state.anonLoginRequiredStreak = 0;
  state.anonLoginCooldownUntil = 0;
  state.cacheGeneration += 1;
  resetYtProxyAgent();
  state.lightInnertubePromise = null;
  state.innertubeInitLock = null;
  state.innertubeInitCooldownUntil = 0;
  state.innertubeReadySlotKey = null;
  state.stickySlot = null;
  state.activeSlotIndex = 0;
  state.cache.clear();
  state.unavailableCache.clear();
  state.innertubeSkipCache.clear();
  state.mirrorMap.clear();
  for (const job of state.inflight.values()) {
    if (job.graceAbortTimer) {
      clearTimeout(job.graceAbortTimer);
      job.graceAbortTimer = null;
    }
    if (!job.controller.signal.aborted) {
      job.controller.abort();
    }
  }
  state.inflight.clear();
  state.mirrorInflight.clear();
}

export function getResolverTelemetry(recommendCacheSize = 0): MonolithResolverTelemetry {
  const stats = getStatsState();
  const state = getYtState();
  const cookiesPath = getLegacyCookiesPath();

  let cookiesExists = false;
  let cookiesUpdatedAt: number | null = null;
  let cookiesSizeBytes = 0;

  try {
    if (cookiesPath && fs.existsSync(/*turbopackIgnore: true*/ cookiesPath)) {
      const st = fs.statSync(/*turbopackIgnore: true*/ cookiesPath);
      if (st.isFile()) {
        cookiesExists = st.size > 0;
        cookiesSizeBytes = st.size;
        cookiesUpdatedAt = Math.round(st.mtimeMs);
      }
    }
  } catch {
    // Ignore fs inspection error
  }

  return {
    startedAt: stats.startedAt,
    innertubeHits: stats.innertubeHits,
    ytdlpFallbacks: stats.ytdlpFallbacks,
    streamErrors: stats.streamErrors,
    lastError: stats.lastError,
    lastErrorAt: stats.lastErrorAt,
    streamCacheSize: state.cache.size,
    recommendCacheSize,
    cookiesExists,
    cookiesUpdatedAt,
    cookiesSizeBytes,
    memoryMb: checkMemoryThresholdAndAlert(),
  };
}
