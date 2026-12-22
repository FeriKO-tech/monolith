// ECHOLITH - YouTube Resolver Global State, TTL/LRU Caches, Cooldowns, Sticky Cookies & Telemetry
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Innertube } from 'youtubei.js';
import {
  classifyCookieError,
  getLegacyCookiesPath,
  parseYoutubeCookieHeaderFromFile,
  reportCookieSlotFailure,
  selectNextCookieSlot,
  type SelectedCookieSlot,
} from '../cookiePool';
import {
  checkMemoryThresholdAndAlert,
  notifyTelegramAlert,
  recordYtDegradationEvent,
} from '../telegramAlerts';
import { isYtProxyEnabled, resetYtProxyAgent } from '../ytProxy';
import {
  buildYtStreamCacheKey,
  isHeAacStreamUrl,
  isIosCompatibleAudio,
  shouldCacheYtStreamForKey,
  type YtStreamQuality,
} from '../ytCacheKey';
import {
  ANON_LOGIN_COOLDOWN_MS,
  ANON_LOGIN_STREAK_THRESHOLD,
  AUTH_INNERTUBE_COOLDOWN_MS,
  AUTH_INNERTUBE_FAILURE_THRESHOLD,
  BGUTIL_ALERT_CONSECUTIVE_THRESHOLD,
  BGUTIL_ALERT_COOLDOWN_MS,
  EXPIRE_SAFETY_MARGIN_MS,
  FALLBACK_TTL_MS,
  INNERTUBE_403_SKIP_TTL_MS,
  isConfirmedCookieRefreshError,
  isValidYtVideoId,
  MAX_CACHE_ENTRIES,
  MAX_CONCURRENT_POT_REQUESTS,
  MAX_MIRROR_ENTRIES,
  MAX_POT_CACHE_ENTRIES,
  MAX_POT_QUEUE,
  MAX_UNAVAILABLE_ENTRIES,
  MIRROR_TTL_MS,
  POT_CACHE_TTL_MS,
  POT_WAIT_TIMEOUT_MS,
  PROXY_FAILURE_COOLDOWN_MS,
  UNAVAILABLE_TTL_MS,
  type AuthSessionMetaEntry,
  type InflightDirectJob,
  type MirrorCacheEntry,
  type MonolithResolverStats,
  type MonolithResolverTelemetry,
  type MonolithYtState,
  type PoTokenCacheEntry,
  type PotSemaphoreWaiter,
  type ResolvedYtStream,
  type ResolveYtStreamResult,
} from './types';

const globalStore = globalThis as typeof globalThis & {
  __monolithYt?: MonolithYtState;
  __monolithStats?: MonolithResolverStats;
};

