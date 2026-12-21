// MONOLITH — Offline Audio Cache (Pinned Vault + Smart Auto-Cache LRU in IndexedDB)
'use client';

import type { TrackItem } from './store';
import { isIOS } from './platform';
import {
  AUTO_CACHE_MAX_BYTES,
  AUTO_CACHE_MAX_TRACKS,
  isQuotaExceededError,
  isValidOfflineAudioMime,
  selectAutoCacheEvictionVictims,
  selectOldestAutoCacheVictim,
  type OfflineLruCandidate,
} from './offlineCacheLru';
import {
  saveOfflineAudio,
  getOfflineAudio,
  getAllOfflineIds,
  getAllOfflineAudioSizes,
  deleteOfflineAudio,
  getOfflineStorageSize,
  saveOnlineTracksToStorage,
  loadOnlineTracksFromStorage,
} from './storage';

const OFFLINE_META_KEY = 'monolith_offline_track_meta_v1';

export { AUTO_CACHE_MAX_TRACKS, AUTO_CACHE_MAX_BYTES };

export type OfflineSourceType = 'pinned' | 'auto';

export interface OfflineStorageStats {
  count: number;
  bytes: number;
  sizeMB: string;
}

export interface DetailedOfflineStorageStats {
  totalCount: number;
  totalBytes: number;
  pinnedIds: string[];
  autoIds: string[];
  pinnedBytes: number;
  autoBytes: number;
}

type OfflineMetaSnapshot = {
  id: string;
  title: string;
  artist: string;
  album: string;
  genre: string;
  bpm: number;
  duration: number;
  mood: { x: number; y: number };
  tags: string[];
  coverSeed: number;
  coverUrl?: string;
  coverFallbacks?: string[];
  streamUrl?: string;
  source?: TrackItem['source'];
  externalUrl?: string;
  bitrate?: string;
  sampleRate?: string;
  savedAt: number;
  lastPlayedAt?: number;
  sizeBytes?: number;
  sourceType?: OfflineSourceType;
  autoCached?: boolean;
};

const MAX_ACTIVE_OBJECT_URLS = 4;
const activeObjectUrlMap = new Map<
  string,
  { url: string; mimeType: string; sizeBytes: number }
>();

function readMetaMap(): Record<string, OfflineMetaSnapshot> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(OFFLINE_META_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeMetaMap(map: Record<string, OfflineMetaSnapshot>): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(OFFLINE_META_KEY, JSON.stringify(map));
  } catch {}
}

function resolveEntrySourceType(entry?: OfflineMetaSnapshot): OfflineSourceType {
  // All legacy or manually saved entries without explicit 'auto' remain pinned
  return entry?.sourceType === 'auto' || (entry?.autoCached === true && entry?.sourceType !== 'pinned')
    ? 'auto'
    : 'pinned';
}

function saveOfflineTrackMeta(
  track: TrackItem,
  options?: {
    sourceType?: OfflineSourceType;
    lastPlayedAt?: number;
    sizeBytes?: number;
  }
): void {
  const map = readMetaMap();
  const prev = map[track.id];
  const prevType = prev ? resolveEntrySourceType(prev) : undefined;
  // Never downgrade an already pinned track to auto
  const nextSourceType: OfflineSourceType =
    options?.sourceType === 'pinned'
      ? 'pinned'
      : prevType === 'pinned'
      ? 'pinned'
      : options?.sourceType || 'pinned';

  const now = Date.now();
  map[track.id] = {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    genre: track.genre,
    bpm: track.bpm,
    duration: track.duration,
    mood: track.mood,
    tags: track.tags as string[],
    coverSeed: track.coverSeed,
    coverUrl: track.coverUrl,
    coverFallbacks: track.coverFallbacks,
    streamUrl: track.streamUrl,
    source: track.source,
    ...(track.externalUrl ? { externalUrl: track.externalUrl } : {}),
    bitrate: track.bitrate,
    sampleRate: track.sampleRate,
    savedAt: prev?.savedAt || now,
    lastPlayedAt: options?.lastPlayedAt ?? now,
    sizeBytes: options?.sizeBytes ?? prev?.sizeBytes,
    sourceType: nextSourceType,
    autoCached: nextSourceType === 'auto',
  };
  writeMetaMap(map);

  // Persist track metadata into online library only for pinned tracks (or keep lightweight offline lookup)
  if (nextSourceType === 'pinned') {
    const existing = loadOnlineTracksFromStorage();
    if (!existing.some((t) => t.id === track.id)) {
      const onlineTrack = { ...map[track.id] };
      delete onlineTrack.sourceType;
      delete onlineTrack.autoCached;
      delete onlineTrack.lastPlayedAt;
      delete onlineTrack.sizeBytes;
      saveOnlineTracksToStorage([onlineTrack, ...existing]);
    }
  }
}

