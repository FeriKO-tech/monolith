import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import ytSearch from 'yt-search';
import { generateSyntheticWaveform } from '@/lib/waveformUtils';
import {
  ArtistSummary,
  PlaylistSummary,
  fetchDirectYoutubeTrackById,
  isLiveYtItem,
  searchYoutubeFastJSON,
} from '@/lib/yt-music-helpers';
import {
  extractDirectYoutubeUrlVideoId,
  filterMusicOnlyTracks,
} from '@/lib/musicContentFilter';
import { enrichTracksFromMetaCache } from '@/lib/trackMetaCache';
import { getCachedEntry, getCachedOrCoalesce, setCachedEntry } from '@/lib/serverCache';
import {
  extractSoundCloudUrl,
  resolveSoundCloudUrl,
  searchSoundCloudTracks,
} from '@/lib/soundcloud';
import {
  extractSpotifyTrackId,
  fetchSpotifyTrackMetadata,
  resolveCatalogTrackAudio,
  searchSpotifyCatalog,
} from '@/lib/spotifyCatalog';
import { mergeMultiProviderSearchTracks } from '@/lib/trackMatchScore';

interface AudiusTrack {
  id: string;
  title: string;
  duration: number;
  genre?: string;
  bpm?: number;
  tags?: string;
  artwork?: {
    '150x150'?: string;
    '480x480'?: string;
    '1000x1000'?: string;
  };
  user?: {
    name?: string;
    handle?: string;
  };
}

interface SearchResponsePayload {
  tracks: any[];
  artists: ArtistSummary[];
  playlists: PlaylistSummary[];
  count: number;
  query: string;
  provider: string;
}

const SEARCH_CACHE_VERSION = 'v3';
const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const TRACKS_TIMEOUT_MS = 3200;
const ENTITY_TIMEOUT_MS = 2200;
const AUDIUS_TIMEOUT_MS = 2200;
const SOUNDCLOUD_ALL_TIMEOUT_MS = 2500;
const SOUNDCLOUD_ONLY_TIMEOUT_MS = 2800;
const SPOTIFY_CATALOG_TIMEOUT_MS = 2200;

const MUSIC_HINT_WORD_RE =
  /(?:^|[^\p{L}\p{N}])(?:audio|song|songs|music|remix|official|lyrics|lyric|track|песня|трек|музыка|клип|аудио)(?=$|[^\p{L}\p{N}])/iu;

function buildYoutubeWebFallbackQuery(rawQuery: string): string {
  const clean = rawQuery.trim();
  if (!clean) return '';
  if (MUSIC_HINT_WORD_RE.test(clean)) return clean;
  const wordCount = clean.split(/\s+/).filter(Boolean).length;
  return wordCount <= 3 ? `${clean} audio` : clean;
}

const AUDIUS_HOSTS = [
  'https://discoveryprovider.audius.co',
  'https://discoveryprovider2.audius.co',
  'https://discoveryprovider3.audius.co',
];

function sliceCachedAllByFilter(
  fullPayload: SearchResponsePayload,
  filter: string
): SearchResponsePayload {
  const tracks = filter === 'all' || filter === 'tracks' ? fullPayload.tracks : [];
  const artists = filter === 'all' || filter === 'artists' ? fullPayload.artists : [];
  const playlists = filter === 'all' || filter === 'playlists' ? fullPayload.playlists : [];
  return {
    tracks,
    artists,
    playlists,
    count: tracks.length,
    query: fullPayload.query,
    provider: fullPayload.provider,
  };
}

function raceWithTimeout<T>(promise: Promise<T>, ms: number, fallbackValue: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallbackValue), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function fetchAudiusFast(endpoint: string): Promise<any | null> {
  const startedAt = Date.now();
  for (const host of AUDIUS_HOSTS) {
    const elapsed = Date.now() - startedAt;
    const budget = Math.min(1600, AUDIUS_TIMEOUT_MS - elapsed);
    if (budget <= 200) break;
    try {
      const res = await fetch(`${host}${endpoint}`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(budget),
      });
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // Try next healthy host quickly within budget
    }
  }
  return null;
}

