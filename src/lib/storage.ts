// MONOLITH — Persistent Storage Engine (IndexedDB + localStorage)
'use client';

import { generateSyntheticWaveform } from '@/lib/waveformUtils';
import type { Locale } from './i18n/types';
import { resetTasteProfile } from './tasteEngine';
import { clearThemeFromStorage } from './themeEngine';
import {
  normalizePlaylistImportSource,
  type PlaylistImportProvider,
  type PlaylistImportSource,
} from './playlistSync';
import { normalizeDeletedPlaylistIds } from './playlistTombstones';

export type { PlaylistImportProvider, PlaylistImportSource };

export interface StoredLocalTrack {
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
  waveform?: number[];
  bitrate: string;
  sampleRate: string;
  fileBlob: Blob;
  addedAt: number;
}

export interface StoredOfflineAudio {
  id: string;
  blob: Blob;
  mimeType: string;
  sizeBytes: number;
  savedAt: number;
}

interface RawStoredOfflineAudio {
  id: string;
  blob?: Blob;
  data?: ArrayBuffer | Uint8Array;
  mimeType: string;
  sizeBytes: number;
  savedAt: number;
}

export interface StoredOnlineTrack {
  id: string;
  title: string;
  artist: string;
  artistId?: string;
  artistUrl?: string;
  album: string;
  genre: string;
  bpm: number;
  duration: number;
  mood: { x: number; y: number };
  tags: string[];
  coverSeed: number;
  coverUrl?: string;
  coverFallbacks?: string[];
  waveform?: number[];
  streamUrl?: string;
  source?: 'audius' | 'youtube' | 'soundcloud' | 'spotify' | 'demo' | 'local';
  catalogMeta?: boolean;
  externalUrl?: string;
  bitrate?: string;
  sampleRate?: string;
  savedAt: number;
}

export type CachedPlaylistTrack = Omit<StoredOnlineTrack, 'waveform' | 'savedAt'> & {
  savedAt?: number;
};

export interface PlaylistTrackInput extends Omit<StoredOnlineTrack, 'savedAt'> {
  savedAt?: number;
  buffer?: unknown;
  localFile?: unknown;
}

export interface SerializedPlaylist {
  id: string;
  name: string;
  description?: string;
  coverUrl?: string;
  collabPlaylistId?: string;
  importSource?: PlaylistImportSource;
  trackIds: string[];
  cachedTracks?: CachedPlaylistTrack[];
  createdAt: number;
  updatedAt?: number;
}

export interface CustomDSPPreset {
  id: string;
  name: string;
  eqGains: number[];
  playbackRate: number;
  reverbWet: number;
  is8D: boolean;
}

export interface FollowedArtist {
  id?: string;
  name: string;
  thumbnail?: string;
  source?: 'youtube' | 'soundcloud' | 'merged';
  artistUrl?: string;
  followedAt: number;
}

export type AudioQualityMode = 'high' | 'saver';
export type EdgeColorMode = 'accent' | 'cover' | 'custom';
export type EdgeVisualizerStyle = 'aurora' | 'bars' | 'wave';

export interface PersistedSettings {
  locale?: Locale;
  dspPreset: string;
  eqGains: number[];
  playbackRate: number;
  reverbWet: number;
  is8D: boolean;
  volume: number;
  visualizerMode: string;
  isMonochromeCover: boolean;
  autoRadio?: boolean;
  crossfadeDuration?: number;
  autoDjEnabled?: boolean;
  vocalCutEnabled?: boolean;
  autoGain?: boolean;
  preservesPitch?: boolean;
  autoCacheEnabled?: boolean;
  audioQuality?: AudioQualityMode;
  autoCacheLikesWifi?: boolean;
  tasteOnboardingDone?: boolean;
  shareActivityPublicly?: boolean;
  hiddenSystemPlaylistIds?: string[];
  edgeColorMode?: EdgeColorMode;
  edgeCustomColor?: string;
  edgeStyle?: EdgeVisualizerStyle;
  edgeThickness?: number;
  edgeAndroidLockscreen?: boolean;
}

const DB_NAME = 'monolith-vault';
const DB_VERSION = 2;
const STORE_TRACKS = 'localTracks';
const STORE_OFFLINE = 'offlineAudio';

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined';
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!isBrowser()) {
      reject(new Error('IndexedDB not supported or running on server'));
      return;
    }

    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    let settled = false;
    const blockedTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('IndexedDB open request blocked or timed out'));
      }
    }, 5000);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_TRACKS)) {
        db.createObjectStore(STORE_TRACKS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_OFFLINE)) {
        db.createObjectStore(STORE_OFFLINE, { keyPath: 'id' });
      }
    };

    request.onblocked = () => {
      console.warn('[INDEXEDDB] Database upgrade blocked by another open tab');
    };

    request.onsuccess = () => {
      clearTimeout(blockedTimer);
      if (settled) {
        try {
          request.result.close();
        } catch {}
        return;
      }
      settled = true;
      const db = request.result;
      db.onversionchange = () => {
        try {
          db.close();
        } catch {}
      };
      resolve(db);
    };
    request.onerror = () => {
      clearTimeout(blockedTimer);
      if (!settled) {
        settled = true;
        reject(request.error);
      }
    };
  });
}