export function getOfflineSourceType(trackId: string): OfflineSourceType | null {
  const map = readMetaMap();
  const entry = map[trackId];
  if (!entry) return null;
  return resolveEntrySourceType(entry);
}

export function touchOfflineTrackPlayback(trackId: string): void {
  if (!trackId) return;
  const map = readMetaMap();
  const entry = map[trackId];
  if (!entry) return;
  entry.lastPlayedAt = Date.now();
  writeMetaMap(map);
}

/**
 * Promote an auto-cached track to 'pinned' instantaneously without re-downloading from server.
 */
export async function promoteAutoCachedTrackToPinned(track: TrackItem): Promise<boolean> {
  if (!track?.id) return false;
  const cached = await getOfflineAudio(track.id);
  if (!cached?.blob) return false;

  saveOfflineTrackMeta(track, {
    sourceType: 'pinned',
    lastPlayedAt: Date.now(),
    sizeBytes: cached.sizeBytes || cached.blob.size,
  });
  return true;
}

function buildLruCandidates(
  map: Record<string, OfflineMetaSnapshot>,
  sizeMap: Record<string, number>
): { candidates: OfflineLruCandidate[]; metaDirty: boolean } {
  const validIds = new Set(Object.keys(sizeMap));
  let metaDirty = false;

  for (const id of Object.keys(map)) {
    if (!validIds.has(id)) {
      delete map[id];
      metaDirty = true;
    }
  }

  const candidates: OfflineLruCandidate[] = [];
  for (const [id, entry] of Object.entries(map)) {
    if (!validIds.has(id)) continue;
    const isAuto = resolveEntrySourceType(entry) === 'auto';
    const actualSize = entry.sizeBytes || sizeMap[id] || 0;
    if (!entry.sizeBytes && actualSize > 0) {
      entry.sizeBytes = actualSize;
      metaDirty = true;
    }
    candidates.push({
      id,
      autoCached: isAuto,
      lastPlayedAt: entry.lastPlayedAt || entry.savedAt || 0,
      sizeBytes: actualSize,
    });
  }

  return { candidates, metaDirty };
}

/**
 * Evict oldest auto-cached tracks (LRU by lastPlayedAt) when exceeding 8 tracks or 60 MB.
 * Pinned (manually saved) tracks are strictly immune to eviction.
 */
export async function enforceAutoCacheQuota(): Promise<void> {
  const [sizeMap, map] = await Promise.all([
    getAllOfflineAudioSizes(),
    Promise.resolve(readMetaMap()),
  ]);

  const built = buildLruCandidates(map, sizeMap);
  let metaDirty = built.metaDirty;
  const victims = selectAutoCacheEvictionVictims(built.candidates, {
    maxTracks: AUTO_CACHE_MAX_TRACKS,
    maxBytes: AUTO_CACHE_MAX_BYTES,
  });

  for (const victimId of victims) {
    revokeActiveOfflineAudioUrl(victimId);
    await deleteOfflineAudio(victimId);
    delete map[victimId];
    metaDirty = true;
  }

  if (metaDirty) {
    writeMetaMap(map);
  }
}

/**
 * Persists audio to IndexedDB with automatic QuotaExceededError recovery:
 * quietly evicts oldest `autoCached` entries one by one until write succeeds,
 * NEVER deleting user-pinned offline tracks.
 */
