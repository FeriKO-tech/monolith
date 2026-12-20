// ECHOLITH - Client-Side Delta Sync Engine for Imported Playlists (YouTube, Spotify, SoundCloud)
// Pure isomorphic module (no DOM / Firebase / Node-only deps) so both store and offline unit tests share exact logic.

export type PlaylistImportProvider = 'youtube' | 'spotify' | 'soundcloud';

export interface PlaylistImportSource {
  provider: PlaylistImportProvider;
  url: string;
  autoSync: boolean;
  lastSyncedAt?: number;
  knownSourceKeys?: string[];
}

export const AUTO_SYNC_COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes per playlist
export const MAX_KNOWN_SOURCE_KEYS = 1200;
export const AUTO_SYNC_SPOTIFY_BATCH_LIMIT = 25;
export const SYNC_MATCH_CONCURRENCY = 2;

const MAX_SOURCE_KEY_LENGTH = 180;
const MAX_SOURCE_URL_LENGTH = 1024;
const VALID_PROVIDERS = new Set<PlaylistImportProvider>(['youtube', 'spotify', 'soundcloud']);

export interface ExistingPlaylistTrackLike {
  id: string;
  title?: string;
  artist?: string;
  source?: string;
  streamUrl?: string;
  externalUrl?: string;
  catalogMeta?: boolean | { spotifyId?: string } | null;
}

export interface IncomingSyncItemLike {
  id?: string;
  videoId?: string;
  spotifyTrackId?: string;
  spotifyId?: string;
  uri?: string;
  trackId?: string | number;
  title?: string;
  artist?: string;
  streamUrl?: string;
  externalUrl?: string;
  needsYoutubeMatch?: boolean;
  nativeTrack?: {
    id?: string;
    title?: string;
    artist?: string;
    streamUrl?: string;
    externalUrl?: string;
  };
}

export interface PlaylistSyncDeltaInput<T extends IncomingSyncItemLike> {
  provider: PlaylistImportProvider;
  existingTracks: ExistingPlaylistTrackLike[];
  knownSourceKeys?: string[];
  incomingItems: T[];
}

export interface PlaylistSyncDeltaResult<T extends IncomingSyncItemLike> {
  newItems: T[];
  /** Compact primary key(s) corresponding to each item in newItems (1-to-1 by index). */
  newItemPrimaryKeys: string[];
  /** Deduplicated union of previous knownSourceKeys + keys of all incoming items (capped to 1200). */
  allSourceKeys: string[];
  /** Deduplicated union of previous knownSourceKeys + keys of already-existing items only (without newItems). */
  baseKnownKeys: string[];
  skippedExisting: number;
  skippedKnownDeleted: number;
}

