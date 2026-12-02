// MONOLITH — Dynamic Home Stream Node Router (Localhost vs Remote Cloudflare Tunnel)
'use client';

import { doc, onSnapshot, Unsubscribe } from 'firebase/firestore';
import { db, isFirebaseConfigured } from './firebase';
import { isNativeApp } from './platform';
import type { TrackItem } from './store';

export type StreamNodeStatus = 'local' | 'online' | 'offline' | 'checking';

export interface StreamNodeState {
  status: StreamNodeStatus;
  activeUrl: string;
  firestoreUrl: string;
  customUrl: string;
  lastCheckedAt: number | null;
}

const CUSTOM_NODE_KEY = 'monolith_custom_node_url';
const LAST_NODE_URL_KEY = 'monolith_last_node_url';
const AUDIUS_FALLBACK_HOST = 'https://discoveryprovider.audius.co';
const YT_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const prefetchedYtIds = new Set<string>();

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

export function extractYoutubeId(track?: { id?: string; source?: string } | null): string | null {
  if (!track?.id) return null;
  const isYt = track.source === 'youtube' || track.id.startsWith('yt-');
  if (!isYt) return null;
  const raw = track.id.replace(/^yt-/, '');
  return YT_ID_REGEX.test(raw) ? raw : null;
}

export function isYoutubePrefetched(idOrVideoId: string): boolean {
  const cleanId = idOrVideoId.replace(/^yt-/, '');
  const quality = isDataSaverActive() ? 'low' : 'high';
  return prefetchedYtIds.has(`${cleanId}:${quality}`);
}

const PREFETCH_DELAY_MS = 2500;
let pendingPrefetchTimer: ReturnType<typeof setTimeout> | null = null;
let activePrefetchController: AbortController | null = null;

export function cancelPendingYoutubePrefetch(): void {
  if (pendingPrefetchTimer) {
    clearTimeout(pendingPrefetchTimer);
    pendingPrefetchTimer = null;
  }
}

export function prefetchYoutubeTrack(
  track?: { id?: string; source?: string; title?: string; artist?: string } | null
): void {
  if (typeof window === 'undefined') return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  if (!isLocalOrigin() && nodeState.status !== 'online') return;

  const videoId = extractYoutubeId(track);
  if (!videoId) return;

  const quality: 'low' | 'high' = isDataSaverActive() ? 'low' : 'high';
  const prefetchKey = `${videoId}:${quality}`;
  if (prefetchedYtIds.has(prefetchKey)) return;

  // Single-slot debounced prefetch: max 1 upcoming track at a time after a 2500ms delay
  if (pendingPrefetchTimer) {
    clearTimeout(pendingPrefetchTimer);
    pendingPrefetchTimer = null;
  }

  const title = track?.title;
  const artist = track?.artist;

  pendingPrefetchTimer = setTimeout(() => {
    pendingPrefetchTimer = null;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    if (!isLocalOrigin() && nodeState.status !== 'online') return;
    if (prefetchedYtIds.has(prefetchKey)) return;

    // Abort any older in-flight background prefetch so at most 1 request is ever active
    if (activePrefetchController) {
      activePrefetchController.abort();
      activePrefetchController = null;
    }

    prefetchedYtIds.add(prefetchKey);
    if (prefetchedYtIds.size > 300) {
      const oldest = prefetchedYtIds.values().next().value;
      if (oldest) prefetchedYtIds.delete(oldest);
    }

    const params = new URLSearchParams({ id: videoId, quality });
    appendYoutubeMetaParams(params, title, artist);

    const controller = new AbortController();
    activePrefetchController = controller;
    const prefetchUrl = resolveApiUrl(`/api/music/prefetch?${params.toString()}`);

    fetch(prefetchUrl, { method: 'GET', signal: controller.signal })
      .catch(() => {
        // Allow retry later if canceled or failed before warming
        if (controller.signal.aborted) {
          prefetchedYtIds.delete(prefetchKey);
        }
      })
      .finally(() => {
        if (activePrefetchController === controller) {
          activePrefetchController = null;
        }
      });
  }, PREFETCH_DELAY_MS);
}

let nodeState: StreamNodeState = {
  status: 'local',
  activeUrl: '',
  firestoreUrl: '',
  customUrl: '',
  lastCheckedAt: null,
};

let firestoreUnsub: Unsubscribe | null = null;
let listeners = new Set<(state: StreamNodeState) => void>();
let activeAudiusHostCache = AUDIUS_FALLBACK_HOST;
let firestoreInitialResolved = false;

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
 */