// Save local track into IndexedDB
export async function saveLocalTrack(track: StoredLocalTrack): Promise<void> {
  if (!isBrowser()) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TRACKS, 'readwrite');
    const store = tx.objectStore(STORE_TRACKS);
    const req = store.put(track);

    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// Get all local tracks from IndexedDB (metadata + blob)
export async function getAllLocalTracks(): Promise<StoredLocalTrack[]> {
  if (!isBrowser()) return [];
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TRACKS, 'readonly');
    const store = tx.objectStore(STORE_TRACKS);
    const req = store.getAll();

    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

// Get just the raw file Blob for lazy decoding on demand
export async function getLocalTrackBlob(id: string): Promise<Blob | null> {
  if (!isBrowser()) return null;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TRACKS, 'readonly');
    const store = tx.objectStore(STORE_TRACKS);
    const req = store.get(id);

    req.onsuccess = () => {
      const item: StoredLocalTrack | undefined = req.result;
      resolve(item ? item.fileBlob : null);
    };
    req.onerror = () => reject(req.error);
  });
}

// Delete a local track from IndexedDB
export async function deleteLocalTrack(id: string): Promise<void> {
  if (!isBrowser()) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TRACKS, 'readwrite');
    const store = tx.objectStore(STORE_TRACKS);
    const req = store.delete(id);

    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// Update duration or detected BPM on a local track inside IndexedDB
export async function patchLocalTrackMetadata(
  id: string,
  patch: { duration?: number; bpm?: number }
): Promise<void> {
  if (!isBrowser() || !id) return;
  try {
    const db = await openDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_TRACKS, 'readwrite');
      const store = tx.objectStore(STORE_TRACKS);
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const record = getReq.result as StoredLocalTrack | undefined;
        if (!record) {
          resolve();
          return;
        }
        let changed = false;
        if (typeof patch.duration === 'number' && patch.duration > 0 && record.duration !== patch.duration) {
          record.duration = patch.duration;
          changed = true;
        }
        if (typeof patch.bpm === 'number' && patch.bpm > 0 && record.bpm !== patch.bpm) {
          record.bpm = patch.bpm;
          changed = true;
        }
        if (!changed) {
          resolve();
          return;
        }
        const putReq = store.put(record);
        putReq.onsuccess = () => resolve();
        putReq.onerror = () => resolve();
      };
      getReq.onerror = () => resolve();
    });
  } catch {}
}

/* ========================================================================= */
/*                          Offline Audio Cache (IndexedDB)                  */
/* ========================================================================= */

function putOfflineRecord(db: IDBDatabase, record: RawStoredOfflineAudio): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_OFFLINE, 'readwrite');
    const store = tx.objectStore(STORE_OFFLINE);
    const req = store.put(record);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    tx.onerror = () => reject(tx.error || req.error);
  });
}

function isWebkitBlobStorageError(err: unknown): boolean {
  const name = (err as { name?: string })?.name || '';
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    name === 'DataCloneError' ||
    (name === 'UnknownError' && /blob|file|object store/i.test(msg)) ||
    /preparing blob\/file data/i.test(msg)
  );
}

export async function saveOfflineAudio(id: string, blob: Blob): Promise<void> {
  if (!isBrowser()) return;
  const db = await openDB();
  const mimeType = blob.type || 'audio/mp4';
  const sizeBytes = blob.size;
  const savedAt = Date.now();
  try {
    await putOfflineRecord(db, { id, blob, mimeType, sizeBytes, savedAt });
  } catch (err) {
    if (!isWebkitBlobStorageError(err)) {
      throw err;
    }
    // WebKit / Safari ephemeral or private IndexedDB contexts reject storing Blob objects directly;
    // serialize to ArrayBuffer and reconstruct a Blob on read.
    const data = await blob.arrayBuffer();
    await putOfflineRecord(db, { id, data, mimeType, sizeBytes: data.byteLength, savedAt });
  }
}