function normalizeAudiusTracks(audiusData: any): any[] {
  if (!audiusData?.data || !Array.isArray(audiusData.data)) return [];
  return audiusData.data.slice(0, 20).map((t: AudiusTrack) => {
    const coverUrl =
      t.artwork?.['480x480'] ||
      t.artwork?.['1000x1000'] ||
      t.artwork?.['150x150'] ||
      undefined;
    const fallbacks = [
      t.artwork?.['1000x1000'],
      t.artwork?.['150x150'],
      t.artwork?.['480x480'],
    ].filter((u): u is string => Boolean(u) && u !== coverUrl);
    const artist = t.user?.name || t.user?.handle || 'Audius Creator';
    const duration = typeof t.duration === 'number' && t.duration > 0 ? Math.round(t.duration) : 0;
    const genre = t.genre || 'Electronic';
    const tags = t.tags
      ? t.tags
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
          .slice(0, 3)
      : ['stream', 'audius'];

    return {
      id: `audius-${t.id}`,
      title: t.title || 'Untitled Stream',
      artist,
      album: `${genre} Single`,
      genre,
      bpm: typeof t.bpm === 'number' && Number.isFinite(t.bpm) && t.bpm > 0 ? Math.round(t.bpm) : 0,
      duration,
      mood: { x: 0, y: 0.1 },
      tags,
      coverSeed: Math.abs(parseInt(t.id, 10)) || 42,
      coverUrl,
      coverFallbacks: fallbacks.length > 0 ? fallbacks : undefined,
      waveform: generateSyntheticWaveform(t.id, 100),
      streamUrl: `/api/music/stream?provider=audius&id=${t.id}`,
      source: 'audius',
      bitrate: '320 kbps',
      sampleRate: '48.0 kHz',
    };
  });
}

async function fetchYoutubeSearchEmergencyFallback(
  targetQuery: string,
  timeoutMs: number
): Promise<any[]> {
  if (!targetQuery || timeoutMs < 350) return [];

  const fallbackQuery = buildYoutubeWebFallbackQuery(targetQuery);
  if (!fallbackQuery) return [];

  let videos: {
    videoId: string;
    title: string;
    author?: { name?: string };
    seconds?: number;
    thumbnail?: string;
    image?: string;
  }[] = [];

  // Last-resort HTML fallback via yt-search ONLY if YouTube Music failed or returned < 3 tracks
  try {
    const ytResults = await raceWithTimeout<{ videos?: typeof videos } | null>(
      ytSearch(fallbackQuery) as Promise<{ videos?: typeof videos }>,
      timeoutMs,
      null
    );
    if (ytResults?.videos && Array.isArray(ytResults.videos) && ytResults.videos.length > 0) {
      videos = ytResults.videos.slice(0, 24);
    }
  } catch (err) {
    console.warn('[SEARCH yt-search fallback]', err instanceof Error ? err.message : err);
  }

  if (videos.length === 0) return [];

  const normalizedCandidates = videos
    .filter((v) => Boolean(v?.videoId) && !isLiveYtItem(v))
    .map((v) => {
      const rawSec =
        v.seconds ||
        (v as { duration?: { seconds?: number } }).duration?.seconds ||
        0;
      const duration =
        typeof rawSec === 'number' && Number.isFinite(rawSec) && rawSec > 0
          ? Math.round(rawSec)
          : 0;
      const rawChannel = v.author?.name || '';
      const mainCover = v.thumbnail || v.image;
      const fallbacks = [
        `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
        `https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg`,
        `https://img.youtube.com/vi/${v.videoId}/0.jpg`,
      ].filter((u) => u !== mainCover);

      return {
        id: `yt-${v.videoId}`,
        title: v.title,
        artist: rawChannel.replace(/\s*-\s*Topic$/i, '').trim() || 'YouTube Audio',
        channel: rawChannel,
        album: '',
        genre: 'Stream Audio',
        bpm: 0,
        duration,
        mood: { x: 0.1, y: 0 },
        tags: ['youtube', 'stream'],
        coverSeed: Math.abs(v.videoId.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0)),
        coverUrl: mainCover,
        coverFallbacks: fallbacks,
        waveform: generateSyntheticWaveform(v.videoId, 100),
        streamUrl: `/api/music/stream?provider=youtube&id=${v.videoId}`,
        source: 'youtube',
        bitrate: '256 kbps',
        sampleRate: '48.0 kHz',
      };
    });

  // Strictly enforce youtube-web music-only rules (40..540s + stop-list + music markers)
  return filterMusicOnlyTracks(normalizedCandidates, { origin: 'youtube-web' }).map(
    ({ channel: _channel, ...track }) => track
  );
}