async function saveOfflineAudioWithQuotaGuard(
  trackId: string,
  blob: Blob,
  sourceType: OfflineSourceType
): Promise<boolean> {
  const maxEvictionAttempts = AUTO_CACHE_MAX_TRACKS + 4;
  for (let attempt = 0; attempt <= maxEvictionAttempts; attempt++) {
    try {
      await saveOfflineAudio(trackId, blob);
      return true;
    } catch (err) {
      if (!isQuotaExceededError(err)) {
        throw err;
      }

      const [sizeMap, map] = await Promise.all([
        getAllOfflineAudioSizes(),
        Promise.resolve(readMetaMap()),
      ]);
      const { candidates } = buildLruCandidates(map, sizeMap);
      const victimId = selectOldestAutoCacheVictim(candidates, trackId);
      if (!victimId) {
        if (sourceType === 'auto') {
          return false;
        }
        throw err;
      }

      revokeActiveOfflineAudioUrl(victimId);
      await deleteOfflineAudio(victimId);
      delete map[victimId];
      writeMetaMap(map);
    }
  }
  return false;
}

export function revokeActiveOfflineAudioUrl(trackId?: string): void {
  if (trackId) {
    const entry = activeObjectUrlMap.get(trackId);
    if (entry) {
      try {
        URL.revokeObjectURL(entry.url);
      } catch {}
      activeObjectUrlMap.delete(trackId);
    }
    return;
  }

  for (const entry of activeObjectUrlMap.values()) {
    try {
      URL.revokeObjectURL(entry.url);
    } catch {}
  }
  activeObjectUrlMap.clear();
}

const DEFAULT_OFFLINE_DOWNLOAD_TIMEOUT_MS = 120_000;

/**
 * Download an audio stream with real progress reporting and store the binary Blob in IndexedDB.
 * Works identically in Guest Mode (!authUser) with zero Firestore calls.
 * If already cached as 'auto' and requested as 'pinned', promotes immediately without re-fetching.
 */