export async function getOfflineAudio(id: string): Promise<StoredOfflineAudio | null> {
  if (!isBrowser()) return null;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_OFFLINE, 'readonly');
    const store = tx.objectStore(STORE_OFFLINE);
    const req = store.get(id);
    req.onsuccess = () => {
      const raw = req.result as RawStoredOfflineAudio | undefined;
      if (!raw) {
        resolve(null);
        return;
      }
      if (raw.blob instanceof Blob) {
        resolve({
          id: raw.id,
          blob: raw.blob,
          mimeType: raw.mimeType || raw.blob.type || 'audio/mp4',
          sizeBytes: raw.sizeBytes || raw.blob.size,
          savedAt: raw.savedAt,
        });
        return;
      }
      if (raw.data instanceof ArrayBuffer || ArrayBuffer.isView(raw.data)) {
        const mimeType = raw.mimeType || 'audio/mp4';
        const reconstructed = new Blob([raw.data as BlobPart], { type: mimeType });
        resolve({
          id: raw.id,
          blob: reconstructed,
          mimeType,
          sizeBytes: raw.sizeBytes || reconstructed.size,
          savedAt: raw.savedAt,
        });
        return;
      }
      resolve(null);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getAllOfflineIds(): Promise<string[]> {
  if (!isBrowser()) return [];
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_OFFLINE, 'readonly');
    const store = tx.objectStore(STORE_OFFLINE);
    const req = store.getAllKeys();
    req.onsuccess = () => resolve((req.result || []).map((k) => String(k)));
    req.onerror = () => reject(req.error);
  });
}

export async function deleteOfflineAudio(id: string): Promise<void> {
  if (!isBrowser()) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_OFFLINE, 'readwrite');
    const store = tx.objectStore(STORE_OFFLINE);
    const req = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function getOfflineStorageSize(): Promise<number> {
  if (!isBrowser()) return 0;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_OFFLINE, 'readonly');
    const store = tx.objectStore(STORE_OFFLINE);
    const req = store.openCursor();
    let total = 0;

    req.onsuccess = (event) => {
      const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
      if (cursor) {
        const val = cursor.value as StoredOfflineAudio;
        total += val.sizeBytes || val.blob?.size || 0;
        cursor.continue();
      } else {
        resolve(total);
      }
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getAllOfflineAudioSizes(): Promise<Record<string, number>> {
  if (!isBrowser()) return {};
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_OFFLINE, 'readonly');
    const store = tx.objectStore(STORE_OFFLINE);
    const req = store.openCursor();
    const sizes: Record<string, number> = {};

    req.onsuccess = (event) => {
      const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
      if (cursor) {
        const val = cursor.value as StoredOfflineAudio;
        if (val?.id) {
          sizes[val.id] = val.sizeBytes || val.blob?.size || 0;
        }
        cursor.continue();
      } else {
        resolve(sizes);
      }
    };
    req.onerror = () => reject(req.error);
  });
}

/* ========================================================================= */
/*                          LocalStorage Persistence                         */
/* ========================================================================= */

const LIKED_KEY = 'monolith_liked_vault';
const PLAYLISTS_KEY = 'monolith_playlists';
const SETTINGS_KEY = 'monolith_settings';
const ONLINE_SAVED_KEY = 'monolith_saved_online_tracks';
const CUSTOM_DSP_PRESETS_KEY = 'monolith_custom_dsp_presets';
const TASTE_PROFILE_KEY = 'monolith_taste_profile';
const FOLLOWED_ARTISTS_KEY = 'monolith_followed_artists';
const FRIEND_UIDS_KEY = 'monolith_friend_uids';
const LAST_UID_KEY = 'monolith_last_auth_uid';
const GUEST_MIGRATION_KEY = 'monolith_guest_migration_pending';
const DEMO_CLEANUP_VERSION_KEY = 'monolith_demo_cleanup_v2';

export function markGuestMigrationPending(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(GUEST_MIGRATION_KEY, '1');
  } catch {}
}

export function hasGuestMigrationPending(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return localStorage.getItem(GUEST_MIGRATION_KEY) === '1';
  } catch {
    return false;
  }
}

export function clearGuestMigrationPending(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(GUEST_MIGRATION_KEY);
  } catch {}
}

export function getLastSignedInUid(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(LAST_UID_KEY) || null;
  } catch {
    return null;
  }
}

export function setLastSignedInUid(uid: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (uid) {
      localStorage.setItem(LAST_UID_KEY, uid);
    } else {
      localStorage.removeItem(LAST_UID_KEY);
    }
  } catch {}
}

/**
 * Clear per-account synced data from localStorage on logout or user switch
 * so different accounts never leak preferences or vault items into each other.
 */
export function clearAccountSessionStorage(): void {
  if (typeof window === 'undefined') return;
  resetTasteProfile(true);
  try {
    const existingSettings = loadSettingsFromStorage();
    const existingVolume = existingSettings.volume;
    const existingLocale = existingSettings.locale;
    cancelPendingStorageWrites();
    localStorage.removeItem(LIKED_KEY);
    localStorage.removeItem(PLAYLISTS_KEY);
    localStorage.removeItem(DELETED_PLAYLISTS_KEY);
    localStorage.removeItem(ONLINE_SAVED_KEY);
    localStorage.removeItem(CUSTOM_DSP_PRESETS_KEY);
    localStorage.removeItem(TASTE_PROFILE_KEY);
    localStorage.removeItem(FOLLOWED_ARTISTS_KEY);
    localStorage.removeItem(FRIEND_UIDS_KEY);
    clearThemeFromStorage();
    localStorage.removeItem('monolith_recent_searches');
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('monolith_for_you_cache_v1_') || key.startsWith('monolith_for_you_cache_v2_')) {
        localStorage.removeItem(key);
      }
    }
    localStorage.removeItem(SETTINGS_KEY);
    if (typeof existingVolume === 'number' || existingLocale) {
      saveSettingsToStorage({
        ...(typeof existingVolume === 'number' ? { volume: existingVolume } : {}),
        ...(existingLocale ? { locale: existingLocale } : {}),
      });
      flushPendingStorageNow();
    }
    localStorage.removeItem(LAST_UID_KEY);
    localStorage.removeItem(GUEST_MIGRATION_KEY);
  } catch {}
}

