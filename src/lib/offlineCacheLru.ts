// ECHOLITH - Pure Isomorphic Auto-Offline LRU Eviction & iOS MIME Compatibility Helpers
// Zero browser/DOM dependencies so it can be unit-tested offline in plain Node.js.

export const AUTO_CACHE_MAX_TRACKS = 8;
export const AUTO_CACHE_MAX_BYTES = 60 * 1024 * 1024; // 60 MB iOS-safe ceiling

export interface OfflineLruCandidate {
  id: string;
  autoCached: boolean;
  lastPlayedAt: number;
  sizeBytes: number;
}

/**
 * Selects oldest `autoCached` entries (LRU by `lastPlayedAt`) to evict when exceeding
 * `maxTracks` (default 8) or `maxBytes` (default 60 MB).
 * Manually saved / pinned entries (`autoCached: false`) are STRICTLY immune to eviction.
 */
export function selectAutoCacheEvictionVictims(
  entries: OfflineLruCandidate[],
  limits?: { maxTracks?: number; maxBytes?: number }
): string[] {
  const maxTracks = limits?.maxTracks ?? AUTO_CACHE_MAX_TRACKS;
  const maxBytes = limits?.maxBytes ?? AUTO_CACHE_MAX_BYTES;

  const autoEntries = entries
    .filter((entry) => entry.autoCached === true)
    .map((entry) => ({
      id: entry.id,
      lastPlayedAt: Number.isFinite(entry.lastPlayedAt) ? entry.lastPlayedAt : 0,
      sizeBytes: Number.isFinite(entry.sizeBytes) && entry.sizeBytes > 0 ? entry.sizeBytes : 0,
    }))
    .sort((a, b) => a.lastPlayedAt - b.lastPlayedAt || a.id.localeCompare(b.id));

  let totalAutoBytes = autoEntries.reduce((sum, e) => sum + e.sizeBytes, 0);
  const victims: string[] = [];

  while (autoEntries.length > maxTracks || totalAutoBytes > maxBytes) {
    const victim = autoEntries.shift();
    if (!victim) break;
    victims.push(victim.id);
    totalAutoBytes -= victim.sizeBytes;
  }

  return victims;
}

/**
 * Picks the single oldest `autoCached` track ID to evict on `QuotaExceededError`.
 * Never returns a manually saved (`autoCached: false`) track or `excludeId`.
 */
export function selectOldestAutoCacheVictim(
  entries: OfflineLruCandidate[],
  excludeId?: string
): string | null {
  let oldest: OfflineLruCandidate | null = null;
  for (const entry of entries) {
    if (!entry.autoCached) continue;
    if (excludeId && entry.id === excludeId) continue;
    const ts = Number.isFinite(entry.lastPlayedAt) ? entry.lastPlayedAt : 0;
    const bestTs = oldest && Number.isFinite(oldest.lastPlayedAt) ? oldest.lastPlayedAt : Infinity;
    if (!oldest || ts < bestTs || (ts === bestTs && entry.id < oldest.id)) {
      oldest = entry;
    }
  }
  return oldest ? oldest.id : null;
}

export function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: number; message?: string };
  if (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED') {
    return true;
  }
  if (e.code === 22 || e.code === 1014) {
    return true;
  }
  const msg = typeof e.message === 'string' ? e.message.toLowerCase() : '';
  return msg.includes('quota') && (msg.includes('exceed') || msg.includes('full') || msg.includes('space'));
}

/**
 * Validates that an offline audio blob MIME type is playable on the current platform.
 * On iOS/Safari, strictly permits MP4/M4A/AAC/MP3 and rejects WebM/Opus/Ogg.
 */
export function isValidOfflineAudioMime(
  rawMimeType: string | null | undefined,
  isIosDevice: boolean
): boolean {
  const mime = (rawMimeType || '').split(';')[0].trim().toLowerCase();
  if (!mime) return false;
  if (
    mime.includes('mpegurl') ||
    mime.startsWith('text/') ||
    mime.includes('html') ||
    mime.includes('json') ||
    mime.includes('xml')
  ) {
    return false;
  }

  if (isIosDevice) {
    if (mime.includes('webm') || mime.includes('opus') || mime.includes('ogg') || mime.includes('vorbis')) {
      return false;
    }
    return (
      mime === 'audio/mp4' ||
      mime === 'audio/x-m4a' ||
      mime === 'audio/m4a' ||
      mime === 'audio/aac' ||
      mime === 'audio/mpeg' ||
      mime === 'audio/mp3'
    );
  }

  return mime.startsWith('audio/') || mime === 'application/octet-stream';
}
