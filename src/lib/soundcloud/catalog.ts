// ECHOLITH - SoundCloud Search, URL Resolution, Matching & Related Tracks
import { pickBestTrackMatchWithScore } from '../trackMatchScore';
import {
  MAX_SOUNDCLOUD_PLAYLIST_TRACKS,
  RELATED_TRACKS_CACHE_MAX,
  RELATED_TRACKS_CACHE_TTL_MS,
  SC_API_BASE,
  URL_RESOLVE_CACHE_MAX,
  URL_RESOLVE_CACHE_TTL_MS,
  type RawSoundCloudPlaylist,
  type RawSoundCloudTrack,
  type RawSoundCloudUser,
  type SoundCloudNormalizedTrack,
  type SoundCloudPlaylistSummary,
  type SoundCloudResolvedResource,
  type SoundCloudUserSummary,
} from './types';
import {
  cleanText,
  getScState,
  isValidSoundCloudTrackId,
  lruGet,
  lruSet,
} from './state';
import {
  expandSoundCloudShortUrl,
  fetchSoundCloudTracksByIds,
  scApiFetchJson,
} from './apiClient';
import {
  hydrateSoundCloudPlaylistTracks,
  normalizeSoundCloudPlaylistSummary,
  normalizeSoundCloudTrack,
  normalizeSoundCloudUserSummary,
  toSnipEntry,
  upgradeSoundCloudArtworkUrl,
} from './normalizers';

/**
 * Native SoundCloud track search (pure lightweight HTTP fetch, zero yt-dlp).
 * Filters out Go+ 30s previews (SNIP), non-streamable items, and durations outside 20s..90m.
 */
export async function searchSoundCloudTracks(
  query: string,
  options?: { limit?: number; timeoutMs?: number; signal?: AbortSignal }
): Promise<SoundCloudNormalizedTrack[]> {
  const cleanQuery = (query || '').trim();
  if (!cleanQuery) return [];
  const limit = Math.max(1, Math.min(30, options?.limit ?? 15));
  const fetchLimit = Math.min(35, limit + 10);
  const timeoutMs = Math.min(3500, Math.max(500, options?.timeoutMs ?? 2800));

  const data = await scApiFetchJson<{ collection?: RawSoundCloudTrack[] }>(
    (clientId) =>
      `${SC_API_BASE}/search/tracks?q=${encodeURIComponent(cleanQuery)}&client_id=${encodeURIComponent(
        clientId
      )}&limit=${fetchLimit}&linked_partitioning=1`,
    { timeoutMs, signal: options?.signal }
  );

  const collection = Array.isArray(data?.collection) ? data.collection : [];
  const out: SoundCloudNormalizedTrack[] = [];
  const seen = new Set<string>();

  for (const raw of collection) {
    const normalized = normalizeSoundCloudTrack(raw);
    if (!normalized || seen.has(normalized.id)) continue;
    seen.add(normalized.id);
    out.push(normalized);
    if (out.length >= limit) break;
  }

  return out;
}

/**
 * Resolve any public SoundCloud track or playlist URL (including on.soundcloud.com short links)
 * into ready-to-play native SoundCloud tracks (and separately flagged Go+ SNIP tracks).
 */
