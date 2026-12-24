// ECHOLITH - Dynamic Home Stream Node Router (Localhost vs Remote Stream Node via Lightweight Firestore REST)
'use client';

import { firebaseConfig, isFirebaseConfigured } from './firebaseConfig';
import { isIOS, isNativeApp } from './platform';
import type { TrackItem } from './store';

export type StreamNodeStatus = 'local' | 'online' | 'offline' | 'checking';

export interface StreamNodeState {
  status: StreamNodeStatus;
  activeUrl: string;
  firestoreUrl: string;
  customUrl: string;
  lastCheckedAt: number | null;
  lastSuccessAt?: number | null;
}

const CUSTOM_NODE_KEY = 'monolith_custom_node_url';
const LAST_NODE_URL_KEY = 'monolith_last_node_url';
const AUDIUS_FALLBACK_HOST = 'https://discoveryprovider.audius.co';
const YT_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const PREFETCH_DEDUPE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const prefetchedYtIds = new Map<string, number>();
const inflightPrefetchKeys = new Set<string>();

function hasFreshPrefetchEntry(key: string): boolean {
  const expiresAt = prefetchedYtIds.get(key);
  if (!expiresAt) return false;
  if (Date.now() >= expiresAt) {
    prefetchedYtIds.delete(key);
    return false;
  }
  return true;
}

function markPrefetchedKey(key: string): void {
  if (prefetchedYtIds.has(key)) {
    prefetchedYtIds.delete(key);
  }
  while (prefetchedYtIds.size >= 300) {
    const oldest = prefetchedYtIds.keys().next().value;
    if (!oldest) break;
    prefetchedYtIds.delete(oldest);
  }
  prefetchedYtIds.set(key, Date.now() + PREFETCH_DEDUPE_TTL_MS);
}

// In-memory cached Data Saver preference (avoids repeated JSON.parse(localStorage) on every resolveStreamUrl)
let cachedSettingsRaw: string | null = null;
let cachedDataSaver = false;
let lastSettingsCheckAt = 0;
const SETTINGS_MEMO_TTL_MS = 1500;

export function isDataSaverActive(): boolean {
  if (typeof window === 'undefined') return false;
  const now = Date.now();
  if (now - lastSettingsCheckAt < SETTINGS_MEMO_TTL_MS) {
    return cachedDataSaver;
  }
  lastSettingsCheckAt = now;
  try {
    const raw = localStorage.getItem('monolith_settings');
    if (raw === cachedSettingsRaw) {
      return cachedDataSaver;
    }
    cachedSettingsRaw = raw;
    if (!raw) {
      cachedDataSaver = false;
      return false;
    }
    const parsed = JSON.parse(raw);
    cachedDataSaver = parsed?.audioQuality === 'saver';
    return cachedDataSaver;
  } catch {
    cachedDataSaver = false;
    return false;
  }
}

interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
}

/**
 * Returns true when background track prefetching should pause to protect weak
 * mobile connections (offline, app Data Saver, browser Save-Data, 2g, or slow-2g).
 */
export function shouldSkipBackgroundPrefetch(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (!navigator.onLine) return true;
  if (isDataSaverActive()) return true;
  const nav = navigator as Navigator & {
    connection?: NetworkInformationLike;
    mozConnection?: NetworkInformationLike;
    webkitConnection?: NetworkInformationLike;
  };
  const conn = nav.connection || nav.mozConnection || nav.webkitConnection;
  if (!conn) return false;
  if (conn.saveData === true) return true;
  const eff = typeof conn.effectiveType === 'string' ? conn.effectiveType.toLowerCase() : '';
  return eff === '2g' || eff === 'slow-2g';
}

export function getLastWorkingNodeUrl(): string {
  if (typeof window === 'undefined') return '';
  try {
    const saved = (localStorage.getItem(LAST_NODE_URL_KEY) || '').trim().replace(/\/+$/, '');
    return /^https?:\/\//i.test(saved) ? saved : '';
  } catch {
    return '';
  }
}

function saveLastWorkingNodeUrl(url: string): void {
  if (typeof window === 'undefined') return;
  const clean = (url || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(clean)) return;
  try {
    localStorage.setItem(LAST_NODE_URL_KEY, clean);
  } catch {}
}

const PLACEHOLDER_TITLE_RE = /^YouTube Stream \([a-zA-Z0-9_-]{11}\)$/i;
const PLACEHOLDER_ARTIST_RE =
  /^(?:shared track|youtube audio|youtube creator|youtube artist)$/i;

function appendYoutubeMetaParams(
  params: URLSearchParams,
  title?: string,
  artist?: string
): void {
  const cleanTitle = title?.trim().slice(0, 120);
  const cleanArtist = artist?.trim().slice(0, 120);
  if (cleanTitle && !params.has('title') && !PLACEHOLDER_TITLE_RE.test(cleanTitle)) {
    params.set('title', cleanTitle);
  }
  if (cleanArtist && !params.has('artist') && !PLACEHOLDER_ARTIST_RE.test(cleanArtist)) {
    params.set('artist', cleanArtist);
  }
}

export interface PrefetchableTrack {
  id?: string;
  source?: string;
  title?: string;
  artist?: string;
  duration?: number;
  catalogMeta?: boolean;
  streamUrl?: string;
}

const SC_ID_REGEX = /^\d{4,16}$/;

export function extractYoutubeId(track?: { id?: string; source?: string } | null): string | null {
  if (!track?.id) return null;
  const isYt = track.source === 'youtube' || track.id.startsWith('yt-');
  if (!isYt) return null;
  const raw = track.id.replace(/^yt-/, '');
  return YT_ID_REGEX.test(raw) ? raw : null;
}

export function extractSoundCloudId(track?: { id?: string; source?: string } | null): string | null {
  if (!track?.id) return null;
  const isSc = track.source === 'soundcloud' || track.id.startsWith('sc-');
  if (!isSc) return null;
  const raw = track.id.replace(/^sc-/, '');
  return SC_ID_REGEX.test(raw) ? raw : null;
}

function isCatalogPrefetchTrack(track?: PrefetchableTrack | null): boolean {
  if (!track) return false;
  return Boolean(
    track.source === 'spotify' ||
      track.catalogMeta ||
      track.streamUrl?.includes('/api/music/resolve-track')
  );
}

export function buildClientYtPrefetchKey(
  videoId: string,
  quality: 'low' | 'high',
  iosCompat: boolean
): string {
  // iOS shares one AAC-LC itag 140 stream across high & low quality settings
  return iosCompat ? `yt:${videoId}:ios-mp4` : `yt:${videoId}:${quality}`;
}

function buildTrackPrefetchTarget(
  track?: PrefetchableTrack | null
): { prefetchKey: string; url: string } | null {
  if (!track) return null;
  if (track.source === 'local') return null;

  const quality: 'low' | 'high' = isDataSaverActive() ? 'low' : 'high';
  const iosCompat = isIOS();

  // 1. YouTube
  const videoId = extractYoutubeId(track);
  if (videoId) {
    const prefetchKey = buildClientYtPrefetchKey(videoId, quality, iosCompat);
    const params = new URLSearchParams({ provider: 'youtube', id: videoId, quality });
    if (iosCompat) params.set('compat', 'ios');
    appendYoutubeMetaParams(params, track.title, track.artist);
    return {
      prefetchKey,
      url: resolveApiUrl(`/api/music/prefetch?${params.toString()}`),
    };
  }

  // 2. SoundCloud Native
  const scId = extractSoundCloudId(track);
  if (scId) {
    const prefetchKey = `sc:${scId}${iosCompat ? ':ios' : ''}`;
    const params = new URLSearchParams({ provider: 'soundcloud', id: scId });
    if (iosCompat) params.set('compat', 'ios');
    return {
      prefetchKey,
      url: resolveApiUrl(`/api/music/prefetch?${params.toString()}`),
    };
  }

  // 3. Spotify / Official Label Catalog
  if (isCatalogPrefetchTrack(track)) {
    const title = track.title?.trim().slice(0, 120) || '';
    const artist = track.artist?.trim().slice(0, 120) || '';
    if (!title && !artist) return null;
    const prefetchKey = `sp:${(track.id || `${artist}::${title}`).toLowerCase()}${iosCompat ? ':ios' : ''}`;
    const params = new URLSearchParams({ provider: 'spotify' });
    if (title) params.set('title', title);
    if (artist) params.set('artist', artist);
    if (typeof track.duration === 'number' && Number.isFinite(track.duration) && track.duration > 0) {
      params.set('duration', String(Math.round(track.duration)));
    }
    if (iosCompat) params.set('compat', 'ios');
    return {
      prefetchKey,
      url: resolveApiUrl(`/api/music/prefetch?${params.toString()}`),
    };
  }

  return null;
}