export function normalizeSyncText(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .normalize('NFKC')
    .replace(/\u00a0/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export function buildCompactMetaPair(artist?: string | null, title?: string | null): string | null {
  const normArtist = normalizeSyncText(artist);
  const normTitle = normalizeSyncText(title);
  if (!normTitle) return null;
  const pair = `${normArtist}::${normTitle}`;
  return pair.length > MAX_SOURCE_KEY_LENGTH - 12
    ? pair.slice(0, MAX_SOURCE_KEY_LENGTH - 12)
    : pair;
}

export function extractYouTubeVideoId(raw?: {
  id?: string;
  videoId?: string;
  streamUrl?: string;
  externalUrl?: string;
}): string | null {
  if (!raw) return null;

  if (typeof raw.videoId === 'string' && /^[A-Za-z0-9_-]{8,20}$/.test(raw.videoId.trim())) {
    return raw.videoId.trim();
  }

  if (typeof raw.id === 'string') {
    const trimmed = raw.id.trim();
    if (trimmed.startsWith('yt-')) {
      const rest = trimmed.slice(3).trim();
      if (/^[A-Za-z0-9_-]{8,20}$/.test(rest)) return rest;
    }
  }

  if (typeof raw.streamUrl === 'string' && raw.streamUrl.includes('provider=youtube')) {
    const m = raw.streamUrl.match(/[?&]id=([A-Za-z0-9_-]{8,20})/);
    if (m?.[1]) return m[1];
  }

  if (typeof raw.externalUrl === 'string') {
    const vMatch = raw.externalUrl.match(/[?&]v=([A-Za-z0-9_-]{8,20})/);
    if (vMatch?.[1]) return vMatch[1];
    const shortMatch = raw.externalUrl.match(/youtu\.be\/([A-Za-z0-9_-]{8,20})/);
    if (shortMatch?.[1]) return shortMatch[1];
  }

  return null;
}

export function extractSoundCloudTrackId(raw?: {
  id?: string;
  trackId?: string | number;
  streamUrl?: string;
  nativeTrack?: { id?: string; streamUrl?: string };
}): string | null {
  if (!raw) return null;

  if (raw.trackId !== undefined && raw.trackId !== null) {
    const clean = String(raw.trackId).trim();
    if (/^\d{4,20}$/.test(clean)) return clean;
  }

  const candidateIds = [raw.nativeTrack?.id, raw.id];
  for (const cid of candidateIds) {
    if (typeof cid !== 'string') continue;
    const trimmed = cid.trim();
    if (trimmed.startsWith('sc-')) {
      const rest = trimmed.slice(3).trim();
      if (/^\d{4,20}$/.test(rest)) return rest;
    }
  }

  const candidateUrls = [raw.nativeTrack?.streamUrl, raw.streamUrl];
  for (const url of candidateUrls) {
    if (typeof url === 'string' && url.includes('provider=soundcloud')) {
      const m = url.match(/[?&]id=(\d{4,20})/);
      if (m?.[1]) return m[1];
    }
  }

  return null;
}

export function extractSpotifyTrackId(raw?: {
  spotifyTrackId?: string;
  spotifyId?: string;
  id?: string;
  uri?: string;
  catalogMeta?: boolean | { spotifyId?: string } | null;
}): string | null {
  if (!raw) return null;

  const catalogSpotifyId =
    raw.catalogMeta && typeof raw.catalogMeta === 'object' ? raw.catalogMeta.spotifyId : undefined;
  const direct = [raw.spotifyTrackId, raw.spotifyId, catalogSpotifyId];
  for (const val of direct) {
    if (typeof val === 'string' && /^[A-Za-z0-9]{10,40}$/.test(val.trim())) {
      return val.trim();
    }
  }

  if (typeof raw.uri === 'string') {
    const m = raw.uri.trim().match(/^spotify:track:([A-Za-z0-9]{10,40})$/i);
    if (m?.[1]) return m[1];
  }

  if (typeof raw.id === 'string') {
    const trimmed = raw.id.trim();
    if (trimmed.startsWith('sp-')) {
      const rest = trimmed.slice(3).trim();
      if (/^[A-Za-z0-9]{10,40}$/.test(rest)) return rest;
    }
  }

  return null;
}

export function compactSourceKeys(
  keys: unknown,
  limit = MAX_KNOWN_SOURCE_KEYS
): string[] {
  if (!Array.isArray(keys)) return [];
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const item of keys) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().slice(0, MAX_SOURCE_KEY_LENGTH);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    ordered.push(clean);
  }
  if (ordered.length > limit) {
    return ordered.slice(ordered.length - limit);
  }
  return ordered;
}

export function mergeKnownSourceKeys(
  baseKeys?: string[],
  extraKeys?: string[],
  limit = MAX_KNOWN_SOURCE_KEYS
): string[] {
  return compactSourceKeys([...(baseKeys || []), ...(extraKeys || [])], limit);
}

export function normalizePlaylistImportSource(raw: unknown): PlaylistImportSource | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const providerRaw = typeof obj.provider === 'string' ? obj.provider.trim().toLowerCase() : '';
  if (!VALID_PROVIDERS.has(providerRaw as PlaylistImportProvider)) {
    return undefined;
  }
  const url = typeof obj.url === 'string' ? obj.url.trim().slice(0, MAX_SOURCE_URL_LENGTH) : '';
  if (!url) return undefined;

  const lastSyncedRaw = Number(obj.lastSyncedAt);
  const lastSyncedAt =
    Number.isFinite(lastSyncedRaw) && lastSyncedRaw > 0 ? Math.floor(lastSyncedRaw) : undefined;
  const knownSourceKeys = compactSourceKeys(obj.knownSourceKeys, MAX_KNOWN_SOURCE_KEYS);

  return {
    provider: providerRaw as PlaylistImportProvider,
    url,
    autoSync: Boolean(obj.autoSync),
    ...(lastSyncedAt !== undefined ? { lastSyncedAt } : {}),
    ...(knownSourceKeys.length > 0 ? { knownSourceKeys } : {}),
  };
}

export function mergePlaylistImportSources(
  cloudRaw: unknown,
  localRaw: unknown
): PlaylistImportSource | undefined {
  const cloud = normalizePlaylistImportSource(cloudRaw);
  const local = normalizePlaylistImportSource(localRaw);
  if (!cloud) return local;
  if (!local) return cloud;

  const cloudTs = cloud.lastSyncedAt || 0;
  const localTs = local.lastSyncedAt || 0;
  const preferred = localTs >= cloudTs ? local : cloud;
  const mergedKeys = mergeKnownSourceKeys(cloud.knownSourceKeys, local.knownSourceKeys);
  const mergedTs = Math.max(cloudTs, localTs);

  return {
    provider: preferred.provider,
    url: preferred.url,
    autoSync: preferred.autoSync,
    ...(mergedTs > 0 ? { lastSyncedAt: mergedTs } : {}),
    ...(mergedKeys.length > 0 ? { knownSourceKeys: mergedKeys } : {}),
  };
}