export async function resolveSoundCloudUrl(
  rawUrl: string,
  options?: { timeoutMs?: number; signal?: AbortSignal }
): Promise<SoundCloudResolvedResource | null> {
  const expanded = await expandSoundCloudShortUrl(rawUrl, options);
  if (!expanded) return null;

  const state = getScState();
  const cached = lruGet(state.resolveUrlCache, expanded);
  if (cached) return cached;

  const resolved = await scApiFetchJson<
    RawSoundCloudTrack & {
      tracks?: RawSoundCloudTrack[];
    }
  >(
    (clientId) =>
      `${SC_API_BASE}/resolve?url=${encodeURIComponent(expanded)}&client_id=${encodeURIComponent(
        clientId
      )}`,
    { timeoutMs: options?.timeoutMs ?? 4500, signal: options?.signal }
  );

  if (!resolved || typeof resolved !== 'object') return null;

  if (resolved.kind === 'track') {
    const norm = normalizeSoundCloudTrack(resolved);
    if (norm) {
      const resource: SoundCloudResolvedResource = {
        kind: 'track',
        title: norm.title,
        coverUrl: norm.coverUrl,
        tracks: [norm],
        snipTracks: [],
      };
      lruSet(
        state.resolveUrlCache,
        expanded,
        resource,
        URL_RESOLVE_CACHE_TTL_MS,
        URL_RESOLVE_CACHE_MAX
      );
      return resource;
    }
    const snip = toSnipEntry(resolved);
    if (snip) {
      const resource: SoundCloudResolvedResource = {
        kind: 'track',
        title: snip.title,
        coverUrl: snip.coverUrl,
        tracks: [],
        snipTracks: [snip],
      };
      lruSet(
        state.resolveUrlCache,
        expanded,
        resource,
        URL_RESOLVE_CACHE_TTL_MS,
        URL_RESOLVE_CACHE_MAX
      );
      return resource;
    }
    return null;
  }

  if (resolved.kind === 'playlist' && Array.isArray(resolved.tracks)) {
    const rawItems = resolved.tracks.slice(0, MAX_SOUNDCLOUD_PLAYLIST_TRACKS);
    const stubIds: string[] = [];
    for (const item of rawItems) {
      const hasMedia =
        Array.isArray(item?.media?.transcodings) && item.media.transcodings.length > 0;
      if ((!item?.title || !hasMedia) && item?.id !== undefined) {
        stubIds.push(String(item.id));
      }
    }

    const hydratedById = new Map<string, RawSoundCloudTrack>();
    if (stubIds.length > 0) {
      const fetched = await fetchSoundCloudTracksByIds(stubIds, {
        timeoutMs: 4000,
        signal: options?.signal,
      });
      for (const item of fetched) {
        if (item?.id !== undefined) {
          hydratedById.set(String(item.id), item);
        }
      }
    }

    const { tracks, snipTracks } = hydrateSoundCloudPlaylistTracks(rawItems, hydratedById);

    if (tracks.length === 0 && snipTracks.length === 0) return null;

    const coverUrl =
      upgradeSoundCloudArtworkUrl(resolved.artwork_url) ||
      tracks.find((t) => t.coverUrl)?.coverUrl ||
      snipTracks.find((t) => t.coverUrl)?.coverUrl;
    const resource: SoundCloudResolvedResource = {
      kind: 'playlist',
      title: cleanText(resolved.title) || 'SoundCloud Playlist',
      ...(coverUrl ? { coverUrl } : {}),
      tracks,
      snipTracks,
    };
    lruSet(
      state.resolveUrlCache,
      expanded,
      resource,
      URL_RESOLVE_CACHE_TTL_MS,
      URL_RESOLVE_CACHE_MAX
    );
    return resource;
  }

  return null;
}

/**
 * Find the highest-confidence SoundCloud native match for a given title + artist
 * (used for YouTube dead-track Smart Fallback and Spotify Catalog resolution).
 */
export async function findBestSoundCloudMatch(
  title: string,
  artist: string,
  expectedDurationSec = 0,
  options?: { timeoutMs?: number; signal?: AbortSignal; minScore?: number }
): Promise<{ track: SoundCloudNormalizedTrack; score: number } | null> {
  const cleanTitle = cleanText(title);
  const cleanArtist = cleanText(artist);
  if (!cleanTitle && !cleanArtist) return null;

  const totalBudgetMs = options?.timeoutMs ?? 3200;
  const query =
    cleanArtist && cleanTitle ? `${cleanArtist} ${cleanTitle}` : cleanTitle || cleanArtist;

  const candidates = await searchSoundCloudTracks(query, {
    limit: 10,
    timeoutMs: totalBudgetMs,
    signal: options?.signal,
  });
  if (candidates.length === 0) return null;

  const best = pickBestTrackMatchWithScore(
    { title: cleanTitle, artist: cleanArtist, durationSec: expectedDurationSec },
    candidates,
    {
      provider: 'soundcloud',
      minScoreOverride: options?.minScore ?? 48,
    }
  );
  return best;
}