export function hasValidAudioStreamUrl(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  return /^(\/api\/music\/(?:stream|resolve-track)|https?:\/\/|blob:|data:audio\/)/i.test(trimmed);
}

export function isLegacyDemoTrackId(id?: string | null): boolean {
  if (!id) return false;
  return /^track-0\d+$/i.test(id) || id.startsWith('track-00');
}

export function isLegacyDemoTrack(
  track?: {
    id?: string | null;
    title?: string | null;
    artist?: string | null;
    source?: string | null;
    tags?: unknown[] | null;
    streamUrl?: string | null;
    hasStoredAudio?: boolean;
    isLocal?: boolean;
    localFile?: unknown;
    buffer?: unknown;
    fileBlob?: unknown;
  } | null
): boolean {
  if (!track) return false;
  if (isLegacyDemoTrackId(track.id)) return true;
  const source = String(track.source || '').toLowerCase();
  if (source === 'demo' || source === 'synth') return true;
  const title = String(track.title || '').trim().toLowerCase();
  const artist = String(track.artist || '').trim().toLowerCase();
  if (title === 'beneath the lily' && artist === 'parasox' && (source === 'demo' || !source)) {
    return true;
  }
  if (
    Array.isArray(track.tags) &&
    track.tags.some((t) => {
      const tag = String(t).toLowerCase();
      return tag === 'demo' || tag === 'synth';
    })
  ) {
    return true;
  }
  const id = String(track.id || '');
  const isLocalTrack =
    source === 'local' ||
    Boolean(track.isLocal) ||
    Boolean(track.hasStoredAudio) ||
    Boolean(track.localFile) ||
    Boolean(track.buffer) ||
    Boolean(track.fileBlob) ||
    id.startsWith('local-');
  if (
    !isLocalTrack &&
    !hasValidAudioStreamUrl(track.streamUrl) &&
    source !== 'soundcloud' &&
    source !== 'spotify' &&
    !id.startsWith('yt-') &&
    !id.startsWith('sc-') &&
    !id.startsWith('sp-') &&
    !id.startsWith('dz-') &&
    !id.startsWith('it-') &&
    !id.startsWith('audius-')
  ) {
    return true;
  }
  return false;
}

/**
 * One-time migration to purge legacy built-in synthetic demo tracks (track-001..track-010, synth/demo)
 * from localStorage and IndexedDB caches.
 */