export function isYoutubePrefetched(idOrVideoId: string): boolean {
  const cleanId = idOrVideoId.replace(/^yt-/, '');
  const quality: 'low' | 'high' = isDataSaverActive() ? 'low' : 'high';
  return hasFreshPrefetchEntry(buildClientYtPrefetchKey(cleanId, quality, isIOS()));
}

const DEFAULT_HOVER_PREFETCH_DELAY_MS = 90;
const TOUCH_PREFETCH_DELAY_MS = 80;
const TOUCH_PREFETCH_MOVE_CANCEL_PX = 8;
let pendingPrefetchTimer: ReturnType<typeof setTimeout> | null = null;
let activePrefetchController: AbortController | null = null;
let pendingTouchPrefetch: {
  timer: ReturnType<typeof setTimeout> | null;
  track: PrefetchableTrack;
  startX: number;
  startY: number;
  pointerId: number;
  fired: boolean;
} | null = null;
let touchScrollCancelAttached = false;

export function cancelPendingTouchPrefetch(): void {
  if (touchScrollCancelAttached && typeof window !== 'undefined') {
    window.removeEventListener('scroll', cancelPendingTouchPrefetch, true);
    touchScrollCancelAttached = false;
  }
  if (!pendingTouchPrefetch) return;
  if (pendingTouchPrefetch.timer) {
    clearTimeout(pendingTouchPrefetch.timer);
    pendingTouchPrefetch.timer = null;
  }
  pendingTouchPrefetch = null;
}

/**
 * Scroll-safe pointerdown prefetch for mobile touch & desktop clicks:
 * - Mouse primary button: prefetches immediately.
 * - Touch / pen: waits 80 ms and cancels if the finger moves > 8 px or scrolls
 *   so swiping through a list never spams the Stream Node; fires immediately on clean quick tap-up.
 */
export function armPointerDownPrefetch(
  track: PrefetchableTrack | null | undefined,
  event: { pointerType: string; button: number; clientX: number; clientY: number; pointerId: number }
): void {
  cancelPendingTouchPrefetch();
  if (!track || track.source === 'local') return;
  if (shouldSkipBackgroundPrefetch()) return;

  if (event.pointerType === 'mouse') {
    if (event.button === 0) {
      void prefetchTrackNow(track);
    }
    return;
  }

  const entry = {
    timer: null as ReturnType<typeof setTimeout> | null,
    track,
    startX: event.clientX,
    startY: event.clientY,
    pointerId: event.pointerId,
    fired: false,
  };
  if (typeof window !== 'undefined' && !touchScrollCancelAttached) {
    window.addEventListener('scroll', cancelPendingTouchPrefetch, { capture: true, passive: true });
    touchScrollCancelAttached = true;
  }
  entry.timer = setTimeout(() => {
    if (pendingTouchPrefetch !== entry || entry.fired) return;
    entry.fired = true;
    entry.timer = null;
    if (touchScrollCancelAttached && typeof window !== 'undefined') {
      window.removeEventListener('scroll', cancelPendingTouchPrefetch, true);
      touchScrollCancelAttached = false;
    }
    void prefetchTrackNow(entry.track);
  }, TOUCH_PREFETCH_DELAY_MS);
  pendingTouchPrefetch = entry;
}

export function movePointerDownPrefetch(event: {
  clientX: number;
  clientY: number;
  pointerId: number;
}): void {
  const entry = pendingTouchPrefetch;
  if (!entry || entry.pointerId !== event.pointerId) return;
  const dx = Math.abs(event.clientX - entry.startX);
  const dy = Math.abs(event.clientY - entry.startY);
  if (dx > TOUCH_PREFETCH_MOVE_CANCEL_PX || dy > TOUCH_PREFETCH_MOVE_CANCEL_PX) {
    cancelPendingTouchPrefetch();
  }
}

export function releasePointerDownPrefetch(event: {
  clientX: number;
  clientY: number;
  pointerId: number;
}): void {
  const entry = pendingTouchPrefetch;
  if (!entry || entry.pointerId !== event.pointerId) return;
  const dx = Math.abs(event.clientX - entry.startX);
  const dy = Math.abs(event.clientY - entry.startY);
  const shouldFireNow =
    !entry.fired &&
    dx <= TOUCH_PREFETCH_MOVE_CANCEL_PX &&
    dy <= TOUCH_PREFETCH_MOVE_CANCEL_PX;
  const targetTrack = entry.track;
  cancelPendingTouchPrefetch();
  if (shouldFireNow && !shouldSkipBackgroundPrefetch()) {
    void prefetchTrackNow(targetTrack);
  }
}

export function cancelPendingHoverPrefetch(): void {
  if (pendingPrefetchTimer) {
    clearTimeout(pendingPrefetchTimer);
    pendingPrefetchTimer = null;
  }
}

export function cancelPendingYoutubePrefetch(): void {
  cancelPendingHoverPrefetch();
  if (activePrefetchController) {
    activePrefetchController.abort();
    activePrefetchController = null;
  }
}

/**
 * Immediate single-track multi-provider prefetch (YouTube, SoundCloud, Spotify Catalog)
 * with strict 1x-per-session deduplication. Used by pointerdown head-start and queue warming.
 */
export async function prefetchTrackNow(
  track?: PrefetchableTrack | null,
  externalSignal?: AbortSignal
): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (externalSignal?.aborted) return false;
  if (shouldSkipBackgroundPrefetch()) return false;
  if (!isLocalOrigin() && nodeState.status !== 'online') return false;

  const target = buildTrackPrefetchTarget(track);
  if (!target) return false;

  if (pendingPrefetchTimer) {
    clearTimeout(pendingPrefetchTimer);
    pendingPrefetchTimer = null;
  }

  if (hasFreshPrefetchEntry(target.prefetchKey) || inflightPrefetchKeys.has(target.prefetchKey)) {
    return false;
  }

  inflightPrefetchKeys.add(target.prefetchKey);
  try {
    const res = await fetch(target.url, { method: 'GET', signal: externalSignal });
    // Only cache dedupe entry when server actually warmed the stream (NOT on 204 skipped/busy)
    if (res.ok && res.status !== 204) {
      markPrefetchedKey(target.prefetchKey);
      return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    inflightPrefetchKeys.delete(target.prefetchKey);
  }
}

/**
 * Soft single-slot debounced hover prefetch (default 180ms) supporting YouTube, SoundCloud,
 * and Spotify Catalog tracks. Automatically cancels previous hover prefetch so list scanning
 * never spams Oracle VPS.
 */
export function prefetchTrackDebounced(
  track?: PrefetchableTrack | null,
  delayMs = DEFAULT_HOVER_PREFETCH_DELAY_MS
): void {
  if (typeof window === 'undefined') return;
  if (shouldSkipBackgroundPrefetch()) return;
  if (!isLocalOrigin() && nodeState.status !== 'online') return;

  const target = buildTrackPrefetchTarget(track);
  if (!target) return;

  if (hasFreshPrefetchEntry(target.prefetchKey) || inflightPrefetchKeys.has(target.prefetchKey)) {
    return;
  }

  if (pendingPrefetchTimer) {
    clearTimeout(pendingPrefetchTimer);
    pendingPrefetchTimer = null;
  }

  pendingPrefetchTimer = setTimeout(() => {
    pendingPrefetchTimer = null;
    if (shouldSkipBackgroundPrefetch()) return;
    if (!isLocalOrigin() && nodeState.status !== 'online') return;
    if (hasFreshPrefetchEntry(target.prefetchKey) || inflightPrefetchKeys.has(target.prefetchKey)) {
      return;
    }

    // Abort any older in-flight background hover prefetch so at most 1 hover request is active
    if (activePrefetchController) {
      activePrefetchController.abort();
      activePrefetchController = null;
    }

    inflightPrefetchKeys.add(target.prefetchKey);
    const controller = new AbortController();
    activePrefetchController = controller;

    fetch(target.url, { method: 'GET', signal: controller.signal })
      .then((res) => {
        if (res.ok && res.status !== 204) {
          markPrefetchedKey(target.prefetchKey);
        }
      })
      .catch(() => {
        // Leave unmarked on failure/abort so track can retry later
      })
      .finally(() => {
        inflightPrefetchKeys.delete(target.prefetchKey);
        if (activePrefetchController === controller) {
          activePrefetchController = null;
        }
      });
  }, delayMs);
}

