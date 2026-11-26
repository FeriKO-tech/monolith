// MONOLITH — Offline Audio Cache (IndexedDB Blob + Track Metadata + ObjectURL Lifecycle)
'use client';

import type { TrackItem } from './store';
import {
  saveOfflineAudio,
  getOfflineAudio,
  getAllOfflineIds,
  deleteOfflineAudio,
  getOfflineStorageSize,
  saveOnlineTracksToStorage,
  loadOnlineTracksFromStorage,
} from './storage';

const OFFLINE_META_KEY = 'monolith_offline_track_meta_v1';

export interface OfflineStorageStats {
  count: number;
  bytes: number;
  sizeMB: string;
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
  bitrate?: string;
  sampleRate?: string;
  savedAt: number;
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

function saveOfflineTrackMeta(track: TrackItem): void {
  const map = readMetaMap();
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
    bitrate: track.bitrate,
    sampleRate: track.sampleRate,
    savedAt: Date.now(),
  };
  writeMetaMap(map);

  // Also ensure offline track metadata survives into saved online library for seamless playback
  const existing = loadOnlineTracksFromStorage();
  if (!existing.some((t) => t.id === track.id)) {
    saveOnlineTracksToStorage([
      {
        ...map[track.id],
      },
      ...existing,
    ]);
  }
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

/**
 * Download an audio stream with real progress reporting and store the binary Blob in IndexedDB.
 */
export async function downloadTrackOffline(
  track: TrackItem,
  streamUrl: string,
  onProgress?: (ratio: number) => void,
  signal?: AbortSignal
): Promise<Blob> {
  if (!streamUrl) {
    throw new Error('Missing stream URL');
  }

  onProgress?.(0.02);
  const res = await fetch(streamUrl, { signal });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  const contentLength = Number(res.headers.get('content-length') || 0);
  const mimeType = res.headers.get('content-type') || 'audio/mp4';

  let blob: Blob;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        if (contentLength > 0) {
          onProgress?.(Math.min(0.95, received / contentLength));
        } else {
          // Smooth indeterminate estimate up to 90%
          onProgress?.(Math.min(0.9, 0.08 + received / (5 * 1024 * 1024)));
        }
      }
    }

    blob = new Blob(chunks as BlobPart[], { type: mimeType });
  } else {
    blob = await res.blob();
  }

  if (!blob || blob.size < 1024) {
    throw new Error('Invalid or empty audio payload');
  }

  await saveOfflineAudio(track.id, blob);
  saveOfflineTrackMeta(track);
  onProgress?.(1);
  return blob;
}

/**
 * Resolve a local ObjectURL from IndexedDB if track is cached offline.
 * Automatically revokes any previous temporary ObjectURL on track change.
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
    const existing = activeObjectUrlMap.get(trackId);
    if (existing) {
      // Refresh LRU order so active + preloaded Dual-Deck tracks stay alive
      activeObjectUrlMap.delete(trackId);
      activeObjectUrlMap.set(trackId, existing);
      return existing;
    }

    const cached = await getOfflineAudio(trackId);
    if (!cached?.blob) return null;

    while (activeObjectUrlMap.size >= MAX_ACTIVE_OBJECT_URLS) {
      const oldestKey = activeObjectUrlMap.keys().next().value;
      if (!oldestKey) break;
      revokeActiveOfflineAudioUrl(oldestKey);
    }

    const objUrl = URL.createObjectURL(cached.blob);
    const details = {
      url: objUrl,
      mimeType: cached.mimeType || cached.blob.type || 'audio/mp4',
      sizeBytes: cached.sizeBytes || cached.blob.size || 0,
    };
    activeObjectUrlMap.set(trackId, details);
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

export async function clearOfflineCache(): Promise<void> {
  revokeActiveOfflineAudioUrl();
  const ids = await getAllOfflineIds();
  await Promise.all(ids.map((id) => deleteOfflineAudio(id)));
  writeMetaMap({});
}