export function isPlaylistAutoSyncDue(
  importSource?: PlaylistImportSource | null,
  nowMs: number = Date.now(),
  cooldownMs: number = AUTO_SYNC_COOLDOWN_MS
): boolean {
  if (!importSource || !importSource.autoSync || !importSource.url?.trim()) {
    return false;
  }
  if (!importSource.lastSyncedAt || importSource.lastSyncedAt <= 0) {
    return true;
  }
  return nowMs - importSource.lastSyncedAt >= cooldownMs;
}

/**
 * Computes compact source key(s) and normalized artist::title pair for an incoming provider item.
 */
export function buildIncomingItemSourceIdentity(
  provider: PlaylistImportProvider,
  item: IncomingSyncItemLike
): { primaryKey: string | null; lookupKeys: string[]; metaPair: string | null } {
  const title = item.title || item.nativeTrack?.title || '';
  const artist = item.artist || item.nativeTrack?.artist || '';
  const metaPair = buildCompactMetaPair(artist, title);

  if (provider === 'youtube') {
    const vid = extractYouTubeVideoId(item);
    const lookupKeys: string[] = [];
    if (vid) lookupKeys.push(`yt:${vid}`);
    if (item.id && !vid) lookupKeys.push(`yt-id:${item.id.trim()}`);
    if (metaPair) lookupKeys.push(`yt-meta:${metaPair}`);
    const primaryKey = vid
      ? `yt:${vid}`
      : item.id
      ? `yt-id:${item.id.trim()}`
      : metaPair
      ? `yt-meta:${metaPair}`
      : null;
    return { primaryKey, lookupKeys, metaPair };
  }

  if (provider === 'soundcloud') {
    const scId = extractSoundCloudTrackId(item);
    const lookupKeys: string[] = [];
    if (scId) lookupKeys.push(`sc:${scId}`);
    if (metaPair) lookupKeys.push(`sc-meta:${metaPair}`);
    const primaryKey =
      !item.needsYoutubeMatch && scId
        ? `sc:${scId}`
        : metaPair
        ? `sc-meta:${metaPair}`
        : scId
        ? `sc:${scId}`
        : null;
    return { primaryKey, lookupKeys, metaPair };
  }

  // Spotify
  const spId = extractSpotifyTrackId(item);
  const lookupKeys: string[] = [];
  if (spId) lookupKeys.push(`sp:${spId}`);
  if (metaPair) lookupKeys.push(`sp-meta:${metaPair}`);
  const primaryKey = spId ? `sp:${spId}` : metaPair ? `sp-meta:${metaPair}` : null;
  return { primaryKey, lookupKeys, metaPair };
}

/**
 * Computes compact source keys for an existing TrackItem in a playlist
 * (used for delta dedupe AND preserving deleted-track tombstones in knownSourceKeys).
 */
export function buildExistingTrackSourceKeys(
  provider: PlaylistImportProvider,
  track: ExistingPlaylistTrackLike
): string[] {
  const keys: string[] = [];
  const metaPair = buildCompactMetaPair(track.artist, track.title);

  if (provider === 'youtube') {
    const vid = extractYouTubeVideoId(track);
    if (vid) {
      keys.push(`yt:${vid}`);
    } else if (track.id) {
      keys.push(`yt-id:${track.id.trim()}`);
    }
    if (metaPair) {
      keys.push(`yt-meta:${metaPair}`);
    }
    return compactSourceKeys(keys, 4);
  }

  if (provider === 'soundcloud') {
    const scId = extractSoundCloudTrackId(track);
    if (scId) {
      keys.push(`sc:${scId}`);
    }
    if (metaPair) {
      keys.push(`sc-meta:${metaPair}`);
    }
    return compactSourceKeys(keys, 4);
  }

  // Spotify
  const spId = extractSpotifyTrackId(track);
  if (spId) {
    keys.push(`sp:${spId}`);
  }
  if (metaPair) {
    keys.push(`sp-meta:${metaPair}`);
  }
  return compactSourceKeys(keys, 4);
}

/**
 * Builds the initial compact knownSourceKeys array when a playlist is freshly imported.
 */