/** Backwards-compatible alias delegating to multi-provider prefetchTrackNow. */
export async function prefetchYoutubeTrackNow(
  track?: PrefetchableTrack | null,
  externalSignal?: AbortSignal
): Promise<boolean> {
  return prefetchTrackNow(track, externalSignal);
}

/** Backwards-compatible alias delegating to multi-provider prefetchTrackDebounced. */
export function prefetchYoutubeTrack(track?: PrefetchableTrack | null): void {
  prefetchTrackDebounced(track, DEFAULT_HOVER_PREFETCH_DELAY_MS);
}

const HEALTH_ATTEMPT_1_TIMEOUT_MS = 6_000;
const HEALTH_RETRY_DELAY_MS = 1_200;
const HEALTH_ATTEMPT_2_TIMEOUT_MS = 8_000;
const POSITIVE_HEALTH_CACHE_TTL_MS = 5_000;
const NEGATIVE_HEALTH_CACHE_TTL_MS = 2_000;
const STALE_HEALTH_RECHECK_MS = 60_000;
const FIRESTORE_SETTLE_TIMEOUT_MS = 6_000;
const FIRESTORE_REST_TIMEOUT_MS = 4_500;
const FIRESTORE_REST_REFRESH_TTL_MS = 5 * 60 * 1000;
const RECONNECT_BACKOFF_MS = [5_000, 10_000, 20_000, 30_000, 60_000] as const;

let nodeState: StreamNodeState = {
  status: 'local',
  activeUrl: '',
  firestoreUrl: '',
  customUrl: '',
  lastCheckedAt: null,
  lastSuccessAt: null,
};

let firestoreSyncInFlight = false;
let lastFirestoreRestFetchAt = 0;
let firestoreSettleTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<(state: StreamNodeState) => void>();
let activeAudiusHostCache = AUDIUS_FALLBACK_HOST;
let firestoreInitialResolved = false;
let firestoreDocConfirmedOffline = false;
let routerInitialized = false;

let lastSuccessfulHealthCheckAt: number | null = null;
const healthResultCache = new Map<string, { ok: boolean; checkedAt: number }>();
const healthCheckInFlight = new Map<string, Promise<boolean>>();

let evalGeneration = 0;
let activeEvaluatePromise: Promise<void> | null = null;
let activeEvaluateUrl = '';

let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttemptIndex = 0;

function isBrowserOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableHttpStatus(status: number): boolean {
  return (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    status === 520 ||
    status === 521 ||
    status === 522 ||
    status === 524
  );
}

export function getLastStreamNodeSuccessAt(): number | null {
  return lastSuccessfulHealthCheckAt;
}

export function isStreamNodeCheckInFlight(): boolean {
  return Boolean(activeEvaluatePromise) || healthCheckInFlight.size > 0;
}

function stopAutoReconnect(resetBackoff = true): void {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (resetBackoff) {
    reconnectAttemptIndex = 0;
  }
}

function scheduleAutoReconnect(): void {
  if (typeof window === 'undefined' || isLocalOrigin()) {
    stopAutoReconnect(true);
    return;
  }
  if (!isBrowserOnline()) {
    stopAutoReconnect(false);
    return;
  }
  if (nodeState.status === 'online' || nodeState.status === 'local') {
    stopAutoReconnect(true);
    return;
  }
  if (reconnectTimer) {
    return;
  }

  const delayMs =
    RECONNECT_BACKOFF_MS[Math.min(reconnectAttemptIndex, RECONNECT_BACKOFF_MS.length - 1)];
  reconnectAttemptIndex = Math.min(reconnectAttemptIndex + 1, RECONNECT_BACKOFF_MS.length - 1);

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (!isBrowserOnline()) {
      stopAutoReconnect(false);
      return;
    }
    if (nodeState.status === 'online' || nodeState.status === 'local') {
      stopAutoReconnect(true);
      return;
    }
    if (!firestoreSyncInFlight && isFirebaseConfigured) {
      firestoreInitialResolved = false;
      firestoreDocConfirmedOffline = false;
      startOnlineStreamNodeSync(getCustomNodeUrl() || getLastWorkingNodeUrl());
      return;
    }
    void evaluateAndUpdateNode({ background: true, bypassCache: true });
  }, delayMs);
}

export function setActiveAudiusHost(host: string) {
  if (host && host.startsWith('http')) {
    activeAudiusHostCache = host.replace(/\/+$/, '');
  }
}

export function isLocalOrigin(): boolean {
  if (typeof window === 'undefined') return true;
  if (isNativeApp()) return false;
  const h = window.location.hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1';
}