export async function downloadTrackOffline(
  track: TrackItem,
  streamUrl: string,
  onProgress?: (ratio: number) => void,
  signal?: AbortSignal,
  options?: { sourceType?: OfflineSourceType }
): Promise<Blob> {
  const sourceType: OfflineSourceType = options?.sourceType || 'pinned';

  // Fast promotion / touch path if audio already exists in IndexedDB
  const existing = await getOfflineAudio(track.id);
  if (existing?.blob && existing.blob.size >= 1024) {
    saveOfflineTrackMeta(track, {
      sourceType,
      lastPlayedAt: Date.now(),
      sizeBytes: existing.sizeBytes || existing.blob.size,
    });
    onProgress?.(1);
    return existing.blob;
  }

  if (!streamUrl) {
    throw new Error('Missing stream URL');
  }

  // Only create an internal fallback timeout when the caller did not supply an AbortSignal
  // so cold upstream resolves (~8s) + slow mobile networks are never cut off prematurely.
  const fallbackController = signal ? null : new AbortController();
  const fallbackTimer = fallbackController
    ? setTimeout(() => fallbackController.abort(), DEFAULT_OFFLINE_DOWNLOAD_TIMEOUT_MS)
    : null;
  const effectiveSignal = signal || fallbackController?.signal;

  try {
    onProgress?.(0.02);
    const res = await fetch(streamUrl, { signal: effectiveSignal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    const rawContentLength =
      res.headers.get('content-length') || res.headers.get('x-audio-bytes');
    const parsedContentLength = rawContentLength ? Number.parseInt(rawContentLength, 10) : 0;
    const contentLength =
      Number.isFinite(parsedContentLength) && parsedContentLength > 0 ? parsedContentLength : 0;
    const rawHeaderDur = res.headers.get('x-track-duration');
    const parsedHeaderDur = rawHeaderDur ? Number.parseInt(rawHeaderDur, 10) : 0;
    const headerDurationSec =
      Number.isFinite(parsedHeaderDur) && parsedHeaderDur >= 10 && parsedHeaderDur <= 14400
        ? parsedHeaderDur
        : 0;
    const mimeType = (res.headers.get('content-type') || 'audio/mp4').split(';')[0].trim();
    const iosDevice = isIOS();
    if (!isValidOfflineAudioMime(mimeType, iosDevice)) {
      res.body?.cancel().catch(() => {});
      throw new Error(`Unsupported offline audio MIME type (${mimeType || 'empty'})`);
    }

    onProgress?.(0.05);

    let blob: Blob;
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let received = 0;
      let lastProgressAt = 0;
      let lastRatio = 0.05;
      let readCompleted = false;

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            readCompleted = true;
            break;
          }
          if (value && value.byteLength > 0) {
            chunks.push(value);
            received += value.byteLength;
            lastRatio =
              contentLength > 0
                ? Math.max(0.05, Math.min(0.96, received / contentLength))
                : Math.min(0.9, 0.08 + received / (5 * 1024 * 1024));
            const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
            if (now - lastProgressAt >= 100) {
              lastProgressAt = now;
              onProgress?.(lastRatio);
            }
          }
        }
      } finally {
        if (!readCompleted) {
          reader.cancel().catch(() => {});
        }
      }

      if (contentLength > 0 && received < Math.floor(contentLength * 0.98)) {
        throw new Error(`Incomplete audio download (${received}/${contentLength} bytes)`);
      }

      if (received > 0) {
        onProgress?.(Math.max(lastRatio, 0.96));
      }

      blob = new Blob(chunks as BlobPart[], { type: mimeType });
    } else {
      blob = await res.blob();
      if (contentLength > 0 && blob.size < Math.floor(contentLength * 0.98)) {
        throw new Error(`Incomplete audio download (${blob.size}/${contentLength} bytes)`);
      }
    }

    if (!blob || blob.size < 1024) {
      throw new Error('Invalid or empty audio payload');
    }

    const trackForMeta =
      headerDurationSec > 0 &&
      (!track.duration ||
        track.duration <= 0 ||
        track.duration > headerDurationSec * 1.55)
        ? { ...track, duration: headerDurationSec }
        : track;

    onProgress?.(0.98);
    const saved = await saveOfflineAudioWithQuotaGuard(track.id, blob, sourceType);
    if (!saved) {
      throw new Error('Offline auto-cache skipped due to storage quota');
    }
    saveOfflineTrackMeta(trackForMeta, {
      sourceType,
      lastPlayedAt: Date.now(),
      sizeBytes: blob.size,
    });

    if (sourceType === 'auto') {
      await enforceAutoCacheQuota();
    }

    onProgress?.(1);
    return blob;
  } finally {
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer);
    }
  }
}

/**
 * Resolve a local ObjectURL from IndexedDB if track is cached offline.
 */
export async function getOfflineAudioUrl(trackId: string): Promise<string | null> {
  const details = await getOfflineAudioDetails(trackId);
  return details ? details.url : null;
}

export async function getOfflineAudioDetails(
  trackId: string
): Promise<{ url: string; mimeType: string; sizeBytes: number } | null> {
  if (!trackId) return null;
  try {
    // Reuse active ObjectURL from LRU cache so AudioEngine standby matching works and RAM never leaks
    const existing = activeObjectUrlMap.get(trackId);
    if (existing) {
      activeObjectUrlMap.delete(trackId);
      activeObjectUrlMap.set(trackId, existing);
      touchOfflineTrackPlayback(trackId);
      return existing;
    }

    const cached = await getOfflineAudio(trackId);
    if (!cached?.blob || cached.blob.size < 1024) return null;

    const resolvedMime = cached.mimeType || cached.blob.type || 'audio/mp4';
    if (!isValidOfflineAudioMime(resolvedMime, isIOS())) {
      if (getOfflineSourceType(trackId) === 'auto') {
        void removeOfflineTrack(trackId).catch(() => {});
      }
      return null;
    }

    const objUrl = URL.createObjectURL(cached.blob);
    const details = {
      url: objUrl,
      mimeType: resolvedMime,
      sizeBytes: cached.sizeBytes || cached.blob.size || 0,
    };

    while (activeObjectUrlMap.size >= MAX_ACTIVE_OBJECT_URLS) {
      const oldestKey = activeObjectUrlMap.keys().next().value;
      if (!oldestKey) break;
      const oldestEntry = activeObjectUrlMap.get(oldestKey);
      activeObjectUrlMap.delete(oldestKey);
      if (oldestEntry?.url) {
        try {
          URL.revokeObjectURL(oldestEntry.url);
        } catch {}
      }
    }
    activeObjectUrlMap.set(trackId, details);
    touchOfflineTrackPlayback(trackId);
    return details;
  } catch {
    return null;
  }
}

