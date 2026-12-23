// ECHOLITH - YouTube Music Fast Search, Entity Lookup & Autocomplete Suggestions
import {
  getAnonymousInnertube,
  isTransientInnertubeSocketError,
  resetAnonymousInnertube,
  runWithAnonymousInnertubeRetry,
} from '../../yt-recommend';
import type { MusicTrackOrigin } from '../../musicContentFilter';
import {
  asYtNode,
  ENTITY_SEARCH_TTL_MS,
  getCached,
  getHelperStore,
  LIGHT_INNERTUBE_INIT_TIMEOUT_MS,
  setCached,
  SUGGEST_TTL_MS,
  withTimeout,
  type ArtistSummary,
  type FastJsonSearchOptions,
  type FastJsonSearchResult,
  type NormalizedTrackItem,
  type PlaylistSummary,
} from './types';
import {
  buildTrackFromYtItem,
  collectArtistsAndPlaylistsFromItem,
  collectMusicItemsFromSearchPayload,
  extractRawChannelName,
  extractText,
  parseDurationSeconds,
} from './nodeParsers';
import { isAcceptableYtAudioTrack, isLiveYtItem } from './trackFilters';

/**
 * Fetch up to 8 live search autocomplete suggestions via anonymous Innertube.
 */
export async function fetchSearchSuggestions(query: string): Promise<string[]> {
  const clean = query.trim();
  if (!clean) return [];

  const cacheKey = clean.toLowerCase();
  const store = getHelperStore();
  const cached = getCached(store.suggest, cacheKey);
  if (cached) return cached;

  const suggestions: string[] = [];
  const seen = new Set<string>();
  const pushSuggestion = (raw: string) => {
    const val = raw.replace(/\s+/g, ' ').trim();
    if (!val || val.length > 100) return;
    const key = val.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    suggestions.push(val);
  };

  try {
    const yt = await withTimeout(
      getAnonymousInnertube(),
      LIGHT_INNERTUBE_INIT_TIMEOUT_MS,
      'Innertube init'
    );
    try {
      const sections = await withTimeout(
        runWithAnonymousInnertubeRetry((client) => client.music.getSearchSuggestions(clean)),
        2500,
        'YTMusic suggestions'
      );
      for (const section of sections || []) {
        const contents = asYtNode(section)?.contents;
        if (!Array.isArray(contents)) continue;
        for (const item of contents) {
          const itemNode = asYtNode(item);
          const text =
            extractText(itemNode?.suggestion) ||
            extractText(itemNode?.title) ||
            extractText(item);
          if (text) pushSuggestion(text);
          if (suggestions.length >= 8) break;
        }
        if (suggestions.length >= 8) break;
      }
    } catch {
      // Fallback to standard YouTube suggestions below
    }

    if (suggestions.length === 0) {
      const fallback = await withTimeout(
        yt.getSearchSuggestions(clean),
        2000,
        'YouTube suggestions'
      );
      for (const text of fallback || []) {
        if (typeof text === 'string') pushSuggestion(text);
        if (suggestions.length >= 8) break;
      }
    }
  } catch (err) {
    console.warn('[SUGGEST HELPER]', err instanceof Error ? err.message : err);
  }

  const finalSuggestions = suggestions.slice(0, 8);
  if (finalSuggestions.length > 0) {
    setCached(store.suggest, cacheKey, finalSuggestions, SUGGEST_TTL_MS, 500);
  }
  return finalSuggestions;
}

/**
 * Primary fast JSON search via singleton anonymous Innertube (retrieve_player: false, ipv4first).
 * Strict YouTube Music FIRST:
 *   1) yt.music.search(query, { type: 'song' }) -> origin: 'ytmusic-song'
 *   2) If songs < 6 and budget remains -> yt.music.search(query, { type: 'video' }) -> origin: 'ytmusic-video'
 *   3) Artists & playlists fetched in parallel from YouTube Music (with LRU cache).
 * Never queries regular YouTube web search (`yt.search`) on the primary path.
 */