export function getCustomNodeUrl(): string {
  if (typeof window === 'undefined') return '';
  try {
    return (localStorage.getItem(CUSTOM_NODE_KEY) || '').trim().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function notify() {
  const snapshot = { ...nodeState };
  listeners.forEach((cb) => cb(snapshot));
}

export function subscribeStreamNode(cb: (state: StreamNodeState) => void): () => void {
  listeners.add(cb);
  cb({ ...nodeState });
  return () => {
    listeners.delete(cb);
  };
}

export function getStreamNodeSnapshot(): StreamNodeState {
  return { ...nodeState };
}

/**
 * Wait briefly for the initial Stream Node URL resolution (Firestore + /api/health)
 * so remote auth checks know whether a Stream Node backend is reachable.
 * Never aborts or cancels the underlying background health check when timeoutMs elapses.
 */
export function awaitStreamNodeResolution(timeoutMs = 2000): Promise<StreamNodeState> {
  if (typeof window === 'undefined' || isLocalOrigin()) {
    return Promise.resolve({ ...nodeState });
  }
  if (!isBrowserOnline()) {
    return Promise.resolve({ ...nodeState, status: 'offline' });
  }
  const hasKnownCandidate = Boolean(getCustomNodeUrl() || nodeState.firestoreUrl);
  const settledRemote =
    nodeState.status === 'online' ||
    (firestoreInitialResolved && nodeState.status === 'offline') ||
    (hasKnownCandidate && nodeState.status !== 'checking');
  if (settledRemote) {
    return Promise.resolve({ ...nodeState });
  }

  return new Promise((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (snap: StreamNodeState) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      unsub();
      resolve(snap);
    };

    const unsub = subscribeStreamNode((snap) => {
      if (snap.status === 'online') {
        finish(snap);
        return;
      }
      if (firestoreInitialResolved && snap.status !== 'checking') {
        finish(snap);
      }
    });

    timer = setTimeout(() => {
      finish({ ...nodeState });
    }, timeoutMs);
  });
}

async function probeHealthOnce(
  cleanUrl: string,
  timeoutMs: number
): Promise<{ ok: boolean; retryable: boolean }> {
  if (!isBrowserOnline()) {
    return { ok: false, retryable: false };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${cleanUrl}/api/health`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, retryable: isRetryableHttpStatus(res.status) };
    }
    const data = await res.json().catch(() => null);
    if (!data) {
      return { ok: false, retryable: isBrowserOnline() };
    }
    return {
      ok: Boolean(data?.ok && data?.service === 'monolith-node'),
      retryable: false,
    };
  } catch {
    return { ok: false, retryable: isBrowserOnline() };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Resilient Stream Node /api/health probe:
 * - Attempt 1: 6000ms timeout, cache: 'no-store'
 * - Retry on network/timeout/502/503/504 (when online): 1200ms pause + Attempt 2 (8000ms timeout)
 * - Reports offline (false) only when both consecutive attempts fail
 * - Negative result cached for at most 2000ms (completely bypassed on force/manual checks)
 * - In-flight deduplicated per URL
 */
export async function checkStreamNodeHealth(
  url: string,
  options?: { bypassCache?: boolean; force?: boolean }
): Promise<boolean> {
  if (!isBrowserOnline()) return false;
  const cleanUrl = (url || '').trim().replace(/\/+$/, '');
  if (!cleanUrl) return false;

  const ignoreCache = Boolean(options?.bypassCache || options?.force);
  const now = Date.now();
  if (ignoreCache) {
    healthResultCache.delete(cleanUrl);
  } else {
    const cached = healthResultCache.get(cleanUrl);
    if (cached) {
      const ttl = cached.ok ? POSITIVE_HEALTH_CACHE_TTL_MS : NEGATIVE_HEALTH_CACHE_TTL_MS;
      if (now - cached.checkedAt < ttl) {
        return cached.ok;
      }
      healthResultCache.delete(cleanUrl);
    }
  }

  const existing = healthCheckInFlight.get(cleanUrl);
  if (existing) {
    return existing;
  }

  const probePromise = (async (): Promise<boolean> => {
    const attempt1 = await probeHealthOnce(cleanUrl, HEALTH_ATTEMPT_1_TIMEOUT_MS);
    if (attempt1.ok) {
      const ts = Date.now();
      lastSuccessfulHealthCheckAt = ts;
      healthResultCache.set(cleanUrl, { ok: true, checkedAt: ts });
      return true;
    }

    if (attempt1.retryable && isBrowserOnline()) {
      await sleep(HEALTH_RETRY_DELAY_MS);
      if (isBrowserOnline()) {
        const attempt2 = await probeHealthOnce(cleanUrl, HEALTH_ATTEMPT_2_TIMEOUT_MS);
        if (attempt2.ok) {
          const ts = Date.now();
          lastSuccessfulHealthCheckAt = ts;
          healthResultCache.set(cleanUrl, { ok: true, checkedAt: ts });
          return true;
        }
      }
    }

    healthResultCache.set(cleanUrl, { ok: false, checkedAt: Date.now() });
    return false;
  })().finally(() => {
    if (healthCheckInFlight.get(cleanUrl) === probePromise) {
      healthCheckInFlight.delete(cleanUrl);
    }
  });

  healthCheckInFlight.set(cleanUrl, probePromise);
  return probePromise;
}

export async function checkNodeHealth(
  url: string,
  options?: { bypassCache?: boolean; force?: boolean }
): Promise<boolean> {
  return checkStreamNodeHealth(url, options);
}

async function evaluateAndUpdateNode(options?: {
  background?: boolean;
  bypassCache?: boolean;
}): Promise<void> {
  if (isLocalOrigin()) {
    const now = Date.now();
    lastSuccessfulHealthCheckAt = now;
    stopAutoReconnect(true);
    nodeState = {
      status: 'local',
      activeUrl: '',
      firestoreUrl: '',
      customUrl: '',
      lastCheckedAt: now,
      lastSuccessAt: now,
    };
    notify();
    return;
  }

  const customUrl = getCustomNodeUrl();
  const cachedLastUrl = firestoreDocConfirmedOffline ? '' : getLastWorkingNodeUrl();
  let candidateUrl = customUrl || nodeState.firestoreUrl || cachedLastUrl;

  if (!isBrowserOnline()) {
    stopAutoReconnect(false);
    nodeState = {
      ...nodeState,
      customUrl,
      activeUrl: candidateUrl,
      status: 'offline',
      lastCheckedAt: Date.now(),
    };
    notify();
    return;
  }

  if (
    !candidateUrl &&
    isFirebaseConfigured &&
    !firestoreDocConfirmedOffline &&
    options?.bypassCache
  ) {
    const parsed = await fetchStreamNodeDocViaRest(4000);
    if (parsed) {
      firestoreInitialResolved = true;
      lastFirestoreRestFetchAt = Date.now();
      firestoreDocConfirmedOffline = parsed.explicitlyOffline;
      const nextFirestoreUrl = parsed.explicitlyOffline ? '' : parsed.url;
      nodeState = {
        ...nodeState,
        firestoreUrl: nextFirestoreUrl,
      };
      if (nextFirestoreUrl) {
        saveLastWorkingNodeUrl(nextFirestoreUrl);
        candidateUrl = customUrl || nextFirestoreUrl;
      }
    }
  }

  if (!candidateUrl) {
    const nextStatus: StreamNodeStatus = firestoreInitialResolved ? 'offline' : 'checking';
    nodeState = {
      ...nodeState,
      customUrl,
      activeUrl: '',
      status: nextStatus,
      ...(firestoreInitialResolved ? { lastCheckedAt: Date.now() } : {}),
    };
    notify();
    if (nextStatus === 'offline') {
      scheduleAutoReconnect();
    }
    return;
  }

  // Deduplicate parallel evaluations targeting the exact same node URL
  if (activeEvaluatePromise && activeEvaluateUrl === candidateUrl) {
    if (!options?.background && nodeState.status !== 'online' && nodeState.status !== 'checking') {
      nodeState = {
        ...nodeState,
        customUrl,
        activeUrl: candidateUrl,
        status: 'checking',
      };
      notify();
    }
    return activeEvaluatePromise;
  }

  const myGen = ++evalGeneration;

  // During quiet background checks, keep current status to prevent UI flicker
  const keepCurrentStatus =
    Boolean(options?.background) &&
    ((nodeState.status === 'online' && nodeState.activeUrl === candidateUrl) ||
      nodeState.status === 'offline');

  if (!keepCurrentStatus) {
    nodeState = {
      ...nodeState,
      customUrl,
      activeUrl: candidateUrl,
      status: 'checking',
    };
    notify();
  }

  const run = (async () => {
    const healthy = await checkStreamNodeHealth(candidateUrl, {
      bypassCache: options?.bypassCache,
    });

    // Discard stale probe if a newer URL/evaluation superseded this one
    if (myGen !== evalGeneration) {
      return;
    }

    const checkedAt = Date.now();
    if (healthy) {
      saveLastWorkingNodeUrl(candidateUrl);
      lastSuccessfulHealthCheckAt = checkedAt;
      stopAutoReconnect(true);
      nodeState = {
        ...nodeState,
        customUrl,
        activeUrl: candidateUrl,
        status: 'online',
        lastCheckedAt: checkedAt,
        lastSuccessAt: checkedAt,
      };
      notify();
    } else {
      nodeState = {
        ...nodeState,
        customUrl,
        activeUrl: candidateUrl,
        status: 'offline',
        lastCheckedAt: checkedAt,
      };
      notify();
      scheduleAutoReconnect();
    }
  })().finally(() => {
    if (activeEvaluatePromise === run) {
      activeEvaluatePromise = null;
      activeEvaluateUrl = '';
    }
  });

  activeEvaluatePromise = run;
  activeEvaluateUrl = candidateUrl;
  return run;
}

export async function setCustomNodeUrl(url: string): Promise<void> {
  if (typeof window === 'undefined') return;
  const cleaned = url.trim().replace(/\/+$/, '');
  try {
    if (cleaned) {
      localStorage.setItem(CUSTOM_NODE_KEY, cleaned);
    } else {
      localStorage.removeItem(CUSTOM_NODE_KEY);
    }
  } catch {}
  healthResultCache.clear();
  stopAutoReconnect(true);
  await evaluateAndUpdateNode({ background: false, bypassCache: true });
}

export async function clearCustomNodeUrl(): Promise<void> {
  await setCustomNodeUrl('');
}

export async function recheckStreamNodeHealth(options?: {
  force?: boolean;
  background?: boolean;
}): Promise<void> {
  const force = options?.force ?? true;
  if (force) {
    healthResultCache.clear();
    stopAutoReconnect(true);
  }
  if (
    (force || !nodeState.firestoreUrl) &&
    !firestoreSyncInFlight &&
    isFirebaseConfigured &&
    isBrowserOnline()
  ) {
    firestoreInitialResolved = false;
    firestoreDocConfirmedOffline = false;
    startOnlineStreamNodeSync(getCustomNodeUrl() || getLastWorkingNodeUrl());
  }
  await evaluateAndUpdateNode({
    background: Boolean(options?.background),
    bypassCache: force,
  });
}

export function notifyBrowserOffline(): void {
  if (typeof window === 'undefined' || isLocalOrigin()) return;
  healthResultCache.clear();
  stopAutoReconnect(false);
  nodeState = {
    ...nodeState,
    status: 'offline',
    lastCheckedAt: Date.now(),
  };
  notify();
}

/**
 * Trigger a quiet background health check on connectivity/focus/visibility resume.
 * Protected against parallel in-flight checks; runs when node is offline or last success > 60s ago.
 */
export async function maybeRecheckStreamNodeOnResume(
  reason: 'online' | 'focus' | 'visible'
): Promise<void> {
  if (typeof window === 'undefined' || isLocalOrigin()) return;
  if (!isBrowserOnline()) return;

  if (reason === 'online') {
    healthResultCache.clear();
    stopAutoReconnect(true);
  }

  const restDocStale =
    lastFirestoreRestFetchAt === 0 ||
    Date.now() - lastFirestoreRestFetchAt > FIRESTORE_REST_REFRESH_TTL_MS;
  if (
    !firestoreSyncInFlight &&
    isFirebaseConfigured &&
    (reason === 'online' || !nodeState.firestoreUrl || restDocStale)
  ) {
    firestoreInitialResolved = false;
    firestoreDocConfirmedOffline = false;
    startOnlineStreamNodeSync(getCustomNodeUrl() || getLastWorkingNodeUrl());
    return;
  }

  if (activeEvaluatePromise || healthCheckInFlight.size > 0) {
    await (activeEvaluatePromise ?? Promise.resolve());
    return;
  }

  const isStale =
    lastSuccessfulHealthCheckAt === null ||
    Date.now() - lastSuccessfulHealthCheckAt > STALE_HEALTH_RECHECK_MS;
  const shouldRecheck = reason === 'online' || nodeState.status === 'offline' || isStale;
  if (!shouldRecheck) return;

  await evaluateAndUpdateNode({
    background: true,
    bypassCache: reason === 'online',
  });
}

interface FirestoreRestStreamNodeDoc {
  fields?: {
    url?: { stringValue?: string };
    status?: { stringValue?: string };
  };
}

/**
 * Pure parser for the Firestore REST API response of documents/system/streamNode.
 * Avoids loading the 565 KB firebase/firestore Web SDK just to read one public routing URL.
 */
export function parseStreamNodeFirestoreRestDoc(
  raw: unknown
): { url: string; explicitlyOffline: boolean } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const fields = (raw as FirestoreRestStreamNodeDoc).fields;
  if (!fields || typeof fields !== 'object') return null;

  const rawUrl =
    typeof fields.url?.stringValue === 'string'
      ? fields.url.stringValue.trim().replace(/\/+$/, '')
      : '';
  const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : '';
  const explicitlyOffline = fields.status?.stringValue === 'offline';

  return { url, explicitlyOffline };
}

async function fetchStreamNodeDocViaRest(
  timeoutMs = FIRESTORE_REST_TIMEOUT_MS
): Promise<{ url: string; explicitlyOffline: boolean } | null> {
  const projectId = firebaseConfig.projectId.trim();
  if (!isFirebaseConfigured || !projectId || !isBrowserOnline()) return null;

  const endpoint = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/(default)/documents/system/streamNode`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(endpoint, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data: unknown = await res.json().catch(() => null);
    return parseStreamNodeFirestoreRestDoc(data);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

let deferredOnlineInitListenerAttached = false;

function startOnlineStreamNodeSync(optimisticUrl: string): void {
  // Fetch public system/streamNode via lightweight Firestore REST API (zero firebase/firestore SDK download)
  if (isFirebaseConfigured && !firestoreSyncInFlight) {
    firestoreSyncInFlight = true;

    // Safety net separated from UI boot timeout: if Firestore REST has not responded within 6000ms,
    // evaluate using any known candidate without discarding cached last-working URL.
    if (firestoreSettleTimer) clearTimeout(firestoreSettleTimer);
    firestoreSettleTimer = setTimeout(() => {
      firestoreSettleTimer = null;
      if (!firestoreInitialResolved) {
        firestoreInitialResolved = true;
        if (!activeEvaluatePromise) {
          void evaluateAndUpdateNode({ background: nodeState.status === 'online' });
        }
      }
    }, FIRESTORE_SETTLE_TIMEOUT_MS);

    void fetchStreamNodeDocViaRest(FIRESTORE_REST_TIMEOUT_MS)
      .then((parsed) => {
        firestoreInitialResolved = true;
        if (firestoreSettleTimer) {
          clearTimeout(firestoreSettleTimer);
          firestoreSettleTimer = null;
        }
        if (!parsed) {
          void evaluateAndUpdateNode({ background: nodeState.status === 'online' });
          return;
        }
        lastFirestoreRestFetchAt = Date.now();
        firestoreDocConfirmedOffline = parsed.explicitlyOffline;
        const nextFirestoreUrl = parsed.explicitlyOffline ? '' : parsed.url;
        const sameActiveUrl =
          Boolean(nextFirestoreUrl) &&
          !getCustomNodeUrl() &&
          nextFirestoreUrl === nodeState.activeUrl &&
          nodeState.status === 'online';

        nodeState = {
          ...nodeState,
          firestoreUrl: nextFirestoreUrl,
        };
        if (nextFirestoreUrl) {
          saveLastWorkingNodeUrl(nextFirestoreUrl);
        }
        void evaluateAndUpdateNode({
          background: sameActiveUrl || nodeState.status === 'offline',
        });
      })
      .catch(() => {
        firestoreInitialResolved = true;
        if (firestoreSettleTimer) {
          clearTimeout(firestoreSettleTimer);
          firestoreSettleTimer = null;
        }
      })
      .finally(() => {
        firestoreSyncInFlight = false;
      });
  } else if (!isFirebaseConfigured) {
    firestoreInitialResolved = true;
  }

  void evaluateAndUpdateNode({ background: Boolean(optimisticUrl) });
}

export function initStreamNodeRouter(): void {
  if (typeof window === 'undefined') return;
  if (routerInitialized) return;
  routerInitialized = true;

  if (isLocalOrigin()) {
    const now = Date.now();
    lastSuccessfulHealthCheckAt = now;
    nodeState = {
      status: 'local',
      activeUrl: '',
      firestoreUrl: '',
      customUrl: '',
      lastCheckedAt: now,
      lastSuccessAt: now,
    };
    notify();
    return;
  }

  const customUrl = getCustomNodeUrl();
  const cachedNodeUrl = getLastWorkingNodeUrl();
  const optimisticUrl = customUrl || cachedNodeUrl;

  // Offline fast-path: skip Firestore system/streamNode & /api/health fetch until connectivity returns
  if (!isBrowserOnline()) {
    firestoreInitialResolved = true;
    nodeState = {
      ...nodeState,
      customUrl,
      firestoreUrl: nodeState.firestoreUrl || cachedNodeUrl,
      activeUrl: optimisticUrl,
      status: 'offline',
      lastCheckedAt: Date.now(),
    };
    notify();

    if (!deferredOnlineInitListenerAttached) {
      deferredOnlineInitListenerAttached = true;
      window.addEventListener(
        'online',
        () => {
          deferredOnlineInitListenerAttached = false;
          void maybeRecheckStreamNodeOnResume('online');
        },
        { once: true }
      );
    }
    return;
  }

  // Optimistic boot: immediately reuse last known working node URL to eliminate 1-2s cold-start waterfall
  if (optimisticUrl) {
    nodeState = {
      ...nodeState,
      customUrl,
      firestoreUrl: nodeState.firestoreUrl || cachedNodeUrl,
      activeUrl: optimisticUrl,
      status: 'online',
    };
    notify();
  } else {
    nodeState = {
      ...nodeState,
      customUrl,
      activeUrl: '',
      status: 'checking',
    };
    notify();
  }

  startOnlineStreamNodeSync(optimisticUrl);
}

/**
 * Returns the best known remote Stream Node base URL (empty on localhost, where relative /api/* applies).
 */
export function getKnownStreamNodeBaseUrl(): string {
  if (isLocalOrigin()) return '';
  return (
    nodeState.activeUrl ||
    getCustomNodeUrl() ||
    nodeState.firestoreUrl ||
    (!firestoreDocConfirmedOffline ? getLastWorkingNodeUrl() : '')
  )
    .trim()
    .replace(/\/+$/, '');
}

/**
 * Returns true when the app has a usable Stream Node endpoint to attempt real API requests against,
 * even if the cached health status temporarily blinked to 'offline'.
 */
export function hasReachableStreamNodeCandidate(): boolean {
  if (!isBrowserOnline()) return false;
  if (isLocalOrigin()) return true;
  return Boolean(getKnownStreamNodeBaseUrl());
}

/**
 * Immediately promotes Stream Node state back to 'online' (clearing any stale negative offline cache)
 * after a live API request like /api/music/search or /api/music/for-you succeeds with HTTP 200.
 */
export function markStreamNodeOnline(sourceBaseUrl?: string): void {
  const now = Date.now();
  if (isLocalOrigin()) {
    lastSuccessfulHealthCheckAt = now;
    stopAutoReconnect(true);
    if (nodeState.status !== 'local') {
      nodeState = {
        ...nodeState,
        status: 'local',
        lastCheckedAt: now,
        lastSuccessAt: now,
      };
      notify();
    }
    return;
  }

  const cleanSource = (sourceBaseUrl || getKnownStreamNodeBaseUrl() || '')
    .trim()
    .replace(/\/+$/, '');
  if (!cleanSource) return;

  firestoreDocConfirmedOffline = false;
  healthResultCache.clear();
  healthResultCache.set(cleanSource, { ok: true, checkedAt: now });
  lastSuccessfulHealthCheckAt = now;
  saveLastWorkingNodeUrl(cleanSource);
  stopAutoReconnect(true);

  const shouldNotify =
    nodeState.status !== 'online' || nodeState.activeUrl !== cleanSource;
  nodeState = {
    ...nodeState,
    activeUrl: cleanSource,
    status: 'online',
    lastCheckedAt: now,
    lastSuccessAt: now,
  };
  if (shouldNotify) {
    notify();
  }
}

/**
 * Resolves an API path like '/api/music/search?q=...' against the active stream node.
 * Returns relative path on localhost, or 'https://<node>/api/...' on remote web.app.
 */
export function resolveApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (isLocalOrigin()) return normalizedPath;

  const base = getKnownStreamNodeBaseUrl();
  if (!base) return normalizedPath;
  return `${base}${normalizedPath}`;
}

let cachedNativeIosHlsSupport: boolean | null = null;

function supportsNativeIosHls(): boolean {
  if (cachedNativeIosHlsSupport !== null) return cachedNativeIosHlsSupport;
  if (typeof window === 'undefined' || typeof document === 'undefined' || !isIOS()) {
    cachedNativeIosHlsSupport = false;
    return false;
  }
  try {
    const probe = document.createElement('audio');
    cachedNativeIosHlsSupport = Boolean(
      probe.canPlayType('application/vnd.apple.mpegurl') !== '' ||
        probe.canPlayType('application/x-mpegurl') !== ''
    );
  } catch {
    cachedNativeIosHlsSupport = false;
  }
  return cachedNativeIosHlsSupport;
}

/**
 * Resolves a stored streamUrl dynamically at playback or download time.
 * NEVER persists temporary tunnel URLs in IndexedDB/localStorage/Firestore.
 * Handles Audius direct fallback automatically when Home Stream Node is offline.
 */
export function resolveStreamUrl(
  streamUrl: string,
  options?: { download?: boolean; title?: string; artist?: string }
): string {
  if (!streamUrl) return '';

  const isMonolithAudioRoute =
    streamUrl.includes('/api/music/stream') ||
    streamUrl.includes('/api/music/hls/') ||
    streamUrl.includes('/api/music/sc-hls');

  // Already a direct blob: or external http(s) non-proxy URL
  if (streamUrl.startsWith('blob:') || (streamUrl.startsWith('http') && !isMonolithAudioRoute)) {
    return streamUrl;
  }

  // Parse query params cleanly if relative '/api/music/stream?...'
  let resolved = streamUrl;
  if (streamUrl.startsWith('http') && isMonolithAudioRoute) {
    try {
      const parsed = new URL(streamUrl);
      resolved = `${parsed.pathname}${parsed.search}`;
    } catch {}
  }

  // Extract & normalize query parameters
  let provider = '';
  let id = '';
  try {
    const qIdx = resolved.indexOf('?');
    let basePath = qIdx !== -1 ? resolved.slice(0, qIdx) : resolved;
    const sp = new URLSearchParams(qIdx !== -1 ? resolved.slice(qIdx + 1) : '');
    provider = (sp.get('provider') || '').toLowerCase();
    id = sp.get('id') || '';

    // Append download=1 for fast disk-cached full download mode (always progressive /api/music/stream)
    if (options?.download) {
      if (basePath.includes('/api/music/sc-hls')) {
        basePath = '/api/music/stream';
        sp.delete('mode');
        if (!sp.has('provider')) sp.set('provider', 'soundcloud');
        provider = 'soundcloud';
      } else if (basePath.includes('/api/music/hls/')) {
        basePath = '/api/music/stream';
      }
      if (basePath.includes('/api/music/stream') && !sp.has('download')) {
        sp.set('download', '1');
      }
    }

    // Append quality=low when Data Saver mode is active (cached in memory, no repeated JSON.parse)
    if (
      (basePath.includes('/api/music/stream') || basePath.includes('/api/music/hls/')) &&
      !sp.has('quality')
    ) {
      if (isDataSaverActive()) {
        sp.set('quality', 'low');
      }
    }

    // Attach title & artist for YouTube Smart Mirror Fallback when original video is unavailable,
    // and request MP4/AAC explicitly on iOS devices (WebKit/AVFoundation cannot play WebM/Opus).
    // For live iOS YouTube playback (non-download), route to Apple Native HLS v7 VOD (`playlist.m3u8`)
    // so AVPlayer decodes after ~162 KB (`init.mp4` + `seg-0.m4s`) instead of progressive fMP4's
    // 5-step ~1 MB Range waterfall. Desktop/macOS Safari stays on `/api/music/stream` for Web Audio DSP.
    if (provider === 'youtube' && basePath.includes('/api/music/stream')) {
      appendYoutubeMetaParams(sp, options?.title, options?.artist);
      if (isIOS() && !sp.has('compat')) {
        sp.set('compat', 'ios');
      }
      if (!options?.download && sp.get('download') !== '1' && supportsNativeIosHls()) {
        basePath = basePath.replace(/\/api\/music\/stream\/?$/, '/api/music/hls/playlist.m3u8');
      }
    } else if (provider === 'soundcloud' && basePath.includes('/api/music/stream')) {
      if (isIOS() && !sp.has('compat')) {
        sp.set('compat', 'ios');
      }
      // For live iOS SoundCloud playback (non-download), stream directly via native Apple HLS proxy
      // (~300-500 ms startup, zero waiting for 30-50 segments on VPS disk; progressive MP3 auto-redirects).
      if (!options?.download && sp.get('download') !== '1' && supportsNativeIosHls() && id) {
        basePath = basePath.replace(/\/api\/music\/stream\/?$/, '/api/music/sc-hls');
        sp.set('mode', 'playlist');
        sp.delete('provider');
      }
    }

    const nextQuery = sp.toString();
    resolved = nextQuery ? `${basePath}?${nextQuery}` : basePath;
  } catch {
    if (options?.download && resolved.includes('/api/music/stream') && !resolved.includes('download=1')) {
      resolved += resolved.includes('?') ? '&download=1' : '?download=1';
    }
  }

  // Stream Audius directly from public discovery nodes even when the stream node is online
  // so 320 kbps MP3 traffic never consumes Oracle VPS CPU/bandwidth.
  if (provider === 'audius' && id) {
    return `${activeAudiusHostCache}/v1/tracks/${encodeURIComponent(id)}/stream?app_name=ECHOLITH`;
  }

  // If on localhost, use relative Next.js route directly
  if (isLocalOrigin()) {
    return resolved;
  }

  // On remote domain (e.g. monolith-audio.web.app)
  if (nodeState.status === 'online' && nodeState.activeUrl) {
    return `${nodeState.activeUrl}${resolved}`;
  }

  // Return empty or resolved if offline and YouTube (caller checks nodeState.status for toast)
  return nodeState.activeUrl ? `${nodeState.activeUrl}${resolved}` : '';
}

export interface SoundCloudTrackPreviewItem {
  title: string;
  artist: string;
  durationSec: number;
  coverUrl?: string;
  nativeTrack?: TrackItem;
  needsYoutubeMatch?: boolean;
}

export interface SoundCloudImportPreviewData {
  source: 'soundcloud';
  title: string;
  coverUrl?: string;
  tracks: SoundCloudTrackPreviewItem[];
}

export interface YouTubePlaylistPreviewData {
  playlistName: string;
  tracks: TrackItem[];
  skippedUnavailableCount?: number;
}

export async function fetchYoutubePlaylist(
  url: string,
  signal?: AbortSignal
): Promise<YouTubePlaylistPreviewData> {
  const res = await fetch(resolveApiUrl(`/api/music/playlist?url=${encodeURIComponent(url)}`), {
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) {
    throw new Error(data?.error || `Failed to load YouTube playlist (${res.status})`);
  }
  if (!Array.isArray(data?.tracks) || data.tracks.length === 0) {
    throw new Error('Playlist contains no playable tracks or is private.');
  }
  return {
    playlistName: String(data.playlistName || 'Imported Playlist'),
    tracks: data.tracks as TrackItem[],
    ...(typeof data.skippedUnavailableCount === 'number' && data.skippedUnavailableCount > 0
      ? { skippedUnavailableCount: Math.floor(data.skippedUnavailableCount) }
      : {}),
  };
}

export interface SpotifyPlaylistFetchTrack {
  title: string;
  artist: string;
  durationSec: number;
  coverUrl?: string;
  spotifyTrackId?: string;
  id?: string;
  uri?: string;
}

export interface SpotifyPlaylistFetchData {
  kind: 'playlist' | 'album';
  spotifyId: string;
  title: string;
  ownerOrArtist: string;
  coverUrl?: string;
  totalTracks?: number;
  fetchedTracks?: number;
  truncatedBySpotifyLimit?: boolean;
  tracks: SpotifyPlaylistFetchTrack[];
}

export async function fetchSpotifyPlaylist(
  url: string,
  signal?: AbortSignal
): Promise<SpotifyPlaylistFetchData> {
  const res = await fetch(resolveApiUrl('/api/music/import-spotify'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ url }),
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) {
    throw new Error(data?.error || `Failed to load Spotify (${res.status})`);
  }
  if (!Array.isArray(data?.tracks) || data.tracks.length === 0) {
    throw new Error('No tracks found in this Spotify link.');
  }
  return {
    kind: data.kind === 'album' ? 'album' : 'playlist',
    spotifyId: String(data.spotifyId || ''),
    title: String(data.title || 'Spotify Import'),
    ownerOrArtist: String(data.ownerOrArtist || 'Spotify'),
    coverUrl: typeof data.coverUrl === 'string' ? data.coverUrl : undefined,
    totalTracks: typeof data.totalTracks === 'number' ? data.totalTracks : data.tracks.length,
    fetchedTracks:
      typeof data.fetchedTracks === 'number' ? data.fetchedTracks : data.tracks.length,
    truncatedBySpotifyLimit: Boolean(data.truncatedBySpotifyLimit),
    tracks: data.tracks,
  };
}

export async function fetchSoundCloudPlaylist(
  url: string,
  signal?: AbortSignal
): Promise<SoundCloudImportPreviewData> {
  const res = await fetch(resolveApiUrl('/api/music/import-soundcloud'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ url }),
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) {
    throw new Error(data?.error || `Failed to load SoundCloud (${res.status})`);
  }
  if (!Array.isArray(data?.tracks) || data.tracks.length === 0) {
    throw new Error('No tracks found in this SoundCloud link.');
  }

  return {
    source: 'soundcloud',
    title: String(data.title || 'SoundCloud Playlist'),
    coverUrl: typeof data.coverUrl === 'string' ? data.coverUrl : undefined,
    tracks: data.tracks,
  };
}

export interface SearchArtistItem {
  id: string;
  name: string;
  subscribers?: string;
  avatarUrl?: string;
  source?: 'youtube' | 'soundcloud' | 'merged';
  artistUrl?: string;
  scUserId?: string;
}

export interface SearchPlaylistItem {
  id: string;
  title: string;
  author?: string;
  authorId?: string;
  authorUrl?: string;
  itemCount?: string;
  coverUrl?: string;
  source?: 'youtube' | 'soundcloud';
  permalinkUrl?: string;
  trackCount?: number;
  year?: string;
  isAlbum?: boolean;
}

export interface CachedSearchPayload {
  tracks: TrackItem[];
  artists: SearchArtistItem[];
  playlists: SearchPlaylistItem[];
  total?: number;
  cacheHit?: boolean;
}

interface ClientCacheEntry<T> {
  data: T;
  timestamp: number;
}

const MAX_CLIENT_SEARCH_CACHE = 80;
const CLIENT_SEARCH_TTL_MS = 5 * 60 * 1000;
const clientSearchCache = new Map<string, ClientCacheEntry<CachedSearchPayload>>();

const MAX_CLIENT_SUGGEST_CACHE = 60;
const clientSuggestCache = new Map<string, ClientCacheEntry<string[]>>();

const MAX_CLIENT_VIDEO_CLIP_CACHE = 150;
const CLIENT_VIDEO_CLIP_TTL_MS = 60 * 60 * 1000; // 1 hour per session
const clientVideoClipCache = new Map<string, ClientCacheEntry<string | null>>();

const MAX_CLIENT_CATALOG_RESOLVE_CACHE = 120;
const CLIENT_CATALOG_RESOLVE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const clientCatalogResolveCache = new Map<string, ClientCacheEntry<TrackItem>>();

function readLruEntry<T>(
  map: Map<string, ClientCacheEntry<T>>,
  key: string,
  ttlMs: number
): T | null {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > ttlMs) {
    map.delete(key);
    return null;
  }
  map.delete(key);
  map.set(key, entry);
  return entry.data;
}

function writeLruEntry<T>(
  map: Map<string, ClientCacheEntry<T>>,
  key: string,
  data: T,
  maxEntries: number
): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, { data, timestamp: Date.now() });
}

