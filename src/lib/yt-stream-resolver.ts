import dns from 'node:dns';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  classifyCookieError,
  getLegacyCookiesPath,
  isAbortLikeError,
  isTransientNetworkError,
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
  bypassCache?: boolean;
  forceYtDlp?: boolean;
}

export interface ResolvedYtStream {
  url: string;
  ext: string;
  mimeType: string;
  headers: Record<string, string>;
  expiresAt: number;
  source: 'innertube' | 'yt-dlp';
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
  isLive?: boolean;
  timedOut?: boolean;
  transientNetwork?: boolean;
  anonHitLoginRequired?: boolean;
}

interface PoTokenCacheEntry {
  token: string;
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
  mirrorMap: Map<string, MirrorCacheEntry>;
  inflight: Map<string, InflightDirectJob>;
  mirrorInflight: Map<string, Promise<ResolveYtStreamResult | null>>;
  innertubeBySlot: Map<string, Promise<Innertube>>;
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
const MAX_INNERTUBE_INSTANCES = 2;
const INNERTUBE_LIGHT_INIT_TIMEOUT_MS = 5000;
const INNERTUBE_PLAYER_INIT_TIMEOUT_MS = 25_000;
const ANON_INNERTUBE_INIT_TIMEOUT_MS = 14_000;
const ANON_INNERTUBE_FETCH_TIMEOUT_MS = 12_000;
const INNERTUBE_INIT_FAILURE_COOLDOWN_MS = 30_000;
const PROXY_FAILURE_COOLDOWN_MS = 30_000;
const ANON_LOGIN_COOLDOWN_MS = 60 * 1000; // 60 seconds (also reset immediately by warp-watchdog)
const ANON_LOGIN_STREAK_THRESHOLD = 5;
const FALLBACK_TTL_MS = 4 * 60 * 60 * 1000;
const UNAVAILABLE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MIRROR_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const MIRROR_SEARCH_TIMEOUT_MS = 5000;
const MIN_MIRROR_DURATION_SEC = 25;
const MAX_MIRROR_DURATION_SEC = 12 * 60;
const EXPIRE_SAFETY_MARGIN_MS = 5 * 60 * 1000;
const INFLIGHT_ABORT_GRACE_MS = 6_000; // Wait 6s after last waiter disconnects before SIGKILLing yt-dlp
const POT_TIMEOUT_MS = 15_000;
const POT_WAIT_TIMEOUT_MS = 5000;
const MAX_POT_QUEUE = 6;
const POT_CACHE_TTL_MS = 25 * 60 * 1000; // 25 minutes
const MAX_POT_CACHE_ENTRIES = 300;
const MAX_CONCURRENT_POT_REQUESTS = 2;
const POT_RETRY_DELAY_MS = 800;
const BGUTIL_ALERT_CONSECUTIVE_THRESHOLD = 3;
const YTDLP_MAX_BUFFER = 4 * 1024 * 1024;
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IOS_USER_AGENT =
  'com.google.ios.youtube/19.29.1 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X;)';
const INNERTUBE_CLIENT_CANDIDATES: Types.InnerTubeClient[] = ['YTMUSIC', 'IOS', 'WEB', 'TV'];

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