export function getYtState(): MonolithYtState {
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
    const s = globalStore.__monolithYt;
    if (!s.unavailableCache) s.unavailableCache = new Map<string, number>();
    if (!s.liveCache) s.liveCache = new Map<string, number>();
    if (!s.nonLiveCache) s.nonLiveCache = new Map<string, number>();
    if (!s.innertubeSkipCache) s.innertubeSkipCache = new Map<string, number>();
    if (!s.mirrorMap) s.mirrorMap = new Map<string, MirrorCacheEntry>();
    if (!s.mirrorInflight) s.mirrorInflight = new Map<string, Promise<ResolveYtStreamResult | null>>();
    if (!s.poTokenCache) s.poTokenCache = new Map<string, PoTokenCacheEntry>();
    if (s.lightInnertubePromise === undefined) s.lightInnertubePromise = null;
    if (s.innertubeInitLock === undefined) s.innertubeInitLock = null;
    if (typeof s.innertubeInitCooldownUntil !== 'number') s.innertubeInitCooldownUntil = 0;
    if (s.innertubeReadySlotKey === undefined) s.innertubeReadySlotKey = null;
    if (typeof s.activeSlotIndex !== 'number') s.activeSlotIndex = 0;
    if (s.stickySlot === undefined) s.stickySlot = null;
    if (!s.poTokenInflight) s.poTokenInflight = new Map<string, Promise<string | null>>();
    if (typeof s.potActiveCount !== 'number') s.potActiveCount = 0;
    if (!Array.isArray(s.potQueue)) s.potQueue = [];
    if (typeof s.consecutiveBgutilFailures !== 'number') s.consecutiveBgutilFailures = 0;
    if (s.anonInnertubePromise === undefined) s.anonInnertubePromise = null;
    if (typeof s.anonInnertubeReady !== 'boolean') s.anonInnertubeReady = false;
    if (typeof s.anonInnertubeViaProxy !== 'boolean') s.anonInnertubeViaProxy = false;
    if (typeof s.anonInnertubeCooldownUntil !== 'number') s.anonInnertubeCooldownUntil = 0;
    if (typeof s.proxyCooldownUntil !== 'number') s.proxyCooldownUntil = 0;
    if (typeof s.anonLoginRequiredStreak !== 'number') s.anonLoginRequiredStreak = 0;
    if (typeof s.anonLoginCooldownUntil !== 'number') s.anonLoginCooldownUntil = 0;
    if (typeof s.cacheGeneration !== 'number') s.cacheGeneration = 0;
    if (!s.innertubeCookieFingerprintBySlot) s.innertubeCookieFingerprintBySlot = new Map<string, string>();
    if (!s.authSessionMetaBySlot) s.authSessionMetaBySlot = new Map<string, AuthSessionMetaEntry>();
    if (!s.authSessionMetaInflight) {
      s.authSessionMetaInflight = new Map<string, Promise<AuthSessionMetaEntry>>();
    }
    if (typeof s.authInnertubeFailureStreak !== 'number') s.authInnertubeFailureStreak = 0;
    if (typeof s.authInnertubeCooldownUntil !== 'number') s.authInnertubeCooldownUntil = 0;
    if (typeof s.layer2WarmAttempted !== 'boolean') s.layer2WarmAttempted = false;
  }
  return globalStore.__monolithYt;
}