export async function cleanupLegacyDemoStorage(): Promise<string[]> {
  if (typeof window === 'undefined') return [];
  try {
    if (localStorage.getItem(DEMO_CLEANUP_VERSION_KEY) === '1') {
      return [];
    }
  } catch {
    return [];
  }

  const removedIds = new Set<string>();

  try {
    // 1. Clean saved online tracks in localStorage
    const online = loadOnlineTracksFromStorage();
    const cleanedOnline = online.filter((t) => {
      if (isLegacyDemoTrack(t)) {
        if (t?.id) removedIds.add(t.id);
        return false;
      }
      return true;
    });
    if (cleanedOnline.length !== online.length) {
      saveOnlineTracksToStorage(cleanedOnline);
    }

    // 2. Clean playlists (trackIds + cachedTracks) in localStorage
    const rawPlaylists = loadPlaylistsFromStorage();
    let playlistsChanged = false;
    const cleanedPlaylists = rawPlaylists.map((pl) => {
      const nextIds = (pl.trackIds || []).filter((id) => {
        if (isLegacyDemoTrackId(id)) {
          removedIds.add(id);
          playlistsChanged = true;
          return false;
        }
        return true;
      });
      const nextCached = pl.cachedTracks?.filter((ct) => {
        if (isLegacyDemoTrack(ct)) {
          if (ct?.id) removedIds.add(ct.id);
          playlistsChanged = true;
          return false;
        }
        return true;
      });
      return {
        ...pl,
        trackIds: nextIds,
        cachedTracks: nextCached,
      };
    });
    if (playlistsChanged) {
      if (playlistsSaveTimer !== null) {
        clearTimeout(playlistsSaveTimer);
        playlistsSaveTimer = null;
      }
      pendingPlaylists = null;
      cachedPlaylists = cleanedPlaylists;
      localStorage.setItem(PLAYLISTS_KEY, JSON.stringify(cleanedPlaylists));
    }

    // 3. Clean liked IDs in localStorage
    const liked = loadLikedFromStorage();
    let likedChanged = false;
    const cleanedLiked: Record<string, boolean> = {};
    for (const [id, val] of Object.entries(liked)) {
      if (isLegacyDemoTrackId(id)) {
        removedIds.add(id);
        likedChanged = true;
      } else if (val) {
        cleanedLiked[id] = true;
      }
    }
    if (likedChanged) {
      saveLikedToStorage(cleanedLiked);
    }

    // 4. Clean legacy seeds/skips in Taste Profile
    try {
      const rawTaste = localStorage.getItem(TASTE_PROFILE_KEY);
      if (rawTaste) {
        const parsed = JSON.parse(rawTaste);
        let tasteChanged = false;
        if (Array.isArray(parsed.recentSeeds)) {
          const nextSeeds = parsed.recentSeeds.filter((s: { id?: string }) => !isLegacyDemoTrackId(s?.id));
          if (nextSeeds.length !== parsed.recentSeeds.length) {
            parsed.recentSeeds = nextSeeds;
            tasteChanged = true;
          }
        }
        for (const mapKey of ['dislikedIds', 'recentlySkipped'] as const) {
          if (Array.isArray(parsed[mapKey])) {
            const nextArr = parsed[mapKey].filter((k: unknown) => typeof k === 'string' && !isLegacyDemoTrackId(k));
            if (nextArr.length !== parsed[mapKey].length) {
              parsed[mapKey] = nextArr;
              tasteChanged = true;
            }
          } else if (parsed[mapKey] && typeof parsed[mapKey] === 'object') {
            for (const key of Object.keys(parsed[mapKey])) {
              if (isLegacyDemoTrackId(key)) {
                delete parsed[mapKey][key];
                tasteChanged = true;
              }
            }
          }
        }
        if (tasteChanged) {
          localStorage.setItem(TASTE_PROFILE_KEY, JSON.stringify(parsed));
        }
      }
    } catch {}

    // 5. Clean playback session snapshots in localStorage
    try {
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith('monolith_playback_session_')) continue;
        try {
          const rawSession = localStorage.getItem(key);
          if (!rawSession) continue;
          const parsed = JSON.parse(rawSession) as PersistedPlaybackSession;
          const nextQueue = Array.isArray(parsed.queue)
            ? parsed.queue.filter((t) => {
                if (isLegacyDemoTrack(t)) {
                  if (t?.id) removedIds.add(t.id);
                  return false;
                }
                return true;
              })
            : [];
          const trackIsLegacy = !parsed.track || isLegacyDemoTrack(parsed.track);
          if (trackIsLegacy) {
            if (parsed.track?.id) removedIds.add(parsed.track.id);
            if (nextQueue.length > 0) {
              localStorage.setItem(
                key,
                JSON.stringify({
                  ...parsed,
                  track: nextQueue[0],
                  queue: nextQueue,
                  queueIds: nextQueue.map((t) => t.id),
                  queueIndex: 0,
                  currentTime: 0,
                })
              );
            } else {
              localStorage.removeItem(key);
            }
          } else if (nextQueue.length !== (parsed.queue?.length || 0)) {
            const nextIdx = Math.max(
              0,
              nextQueue.findIndex((t) => t.id === parsed.track.id)
            );
            localStorage.setItem(
              key,
              JSON.stringify({
                ...parsed,
                queue: nextQueue,
                queueIds: nextQueue.map((t) => t.id),
                queueIndex: nextIdx,
              })
            );
          }
        } catch {}
      }
    } catch {}

    // 6. Clean IndexedDB localTracks and offlineAudio caches
    if (isBrowser()) {
      try {
        const localTracks = await getAllLocalTracks();
        for (const lt of localTracks) {
          if (isLegacyDemoTrack(lt) || !lt.fileBlob || lt.fileBlob.size === 0) {
            removedIds.add(lt.id);
            await deleteLocalTrack(lt.id);
          }
        }
      } catch {}

      try {
        const offlineIds = await getAllOfflineIds();
        for (const oid of offlineIds) {
          if (isLegacyDemoTrackId(oid) || removedIds.has(oid)) {
            removedIds.add(oid);
            await deleteOfflineAudio(oid);
          }
        }
      } catch {}
    }

    localStorage.setItem(DEMO_CLEANUP_VERSION_KEY, '1');
  } catch (err) {
    console.warn('[STORAGE CLEANUP] Non-fatal demo cleanup error:', err);
  }

  return Array.from(removedIds);
}

// Guard against localStorage 5MB quota overflow by stripping voluminous waveforms
export function saveOnlineTracksToStorage(tracks: StoredOnlineTrack[]): void {
  if (typeof window === 'undefined') return;
  try {
    const stripped = tracks.map((tr) => {
      const copy = { ...tr };
      delete copy.waveform;
      return copy;
    });
    localStorage.setItem(ONLINE_SAVED_KEY, JSON.stringify(stripped));
  } catch (err) {
    console.error('Failed to save online tracks to localStorage:', err);
  }
}