export async function searchYoutubeFastJSON(
  query: string,
  options?: FastJsonSearchOptions
): Promise<FastJsonSearchResult> {
  const clean = query.trim();
  const emptyResult: FastJsonSearchResult = {
    tracks: [],
    artists: [],
    playlists: [],
    debug: { initMs: 0, musicMs: 0, videoMs: 0 },
  };
  if (!clean) return emptyResult;

  const filter = (options?.filter || 'all').trim().toLowerCase();
  const isArtistsOnly = filter === 'artists' && options?.includeTracks !== true;
  const isPlaylistsOnly = filter === 'playlists' && options?.includeTracks !== true;
  const needTracks = options?.includeTracks ?? (!isArtistsOnly && !isPlaylistsOnly);
  const needArtists = options?.includeArtists ?? (filter === 'all' || filter === 'artists');
  const needPlaylists = options?.includePlaylists ?? (filter === 'all' || filter === 'playlists');

  if (!needTracks && !needArtists && !needPlaylists) {
    return emptyResult;
  }

  const tracksBudget = Math.max(800, options?.tracksTimeoutMs ?? 2800);
  const entityBudget = Math.max(700, options?.entityTimeoutMs ?? 2200);
  const overallBudget = needTracks ? tracksBudget : entityBudget;
  const startedAt = performance.now();

  let initMs = 0;
  let musicMs = 0;
  let videoMs = 0;

  const tracks: NormalizedTrackItem[] = [];
  const artists: ArtistSummary[] = [];
  const playlists: PlaylistSummary[] = [];
  const seenVideoIds = new Set<string>();
  const seenArtists = new Set<string>();
  const seenPlaylists = new Set<string>();

  const store = getHelperStore();
  const cachedEntities =
    needArtists || needPlaylists ? getCached(store.searchEntities, clean.toLowerCase()) : null;

  if (cachedEntities) {
    if (needArtists) {
      for (const a of cachedEntities.artists) {
        if (!seenArtists.has(a.id)) {
          seenArtists.add(a.id);
          artists.push(a);
        }
      }
    }
    if (needPlaylists) {
      for (const pl of cachedEntities.playlists) {
        if (!seenPlaylists.has(pl.id)) {
          seenPlaylists.add(pl.id);
          playlists.push(pl);
        }
      }
    }
  }

  const fetchArtistsNow = needArtists && artists.length === 0;
  const fetchPlaylistsNow = needPlaylists && playlists.length === 0;

  const pushFilteredTrack = (item: unknown, origin: MusicTrackOrigin) => {
    if (tracks.length >= 24) return;
    if (isLiveYtItem(item)) return;
    const rawChannel = extractRawChannelName(item);
    const parsedSec = parseDurationSeconds(item);
    const normalized = buildTrackFromYtItem(item);
    if (!normalized) return;
    const effectiveSec = parsedSec > 0 ? parsedSec : normalized.duration;
    if (
      !isAcceptableYtAudioTrack(effectiveSec, normalized.title, item, {
        origin,
        artist: normalized.artist,
        channel: rawChannel || normalized.artist,
      })
    ) {
      return;
    }
    const videoId = normalized.id.replace(/^yt-/, '');
    if (seenVideoIds.has(videoId)) return;
    seenVideoIds.add(videoId);
    tracks.push({
      ...normalized,
      duration: effectiveSec > 0 ? effectiveSec : normalized.duration,
    });
  };

  try {
    const initStart = performance.now();
    const yt = await withTimeout(
      getAnonymousInnertube(),
      LIGHT_INNERTUBE_INIT_TIMEOUT_MS,
      'Innertube init'
    );
    initMs = Math.max(0, Math.round(performance.now() - initStart));

    const remainingBudget = Math.max(1200, overallBudget - (performance.now() - startedAt));
    const entityCallBudget = Math.min(remainingBudget, entityBudget);

    const runWithSocketRetry = async <T>(
      op: (client: Awaited<ReturnType<typeof getAnonymousInnertube>>) => Promise<T>
    ): Promise<T> => {
      try {
        return await op(yt);
      } catch (err) {
        if (!isTransientInnertubeSocketError(err)) throw err;
        resetAnonymousInnertube();
        const freshYt = await withTimeout(
          getAnonymousInnertube(),
          LIGHT_INNERTUBE_INIT_TIMEOUT_MS,
          'Innertube retry init'
        );
        return op(freshYt);
      }
    };

    const songsCall = needTracks
      ? (() => {
          const t0 = performance.now();
          return withTimeout(
            runWithSocketRetry((client) => client.music.search(clean, { type: 'song' })),
            remainingBudget,
            'YTMusic songs search'
          ).finally(() => {
            musicMs = Math.max(0, Math.round(performance.now() - t0));
          });
        })()
      : Promise.resolve(null);

    const artistsCall = fetchArtistsNow
      ? withTimeout(
          runWithSocketRetry((client) => client.music.search(clean, { type: 'artist' })),
          entityCallBudget,
          'YTMusic artists search'
        )
      : Promise.resolve(null);

    const playlistsCall = fetchPlaylistsNow
      ? withTimeout(
          runWithSocketRetry((client) => client.music.search(clean, { type: 'playlist' })),
          entityCallBudget,
          'YTMusic playlists search'
        )
      : Promise.resolve(null);

    const [songsSettled, artistsSettled, playlistsSettled] = await Promise.allSettled([
      songsCall,
      artistsCall,
      playlistsCall,
    ]);

    // 1. Primary YouTube Music Songs (origin: 'ytmusic-song')
    if (needTracks && songsSettled.status === 'fulfilled' && songsSettled.value) {
      const songItems = collectMusicItemsFromSearchPayload(songsSettled.value, 'songs');
      for (const item of songItems) {
        pushFilteredTrack(item, 'ytmusic-song');
      }
    }

    // Entities from YouTube Music
    if (fetchArtistsNow && artistsSettled.status === 'fulfilled' && artistsSettled.value) {
      for (const item of artistsSettled.value?.artists?.contents || []) {
        collectArtistsAndPlaylistsFromItem(
          item,
          'artist',
          artists,
          playlists,
          seenArtists,
          seenPlaylists
        );
      }
    }

    if (fetchPlaylistsNow && playlistsSettled.status === 'fulfilled' && playlistsSettled.value) {
      const plRes = asYtNode(playlistsSettled.value);
      const plLists = [
        ...(plRes?.playlists?.contents || []),
        ...(plRes?.featured_playlists?.contents || []),
        ...(plRes?.community_playlists?.contents || []),
      ];
      for (const item of plLists) {
        collectArtistsAndPlaylistsFromItem(
          item,
          'playlist',
          artists,
          playlists,
          seenArtists,
          seenPlaylists
        );
      }
    }

    // 2. Supplement with YouTube Music Videos ONLY if songs < 6 and budget remains
    if (needTracks && tracks.length < 6) {
      const videoRemainingBudget = Math.round(tracksBudget - (performance.now() - startedAt));
      if (videoRemainingBudget >= 450) {
        const t0 = performance.now();
        try {
          const ytVideoRes = await withTimeout(
            runWithSocketRetry((client) => client.music.search(clean, { type: 'video' })),
            videoRemainingBudget,
            'YTMusic videos supplement'
          );
          const videoItems = collectMusicItemsFromSearchPayload(ytVideoRes, 'videos');
          for (const item of videoItems) {
            pushFilteredTrack(item, 'ytmusic-video');
          }
        } catch (err) {
          console.warn(
            '[SEARCH YTMUSIC VIDEO SUPPLEMENT]',
            err instanceof Error ? err.message : err
          );
        } finally {
          videoMs = Math.max(0, Math.round(performance.now() - t0));
        }
      }
    }

    if (needArtists && needPlaylists && (artists.length > 0 || playlists.length > 0)) {
      setCached(
        store.searchEntities,
        clean.toLowerCase(),
        { artists, playlists },
        ENTITY_SEARCH_TTL_MS,
        250
      );
    }
  } catch (err) {
    console.warn('[SEARCH FAST JSON]', err instanceof Error ? err.message : err);
  }

  return {
    tracks,
    artists: needArtists ? artists : [],
    playlists: needPlaylists ? playlists : [],
    debug: { initMs, musicMs, videoMs },
  };
}

