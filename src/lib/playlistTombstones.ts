// Pure isomorphic playlist tombstone & conflict-free cross-device merge engine (zero Firebase/DOM deps)

import {
  mergePlaylistImportSources,
  normalizePlaylistImportSource,
  type PlaylistImportSource,
} from './playlistSync';

export const MAX_DELETED_PLAYLIST_TOMBSTONES = 300;
export const DELETED_PLAYLIST_TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days

export interface SyncablePlaylistRef {
  id: string;
  name: string;
  description?: string;
  coverUrl?: string;
  collabPlaylistId?: string;
  importSource?: PlaylistImportSource;
  trackIds: string[];
  createdAt?: number;
  updatedAt?: number;
}

export function normalizeDeletedPlaylistIds(
  raw: Record<string, unknown> | null | undefined,
  now = Date.now()
): Record<string, number> {
  if (!raw || typeof raw !== 'object') return {};
  const cutoff = now - DELETED_PLAYLIST_TOMBSTONE_TTL_MS;
  const entries: Array<[string, number]> = [];
  for (const [id, value] of Object.entries(raw)) {
    const cleanId = id.trim();
    const ts = typeof value === 'number' ? value : Number(value);
    if (!cleanId || !Number.isFinite(ts) || ts <= 0) continue;
    if (ts < cutoff) continue;
    entries.push([cleanId, Math.round(ts)]);
  }
  entries.sort((a, b) => b[1] - a[1]);
  const out: Record<string, number> = {};
  for (const [id, ts] of entries.slice(0, MAX_DELETED_PLAYLIST_TOMBSTONES)) {
    out[id] = ts;
  }
  return out;
}

export function mergeDeletedPlaylistIds(
  cloudMap: Record<string, unknown> | null | undefined,
  localMap: Record<string, unknown> | null | undefined,
  now = Date.now()
): Record<string, number> {
  const cleanCloud = normalizeDeletedPlaylistIds(cloudMap, now);
  const cleanLocal = normalizeDeletedPlaylistIds(localMap, now);
  const combined: Record<string, number> = { ...cleanCloud };
  for (const [id, ts] of Object.entries(cleanLocal)) {
    combined[id] = Math.max(combined[id] || 0, ts);
  }
  return normalizeDeletedPlaylistIds(combined, now);
}

function getPlaylistRevisionTs(pl: { updatedAt?: number; createdAt?: number }): number {
  const updated =
    typeof pl.updatedAt === 'number' && Number.isFinite(pl.updatedAt) && pl.updatedAt > 0
      ? pl.updatedAt
      : 0;
  const created =
    typeof pl.createdAt === 'number' && Number.isFinite(pl.createdAt) && pl.createdAt > 0
      ? pl.createdAt
      : 0;
  return Math.max(updated, created);
}

function getMinPositiveTs(a?: number, b?: number): number | undefined {
  const validA = typeof a === 'number' && Number.isFinite(a) && a > 0 ? a : 0;
  const validB = typeof b === 'number' && Number.isFinite(b) && b > 0 ? b : 0;
  if (validA > 0 && validB > 0) return Math.min(validA, validB);
  if (validA > 0) return validA;
  if (validB > 0) return validB;
  return undefined;
}

export function isPlaylistTombstoned(
  pl: { id?: string; updatedAt?: number; createdAt?: number } | null | undefined,
  deletedPlaylistIds: Record<string, number> | null | undefined
): boolean {
  if (!pl?.id || !deletedPlaylistIds) return false;
  const deletedAt = deletedPlaylistIds[pl.id];
  if (typeof deletedAt !== 'number' || !Number.isFinite(deletedAt) || deletedAt <= 0) {
    return false;
  }
  const revTs = getPlaylistRevisionTs(pl);
  return deletedAt >= revTs;
}

