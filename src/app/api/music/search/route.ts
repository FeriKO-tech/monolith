import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import ytSearch from 'yt-search';
import { generateSyntheticWaveform } from '@/lib/waveformUtils';
import {
  ArtistSummary,
  PlaylistSummary,
  searchYoutubeFastJSON,
} from '@/lib/yt-music-helpers';
import { enrichTracksFromMetaCache } from '@/lib/trackMetaCache';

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

interface SearchLruEntry {
  value: SearchResponsePayload;
  expiresAt: number;
}

interface SearchRouteCacheState {
  cache: Map<string, SearchLruEntry>;
  inflight: Map<string, Promise<SearchResponsePayload>>;
}

const SEARCH_CACHE_MAX_ENTRIES = 250;
const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const TRACKS_TIMEOUT_MS = 2800;
const ENTITY_TIMEOUT_MS = 2200;
const AUDIUS_TIMEOUT_MS = 2200;

const AUDIUS_HOSTS = [
  'https://discoveryprovider.audius.co',
  'https://discoveryprovider2.audius.co',
  'https://discoveryprovider3.audius.co',
];

const NON_MUSIC_RE =
  /\b(?:[1-9]\d*\s*hours?|full\s*album|playlist\s*mix|live\s*stream|10\s*hours)\b/i;

const globalSearchRouteStore = globalThis as typeof globalThis & {
  __monolithSearchRouteCache?: SearchRouteCacheState;
};

function getSearchCacheState(): SearchRouteCacheState {
  if (!globalSearchRouteStore.__monolithSearchRouteCache) {
    globalSearchRouteStore.__monolithSearchRouteCache = {
      cache: new Map(),
      inflight: new Map(),
    };
  }
  return globalSearchRouteStore.__monolithSearchRouteCache;
}

function getLruSearchEntry(key: string): SearchResponsePayload | null {
  const { cache } = getSearchCacheState();
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  // Refresh LRU recency
  cache.delete(key);
  cache.set(key, entry);
  return entry.value;
}