/**
 * Fast anonymous Innertube track search fallback (no Python/yt-dlp process spawn).
 */
export async function searchYouTubeSongsFast(
  query: string,
  timeoutMs = 2800
): Promise<NormalizedTrackItem[]> {
  const clean = query.trim();
  if (!clean) return [];

  const controllerTimeout = Math.max(800, timeoutMs);
  const songRes = await withTimeout(
    runWithAnonymousInnertubeRetry((yt) => yt.music.search(clean, { type: 'song' })),
    Math.max(LIGHT_INNERTUBE_INIT_TIMEOUT_MS, controllerTimeout),
    'YTMusic fast song search'
  );

  const items: unknown[] = songRes?.songs?.contents || [];
  const tracks: NormalizedTrackItem[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (isLiveYtItem(item)) continue;
    const rawChannel = extractRawChannelName(item);
    const normalized = buildTrackFromYtItem(item);
    if (!normalized || seen.has(normalized.id)) continue;
    if (
      !isAcceptableYtAudioTrack(normalized.duration, normalized.title, item, {
        origin: 'ytmusic-song',
        artist: normalized.artist,
        channel: rawChannel || normalized.artist,
      })
    ) {
      continue;
    }
    seen.add(normalized.id);
    tracks.push(normalized);
    if (tracks.length >= 24) break;
  }
  return tracks;
}