export function loadOnlineTracksFromStorage(): StoredOnlineTrack[] {
  if (typeof window === 'undefined') return [];
  try {
    const data = localStorage.getItem(ONLINE_SAVED_KEY);
    if (!data) return [];
    const parsed: unknown = JSON.parse(data);
    if (!Array.isArray(parsed)) return [];
    return (parsed as StoredOnlineTrack[]).map((t) => ({
      ...t,
      waveform:
        t.waveform && t.waveform.length > 0
          ? t.waveform
          : generateSyntheticWaveform(t.id, 100),
    }));
  } catch {
    return [];
  }
}

export function saveLikedToStorage(likedIds: Record<string, boolean>): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(LIKED_KEY, JSON.stringify(likedIds));
  } catch (err) {
    console.error('Failed to save likedIds to localStorage:', err);
  }
}

export function loadLikedFromStorage(): Record<string, boolean> {
  if (typeof window === 'undefined') return {};
  try {
    const data = localStorage.getItem(LIKED_KEY);
    return data ? JSON.parse(data) : {};
  } catch {
    return {};
  }
}

const STORAGE_SAVE_DEBOUNCE_MS = 300;
let cachedSettings: Partial<PersistedSettings> | null = null;
let pendingSettings: Partial<PersistedSettings> | null = null;
let settingsSaveTimer: ReturnType<typeof setTimeout> | null = null;

let cachedPlaylists: SerializedPlaylist[] | null = null;
let pendingPlaylists: SerializedPlaylist[] | null = null;
let playlistsSaveTimer: ReturnType<typeof setTimeout> | null = null;

let storageFlushListenersAttached = false;

function writePlaylistsImmediate(serialized: SerializedPlaylist[]): void {
  try {
    localStorage.setItem(PLAYLISTS_KEY, JSON.stringify(serialized));
  } catch (err) {
    // Fallback when localStorage quota is tight: save playlist metadata & trackIds without cachedTracks
    try {
      const compactSerialized: SerializedPlaylist[] = serialized.map((item) => {
        const copy = { ...item };
        delete copy.cachedTracks;
        return copy;
      });
      localStorage.setItem(PLAYLISTS_KEY, JSON.stringify(compactSerialized));
      console.warn(
        'localStorage quota exceeded for playlists; saved lightweight playlists without cachedTracks.'
      );
    } catch (fallbackErr) {
      console.error('Failed to save playlists to localStorage:', err, fallbackErr);
    }
  }
}

export function flushPendingStorageNow(): void {
  if (settingsSaveTimer !== null) {
    clearTimeout(settingsSaveTimer);
    settingsSaveTimer = null;
  }
  if (playlistsSaveTimer !== null) {
    clearTimeout(playlistsSaveTimer);
    playlistsSaveTimer = null;
  }
  if (typeof window === 'undefined') return;
  if (pendingSettings !== null) {
    const toWrite = pendingSettings;
    pendingSettings = null;
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(toWrite));
    } catch (err) {
      console.error('Failed to save settings to localStorage:', err);
    }
  }
  if (pendingPlaylists !== null) {
    const toWrite = pendingPlaylists;
    pendingPlaylists = null;
    writePlaylistsImmediate(toWrite);
  }
}

function cancelPendingStorageWrites(): void {
  if (settingsSaveTimer !== null) {
    clearTimeout(settingsSaveTimer);
    settingsSaveTimer = null;
  }
  if (playlistsSaveTimer !== null) {
    clearTimeout(playlistsSaveTimer);
    playlistsSaveTimer = null;
  }
  pendingSettings = null;
  cachedSettings = null;
  pendingPlaylists = null;
  cachedPlaylists = null;
}

function ensureStorageFlushListeners(): void {
  if (storageFlushListenersAttached || typeof window === 'undefined') return;
  storageFlushListenersAttached = true;
  window.addEventListener('beforeunload', flushPendingStorageNow);
  window.addEventListener('pagehide', flushPendingStorageNow);
}