function setLruSearchEntry(key: string, value: SearchResponsePayload): void {
  const { cache } = getSearchCacheState();
  if (cache.has(key)) {
    cache.delete(key);
  }
  while (cache.size >= SEARCH_CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (!oldest) break;
    cache.delete(oldest);
  }
  cache.set(key, {
    value,
    expiresAt: Date.now() + SEARCH_CACHE_TTL_MS,
  });
}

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

  let videos: {
    videoId: string;
    title: string;
    author?: { name?: string };
    seconds?: number;
    thumbnail?: string;
    image?: string;
  }[] = [];

  // Emergency HTML fallback via yt-search ONLY if searchYoutubeFastJSON returned 0 tracks
  try {
    const ytResults = await raceWithTimeout<{ videos?: typeof videos } | null>(
      ytSearch(targetQuery) as Promise<{ videos?: typeof videos }>,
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

  return videos
    .filter((v) => {
      const rawSec =
        v.seconds ||
        (v as { duration?: { seconds?: number } }).duration?.seconds ||
        0;
      const sec = typeof rawSec === 'number' && Number.isFinite(rawSec) ? rawSec : 0;
      if (sec > 0 && (sec < 35 || sec > 650)) return false;
      if (!v.title || NON_MUSIC_RE.test(v.title)) return false;
      return true;
    })
    .map((v) => {
      const rawSec =
        v.seconds ||
        (v as { duration?: { seconds?: number } }).duration?.seconds ||
        0;
      const duration =
        typeof rawSec === 'number' && Number.isFinite(rawSec) && rawSec > 0
          ? Math.round(rawSec)
          : 0;
      const mainCover = v.thumbnail || v.image;
      const fallbacks = [
        `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
        `https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg`,
        `https://img.youtube.com/vi/${v.videoId}/0.jpg`,
      ].filter((u) => u !== mainCover);

      return {
        id: `yt-${v.videoId}`,
        title: v.title,
        artist: v.author?.name || 'YouTube Audio',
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
  const source = (searchParams.get('provider') || searchParams.get('source') || 'all')
    .trim()
    .toLowerCase();
  const filter = (searchParams.get('filter') || searchParams.get('type') || 'all')
    .trim()
    .toLowerCase();

  const normalizedQuery = query.toLowerCase().trim();
  const cacheKey = `${normalizedQuery}:${source}:${filter}`;
  const state = getSearchCacheState();

  const buildTimedResponse = (
    payload: SearchResponsePayload,
    cacheStatus: 'HIT' | 'MISS',
    debugHeader = 'init=0,music=0,video=0,fallback=0'
  ) => {
    const elapsedMs = Math.max(0, Math.round(performance.now() - reqStartedAt));
    const enrichedPayload =
      Array.isArray(payload.tracks) && payload.tracks.length > 0
        ? { ...payload, tracks: enrichTracksFromMetaCache(payload.tracks) }
        : payload;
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

  // 1. Direct LRU cache hit
  const directHit = getLruSearchEntry(cacheKey);
  if (directHit) {
    return buildTimedResponse(directHit, 'HIT');
  }

  // 2. Zero-network slice from cached full `all` response when filtering tracks/artists/playlists
  if (filter !== 'all') {
    const allHit =
      getLruSearchEntry(`${normalizedQuery}:${source}:all`) ||
      (source === 'youtube' ? getLruSearchEntry(`${normalizedQuery}:all:all`) : null);
    if (allHit) {
      const sliced = sliceCachedAllByFilter(allHit, filter);
      setLruSearchEntry(cacheKey, sliced);
      return buildTimedResponse(sliced, 'HIT');
    }
  }

  // 3. In-flight Promise coalescing for duplicate simultaneous queries
  const existingPromise = state.inflight.get(cacheKey);
  if (existingPromise) {
    const coalescedPayload = await existingPromise;
    return buildTimedResponse(coalescedPayload, 'HIT');
  }

  let jobDebug = 'init=0,music=0,video=0,fallback=0';

  const job = (async (): Promise<SearchResponsePayload> => {
    const needTracks = filter === 'all' || filter === 'tracks';
    const needAudius =
      needTracks && (source === 'all' || source === 'audius' || source === 'trending');
    const needYtTracks = needTracks && (source === 'all' || source === 'youtube');
    const needArtists =
      (filter === 'all' || filter === 'artists') &&
      Boolean(query) &&
      (source === 'all' || source === 'youtube');
    const needPlaylists =
      (filter === 'all' || filter === 'playlists') &&
      Boolean(query) &&
      (source === 'all' || source === 'youtube');

    const DEFAULT_YT_QUERY = 'phonk dark synthwave official audio';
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

    const ytStartedAt = performance.now();
    const ytFastFallback = {
      tracks: [] as any[],
      artists: [] as ArtistSummary[],
      playlists: [] as PlaylistSummary[],
      debug: { initMs: 0, musicMs: 0, videoMs: 0 },
    };

    const ytBudget = needYtTracks ? TRACKS_TIMEOUT_MS : ENTITY_TIMEOUT_MS;
    const ytFastTask = needAnyYt
      ? raceWithTimeout(
          searchYoutubeFastJSON(targetYtQuery, {
            filter,
            includeTracks: needYtTracks,
            includeArtists: needArtists,
            includePlaylists: needPlaylists,
            tracksTimeoutMs: TRACKS_TIMEOUT_MS,
            entityTimeoutMs: ENTITY_TIMEOUT_MS,
          }),
          ytBudget + 150,
          ytFastFallback
        )
      : Promise.resolve(ytFastFallback);

    // Parallel JSON execution across Audius and Innertube (YTMusic + YT Videos)
    const [audiusSettled, ytSettled] = await Promise.allSettled([audiusTask, ytFastTask]);

    const audiusTracks = audiusSettled.status === 'fulfilled' ? audiusSettled.value : [];
    const ytFastResult = ytSettled.status === 'fulfilled' ? ytSettled.value : ytFastFallback;

    let ytTracks = needYtTracks ? ytFastResult.tracks : [];
    let fallbackMs = 0;

    // Emergency yt-search fallback ONLY when fast JSON search returned 0 tracks and budget remains
    if (needYtTracks && ytTracks.length === 0 && targetYtQuery) {
      const remainingBudget = Math.round(TRACKS_TIMEOUT_MS - (performance.now() - ytStartedAt));
      if (remainingBudget >= 400) {
        const fallbackStartedAt = performance.now();
        ytTracks = await fetchYoutubeSearchEmergencyFallback(targetYtQuery, remainingBudget);
        fallbackMs = Math.max(0, Math.round(performance.now() - fallbackStartedAt));
      }
    }

    jobDebug = `init=${ytFastResult.debug.initMs},music=${ytFastResult.debug.musicMs},video=${ytFastResult.debug.videoMs},fallback=${fallbackMs}`;

    const tracks = [...audiusTracks, ...ytTracks];
    const payload: SearchResponsePayload = {
      tracks,
      artists: needArtists ? ytFastResult.artists : [],
      playlists: needPlaylists ? ytFastResult.playlists : [],
      count: tracks.length,
      query,
      provider: source,
    };

    if (
      payload.tracks.length > 0 ||
      payload.artists.length > 0 ||
      payload.playlists.length > 0
    ) {
      setLruSearchEntry(cacheKey, payload);
    }

    return payload;
  })();

  state.inflight.set(cacheKey, job);
  try {
    const payload = await job;
    return buildTimedResponse(payload, 'MISS', jobDebug);
  } finally {
    if (state.inflight.get(cacheKey) === job) {
      state.inflight.delete(cacheKey);
    }
  }
}
