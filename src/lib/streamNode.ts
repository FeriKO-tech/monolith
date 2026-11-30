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
const AUDIUS_FALLBACK_HOST = 'https://discoveryprovider.audius.co';
const YT_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const prefetchedYtIds = new Set<string>();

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
  return prefetchedYtIds.has(idOrVideoId.replace(/^yt-/, ''));
}

export function prefetchYoutubeTrack(
  track?: { id?: string; source?: string; title?: string; artist?: string } | null
): void {
  if (typeof window === 'undefined') return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  if (!isLocalOrigin() && nodeState.status !== 'online') return;

  const videoId = extractYoutubeId(track);
  if (!videoId || prefetchedYtIds.has(videoId)) return;

  prefetchedYtIds.add(videoId);
  if (prefetchedYtIds.size > 300) {
    const oldest = prefetchedYtIds.values().next().value;
    if (oldest) prefetchedYtIds.delete(oldest);
  }

  const params = new URLSearchParams({ id: videoId });
  appendYoutubeMetaParams(params, track?.title, track?.artist);

  const prefetchUrl = resolveApiUrl(`/api/music/prefetch?${params.toString()}`);
  fetch(prefetchUrl, { method: 'GET', keepalive: true }).catch(() => {});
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
export function awaitStreamNodeResolution(timeoutMs = 4500): Promise<StreamNodeState> {
  if (typeof window === 'undefined' || isLocalOrigin()) {
    return Promise.resolve({ ...nodeState });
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
  const cleanUrl = (url || '').trim().replace(/\/+$/, '');
  if (!cleanUrl) return false;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);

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

async function evaluateAndUpdateNode() {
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
  const candidateUrl = customUrl || nodeState.firestoreUrl;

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

  nodeState = {
    ...nodeState,
    customUrl,
    activeUrl: candidateUrl,
    status: 'checking',
  };
  notify();

  const healthy = await checkNodeHealth(candidateUrl);
  nodeState = {
    ...nodeState,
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

  // Subscribe to Firestore system/streamNode if configured
  if (isFirebaseConfigured && db && !firestoreUnsub) {
    const nodeRef = doc(db, 'system', 'streamNode');
    firestoreUnsub = onSnapshot(
      nodeRef,
      (snap) => {
        firestoreInitialResolved = true;
        const data = snap.data() as { url?: string; status?: string } | undefined;
        const remoteUrl = (data?.url || '').trim().replace(/\/+$/, '');
        nodeState = {
          ...nodeState,
          firestoreUrl: data?.status === 'offline' ? '' : remoteUrl,
        };
        evaluateAndUpdateNode();
      },
      (err) => {
        firestoreInitialResolved = true;
        console.warn('[STREAM NODE] Firestore node listener error:', err);
        evaluateAndUpdateNode();
      }
    );

    // Safety net: if Firestore never responds within 4.5s (offline / blocked), settle status
    setTimeout(() => {
      if (!firestoreInitialResolved) {
        firestoreInitialResolved = true;
        evaluateAndUpdateNode();
      }
    }, 4500);
  } else {
    firestoreInitialResolved = true;
  }

  evaluateAndUpdateNode();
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

    // Append quality=low when Data Saver mode is active (skip for explicit high-quality offline download unless requested)
    if (basePath.includes('/api/music/stream') && !sp.has('quality')) {
      let saverActive = false;
      try {
        const raw = typeof window !== 'undefined' ? localStorage.getItem('monolith_settings') : null;
        if (raw) {
          const parsed = JSON.parse(raw);
          saverActive = parsed?.audioQuality === 'saver';
        }
      } catch {}
      if (saverActive) {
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