/**
 * Search SoundCloud artist/user profiles (lightweight HTTP fetch, <= 2200ms).
 */
export async function searchSoundCloudUsers(
  query: string,
  options?: { limit?: number; timeoutMs?: number; signal?: AbortSignal }
): Promise<SoundCloudUserSummary[]> {
  const cleanQuery = cleanText(query);
  if (!cleanQuery) return [];
  const limit = Math.max(1, Math.min(10, options?.limit ?? 6));
  const timeoutMs = Math.min(3000, Math.max(500, options?.timeoutMs ?? 2200));

  const data = await scApiFetchJson<{ collection?: RawSoundCloudUser[] }>(
    (clientId) =>
      `${SC_API_BASE}/search/users?q=${encodeURIComponent(cleanQuery)}&client_id=${encodeURIComponent(
        clientId
      )}&limit=${Math.min(12, limit + 4)}&linked_partitioning=1`,
    { timeoutMs, signal: options?.signal }
  );

  const collection = Array.isArray(data?.collection) ? data.collection : [];
  const out: SoundCloudUserSummary[] = [];
  const seen = new Set<string>();
  for (const raw of collection) {
    const user = normalizeSoundCloudUserSummary(raw);
    if (!user || seen.has(user.id)) continue;
    if (user.trackCount <= 0 && user.followersCount < 5) continue;
    seen.add(user.id);
    out.push(user);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Search SoundCloud playlists & sets (lightweight HTTP fetch, <= 2200ms).
 */
export async function searchSoundCloudPlaylists(
  query: string,
  options?: { limit?: number; timeoutMs?: number; signal?: AbortSignal }
): Promise<SoundCloudPlaylistSummary[]> {
  const cleanQuery = cleanText(query);
  if (!cleanQuery) return [];
  const limit = Math.max(1, Math.min(10, options?.limit ?? 6));
  const timeoutMs = Math.min(3000, Math.max(500, options?.timeoutMs ?? 2200));

  const data = await scApiFetchJson<{ collection?: RawSoundCloudPlaylist[] }>(
    (clientId) =>
      `${SC_API_BASE}/search/playlists?q=${encodeURIComponent(cleanQuery)}&client_id=${encodeURIComponent(
        clientId
      )}&limit=${Math.min(12, limit + 4)}&linked_partitioning=1`,
    { timeoutMs, signal: options?.signal }
  );

  const collection = Array.isArray(data?.collection) ? data.collection : [];
  const out: SoundCloudPlaylistSummary[] = [];
  const seen = new Set<string>();
  for (const raw of collection) {
    const pl = normalizeSoundCloudPlaylistSummary(raw);
    if (!pl || seen.has(pl.id)) continue;
    seen.add(pl.id);
    out.push(pl);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Fetch related SoundCloud tracks for a given SoundCloud track ID or `{ title, artist }` seed.
 * Uses SoundCloud API v2 `/tracks/{id}/related` with bounded LRU cache (250 entries, 2h TTL).
 * Strictly returns directly streamable non-Go+ tracks with duration 35..720s.
 */
export async function getSoundCloudRelatedTracks(
  trackIdOrQuery: string | { title: string; artist: string; durationSec?: number },
  options?: { limit?: number; timeoutMs?: number; signal?: AbortSignal }
): Promise<SoundCloudNormalizedTrack[]> {
  const state = getScState();
  const limit = Math.max(1, Math.min(25, options?.limit ?? 15));
  const totalBudgetMs = Math.min(2500, Math.max(700, options?.timeoutMs ?? 2400));
  const startedAt = Date.now();

  let scNumericId: string | null = null;
  let cacheKey = '';

  if (typeof trackIdOrQuery === 'string') {
    const cleaned = trackIdOrQuery.trim().replace(/^sc-(?:cat-)?/, '');
    if (!isValidSoundCloudTrackId(cleaned)) return [];
    scNumericId = cleaned;
    cacheKey = `id:${scNumericId}`;
  } else if (trackIdOrQuery && typeof trackIdOrQuery === 'object') {
    const cleanTitle = cleanText(trackIdOrQuery.title);
    const cleanArtist = cleanText(trackIdOrQuery.artist);
    if (!cleanTitle && !cleanArtist) return [];
    cacheKey = `q:${cleanArtist.toLowerCase()}::${cleanTitle.toLowerCase()}`;
  } else {
    return [];
  }

  const cached = lruGet(state.relatedTracksCache, cacheKey);
  if (cached && cached.length > 0) {
    return cached.slice(0, limit);
  }

  if (!scNumericId && typeof trackIdOrQuery === 'object') {
    const matchBudget = Math.min(1400, Math.max(700, totalBudgetMs - 850));
    const best = await findBestSoundCloudMatch(
      trackIdOrQuery.title,
      trackIdOrQuery.artist,
      trackIdOrQuery.durationSec || 0,
      {
        timeoutMs: matchBudget,
        signal: options?.signal,
        minScore: 44,
      }
    ).catch(() => null);
    if (!best?.track?.scTrackId || options?.signal?.aborted) return [];
    scNumericId = best.track.scTrackId;

    const hitByResolvedId = lruGet(state.relatedTracksCache, `id:${scNumericId}`);
    if (hitByResolvedId && hitByResolvedId.length > 0) {
      lruSet(
        state.relatedTracksCache,
        cacheKey,
        hitByResolvedId,
        RELATED_TRACKS_CACHE_TTL_MS,
        RELATED_TRACKS_CACHE_MAX
      );
      return hitByResolvedId.slice(0, limit);
    }
  }

  if (!scNumericId || options?.signal?.aborted) return [];

  const remainingMs = Math.max(800, totalBudgetMs - (Date.now() - startedAt));
  const data = await scApiFetchJson<{ collection?: RawSoundCloudTrack[] }>(
    (clientId) =>
      `${SC_API_BASE}/tracks/${encodeURIComponent(
        scNumericId!
      )}/related?client_id=${encodeURIComponent(clientId)}&limit=${Math.min(
        30,
        limit + 10
      )}&offset=0&linked_partitioning=1`,
    { timeoutMs: remainingMs, signal: options?.signal }
  );

  const collection = Array.isArray(data?.collection) ? data.collection : [];
  const out: SoundCloudNormalizedTrack[] = [];
  const seenIds = new Set<string>([`sc-${scNumericId}`]);

  for (const raw of collection) {
    const norm = normalizeSoundCloudTrack(raw, { allowCatalogFallback: false });
    if (!norm) continue;
    if (norm.duration < 35 || norm.duration > 720) continue;
    if (seenIds.has(norm.id)) continue;
    seenIds.add(norm.id);
    out.push(norm);
    if (out.length >= 25) break;
  }

  if (out.length > 0) {
    lruSet(
      state.relatedTracksCache,
      `id:${scNumericId}`,
      out,
      RELATED_TRACKS_CACHE_TTL_MS,
      RELATED_TRACKS_CACHE_MAX
    );
    if (cacheKey !== `id:${scNumericId}`) {
      lruSet(
        state.relatedTracksCache,
        cacheKey,
        out,
        RELATED_TRACKS_CACHE_TTL_MS,
        RELATED_TRACKS_CACHE_MAX
      );
    }
  }

  return out.slice(0, limit);
}