/**
 * Search YouTube Music for structured Artists & Playlists alongside track results.
 * Respects independent entity toggles and strict per-entity timeout (default 3000ms).
 */
export async function searchMusicEntities(
  query: string,
  options?: {
    includeArtists?: boolean;
    includePlaylists?: boolean;
    timeoutMs?: number;
  }
): Promise<{
  artists: ArtistSummary[];
  playlists: PlaylistSummary[];
}> {
  const clean = query.trim();
  if (!clean) return { artists: [], playlists: [] };

  const includeArtists = options?.includeArtists !== false;
  const includePlaylists = options?.includePlaylists !== false;
  const timeoutMs = Math.max(500, options?.timeoutMs ?? 3000);
  if (!includeArtists && !includePlaylists) {
    return { artists: [], playlists: [] };
  }

  const store = getHelperStore();
  const cacheKey = clean.toLowerCase();
  const cached = getCached(store.searchEntities, cacheKey);
  if (cached) {
    const hasRequestedArtists = !includeArtists || cached.artists.length > 0;
    const hasRequestedPlaylists = !includePlaylists || cached.playlists.length > 0;
    if (hasRequestedArtists && hasRequestedPlaylists) {
      return {
        artists: includeArtists ? cached.artists : [],
        playlists: includePlaylists ? cached.playlists : [],
      };
    }
  }

  const artists: ArtistSummary[] = [];
  const playlists: PlaylistSummary[] = [];
  const seenArtists = new Set<string>();
  const seenPlaylists = new Set<string>();

  try {
    const startedAt = Date.now();
    const yt = await withTimeout(
      getAnonymousInnertube(),
      LIGHT_INNERTUBE_INIT_TIMEOUT_MS,
      'Innertube init'
    );
    const remainingBudget = Math.max(1200, timeoutMs - (Date.now() - startedAt));

    const artistTask = includeArtists
      ? withTimeout(
          yt.music.search(clean, { type: 'artist' }),
          remainingBudget,
          'YTMusic artist search'
        )
      : Promise.resolve(null);

    const playlistTask = includePlaylists
      ? withTimeout(
          yt.music.search(clean, { type: 'playlist' }),
          remainingBudget,
          'YTMusic playlist search'
        )
      : Promise.resolve(null);

    const [artistRes, playlistRes] = await Promise.allSettled([artistTask, playlistTask]);

    if (includeArtists && artistRes.status === 'fulfilled' && artistRes.value) {
      for (const item of artistRes.value?.artists?.contents || []) {
        collectArtistsAndPlaylistsFromItem(
          item,
          'artist',
          artists,
          playlists,
          seenArtists,
          seenPlaylists
        );
      }
    }

    if (includePlaylists && playlistRes.status === 'fulfilled' && playlistRes.value) {
      for (const item of playlistRes.value?.playlists?.contents || []) {
        collectArtistsAndPlaylistsFromItem(
          item,
          'playlist',
          artists,
          playlists,
          seenArtists,
          seenPlaylists
        );
      }
    }
  } catch (err) {
    console.warn('[SEARCH ENTITIES HELPER]', err instanceof Error ? err.message : err);
  }

  const result = { artists, playlists };
  if (includeArtists && includePlaylists && (artists.length > 0 || playlists.length > 0)) {
    setCached(store.searchEntities, cacheKey, result, ENTITY_SEARCH_TTL_MS, 250);
  }
  return result;
}