export function getStatsState(): MonolithResolverStats {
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

export function evictIfNeeded<V>(map: Map<string, V>, maxEntries: number): void {
  while (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (!oldestKey) break;
    map.delete(oldestKey);
  }
}

export function getCookiesFilePath(): string {
  return getLegacyCookiesPath();
}

export function getPotBaseUrl(): string {
  return (process.env.YTDLP_POT_BASE_URL?.trim() || 'http://bgutil-provider:4416').replace(
    /\/+$/,
    ''
  );
}

export function computeExpiresAt(streamUrl: string): number {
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

export function hashCookieHeader(cookieHeader: string): string {
  return crypto.createHash('sha1').update(cookieHeader).digest('hex');
}

export function recordCookieAuthDegradation(reason: string): void {
  if (isConfirmedCookieRefreshError(reason)) {
    recordYtDegradationEvent(reason);
  }
}

export function setCachedStream(cacheKey: string, entry: ResolvedYtStream): void {
  if (!shouldCacheYtStreamForKey(cacheKey, entry)) {
    return;
  }
  const { cache } = getYtState();
  if (cache.has(cacheKey)) {
    cache.delete(cacheKey);
  }
  evictIfNeeded(cache, MAX_CACHE_ENTRIES);
  cache.set(cacheKey, entry);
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
    for (const q of ['high', 'low'] as const) {
      const sharedKey = buildYtStreamCacheKey(videoId, q, false);
      const shared = cache.get(sharedKey);
      if (
        shared &&
        isIosCompatibleAudio(shared.mimeType, shared.ext) &&
        !isHeAacStreamUrl(shared.url, shared.mimeType)
      ) {
        entry = shared;
        resolvedKey = sharedKey;
        break;
      }
    }
  }
  if (!entry) return null;
  if (
    preferMp4 &&
    (!isIosCompatibleAudio(entry.mimeType, entry.ext) ||
      isHeAacStreamUrl(entry.url, entry.mimeType))
  ) {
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

export function invalidateYtStream(videoId: string): void {
  if (!videoId) return;
  const cache = getYtState().cache;
  cache.delete(videoId);
  cache.delete(`${videoId}:high`);
  cache.delete(`${videoId}:low`);
  cache.delete(`${videoId}:ios-mp4`);
  cache.delete(`${videoId}:high:mp4`);
  cache.delete(`${videoId}:low:mp4`);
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

export function markYtVideoNonLive(videoId: string): void {
  if (!videoId) return;
  const state = getYtState();
  if (state.nonLiveCache.size >= MAX_UNAVAILABLE_ENTRIES) {
    const firstKey = state.nonLiveCache.keys().next().value;
    if (firstKey) state.nonLiveCache.delete(firstKey);
  }
  state.nonLiveCache.set(videoId, Date.now() + UNAVAILABLE_TTL_MS);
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
  invalidateYtStream(videoId);
  if (state.unavailableCache.has(videoId)) {
    state.unavailableCache.delete(videoId);
  }
  evictIfNeeded(state.unavailableCache, MAX_UNAVAILABLE_ENTRIES);
  const safeTtlMs = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : UNAVAILABLE_TTL_MS;
  state.unavailableCache.set(videoId, Date.now() + safeTtlMs);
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

export function markYtVideoInnertube403(
  videoId: string,
  countTowardLayer2Breaker = false
): void {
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

export function getMirrorVideoId(originalVideoId: string): string | null {
  if (!originalVideoId) return null;
  const { mirrorMap } = getYtState();
  const entry = mirrorMap.get(originalVideoId);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt || isYtVideoUnavailable(entry.targetId)) {
    mirrorMap.delete(originalVideoId);
    return null;
  }
  mirrorMap.delete(originalVideoId);
  mirrorMap.set(originalVideoId, entry);
  return entry.targetId;
}

export function setMirrorVideoId(originalVideoId: string, targetId: string): void {
  if (
    !isValidYtVideoId(originalVideoId) ||
    !isValidYtVideoId(targetId) ||
    originalVideoId === targetId
  ) {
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

export function resetAnonSessionAndProxyAgent(useProxy: boolean): void {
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

export function recordAnonLoginRequiredHit(): void {
  const state = getYtState();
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

export function recordAuthInnertubeSuccess(): void {
  const state = getYtState();
  state.authInnertubeFailureStreak = 0;
  state.authInnertubeCooldownUntil = 0;
}

export function recordAuthInnertubeFailure(reason: string): void {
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

export function isAnonLayerReady(): boolean {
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

export function isAuthLayerReady(): boolean {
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

export function getStickyCookieSlot(): SelectedCookieSlot | null {
  const state = getYtState();
  if (state.stickySlot) {
    return state.stickySlot;
  }
  const picked = selectNextCookieSlot();
  state.stickySlot = picked;
  return picked;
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

export function getFreshStickyCookieSlot(): SelectedCookieSlot | null {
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

export function invalidateLightInnertube(): void {
  getYtState().lightInnertubePromise = null;
}

export function enforceAuthInnertubeCapacity(state: MonolithYtState, maxAllowed: number): void {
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

export async function waitForInnertubeInitLock(): Promise<void> {
  const state = getYtState();
  if (state.innertubeInitLock) {
    await state.innertubeInitLock.catch(() => {});
  }
}

export function recordBgutilFailureAndMaybeAlert(potBaseUrl: string, detail: string): void {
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

export function getCachedPoToken(videoId: string): string | null {
  const { poTokenCache } = getYtState();
  const entry = poTokenCache.get(videoId);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    poTokenCache.delete(videoId);
    return null;
  }
  poTokenCache.delete(videoId);
  poTokenCache.set(videoId, entry);
  return entry.token;
}

export function setCachedPoToken(videoId: string, token: string): void {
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

export function releasePotSlot(): void {
  const state = getYtState();
  const next = state.potQueue.shift();
  if (next) {
    next.resolve();
    return;
  }
  state.potActiveCount = Math.max(0, state.potActiveCount - 1);
}

export async function acquirePotSlot(signal?: AbortSignal): Promise<void> {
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

export function recordYtdlpFallback(isDegradation = false): void {
  void isDegradation;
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

export function resetAnonymousResolver(): void {
  const state = getYtState();
  state.anonLoginCooldownUntil = 0;
  state.anonLoginRequiredStreak = 0;
  state.anonInnertubePromise = null;
  state.anonInnertubeReady = false;
  state.anonInnertubeViaProxy = false;
  state.anonInnertubeCooldownUntil = 0;
  state.proxyCooldownUntil = 0;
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