async function fetchYoutubeTracksFast(
  targetQuery: string,
  options: {
    filter: string;
    needYtTracks: boolean;
    needArtists: boolean;
    needPlaylists: boolean;
  }
): Promise<{
  tracks: any[];
  artists: ArtistSummary[];
  playlists: PlaylistSummary[];
  debug: { initMs: number; musicMs: number; videoMs: number; fallbackMs: number };
}> {
  const { filter, needYtTracks, needArtists, needPlaylists } = options;
  const directVideoId = extractDirectYoutubeUrlVideoId(targetQuery);

  // Direct pasted YouTube URL bypasses the music-only content filter intentionally
  if (directVideoId) {
    const t0 = performance.now();
    const directTrack = await fetchDirectYoutubeTrackById(directVideoId, TRACKS_TIMEOUT_MS);
    const musicMs = Math.max(0, Math.round(performance.now() - t0));
    return {
      tracks: directTrack ? [directTrack] : [],
      artists: [],
      playlists: [],
      debug: { initMs: 0, musicMs, videoMs: 0, fallbackMs: 0 },
    };
  }

  const ytStartedAt = performance.now();
  const ytFastFallback = {
    tracks: [] as any[],
    artists: [] as ArtistSummary[],
    playlists: [] as PlaylistSummary[],
    debug: { initMs: 0, musicMs: 0, videoMs: 0 },
  };

  const ytBudget = needYtTracks ? TRACKS_TIMEOUT_MS : ENTITY_TIMEOUT_MS;
  const ytFastResult = await raceWithTimeout(
    searchYoutubeFastJSON(targetQuery, {
      filter,
      includeTracks: needYtTracks,
      includeArtists: needArtists,
      includePlaylists: needPlaylists,
      tracksTimeoutMs: TRACKS_TIMEOUT_MS,
      entityTimeoutMs: ENTITY_TIMEOUT_MS,
    }),
    ytBudget + 150,
    ytFastFallback
  );

  let ytTracks = needYtTracks ? [...ytFastResult.tracks] : [];
  let fallbackMs = 0;

  // Last-resort yt-search fallback ONLY when YouTube Music timed out or returned < 3 tracks
  if (needYtTracks && ytTracks.length < 3 && targetQuery) {
    const remainingBudget = Math.round(TRACKS_TIMEOUT_MS - (performance.now() - ytStartedAt));
    if (remainingBudget >= 400) {
      const fallbackStartedAt = performance.now();
      const emergencyTracks = await fetchYoutubeSearchEmergencyFallback(
        targetQuery,
        remainingBudget
      );
      fallbackMs = Math.max(0, Math.round(performance.now() - fallbackStartedAt));
      if (emergencyTracks.length > 0) {
        const seenIds = new Set(ytTracks.map((t) => t.id));
        for (const t of emergencyTracks) {
          if (!seenIds.has(t.id)) {
            seenIds.add(t.id);
            ytTracks.push(t);
          }
          if (ytTracks.length >= 24) break;
        }
      }
    }
  }

  return {
    tracks: ytTracks,
    artists: needArtists ? ytFastResult.artists : [],
    playlists: needPlaylists ? ytFastResult.playlists : [],
    debug: {
      initMs: ytFastResult.debug.initMs,
      musicMs: ytFastResult.debug.musicMs,
      videoMs: ytFastResult.debug.videoMs,
      fallbackMs,
    },
  };
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const reqStartedAt = performance.now();
  const blocked = guardApiRequest(req, 'search', RATE_LIMITS.search);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const query = searchParams.get('q')?.trim() || '';
  const catalogParam = (searchParams.get('catalog') || '').trim().toLowerCase();
  const rawSource = (searchParams.get('provider') || searchParams.get('source') || 'all')
    .trim()
    .toLowerCase();
  const source = catalogParam === 'spotify' ? 'spotify' : rawSource;
  const filter = (searchParams.get('filter') || searchParams.get('type') || 'all')
    .trim()
    .toLowerCase();

  const normalizedQuery = query.toLowerCase().trim();
  const cacheKey = `search:${SEARCH_CACHE_VERSION}:${normalizedQuery}:${source}:${filter}`;

  const buildTimedResponse = (
    payload: SearchResponsePayload,
    cacheStatus: 'HIT' | 'MISS',
    debugHeader = 'init=0,music=0,video=0,fallback=0'
  ) => {
    const elapsedMs = Math.max(0, Math.round(performance.now() - reqStartedAt));
    // Strictly scope provider-specific slices when pulling from shared cache
    const providerScopedPayload =
      source === 'youtube' && Array.isArray(payload.tracks)
        ? (() => {
            const ytOnly = payload.tracks.filter((t) => t?.source === 'youtube');
            return { ...payload, tracks: ytOnly, count: ytOnly.length };
          })()
        : source === 'soundcloud' && Array.isArray(payload.tracks)
        ? (() => {
            const scOnly = payload.tracks.filter((t) => t?.source === 'soundcloud');
            return { ...payload, tracks: scOnly, count: scOnly.length };
          })()
        : payload;
    const enrichedPayload =
      Array.isArray(providerScopedPayload.tracks) && providerScopedPayload.tracks.length > 0
        ? { ...providerScopedPayload, tracks: enrichTracksFromMetaCache(providerScopedPayload.tracks) }
        : providerScopedPayload;
    return corsJson(
      enrichedPayload,
      {
        headers: {
          'X-Search-Cache': cacheStatus,
          'X-Search-Time-Ms': String(elapsedMs),
          'X-Search-Debug': debugHeader,
          'X-Cache': cacheStatus,
        },
      },
      req
    );
  };

  // 1. Direct LRU cache hit (unified serverCache.search)
  const directHit = getCachedEntry<SearchResponsePayload>('search', cacheKey);
  if (directHit) {
    return buildTimedResponse(directHit, 'HIT');
  }

  // 2. Zero-network slice from cached full `all` response when filtering tracks/artists/playlists
  if (filter !== 'all') {
    const allHit =
      getCachedEntry<SearchResponsePayload>(
        'search',
        `search:${SEARCH_CACHE_VERSION}:${normalizedQuery}:${source}:all`
      ) ||
      (source === 'youtube'
        ? getCachedEntry<SearchResponsePayload>(
            'search',
            `search:${SEARCH_CACHE_VERSION}:${normalizedQuery}:all:all`
          )
        : null);
    if (allHit) {
      const sliced = sliceCachedAllByFilter(allHit, filter);
      setCachedEntry('search', cacheKey, sliced, SEARCH_CACHE_TTL_MS);
      return buildTimedResponse(sliced, 'HIT');
    }
  }

  let jobDebug = 'init=0,music=0,video=0,fallback=0';

  const { data: payload, cacheStatus } = await getCachedOrCoalesce<SearchResponsePayload>(
    'search',
    cacheKey,
    async () => {
      // Universal URL Resolver: direct SoundCloud or Spotify Track links pasted into search
      const directSoundCloudUrl = extractSoundCloudUrl(query);
      if (directSoundCloudUrl) {
        const scResolved = await resolveSoundCloudUrl(directSoundCloudUrl, {
          timeoutMs: 3500,
          signal: req.signal,
        });
        let resolvedTracks: any[] = scResolved?.tracks || [];
        // If a pasted single SoundCloud URL is a Go+ SNIP preview, auto-resolve full audio via cascade
        if (resolvedTracks.length === 0 && scResolved?.snipTracks?.[0]) {
          const snip = scResolved.snipTracks[0];
          const full = await resolveCatalogTrackAudio(
            {
              title: snip.title,
              artist: snip.artist,
              durationSec: snip.durationSec,
              coverUrl: snip.coverUrl,
            },
            { signal: req.signal }
          );
          if (full) resolvedTracks = [full];
        }
        jobDebug = `url=soundcloud,count=${resolvedTracks.length}`;
        return {
          tracks: resolvedTracks,
          artists: [],
          playlists: [],
          count: resolvedTracks.length,
          query,
          provider: 'soundcloud',
        };
      }

      const directSpotifyTrackId = extractSpotifyTrackId(query);
      if (directSpotifyTrackId) {
        const meta = await fetchSpotifyTrackMetadata(directSpotifyTrackId, {
          timeoutMs: 2500,
          signal: req.signal,
        });
        let resolvedTracks: any[] = [];
        if (meta) {
          const audioTrack = await resolveCatalogTrackAudio(
            {
              title: meta.title,
              artist: meta.artist,
              durationSec: meta.durationSec,
              coverUrl: meta.coverUrl,
              album: meta.album,
            },
            { signal: req.signal }
          );
          if (audioTrack) resolvedTracks = [audioTrack];
        }
        jobDebug = `url=spotify,count=${resolvedTracks.length}`;
        return {
          tracks: resolvedTracks,
          artists: [],
          playlists: [],
          count: resolvedTracks.length,
          query,
          provider: resolvedTracks[0]?.source || 'spotify',
        };
      }

      // Dedicated Spotify / Deezer Official Catalog Search mode
      if (source === 'spotify') {
        const catalogQuery = query || 'top hits';
        const catalogTracks = await searchSpotifyCatalog(catalogQuery, {
          limit: 15,
          timeoutMs: SPOTIFY_CATALOG_TIMEOUT_MS,
          signal: req.signal,
        });
        jobDebug = `catalog=spotify,count=${catalogTracks.length}`;
        return {
          tracks: catalogTracks,
          artists: [],
          playlists: [],
          count: catalogTracks.length,
          query,
          provider: 'spotify',
        };
      }

      // Dedicated Native SoundCloud Search mode
      if (source === 'soundcloud') {
        const scQuery = query || 'phonk dark electronic';
        const scTracks = await searchSoundCloudTracks(scQuery, {
          limit: 20,
          timeoutMs: SOUNDCLOUD_ONLY_TIMEOUT_MS,
          signal: req.signal,
        });
        jobDebug = `sc=${scTracks.length}`;
        return {
          tracks: scTracks,
          artists: [],
          playlists: [],
          count: scTracks.length,
          query,
          provider: 'soundcloud',
        };
      }

      const directVideoId = extractDirectYoutubeUrlVideoId(query);
      const isDirectYoutubeUrl = Boolean(directVideoId) && source !== 'audius';
      const needTracks = filter === 'all' || filter === 'tracks';
      const needAudius =
        !isDirectYoutubeUrl &&
        needTracks &&
        (source === 'all' || source === 'audius' || source === 'trending');
      const needYtTracks =
        isDirectYoutubeUrl || (needTracks && (source === 'all' || source === 'youtube'));
      const needSoundCloud = !isDirectYoutubeUrl && needTracks && source === 'all';
      const needArtists =
        !isDirectYoutubeUrl &&
        (filter === 'all' || filter === 'artists') &&
        Boolean(query) &&
        (source === 'all' || source === 'youtube');
      const needPlaylists =
        !isDirectYoutubeUrl &&
        (filter === 'all' || filter === 'playlists') &&
        Boolean(query) &&
        (source === 'all' || source === 'youtube');

      const DEFAULT_YT_QUERY = 'phonk dark synthwave';
      const targetYtQuery = query || (needYtTracks ? DEFAULT_YT_QUERY : '');
      const needAnyYt = (needYtTracks || needArtists || needPlaylists) && Boolean(targetYtQuery);

      const audiusTask: Promise<any[]> = needAudius
        ? raceWithTimeout(
            fetchAudiusFast(
              query && source !== 'trending'
                ? `/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=MONOLITH`
                : '/v1/tracks/trending?app_name=MONOLITH'
            ).then(normalizeAudiusTracks),
            AUDIUS_TIMEOUT_MS,
            []
          )
        : Promise.resolve([]);

      const soundCloudTask: Promise<any[]> = needSoundCloud
        ? raceWithTimeout(
            searchSoundCloudTracks(query || DEFAULT_YT_QUERY, {
              limit: 10,
              timeoutMs: SOUNDCLOUD_ALL_TIMEOUT_MS,
              signal: req.signal,
            }),
            SOUNDCLOUD_ALL_TIMEOUT_MS + 100,
            []
          )
        : Promise.resolve([]);

      const emptyYtResult = {
        tracks: [] as any[],
        artists: [] as ArtistSummary[],
        playlists: [] as PlaylistSummary[],
        debug: { initMs: 0, musicMs: 0, videoMs: 0, fallbackMs: 0 },
      };

      const ytFastTask = needAnyYt
        ? fetchYoutubeTracksFast(targetYtQuery, {
            filter,
            needYtTracks,
            needArtists,
            needPlaylists,
          })
        : Promise.resolve(emptyYtResult);

      // Parallel execution across YouTube Music, SoundCloud Native, and Audius
      const [audiusSettled, scSettled, ytSettled] = await Promise.allSettled([
        audiusTask,
        soundCloudTask,
        ytFastTask,
      ]);

      const audiusTracks = audiusSettled.status === 'fulfilled' ? audiusSettled.value : [];
      const scTracks = scSettled.status === 'fulfilled' ? scSettled.value : [];
      const ytFastResult = ytSettled.status === 'fulfilled' ? ytSettled.value : emptyYtResult;

      const ytTracks = needYtTracks ? ytFastResult.tracks : [];
      jobDebug = `init=${ytFastResult.debug.initMs},music=${ytFastResult.debug.musicMs},video=${ytFastResult.debug.videoMs},fallback=${ytFastResult.debug.fallbackMs},sc=${scTracks.length}`;

      const tracks =
        source === 'youtube' || isDirectYoutubeUrl
          ? ytTracks.filter((t) => t?.source === 'youtube')
          : source === 'audius' || source === 'trending'
          ? audiusTracks
          : mergeMultiProviderSearchTracks({
              query,
              youtubeTracks: ytTracks,
              soundcloudTracks: scTracks,
              audiusTracks,
              maxTotal: 36,
            });
      return {
        tracks,
        artists: needArtists ? ytFastResult.artists : [],
        playlists: needPlaylists ? ytFastResult.playlists : [],
        count: tracks.length,
        query,
        provider: source,
      };
    },
    {
      ttlMs: SEARCH_CACHE_TTL_MS,
      shouldCache: (val) =>
        val.tracks.length > 0 || val.artists.length > 0 || val.playlists.length > 0,
    }
  );

  return buildTimedResponse(payload, cacheStatus === 'MISS' ? 'MISS' : 'HIT', jobDebug);
}