export function buildInitialKnownSourceKeys(
  provider: PlaylistImportProvider,
  items: IncomingSyncItemLike[]
): string[] {
  const collected: string[] = [];
  for (const item of items) {
    const { primaryKey, lookupKeys } = buildIncomingItemSourceIdentity(provider, item);
    if (primaryKey) collected.push(primaryKey);
    // For Spotify with an explicit ID, also retain meta key only if needed; keep compact 1-key-per-track by default
    if (provider === 'spotify' && lookupKeys.length > 1) {
      // Primary is sp:<id>; also keep sp-meta so if future API drops ID (or vice-versa) it still matches
      for (const k of lookupKeys) {
        if (k !== primaryKey) collected.push(k);
      }
    }
  }
  return compactSourceKeys(collected, MAX_KNOWN_SOURCE_KEYS);
}

/**
 * Computes the strict delta of genuinely NEW source tracks to append to an imported playlist.
 * - Filters out items already present in playlist.tracks (by provider ID, track.id, or normArtist::normTitle).
 * - Filters out items previously seen/deleted in importSource.knownSourceKeys so user deletions stay respected.
 * - Deduplicates repeated entries within incomingItems itself.
 */
export function computePlaylistSyncDelta<T extends IncomingSyncItemLike>(
  input: PlaylistSyncDeltaInput<T>
): PlaylistSyncDeltaResult<T> {
  const { provider, existingTracks, incomingItems } = input;
  const knownSourceKeys = compactSourceKeys(input.knownSourceKeys || [], MAX_KNOWN_SOURCE_KEYS);

  const knownKeySet = new Set<string>(knownSourceKeys);
  const existingTrackIdSet = new Set<string>();
  const existingProviderKeySet = new Set<string>();
  const existingMetaSet = new Set<string>();

  for (const track of existingTracks || []) {
    if (!track) continue;
    if (track.id) {
      existingTrackIdSet.add(track.id.trim());
    }
    const vid = extractYouTubeVideoId(track);
    if (vid) existingProviderKeySet.add(`yt:${vid}`);
    const scId = extractSoundCloudTrackId(track);
    if (scId) existingProviderKeySet.add(`sc:${scId}`);
    const spId = extractSpotifyTrackId(track);
    if (spId) existingProviderKeySet.add(`sp:${spId}`);

    const meta = buildCompactMetaPair(track.artist, track.title);
    if (meta) {
      existingMetaSet.add(meta);
    }
  }

  const newItems: T[] = [];
  const newItemPrimaryKeys: string[] = [];
  const baseObservedKeys: string[] = [...knownSourceKeys];
  const allObservedKeys: string[] = [...knownSourceKeys];
  const seenInIncoming = new Set<string>();

  let skippedExisting = 0;
  let skippedKnownDeleted = 0;

  for (const item of incomingItems || []) {
    if (!item) continue;
    const { primaryKey, lookupKeys, metaPair } = buildIncomingItemSourceIdentity(provider, item);
    const dedupeTokens = [
      ...(primaryKey ? [primaryKey] : []),
      ...lookupKeys,
      ...(metaPair ? [`meta:${metaPair}`] : []),
    ];

    // Deduplicate duplicates within the same upstream playlist response
    if (dedupeTokens.length > 0 && dedupeTokens.some((tok) => seenInIncoming.has(tok))) {
      skippedExisting += 1;
      continue;
    }
    dedupeTokens.forEach((tok) => seenInIncoming.add(tok));

    const itemTrackId = (item.nativeTrack?.id || item.id || '').trim();
    const isAlreadyInPlaylist =
      (itemTrackId.length > 0 && existingTrackIdSet.has(itemTrackId)) ||
      lookupKeys.some((k) => existingProviderKeySet.has(k)) ||
      (metaPair !== null && existingMetaSet.has(metaPair));

    if (isAlreadyInPlaylist) {
      skippedExisting += 1;
      if (primaryKey) {
        baseObservedKeys.push(primaryKey);
        allObservedKeys.push(primaryKey);
      }
      continue;
    }

    const isKnownPreviously = lookupKeys.some((k) => knownKeySet.has(k));
    if (isKnownPreviously) {
      skippedKnownDeleted += 1;
      if (primaryKey) {
        baseObservedKeys.push(primaryKey);
        allObservedKeys.push(primaryKey);
      }
      continue;
    }

    newItems.push(item);
    const keyToStore = primaryKey || lookupKeys[0] || '';
    newItemPrimaryKeys.push(keyToStore);
    if (keyToStore) {
      allObservedKeys.push(keyToStore);
    }
  }

  return {
    newItems,
    newItemPrimaryKeys,
    allSourceKeys: compactSourceKeys(allObservedKeys, MAX_KNOWN_SOURCE_KEYS),
    baseKnownKeys: compactSourceKeys(baseObservedKeys, MAX_KNOWN_SOURCE_KEYS),
    skippedExisting,
    skippedKnownDeleted,
  };
}