export function buildClientSearchKey(query: string, provider: string): string {
  return `${query.trim().toLowerCase()}::${provider.trim().toLowerCase()}`;
}

/** Synchronously checks the 80-entry / 5m client LRU cache for an instant hit. */
export function getCachedClientSearch(
  query: string,
  provider: string
): CachedSearchPayload | null {
  return readLruEntry(
    clientSearchCache,
    buildClientSearchKey(query, provider),
    CLIENT_SEARCH_TTL_MS
  );
}

/** Stores a search response in the client LRU cache. */
export function setCachedClientSearch(
  query: string,
  provider: string,
  data: CachedSearchPayload
): void {
  writeLruEntry(
    clientSearchCache,
    buildClientSearchKey(query, provider),
    data,
    MAX_CLIENT_SEARCH_CACHE
  );
}

export interface SearchMusicWithCacheParams {
  query?: string;
  provider: string;
  filter?: string;
  signal?: AbortSignal;
  bypassCache?: boolean;
  timeoutMs?: number;
}

function createCombinedTimeoutSignal(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort(new DOMException('Request timed out', 'TimeoutError'));
        }, timeoutMs)
      : null;

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

/**
 * Fetches /api/music/search with AbortSignal cancellation, 7000ms mobile-safe timeout,
 * automatic offline -> online promotion on HTTP 200, and client LRU caching.
 */