  Platform.shim.eval = (data) => {
    const sandbox = {
      URL,
      URLSearchParams,
      TextDecoder,
      TextEncoder,
      atob,
      btoa,
    };
    return vm.runInNewContext(`(function() {\n${data.output}\n})()`, sandbox, {
      timeout: 2000,
    });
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
      mirrorMap: new Map<string, MirrorCacheEntry>(),
      inflight: new Map<string, InflightDirectJob>(),
      mirrorInflight: new Map<string, Promise<ResolveYtStreamResult | null>>(),
      innertubeBySlot: new Map<string, Promise<Innertube>>(),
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

export function markYtVideoUnavailable(videoId: string): void {
  if (!isValidYtVideoId(videoId)) return;
  const state = getYtState();
  state.cache.delete(videoId);
  state.cache.delete(`${videoId}:high`);
  state.cache.delete(`${videoId}:low`);
  if (state.unavailableCache.has(videoId)) {
    state.unavailableCache.delete(videoId);
  }
  evictIfNeeded(state.unavailableCache, MAX_UNAVAILABLE_ENTRIES);
  state.unavailableCache.set(videoId, Date.now() + UNAVAILABLE_TTL_MS);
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

export function getCachedYtStream(
  videoId: string,
  quality: YtStreamQuality = 'high'
): ResolvedYtStream | null {
  if (!isValidYtVideoId(videoId)) return null;
  const { cache } = getYtState();
  const key = `${videoId}:${quality}`;
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  cache.delete(key);
  cache.set(key, entry);
  return entry;
}

export function hasCachedYtStream(
  videoId: string,
  quality: YtStreamQuality = 'high'
): boolean {
  return Boolean(getCachedYtStream(videoId, quality));
}

export function isYtProxyUsableNow(): boolean {
  if (!isYtProxyEnabled()) return false;
  return Date.now() >= getYtState().proxyCooldownUntil;
}

export function isAnonPassAllowedNow(): boolean {
  return Date.now() >= getYtState().anonLoginCooldownUntil;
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
      `[YT RESOLVER] Anonymous pass hit IP-level LOGIN_REQUIRED ${ANON_LOGIN_STREAK_THRESHOLD}x in a row; pausing anonymous pass for 60s`
    );
  }
}

export function isInnertubeReady(): boolean {
  if (!isYtProxyEnabled()) return false;
  const useProxy = isYtProxyUsableNow();
  if (!useProxy) return false;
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
    if (state.innertubeReadySlotKey === slotId) {
      state.innertubeReadySlotKey = null;
    }
    if (state.stickySlot?.id === slotId) {
      state.stickySlot = null;
    }
    return;
  }
  state.innertubeBySlot.clear();
  state.lightInnertubePromise = null;
  state.innertubeReadySlotKey = null;
  state.stickySlot = null;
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

export async function getInnertube(slotOverride?: SelectedCookieSlot | null): Promise<Innertube> {
  const state = getYtState();
  const slot = slotOverride !== undefined ? slotOverride : getStickyCookieSlot();
  const slotKey = slot?.id || 'anonymous';

  const existing = state.innertubeBySlot.get(slotKey);
  if (existing) {
    return existing;
  }

  // Global init lock: never run more than 1 Innertube.create concurrently on 1/8 OCPU
  await waitForInnertubeInitLock();
  const afterWait = state.innertubeBySlot.get(slotKey);
  if (afterWait) {
    return afterWait;
  }

  const now = Date.now();
  if (state.innertubeInitCooldownUntil > now) {
    const remSec = Math.max(1, Math.ceil((state.innertubeInitCooldownUntil - now) / 1000));
    throw new Error(`Innertube init cooldown active (${remSec}s remaining)`);
  }

  Log.setLevel(Log.Level.ERROR);
  ensureYoutubeJsEvaluator();

  const cookieHeader = slot?.cookieHeader || undefined;
  const creationPromise = withInitTimeout(
    Innertube.create({
      cookie: cookieHeader,
      retrieve_player: true,
      generate_session_locally: true,
    }),
    INNERTUBE_PLAYER_INIT_TIMEOUT_MS,
    'Innertube init'
  ).then(
    (yt) => {
      state.innertubeReadySlotKey = slotKey;
      state.innertubeInitCooldownUntil = 0;
      return yt;
    },
    (err) => {
      if (state.innertubeBySlot.get(slotKey) === creationPromise) {
        state.innertubeBySlot.delete(slotKey);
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

  while (state.innertubeBySlot.size >= MAX_INNERTUBE_INSTANCES) {
    const oldestKey = state.innertubeBySlot.keys().next().value;
    if (!oldestKey) break;
    state.innertubeBySlot.delete(oldestKey);
    if (state.innertubeReadySlotKey === oldestKey) {
      state.innertubeReadySlotKey = null;
    }
  }

  state.innertubeBySlot.set(slotKey, creationPromise);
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
  videoId: string,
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
      body: JSON.stringify({ content_binding: videoId }),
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
  videoId: string,
  potBaseUrl: string,
  signal?: AbortSignal
): Promise<string | null> {
  if (signal?.aborted) return null;

  // 1. In-memory PO-token cache (25-minute TTL)
  const cached = getCachedPoToken(videoId);
  if (cached) return cached;

  // 2. In-flight deduplication per videoId (bounded by 5s total wait timeout)
  const state = getYtState();
  const existing = state.poTokenInflight.get(videoId);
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
        const res = await fetchPoTokenOnce(videoId, potBaseUrl);
        if (res.aborted) {
          return null;
        }
        if (res.token) {
          state.consecutiveBgutilFailures = 0;
          setCachedPoToken(videoId, res.token);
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
  state.poTokenInflight.set(videoId, job);
  job
    .finally(() => {
      if (state.poTokenInflight.get(videoId) === job) {
        state.poTokenInflight.delete(videoId);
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

function appendPoTokenIfMissing(rawUrl: string, poToken: string | null): string {
  if (!poToken) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.searchParams.has('pot')) {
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

async function decipherFormatUrl(
  format: ReturnType<Awaited<ReturnType<Innertube['getBasicInfo']>>['chooseFormat']>,
  player: Innertube['session']['player']
): Promise<string> {
  // Prefer direct format.url (ANDROID_VR with retrieve_player: false returns ready HTTP URLs without base.js)
  if (isPlayableHttpAudioUrl(format.url)) {
    return format.url;
  }
  if (player) {
    try {
      const deciphered = await format.decipher(player);
      if (isPlayableHttpAudioUrl(deciphered)) {
        return deciphered;
      }
    } catch {
      // No playable URL available
    }
  }
  return '';
}

async function pickAndDecipherAudioFormat(
  info: Awaited<ReturnType<Innertube['getBasicInfo']>>,
  player: Innertube['session']['player'],
  quality: YtStreamQuality
): Promise<{
  format: ReturnType<Awaited<ReturnType<Innertube['getBasicInfo']>>['chooseFormat']>;
  url: string;
} | null> {
  type AudioFormat = ReturnType<Awaited<ReturnType<Innertube['getBasicInfo']>>['chooseFormat']>;
  const targetQuality = quality === 'low' ? 'bestefficiency' : 'best';
  const tried = new Set<AudioFormat>();

  const tryFormat = async (
    candidate: AudioFormat | null | undefined
  ): Promise<{ format: AudioFormat; url: string } | null> => {
    if (!candidate || tried.has(candidate)) return null;
    tried.add(candidate);
    if (!candidate.url && !candidate.signature_cipher && !candidate.cipher) {
      return null;
    }
    const url = await decipherFormatUrl(candidate, player);
    return url ? { format: candidate, url } : null;
  };

  // 1. Prefer widely compatible audio containers: mp4 (itag 140) first, then webm (itag 251), then any audio
  const preferredContainers = ['mp4', 'webm', 'any'] as const;
  for (const preferredFmt of preferredContainers) {
    try {
      const candidate = info.chooseFormat({
        type: 'audio',
        quality: targetQuality,
        format: preferredFmt,
      });
      const hit = await tryFormat(candidate);
      if (hit) return hit;
    } catch {
      // Try next container
    }
  }

  // 2. Direct scan fallback over adaptive_formats + formats (prioritizing itag 140 / 251 / audio-only)
  const allFormats = [
    ...(info.streaming_data?.adaptive_formats || []),
    ...(info.streaming_data?.formats || []),
  ].filter(
    (f): f is AudioFormat =>
      Boolean(f && f.has_audio && (f.url || f.signature_cipher || f.cipher))
  );

  if (allFormats.length === 0) {
    return null;
  }

  const audioOnly = allFormats.filter((f) => !f.has_video);
  const pool = audioOnly.length > 0 ? audioOnly : allFormats;
  const preferredItags = quality === 'low' ? [249, 250, 139, 140, 251] : [140, 251, 250, 249];

  pool.sort((a, b) => {
    const aPref = preferredItags.indexOf(a.itag);
    const bPref = preferredItags.indexOf(b.itag);
    if (aPref !== -1 || bPref !== -1) {
      if (aPref === -1) return 1;
      if (bPref === -1) return -1;
      if (aPref !== bPref) return aPref - bPref;
    }
    return quality === 'low'
      ? (a.bitrate || 0) - (b.bitrate || 0)
      : (b.bitrate || 0) - (a.bitrate || 0);
  });

  for (const candidate of pool.slice(0, 6)) {
    const hit = await tryFormat(candidate);
    if (hit) return hit;
  }

  return null;
}

async function resolveViaAnonAndroidVr(
  videoId: string,
  quality: YtStreamQuality,
  useProxy: boolean
): Promise<DirectResolveOutcome> {
  let sawTransientNetwork = false;

  try {
    let yt = await getAnonInnertube(useProxy);

    let info: Awaited<ReturnType<Innertube['getBasicInfo']>> | null = null;
    for (let netTry = 0; netTry < 2; netTry++) {
      try {
        info = await yt.getBasicInfo(videoId);
        break;
      } catch (clientErr) {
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
            await sleepWithAbort(TRANSIENT_RETRY_DELAY_MS);
            yt = await getAnonInnertube(useProxy);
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

    const picked = await pickAndDecipherAudioFormat(info, yt.session.player, quality);
    if (picked) {
      const { mimeType, ext } = inferMimeAndExt(picked.format.mime_type);
      getYtState().anonLoginRequiredStreak = 0;
      console.log(
        `[YT RESOLVER] Resolved ${videoId} anonymously via ANDROID_VR (proxy=${useProxy})`
      );
      return {
        stream: {
          url: picked.url,
          ext,
          mimeType,
          headers: {
            'User-Agent': DEFAULT_USER_AGENT,
            Accept: '*/*',
            'Accept-Language': 'en-US,en;q=0.9',
          },
          expiresAt: computeExpiresAt(picked.url),
          source: 'innertube',
          viaProxy: useProxy,
          usedCookies: false,
        },
        unavailable: false,
      };
    }

    // No playable format: count ONLY genuine IP-level bot/login blocks toward streak (and reset session);
    // age-gates, UNPLAYABLE, Video unavailable, and empty formats fall through cleanly to yt-dlp.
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

async function resolveViaInnertube(
  videoId: string,
  quality: YtStreamQuality = 'high',
  onlyIfReady = false,
  skipAnonymous = false
): Promise<DirectResolveOutcome> {
  // When YT_PROXY is disabled (default: off), skip anonymous ANDROID_VR immediately —
  // direct datacenter IPs hit LOGIN_REQUIRED, so go straight to yt-dlp + bgutil + cookiePool.
  if (!isYtProxyEnabled() || !isYtProxyUsableNow()) {
    return { stream: null, unavailable: false };
  }

  const state = getYtState();
  if (onlyIfReady && !isInnertubeReady()) {
    return { stream: null, unavailable: false };
  }

  // Primary layer (when YT_PROXY is enabled & healthy): Anonymous ANDROID_VR via proxy (zero cookies).
  // Innertube WEB + cookies.txt is intentionally omitted because googlevideo.com rejects those URLs with HTTP 403;
  // any fallback immediately proceeds to yt-dlp (anon proxy -> cookiePool + bgutil-provider).
  if (!skipAnonymous && isAnonPassAllowedNow()) {
    const canRunAnon =
      !onlyIfReady ||
      (state.anonInnertubeReady &&
        state.anonInnertubeViaProxy === true &&
        Boolean(state.anonInnertubePromise));
    if (canRunAnon) {
      return resolveViaAnonAndroidVr(videoId, quality, true);
    }
  }

  return { stream: null, unavailable: false };
}

async function resolveViaYtDlp(
  videoId: string,
  quality: YtStreamQuality = 'high',
  signal?: AbortSignal,
  skipAnonymous = false
): Promise<DirectResolveOutcome> {
  if (signal?.aborted) {
    return { stream: null, unavailable: false };
  }
  const formatSelector =
    quality === 'low'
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
    usedCookies: boolean
  ): ResolvedYtStream | null => {
    const finalUrl = rawUrl?.trim();
    if (!finalUrl || !finalUrl.startsWith('http')) return null;
    const { mimeType, ext } = inferMimeAndExt(undefined, extRaw);
    return {
      url: finalUrl,
      ext,
      mimeType,
      headers: sanitizeYtDlpHeaders(rawHeaders),
      expiresAt: computeExpiresAt(finalUrl),
      source: 'yt-dlp',
      viaProxy,
      usedCookies,
    };
  };

  // Step 2a: Try yt-dlp anonymously via YT_PROXY + bgutil-provider WITHOUT --cookies
  if (!skipAnonymous && isYtProxyUsableNow() && isAnonPassAllowedNow()) {
    const proxyUrl = getYtProxyUrl();
    if (proxyUrl) {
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
          ? buildResolvedStream(res.url, res.ext, res.http_headers, true, false)
          : null;
        if (parsed) {
          getYtState().anonLoginRequiredStreak = 0;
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
      ? buildResolvedStream(res.url, res.ext, res.http_headers, false, Boolean(slot))
      : null;
    if (!parsed) {
      return { stream: null, unavailable: false };
    }

    if (slot) {
      reportCookieSlotSuccess(slot.id);
    }
    return { stream: parsed, unavailable: false };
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
      return { stream: null, unavailable: true };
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
      return { stream: null, unavailable: false, timedOut: isTimeout, transientNetwork: true };
    }
    return { stream: null, unavailable: false };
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
  forceYtDlp = false
): Promise<DirectResolveOutcome> {
  const { cache, inflight } = getYtState();
  const cacheKey = `${videoId}:${quality}`;
  if (!bypassCache) {
    const cached = cache.get(cacheKey);
    if (cached) {
      if (Date.now() < cached.expiresAt) {
        const matchesConstraints =
          (!skipAnonymous || cached.usedCookies === true) &&
          (!forceYtDlp || cached.source === 'yt-dlp');
        if (matchesConstraints) {
          cache.delete(cacheKey);
          cache.set(cacheKey, cached);
          return { stream: cached, unavailable: false };
        }
      } else {
        cache.delete(cacheKey);
      }
    }
  }

  if (isYtVideoUnavailable(videoId)) {
    return { stream: null, unavailable: true };
  }

  if (signal?.aborted) {
    return { stream: null, unavailable: false };
  }

  const effectiveAllowYtDlp = forceYtDlp ? true : allowYtDlp;
  const fullJobKey = forceYtDlp
    ? `${cacheKey}:force-ytdlp${skipAnonymous ? ':no-anon' : ''}`
    : skipAnonymous
      ? `${cacheKey}:no-anon`
      : cacheKey;

  // Coalesce onto an already-running full playback resolve (prevents duplicate yt-dlp across Range requests)
  if (!bypassCache || forceYtDlp) {
    const existingFullJob = inflight.get(fullJobKey);
    if (existingFullJob && !existingFullJob.controller.signal.aborted) {
      return attachToInflightDirectJob(existingFullJob, signal);
    }
  }

  const prefetchKey = `${cacheKey}:no-ytdlp`;
  if (!skipAnonymous && !bypassCache && !forceYtDlp) {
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

  // Background prefetch strictly skips if Innertube is not already warmed & ready
  if (onlyIfInnertubeReady && !forceYtDlp && !isInnertubeReady()) {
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
    if (!forceYtDlp) {
      primary = await resolveViaInnertube(
        videoId,
        quality,
        onlyIfInnertubeReady,
        skipAnonymous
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
        markYtVideoUnavailable(videoId);
        stats.streamErrors += 1;
        stats.lastError = `Video unavailable on YouTube for ${videoId}`;
        stats.lastErrorAt = Date.now();
        return { stream: null, unavailable: true };
      }
    }

    // Background prefetch mode: never spawn yt-dlp on weak 1/8 OCPU VPS
    if (!effectiveAllowYtDlp || jobController.signal.aborted) {
      return { stream: null, unavailable: false, transientNetwork: primary?.transientNetwork };
    }

    const skipAnonYtDlp = skipAnonymous || Boolean(primary?.anonHitLoginRequired);
    const fallback = await resolveViaYtDlp(
      videoId,
      quality,
      jobController.signal,
      skipAnonYtDlp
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
      markYtVideoUnavailable(videoId);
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
  const cachedTargetId = getMirrorVideoId(originalVideoId);
  if (cachedTargetId) {
    const cachedHit = await resolveDirectYtStream(cachedTargetId, quality, meta?.signal, allowYtDlp);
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
        Boolean(meta?.onlyIfInnertubeReady)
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
  const bypassCache = Boolean(meta?.bypassCache);
  const forceYtDlp = Boolean(meta?.forceYtDlp);
  const directOutcome = await resolveDirectYtStream(
    videoId,
    quality,
    meta?.signal,
    allowYtDlp,
    onlyIfInnertubeReady,
    skipAnonymous,
    bypassCache,
    forceYtDlp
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
      unavailable: false,
    };
  }

  if (directOutcome.unavailable && !onlyIfInnertubeReady) {
    return resolveMirrorForUnavailableVideo(videoId, meta);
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
  state.anonLoginCooldownUntil = 0;
  state.anonLoginRequiredStreak = 0;
  state.anonInnertubePromise = null;
  state.anonInnertubeReady = false;
  state.anonInnertubeViaProxy = false;
  state.anonInnertubeCooldownUntil = 0;
  state.proxyCooldownUntil = 0;
  state.cacheGeneration += 1;
  state.cache.clear();
  resetYtProxyAgent();
  console.log('[YT RESOLVER] Anonymous resolver state, proxy agent, and stream cache reset');
}

export function resetInnertubeAndStreamCache(slotId?: string): void {
  const state = getYtState();
  if (slotId) {
    invalidateInnertubeSlot(slotId);
    return;
  }
  state.innertubeBySlot.clear();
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