export function awaitStreamNodeResolution(timeoutMs = 2000): Promise<StreamNodeState> {
  if (typeof window === 'undefined' || isLocalOrigin()) {
    return Promise.resolve({ ...nodeState });
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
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

export async function checkNodeHealth(url: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return false;
  const cleanUrl = (url || '').trim().replace(/\/+$/, '');
  if (!cleanUrl) return false;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2000);

  try {
    const res = await fetch(`${cleanUrl}/api/health`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) return false;
    const data = await res.json();
    return Boolean(data?.ok && data?.service === 'monolith-node');
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

async function evaluateAndUpdateNode(options?: { background?: boolean }) {
  if (isLocalOrigin()) {
    nodeState = {
      status: 'local',
      activeUrl: '',
      firestoreUrl: '',
      customUrl: '',
      lastCheckedAt: Date.now(),
    };
    notify();
    return;
  }

  const customUrl = getCustomNodeUrl();
  const cachedLastUrl = firestoreInitialResolved ? '' : getLastWorkingNodeUrl();
  const candidateUrl = customUrl || nodeState.firestoreUrl || cachedLastUrl;

  if (!candidateUrl) {
    nodeState = {
      ...nodeState,
      customUrl,
      activeUrl: '',
      status: firestoreInitialResolved ? 'offline' : 'checking',
      ...(firestoreInitialResolved ? { lastCheckedAt: Date.now() } : {}),
    };
    notify();
    return;
  }

  const keepOptimisticOnline =
    Boolean(options?.background) &&
    nodeState.status === 'online' &&
    nodeState.activeUrl === candidateUrl;

  if (!keepOptimisticOnline) {
    nodeState = {
      ...nodeState,
      customUrl,
      activeUrl: candidateUrl,
      status: 'checking',
    };
    notify();
  }

  const healthy = await checkNodeHealth(candidateUrl);
  if (healthy) {
    saveLastWorkingNodeUrl(candidateUrl);
  }
  nodeState = {
    ...nodeState,
    customUrl,
    activeUrl: candidateUrl,
    status: healthy ? 'online' : 'offline',
    lastCheckedAt: Date.now(),
  };
  notify();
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
  await evaluateAndUpdateNode();
}

export async function clearCustomNodeUrl(): Promise<void> {
  await setCustomNodeUrl('');
}

export async function recheckStreamNodeHealth(): Promise<void> {
  await evaluateAndUpdateNode();
}

let deferredOnlineInitListenerAttached = false;

function startOnlineStreamNodeSync(optimisticUrl: string): void {
  // Subscribe to Firestore system/streamNode if configured (refreshes URL in background)
  if (isFirebaseConfigured && db && !firestoreUnsub) {
    const nodeRef = doc(db, 'system', 'streamNode');
    firestoreUnsub = onSnapshot(
      nodeRef,
      (snap) => {
        firestoreInitialResolved = true;
        const data = snap.data() as { url?: string; status?: string } | undefined;
        const remoteUrl = (data?.url || '').trim().replace(/\/+$/, '');
        const nextFirestoreUrl = data?.status === 'offline' ? '' : remoteUrl;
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
        void evaluateAndUpdateNode({ background: sameActiveUrl });
      },
      (err) => {
        firestoreInitialResolved = true;
        console.warn('[STREAM NODE] Firestore node listener error:', err);
        void evaluateAndUpdateNode({ background: nodeState.status === 'online' });
      }
    );

    // Safety net: if Firestore never responds within 2000ms (offline / blocked), settle status
    setTimeout(() => {
      if (!firestoreInitialResolved) {
        firestoreInitialResolved = true;
        void evaluateAndUpdateNode({ background: nodeState.status === 'online' });
      }
    }, 2000);
  } else {
    firestoreInitialResolved = true;
  }

  void evaluateAndUpdateNode({ background: Boolean(optimisticUrl) });
}

export function initStreamNodeRouter(): void {
  if (typeof window === 'undefined') return;

  if (isLocalOrigin()) {
    nodeState = {
      status: 'local',
      activeUrl: '',
      firestoreUrl: '',
      customUrl: '',
      lastCheckedAt: Date.now(),
    };
    notify();
    return;
  }

  const customUrl = getCustomNodeUrl();
  const cachedNodeUrl = getLastWorkingNodeUrl();
  const optimisticUrl = customUrl || cachedNodeUrl;

  // Offline fast-path: skip Firestore system/streamNode & /api/health fetch until connectivity returns
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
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
          firestoreInitialResolved = false;
          startOnlineStreamNodeSync(getCustomNodeUrl() || getLastWorkingNodeUrl());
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
  }

  startOnlineStreamNodeSync(optimisticUrl);
}

/**
 * Resolves an API path like '/api/music/search?q=...' against the active stream node.
 * Returns relative path on localhost, or 'https://<tunnel>.trycloudflare.com/api/...' on remote web.app.
 */
export function resolveApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (isLocalOrigin()) return normalizedPath;

  const base = nodeState.activeUrl;
  if (!base) return normalizedPath;
  return `${base}${normalizedPath}`;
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

  // Already a direct blob: or external http(s) non-proxy URL
  if (streamUrl.startsWith('blob:') || (streamUrl.startsWith('http') && !streamUrl.includes('/api/music/stream'))) {
    return streamUrl;
  }

  // Parse query params cleanly if relative '/api/music/stream?...'
  let resolved = streamUrl;
  if (streamUrl.startsWith('http') && streamUrl.includes('/api/music/stream')) {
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
    const basePath = qIdx !== -1 ? resolved.slice(0, qIdx) : resolved;
    const sp = new URLSearchParams(qIdx !== -1 ? resolved.slice(qIdx + 1) : '');
    provider = (sp.get('provider') || '').toLowerCase();
    id = sp.get('id') || '';

    // Append download=1 for fast disk-cached full download mode
    if (options?.download && basePath.includes('/api/music/stream') && !sp.has('download')) {
      sp.set('download', '1');
    }

    // Append quality=low when Data Saver mode is active (cached in memory, no repeated JSON.parse)
    if (basePath.includes('/api/music/stream') && !sp.has('quality')) {
      if (isDataSaverActive()) {
        sp.set('quality', 'low');
      }
    }

    // Attach title & artist for YouTube Smart Mirror Fallback when original video is unavailable
    if (provider === 'youtube' && basePath.includes('/api/music/stream')) {
      appendYoutubeMetaParams(sp, options?.title, options?.artist);
    }

    const nextQuery = sp.toString();
    resolved = nextQuery ? `${basePath}?${nextQuery}` : basePath;
  } catch {
    if (options?.download && resolved.includes('/api/music/stream') && !resolved.includes('download=1')) {
      resolved += resolved.includes('?') ? '&download=1' : '?download=1';
    }
  }

  // If on localhost, use relative Next.js route directly
  if (isLocalOrigin()) {
    return resolved;
  }

  // On remote domain (e.g. monolith-audio.web.app)
  if (nodeState.status === 'online' && nodeState.activeUrl) {
    return `${nodeState.activeUrl}${resolved}`;
  }

  // Home Stream Node is offline: route Audius directly via public discovery gateway 24/7!
  if (provider === 'audius' && id) {
    return `${activeAudiusHostCache}/v1/tracks/${encodeURIComponent(id)}/stream?app_name=MONOLITH`;
  }

  // Return empty or resolved if offline and YouTube (caller checks nodeState.status for toast)
  return nodeState.activeUrl ? `${nodeState.activeUrl}${resolved}` : '';
}

export interface SoundCloudTrackPreviewItem {
  title: string;
  artist: string;
  durationSec: number;
  coverUrl?: string;
}

export interface SoundCloudImportPreviewData {
  source: 'soundcloud';
  title: string;
  coverUrl?: string;
  tracks: SoundCloudTrackPreviewItem[];
}

export async function fetchSoundCloudPlaylist(
  url: string
): Promise<SoundCloudImportPreviewData> {
  const res = await fetch(resolveApiUrl('/api/music/import-soundcloud'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ url }),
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
}

export interface SearchPlaylistItem {
  id: string;
  title: string;
  author?: string;
  itemCount?: string;
  coverUrl?: string;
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
}

/** Fetches /api/music/search with AbortSignal cancellation and client LRU caching. */
export async function searchMusicWithCache({
  query = '',
  provider,
  filter = 'all',
  signal,
  bypassCache = false,
}: SearchMusicWithCacheParams): Promise<CachedSearchPayload> {
  const normalizedQuery = query.trim();

  if (!isLocalOrigin() && nodeState.status === 'checking') {
    await awaitStreamNodeResolution(4500);
  }

  if (!bypassCache) {
    const cached = getCachedClientSearch(normalizedQuery, provider);
    if (cached) return cached;
  }

  const params = new URLSearchParams();
  if (normalizedQuery) {
    params.set('q', normalizedQuery);
    params.set('type', filter || 'all');
  }
  params.set('provider', provider);

  const res = await fetch(resolveApiUrl(`/api/music/search?${params.toString()}`), {
    signal,
  });
  if (!res.ok) {
    throw new Error(`Search request failed (${res.status})`);
  }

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
}

/** Fetches autocomplete suggestions with AbortSignal support and a 5m client LRU cache. */
export async function fetchSearchSuggestionsWithCache(
  query: string,
  signal?: AbortSignal
): Promise<string[]> {
  const key = query.trim().toLowerCase();
  if (!key) return [];

  if (!isLocalOrigin() && nodeState.status === 'checking') {
    await awaitStreamNodeResolution(3000);
  }

  const cached = readLruEntry(clientSuggestCache, key, CLIENT_SEARCH_TTL_MS);
  if (cached) return cached;

  const res = await fetch(
    resolveApiUrl(`/api/music/suggest?q=${encodeURIComponent(query.trim())}`),
    { signal }
  );
  if (!res.ok) return [];

  const data = await res.json();
  const items = Array.isArray(data?.suggestions)
    ? data.suggestions.slice(0, 8).map(String)
    : [];

  if (items.length > 0) {
    writeLruEntry(clientSuggestCache, key, items, MAX_CLIENT_SUGGEST_CACHE);
  }
  return items;
}