export async function searchMusicWithCache({
  query = '',
  provider,
  filter = 'all',
  signal,
  bypassCache = false,
  timeoutMs = 7000,
}: SearchMusicWithCacheParams): Promise<CachedSearchPayload> {
  const normalizedQuery = query.trim();

  if (!isLocalOrigin() && nodeState.status === 'checking') {
    await awaitStreamNodeResolution(4500);
  }

  if (!bypassCache) {
    const cached = getCachedClientSearch(normalizedQuery, provider);
    if (cached) return cached;
  }

  const knownBase = getKnownStreamNodeBaseUrl();
  if (!isLocalOrigin() && !knownBase) {
    throw new Error('No stream node URL configured');
  }

  const params = new URLSearchParams();
  if (normalizedQuery) {
    params.set('q', normalizedQuery);
    params.set('type', filter || 'all');
  }
  params.set('provider', provider);

  const combined = createCombinedTimeoutSignal(signal, timeoutMs);
  try {
    const res = await fetch(resolveApiUrl(`/api/music/search?${params.toString()}`), {
      signal: combined.signal,
    });
    if (!res.ok) {
      throw new Error(`Search request failed (${res.status})`);
    }

    // Live HTTP 200 from Stream Node immediately revives node status from any cached 'offline' blink
    markStreamNodeOnline(knownBase);

    const json = await res.json();
    const payload: CachedSearchPayload = {
      tracks: Array.isArray(json?.tracks) ? json.tracks : [],
      artists: Array.isArray(json?.artists) ? json.artists : [],
      playlists: Array.isArray(json?.playlists) ? json.playlists : [],
      total: typeof json?.total === 'number' ? json.total : undefined,
      cacheHit: res.headers.get('X-Search-Cache') === 'HIT',
    };

    const hasResults =
      payload.tracks.length > 0 || payload.artists.length > 0 || payload.playlists.length > 0;
    if (hasResults && (!normalizedQuery || !filter || filter === 'all')) {
      setCachedClientSearch(normalizedQuery, provider, payload);
    }

    return payload;
  } catch (err) {
    if (combined.didTimeout() && !signal?.aborted) {
      throw new Error(`Search request timed out (${timeoutMs}ms)`);
    }
    throw err;
  } finally {
    combined.cleanup();
  }
}