export function savePlaylistsToStorage(
  playlists: {
    id: string;
    name: string;
    description?: string;
    coverUrl?: string;
    collabPlaylistId?: string;
    importSource?: PlaylistImportSource;
    createdAt?: number;
    updatedAt?: number;
    tracks: PlaylistTrackInput[];
  }[],
  options?: { immediate?: boolean }
): void {
  if (typeof window === 'undefined') return;
  const now = Date.now();
  const prevById = new Map<string, SerializedPlaylist>();
  const existing = cachedPlaylists ?? loadPlaylistsFromStorage();
  for (const prev of existing) {
    if (prev?.id) prevById.set(prev.id, prev);
  }
  const serialized: SerializedPlaylist[] = playlists.map((pl) => {
    const cleanImportSource = normalizePlaylistImportSource(pl.importSource);
    const prev = prevById.get(pl.id);
    const createdAt =
      typeof pl.createdAt === 'number' && Number.isFinite(pl.createdAt) && pl.createdAt > 0
        ? pl.createdAt
        : prev?.createdAt && Number.isFinite(prev.createdAt) && prev.createdAt > 0
        ? prev.createdAt
        : now;
    const updatedAt =
      typeof pl.updatedAt === 'number' && Number.isFinite(pl.updatedAt) && pl.updatedAt > 0
        ? pl.updatedAt
        : prev?.updatedAt && Number.isFinite(prev.updatedAt) && prev.updatedAt > 0
        ? prev.updatedAt
        : createdAt;
    return {
      id: pl.id,
      name: pl.name,
      ...(pl.description ? { description: pl.description } : {}),
      ...(pl.coverUrl ? { coverUrl: pl.coverUrl } : {}),
      ...(pl.collabPlaylistId ? { collabPlaylistId: pl.collabPlaylistId } : {}),
      ...(cleanImportSource ? { importSource: cleanImportSource } : {}),
      trackIds: pl.tracks.map((t) => t.id),
      // Store compact representation of tracks without waveform/buffer for fast offline recovery
      cachedTracks: pl.tracks.map((tr) => {
        const copy = { ...tr };
        delete copy.waveform;
        delete copy.buffer;
        delete copy.localFile;
        return copy;
      }),
      createdAt,
      updatedAt,
    };
  });
  cachedPlaylists = serialized;
  ensureStorageFlushListeners();
  if (options?.immediate) {
    if (playlistsSaveTimer !== null) {
      clearTimeout(playlistsSaveTimer);
      playlistsSaveTimer = null;
    }
    pendingPlaylists = null;
    writePlaylistsImmediate(serialized);
    return;
  }
  pendingPlaylists = serialized;
  if (playlistsSaveTimer !== null) {
    clearTimeout(playlistsSaveTimer);
  }
  playlistsSaveTimer = setTimeout(() => {
    playlistsSaveTimer = null;
    if (pendingPlaylists !== null) {
      const toWrite = pendingPlaylists;
      pendingPlaylists = null;
      writePlaylistsImmediate(toWrite);
    }
  }, STORAGE_SAVE_DEBOUNCE_MS);
}

const DELETED_PLAYLISTS_KEY = 'monolith_deleted_playlists';

export function loadDeletedPlaylistIdsFromStorage(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(DELETED_PLAYLISTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return normalizeDeletedPlaylistIds(parsed);
  } catch {
    return {};
  }
}

export function saveDeletedPlaylistIdsToStorage(map: Record<string, number>): void {
  if (typeof window === 'undefined') return;
  try {
    const normalized = normalizeDeletedPlaylistIds(map);
    localStorage.setItem(DELETED_PLAYLISTS_KEY, JSON.stringify(normalized));
  } catch (err) {
    console.error('Failed to save deleted playlist tombstones to localStorage:', err);
  }
}

const DEVICE_ID_KEY = 'monolith_device_id';