export async function removeOfflineTrack(trackId: string): Promise<void> {
  revokeActiveOfflineAudioUrl(trackId);
  await deleteOfflineAudio(trackId);
  const meta = readMetaMap();
  if (meta[trackId]) {
    delete meta[trackId];
    writeMetaMap(meta);
  }
}

export async function getOfflineTrackIds(): Promise<string[]> {
  return await getAllOfflineIds();
}

export async function getOfflineStorageStats(): Promise<OfflineStorageStats> {
  const [ids, bytes] = await Promise.all([getAllOfflineIds(), getOfflineStorageSize()]);
  return {
    count: ids.length,
    bytes,
    sizeMB: (bytes / (1024 * 1024)).toFixed(2),
  };
}

export async function getDetailedOfflineStats(): Promise<DetailedOfflineStorageStats> {
  const [sizeMap, map] = await Promise.all([
    getAllOfflineAudioSizes(),
    Promise.resolve(readMetaMap()),
  ]);

  const pinnedIds: string[] = [];
  const autoIds: string[] = [];
  let pinnedBytes = 0;
  let autoBytes = 0;

  for (const [id, bytes] of Object.entries(sizeMap)) {
    const sourceType = resolveEntrySourceType(map[id]);
    if (sourceType === 'auto') {
      autoIds.push(id);
      autoBytes += bytes;
    } else {
      pinnedIds.push(id);
      pinnedBytes += bytes;
    }
  }

  return {
    totalCount: pinnedIds.length + autoIds.length,
    totalBytes: pinnedBytes + autoBytes,
    pinnedIds,
    autoIds,
    pinnedBytes,
    autoBytes,
  };
}

export async function clearAutoOfflineCache(): Promise<void> {
  const [ids, map] = await Promise.all([getAllOfflineIds(), Promise.resolve(readMetaMap())]);
  const autoTargets = ids.filter((id) => resolveEntrySourceType(map[id]) === 'auto');

  for (const id of autoTargets) {
    revokeActiveOfflineAudioUrl(id);
    await deleteOfflineAudio(id);
    if (map[id]) {
      delete map[id];
    }
  }
  writeMetaMap(map);
}

export async function clearOfflineCache(): Promise<void> {
  revokeActiveOfflineAudioUrl();
  const ids = await getAllOfflineIds();
  await Promise.all(ids.map((id) => deleteOfflineAudio(id)));
  writeMetaMap({});
}

export function getOfflineTrackSnapshotMeta(trackId: string): TrackItem | null {
  const map = readMetaMap();
  const entry = map[trackId];
  if (!entry) return null;
  return {
    id: entry.id,
    title: entry.title,
    artist: entry.artist,
    album: entry.album,
    genre: entry.genre,
    bpm: entry.bpm,
    duration: entry.duration,
    mood: entry.mood,
    tags: entry.tags as TrackItem['tags'],
    coverSeed: entry.coverSeed,
    coverUrl: entry.coverUrl,
    coverFallbacks: entry.coverFallbacks,
    streamUrl: entry.streamUrl,
    source: entry.source,
    bitrate: entry.bitrate,
    sampleRate: entry.sampleRate,
  };
}

export function patchOfflineTrackMeta(
  trackId: string,
  patch: { duration?: number; bpm?: number }
): void {
  if (!trackId) return;
  const map = readMetaMap();
  const existing = map[trackId];
  if (!existing) return;

  let changed = false;
  if (typeof patch.duration === 'number' && patch.duration > 0 && existing.duration !== patch.duration) {
    existing.duration = patch.duration;
    changed = true;
  }
  if (typeof patch.bpm === 'number' && patch.bpm > 0 && existing.bpm !== patch.bpm) {
    existing.bpm = patch.bpm;
    changed = true;
  }
  if (changed) {
    writeMetaMap(map);
  }
}