/** Fetches autocomplete suggestions with AbortSignal support, 4500ms timeout, and a 5m client LRU cache. */
export async function fetchSearchSuggestionsWithCache(
  query: string,
  signal?: AbortSignal,
  timeoutMs = 4500
): Promise<string[]> {
  const key = query.trim().toLowerCase();
  if (!key) return [];

  if (!isLocalOrigin() && nodeState.status === 'checking') {
    await awaitStreamNodeResolution(3000);
  }

  const cached = readLruEntry(clientSuggestCache, key, CLIENT_SEARCH_TTL_MS);
  if (cached) return cached;

  const knownBase = getKnownStreamNodeBaseUrl();
  if (!isLocalOrigin() && !knownBase) return [];

  const combined = createCombinedTimeoutSignal(signal, timeoutMs);
  try {
    const res = await fetch(
      resolveApiUrl(`/api/music/suggest?q=${encodeURIComponent(query.trim())}`),
      { signal: combined.signal }
    );
    if (!res.ok) return [];

    markStreamNodeOnline(knownBase);

    const data = await res.json();
    const items = Array.isArray(data?.suggestions)
      ? data.suggestions.slice(0, 8).map(String)
      : [];

    if (items.length > 0) {
      writeLruEntry(clientSuggestCache, key, items, MAX_CLIENT_SUGGEST_CACHE);
    }
    return items;
  } finally {
    combined.cleanup();
  }
}