function normalizePlaylistNameKey(name?: string): string {
  return (name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function buildTrackCompositionKey(ids: string[]): string {
  const unique = Array.from(new Set(ids)).sort();
  return unique.length > 0 ? unique.join('|') : '';
}

function sanitizeTrackIds(
  ids: string[] | undefined,
  filterTrackId?: (id: string) => boolean
): string[] {
  const list = Array.isArray(ids) ? ids : [];
  return filterTrackId ? list.filter(filterTrackId) : [...list];
}

export interface MergeSyncedPlaylistsParams {
  cloudPlaylists?: SyncablePlaylistRef[] | null;
  localPlaylists?: SyncablePlaylistRef[] | null;
  cloudDeleted?: Record<string, unknown> | null;
  localDeleted?: Record<string, unknown> | null;
  now?: number;
  filterTrackId?: (id: string) => boolean;
}

export function mergeSyncedPlaylists(params: MergeSyncedPlaylistsParams): {
  playlists: SyncablePlaylistRef[];
  deletedPlaylistIds: Record<string, number>;
} {
  const now = params.now ?? Date.now();
  const deletedPlaylistIds = mergeDeletedPlaylistIds(
    params.cloudDeleted,
    params.localDeleted,
    now
  );

  const playlistMap = new Map<string, SyncablePlaylistRef>();
  const playlistIdByName = new Map<string, string>();
  const playlistIdByComposition = new Map<string, string>();

  const registerPlaylistIndexes = (ref: SyncablePlaylistRef) => {
    const nameKey = normalizePlaylistNameKey(ref.name);
    if (nameKey && !playlistIdByName.has(nameKey)) {
      playlistIdByName.set(nameKey, ref.id);
    }
    const compKey = buildTrackCompositionKey(ref.trackIds);
    if (compKey && !playlistIdByComposition.has(compKey)) {
      playlistIdByComposition.set(compKey, ref.id);
    }
  };

  for (const pl of params.cloudPlaylists || []) {
    if (!pl?.id) continue;
    if (isPlaylistTombstoned(pl, deletedPlaylistIds)) continue;
    const cleanSource = normalizePlaylistImportSource(pl.importSource);
    const createdAt =
      typeof pl.createdAt === 'number' && Number.isFinite(pl.createdAt) && pl.createdAt > 0
        ? pl.createdAt
        : undefined;
    const updatedAt =
      typeof pl.updatedAt === 'number' && Number.isFinite(pl.updatedAt) && pl.updatedAt > 0
        ? pl.updatedAt
        : createdAt;
    const ref: SyncablePlaylistRef = {
      id: pl.id,
      name: pl.name,
      ...(pl.description ? { description: pl.description } : {}),
      ...(pl.coverUrl ? { coverUrl: pl.coverUrl } : {}),
      ...(pl.collabPlaylistId ? { collabPlaylistId: pl.collabPlaylistId } : {}),
      ...(cleanSource ? { importSource: cleanSource } : {}),
      ...(createdAt !== undefined ? { createdAt } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
      trackIds: sanitizeTrackIds(pl.trackIds, params.filterTrackId),
    };
    playlistMap.set(pl.id, ref);
    registerPlaylistIndexes(ref);
  }

  for (const pl of params.localPlaylists || []) {
    if (!pl?.id) continue;
    if (isPlaylistTombstoned(pl, deletedPlaylistIds)) continue;

    const cleanLocalIds = sanitizeTrackIds(pl.trackIds, params.filterTrackId);
    const cleanLocalSource = normalizePlaylistImportSource(pl.importSource);
    const localNameKey = normalizePlaylistNameKey(pl.name);
    const localCompKey = buildTrackCompositionKey(cleanLocalIds);

    const matchedId =
      (playlistMap.has(pl.id) ? pl.id : undefined) ||
      (localNameKey ? playlistIdByName.get(localNameKey) : undefined) ||
      (localCompKey ? playlistIdByComposition.get(localCompKey) : undefined);

    const existing = matchedId ? playlistMap.get(matchedId) : undefined;
    if (existing) {
      const cloudRevTs = getPlaylistRevisionTs(existing);
      const localRevTs = getPlaylistRevisionTs(pl);
      const mergedCreatedAt = getMinPositiveTs(existing.createdAt, pl.createdAt);
      const mergedUpdatedAt =
        Math.max(cloudRevTs, localRevTs) > 0 ? Math.max(cloudRevTs, localRevTs) : undefined;
      const mergedSource = mergePlaylistImportSources(existing.importSource, cleanLocalSource);

      if (localRevTs > cloudRevTs) {
        // Local version is strictly newer: local wins for metadata & track list
        const nextRef: SyncablePlaylistRef = {
          id: existing.id,
          name: pl.name || existing.name,
          ...(pl.description !== undefined
            ? pl.description
              ? { description: pl.description }
              : {}
            : existing.description
            ? { description: existing.description }
            : {}),
          ...(pl.coverUrl !== undefined
            ? pl.coverUrl
              ? { coverUrl: pl.coverUrl }
              : {}
            : existing.coverUrl
            ? { coverUrl: existing.coverUrl }
            : {}),
          ...(pl.collabPlaylistId
            ? { collabPlaylistId: pl.collabPlaylistId }
            : existing.collabPlaylistId
            ? { collabPlaylistId: existing.collabPlaylistId }
            : {}),
          ...(mergedSource ? { importSource: mergedSource } : {}),
          ...(mergedCreatedAt !== undefined ? { createdAt: mergedCreatedAt } : {}),
          ...(mergedUpdatedAt !== undefined ? { updatedAt: mergedUpdatedAt } : {}),
          trackIds: cleanLocalIds,
        };
        playlistMap.set(existing.id, nextRef);
        registerPlaylistIndexes(nextRef);
      } else if (cloudRevTs > localRevTs) {
        // Cloud version is strictly newer: cloud wins for metadata & track list
        const nextRef: SyncablePlaylistRef = {
          ...existing,
          ...(mergedSource ? { importSource: mergedSource } : {}),
          ...(mergedCreatedAt !== undefined ? { createdAt: mergedCreatedAt } : {}),
          ...(mergedUpdatedAt !== undefined ? { updatedAt: mergedUpdatedAt } : {}),
        };
        playlistMap.set(existing.id, nextRef);
        registerPlaylistIndexes(nextRef);
      } else {
        // Same or missing timestamps (legacy playlists): union tracks non-destructively
        const mergedIds = [...existing.trackIds];
        for (const tid of cleanLocalIds) {
          if (!mergedIds.includes(tid)) mergedIds.push(tid);
        }
        const nextRef: SyncablePlaylistRef = {
          ...existing,
          ...(pl.description && !existing.description ? { description: pl.description } : {}),
          ...(pl.coverUrl && !existing.coverUrl ? { coverUrl: pl.coverUrl } : {}),
          ...(pl.collabPlaylistId && !existing.collabPlaylistId
            ? { collabPlaylistId: pl.collabPlaylistId }
            : {}),
          ...(mergedSource ? { importSource: mergedSource } : {}),
          ...(mergedCreatedAt !== undefined ? { createdAt: mergedCreatedAt } : {}),
          ...(mergedUpdatedAt !== undefined ? { updatedAt: mergedUpdatedAt } : {}),
          trackIds: mergedIds,
        };
        playlistMap.set(existing.id, nextRef);
        registerPlaylistIndexes(nextRef);
      }
    } else {
      const createdAt =
        typeof pl.createdAt === 'number' && Number.isFinite(pl.createdAt) && pl.createdAt > 0
          ? pl.createdAt
          : undefined;
      const updatedAt =
        typeof pl.updatedAt === 'number' && Number.isFinite(pl.updatedAt) && pl.updatedAt > 0
          ? pl.updatedAt
          : createdAt;
      const created: SyncablePlaylistRef = {
        id: pl.id,
        name: pl.name,
        ...(pl.description ? { description: pl.description } : {}),
        ...(pl.coverUrl ? { coverUrl: pl.coverUrl } : {}),
        ...(pl.collabPlaylistId ? { collabPlaylistId: pl.collabPlaylistId } : {}),
        ...(cleanLocalSource ? { importSource: cleanLocalSource } : {}),
        ...(createdAt !== undefined ? { createdAt } : {}),
        ...(updatedAt !== undefined ? { updatedAt } : {}),
        trackIds: cleanLocalIds,
      };
      playlistMap.set(pl.id, created);
      registerPlaylistIndexes(created);
    }
  }

  return {
    playlists: Array.from(playlistMap.values()),
    deletedPlaylistIds,
  };
}