export function getOrCreateDeviceId(): string {
  if (typeof window === 'undefined') return 'server';
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing) return existing;
    const generated = `dev-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
    localStorage.setItem(DEVICE_ID_KEY, generated);
    return generated;
  } catch {
    return `dev-${Math.random().toString(36).slice(2, 8)}`;
  }
}

export function getDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Web Client';
  const ua = navigator.userAgent || '';
  let os = 'Desktop';
  if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Mac OS/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  return `${browser} • ${os}`;
}

export function loadPlaylistsFromStorage(): SerializedPlaylist[] {
  if (typeof window === 'undefined') return [];
  if (cachedPlaylists !== null) return cachedPlaylists;
  try {
    const data = localStorage.getItem(PLAYLISTS_KEY);
    cachedPlaylists = data ? JSON.parse(data) : [];
    return cachedPlaylists || [];
  } catch {
    return [];
  }
}

export function saveCustomDSPPresetsToStorage(presets: CustomDSPPreset[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(CUSTOM_DSP_PRESETS_KEY, JSON.stringify(presets));
  } catch (err) {
    console.error('Failed to save custom DSP presets to localStorage:', err);
  }
}

export function loadCustomDSPPresetsFromStorage(): CustomDSPPreset[] {
  if (typeof window === 'undefined') return [];
  try {
    const data = localStorage.getItem(CUSTOM_DSP_PRESETS_KEY);
    return data ? JSON.parse(data) : [];
  } catch {
    return [];
  }
}

export function saveSettingsToStorage(settings: Partial<PersistedSettings>): void {
  if (typeof window === 'undefined') return;
  const current = loadSettingsFromStorage();
  const merged: Partial<PersistedSettings> = { ...current, ...settings };
  cachedSettings = merged;
  pendingSettings = merged;
  ensureStorageFlushListeners();
  if (settingsSaveTimer !== null) {
    clearTimeout(settingsSaveTimer);
  }
  settingsSaveTimer = setTimeout(() => {
    settingsSaveTimer = null;
    if (pendingSettings !== null) {
      const toWrite = pendingSettings;
      pendingSettings = null;
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(toWrite));
      } catch (err) {
        console.error('Failed to save settings to localStorage:', err);
      }
    }
  }, STORAGE_SAVE_DEBOUNCE_MS);
}

export function loadSettingsFromStorage(): Partial<PersistedSettings> {
  if (typeof window === 'undefined') return {};
  if (cachedSettings !== null) return { ...cachedSettings };
  try {
    const data = localStorage.getItem(SETTINGS_KEY);
    cachedSettings = data ? JSON.parse(data) : {};
    return { ...cachedSettings };
  } catch {
    return {};
  }
}

export function saveFollowedArtistsToStorage(artists: FollowedArtist[]): void {
  if (typeof window === 'undefined') return;
  try {
    const normalized = artists
      .filter((a) => a && typeof a.name === 'string' && a.name.trim().length > 0)
      .slice(0, 120);
    localStorage.setItem(FOLLOWED_ARTISTS_KEY, JSON.stringify(normalized));
  } catch (err) {
    console.error('Failed to save followed artists to localStorage:', err);
  }
}

export function loadFollowedArtistsFromStorage(): FollowedArtist[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(FOLLOWED_ARTISTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((a): a is FollowedArtist => Boolean(a && typeof a.name === 'string' && a.name.trim()))
      .map((a) => ({
        id: typeof a.id === 'string' ? a.id : undefined,
        name: a.name.trim(),
        thumbnail: typeof a.thumbnail === 'string' ? a.thumbnail : undefined,
        followedAt: Number.isFinite(Number(a.followedAt)) ? Number(a.followedAt) : Date.now(),
      }));
  } catch {
    return [];
  }
}

export function saveFriendUidsToStorage(uids: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = Array.from(
      new Set(uids.filter((u): u is string => typeof u === 'string' && u.trim().length > 0))
    ).slice(0, 100);
    localStorage.setItem(FRIEND_UIDS_KEY, JSON.stringify(clean));
  } catch (err) {
    console.error('Failed to save friend UIDs to localStorage:', err);
  }
}

export function loadFriendUidsFromStorage(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(FRIEND_UIDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(parsed.filter((u): u is string => typeof u === 'string' && u.trim().length > 0))
    ).slice(0, 100);
  } catch {
    return [];
  }
}

const RECENT_SEARCHES_KEY = 'monolith_recent_searches';
const MAX_RECENT_SEARCHES = 8;

export function loadRecentSearchesFromStorage(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .slice(0, MAX_RECENT_SEARCHES);
  } catch {
    return [];
  }
}

function writeRecentSearches(items: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(items.slice(0, MAX_RECENT_SEARCHES)));
  } catch {}
}

export function addRecentSearchToStorage(query: string): string[] {
  const clean = query.trim();
  if (!clean) return loadRecentSearchesFromStorage();
  const existing = loadRecentSearchesFromStorage().filter(
    (item) => item.toLowerCase() !== clean.toLowerCase()
  );
  const next = [clean, ...existing].slice(0, MAX_RECENT_SEARCHES);
  writeRecentSearches(next);
  return next;
}

export function removeRecentSearchFromStorage(query: string): string[] {
  const clean = query.trim().toLowerCase();
  const next = loadRecentSearchesFromStorage().filter(
    (item) => item.toLowerCase() !== clean
  );
  writeRecentSearches(next);
  return next;
}

export function clearRecentSearchesInStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(RECENT_SEARCHES_KEY);
  } catch {}
}

export interface PersistedPlaybackSession {
  track: Omit<StoredOnlineTrack, 'waveform' | 'savedAt'> & {
    waveform?: number[];
    hasStoredAudio?: boolean;
    isLocal?: boolean;
    savedAt?: number;
  };
  queue: Array<
    Omit<StoredOnlineTrack, 'waveform' | 'savedAt'> & {
      waveform?: number[];
      hasStoredAudio?: boolean;
      isLocal?: boolean;
      savedAt?: number;
    }
  >;
  queueIds: string[];
  queueIndex: number;
  currentTime: number;
  savedAt: number;
}

function getSessionSnapshotKey(uid?: string | null): string {
  return `monolith_playback_session_${uid ? uid : 'guest'}`;
}

export function saveSessionSnapshotToStorage(
  uid: string | null | undefined,
  session: PersistedPlaybackSession
): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(getSessionSnapshotKey(uid), JSON.stringify(session));
  } catch {}
}

export function loadSessionSnapshotFromStorage(
  uid?: string | null
): PersistedPlaybackSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(getSessionSnapshotKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedPlaybackSession;
    if (!parsed || !parsed.track?.id) return null;
    return parsed;
  } catch {
    return null;
  }
}