export interface OfficialVideoClipResponse {
  videoId: string | null;
  matched: boolean;
  cached?: boolean;
}

/**
 * Synchronously checks the in-memory session cache for a resolved official music video clip ID.
 * Returns `undefined` on cache miss, `null` on cached miss, or an 11-char videoId on hit.
 */
export function getCachedOfficialVideoClip(trackVideoId: string): string | null | undefined {
  const key = trackVideoId.trim();
  if (!key) return undefined;
  const entry = clientVideoClipCache.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.timestamp > CLIENT_VIDEO_CLIP_TTL_MS) {
    clientVideoClipCache.delete(key);
    return undefined;
  }
  clientVideoClipCache.delete(key);
  clientVideoClipCache.set(key, entry);
  return entry.data;
}

/**
 * Lazily resolves an official music video clip for a studio YouTube Music Art Track
 * via `/api/music/video-clip` with in-memory session caching and AbortSignal cancellation.
 */
export async function fetchOfficialVideoClip(
  params: {
    videoId: string;
    artist?: string;
    title?: string;
    duration?: number;
  },
  signal?: AbortSignal,
  timeoutMs = 4500
): Promise<OfficialVideoClipResponse> {
  const cleanId = params.videoId.trim();
  if (!cleanId) return { videoId: null, matched: false, cached: false };

  const cached = getCachedOfficialVideoClip(cleanId);
  if (cached !== undefined) {
    return { videoId: cached, matched: Boolean(cached), cached: true };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { videoId: null, matched: false, cached: false };
  }

  if (!isLocalOrigin() && nodeState.status === 'checking') {
    await awaitStreamNodeResolution(2500);
  }

  if (signal?.aborted) {
    return { videoId: null, matched: false, cached: false };
  }

  const knownBase = getKnownStreamNodeBaseUrl();
  if (!isLocalOrigin() && !knownBase) {
    return { videoId: null, matched: false, cached: false };
  }

  const sp = new URLSearchParams();
  sp.set('videoId', cleanId);
  if (params.artist?.trim()) sp.set('artist', params.artist.trim().slice(0, 140));
  if (params.title?.trim()) sp.set('title', params.title.trim().slice(0, 180));
  if (typeof params.duration === 'number' && Number.isFinite(params.duration) && params.duration > 0) {
    sp.set('duration', String(Math.round(params.duration)));
  }

  const combined = createCombinedTimeoutSignal(signal, timeoutMs);
  try {
    const res = await fetch(resolveApiUrl(`/api/music/video-clip?${sp.toString()}`), {
      method: 'GET',
      signal: combined.signal,
    });
    if (!res.ok) {
      return { videoId: null, matched: false, cached: false };
    }
    const json = await res.json().catch(() => null);
    const resolvedId =
      typeof json?.videoId === 'string' && YT_ID_REGEX.test(json.videoId.trim())
        ? json.videoId.trim()
        : null;
    const matched = Boolean(json?.matched && resolvedId);
    writeLruEntry(
      clientVideoClipCache,
      cleanId,
      matched ? resolvedId : null,
      MAX_CLIENT_VIDEO_CLIP_CACHE
    );
    return {
      videoId: matched ? resolvedId : null,
      matched,
      cached: Boolean(json?.cached),
    };
  } catch {
    return { videoId: null, matched: false, cached: false };
  } finally {
    combined.cleanup();
  }
}

/**
 * Resolves a catalog-only track (e.g. Spotify/Deezer/iTunes metadata entry)
 * into a playable audio track via `/api/music/resolve-track` using the cascade:
 * YouTube Music -> YouTube UGC -> SoundCloud Native -> Audius.
 */
export async function resolveCatalogTrackOnNode(
  track: Pick<TrackItem, 'id' | 'title' | 'artist' | 'duration' | 'coverUrl' | 'album' | 'externalUrl'>,
  signal?: AbortSignal,
  timeoutMs = 8500
): Promise<TrackItem | null> {
  const title = (track.title || '').trim();
  const artist = (track.artist || '').trim();
  if (!title && !artist) return null;

  const cacheKey = `${track.id || ''}::${artist.toLowerCase()}::${title.toLowerCase()}`;
  const cached = readLruEntry(clientCatalogResolveCache, cacheKey, CLIENT_CATALOG_RESOLVE_TTL_MS);
  if (cached) return cached;

  if (!isLocalOrigin() && nodeState.status === 'checking') {
    await awaitStreamNodeResolution(4000);
  }
  if (signal?.aborted) return null;

  const knownBase = getKnownStreamNodeBaseUrl();
  if (!isLocalOrigin() && !knownBase) return null;

  const combined = createCombinedTimeoutSignal(signal, timeoutMs);
  try {
    const res = await fetch(resolveApiUrl('/api/music/resolve-track'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title,
        artist,
        duration: typeof track.duration === 'number' && track.duration > 0 ? Math.round(track.duration) : 0,
        coverUrl: track.coverUrl,
        album: track.album,
        externalUrl: track.externalUrl,
      }),
      signal: combined.signal,
    });

    if (!res.ok) return null;
    markStreamNodeOnline(knownBase);

    const data = await res.json().catch(() => null);
    const resolvedTrack = data?.track as TrackItem | undefined;
    if (!resolvedTrack || !resolvedTrack.streamUrl) return null;

    writeLruEntry(
      clientCatalogResolveCache,
      cacheKey,
      resolvedTrack,
      MAX_CLIENT_CATALOG_RESOLVE_CACHE
    );
    return resolvedTrack;
  } catch {
    return null;
  } finally {
    combined.cleanup();
  }
}
