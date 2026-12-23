import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { searchYoutubeWebVideos, type YtWebVideoCandidate } from '@/lib/youtube/webSearch';
import { generateSyntheticWaveform } from '@/lib/waveformUtils';
import {
  ArtistSummary,
  NormalizedTrackItem,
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
  searchSoundCloudPlaylists,
  searchSoundCloudTracks,
  searchSoundCloudUsers,
  SoundCloudNormalizedTrack,
  SoundCloudPlaylistSummary,
  SoundCloudUserSummary,
} from '@/lib/soundcloud';
import {
  CatalogTrackResult,
  extractSpotifyTrackId,
  fetchSpotifyTrackMetadata,
  resolveCatalogTrackAudio,
  searchSpotifyCatalog,
} from '@/lib/spotifyCatalog';
import { mergeMultiProviderSearchTracks } from '@/lib/trackMatchScore';
import {
  extractSongEntityTiers,
  rankSearchArtistsBySongTiers,
  rankSearchPlaylistsBySongTiers,
  SearchRankArtistInput,
  SearchRankPlaylistInput,
  SearchRankTrackInput,
} from '@/lib/searchEntityRanking';
import {
  CircuitBreakerOpenError,
  getProviderCircuitBreaker,
} from '@/lib/music/circuitBreaker';
import type { MusicSourceId } from '@/lib/music/musicSource';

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

interface AudiusListResponse {
  data?: AudiusTrack[];
}

interface SearchTrackItem {
  id: string;
  title: string;
  artist: string;
  artistId?: string;
  artistUrl?: string;
  artistRefs?: Array<{ name: string; id?: string }>;
  album: string;
  genre: string;
  bpm: number;
  duration: number;
  mood: { x: number; y: number };
  tags: string[];
  coverSeed: number;
  coverUrl?: string;
  coverFallbacks?: string[];
  waveform: number[];
  streamUrl: string;
  source: 'youtube' | 'soundcloud' | 'spotify' | 'audius';
  catalogMeta?: boolean;
  externalUrl?: string;
  bitrate: string;
  sampleRate: string;
  recommendReason?: string;
  scTrackId?: string;
  playbackCount?: number;
}

interface SearchResponsePayload {
  tracks: SearchTrackItem[];
  artists: ArtistSummary[];
  playlists: PlaylistSummary[];
  count: number;
  query: string;
  provider: string;
}

const SEARCH_CACHE_VERSION = 'v5';
const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const TRACKS_TIMEOUT_MS = 3000;
const ENTITY_TIMEOUT_MS = 2200;
const AUDIUS_TIMEOUT_MS = 2200;
const SOUNDCLOUD_ALL_TIMEOUT_MS = 2400;
const SOUNDCLOUD_ONLY_TIMEOUT_MS = 2800;
const SPOTIFY_CATALOG_TIMEOUT_MS = 2200;
const ENTITY_ENRICH_TIMEOUT_MS = 1350;

function toRankArtistInputs(
  ytArtists: ArtistSummary[],
  scUsers: SoundCloudUserSummary[]
): SearchRankArtistInput[] {
  const out: SearchRankArtistInput[] = [];
  for (const a of ytArtists) {
    if (!a?.id || !a?.name) continue;
    out.push({
      ...a,
      source: a.source || 'youtube',
    });
  }
  for (const sc of scUsers) {
    if (!sc?.id || !sc?.name) continue;
    out.push({
      id: sc.id,
      name: sc.name,
      subscribers: sc.subscribers,
      avatarUrl: sc.avatarUrl,
      source: 'soundcloud',
      artistUrl: sc.permalinkUrl,
      scUserId: sc.scUserId,
      followersCount: sc.followersCount,
    });
  }
  return out;
}

function toRankPlaylistInputs(
  ytPlaylists: PlaylistSummary[],
  scPlaylists: SoundCloudPlaylistSummary[]
): SearchRankPlaylistInput[] {
  const out: SearchRankPlaylistInput[] = [];
  for (const pl of ytPlaylists) {
    if (!pl?.id || !pl?.title) continue;
    out.push({ ...pl, source: pl.source || 'youtube' });
  }
  for (const sc of scPlaylists) {
    if (!sc?.id || !sc?.title) continue;
    out.push({
      id: sc.id,
      title: sc.title,
      author: sc.author,
      authorId: sc.authorId,
      authorUrl: sc.authorUrl,
      itemCount: sc.itemCount,
      coverUrl: sc.coverUrl,
      source: 'soundcloud',
      permalinkUrl: sc.permalinkUrl,
      trackCount: sc.trackCount,
      year: sc.year,
      isAlbum: sc.isAlbum,
    });
  }
  return out;
}

function stripInternalTrackFields(tracks: SearchTrackItem[]): SearchTrackItem[] {
  return tracks.map((tr) => {
    if (!tr || !('artistRefs' in tr)) return tr;
    const clean = { ...tr };
    delete clean.artistRefs;
    return clean;
  });
}

/**
 * Fast bounded Phase-2 enrichment when the user searched a song title (e.g. "pitiful"):
 * looks up the song's Tier 1 main artist(s) in parallel (<= 1350ms, zero yt-dlp) so we get:
 *   1) Real official artist cards (avatars, subscriber counts, browseIds)
 *   2) Their discography tracks -> extracting Tier 2 collaborator artists who made tracks with them
 *   3) Tier 1 main-artist playlists & optional Tier 2 collaborator playlists
 */
async function enrichSongEntitiesForSearch(params: {
  query: string;
  tracks: SearchRankTrackInput[];
  rawArtists: SearchRankArtistInput[];
  needArtists: boolean;
  needPlaylists: boolean;
  allowYoutube: boolean;
  allowSoundCloud: boolean;
  signal: AbortSignal;
}): Promise<{
  extraArtists: SearchRankArtistInput[];
  extraTracks: SearchRankTrackInput[];
  artistTargetedPlaylists: SearchRankPlaylistInput[];
  collabTargetedPlaylists: SearchRankPlaylistInput[];
}> {
  const empty = {
    extraArtists: [] as SearchRankArtistInput[],
    extraTracks: [] as SearchRankTrackInput[],
    artistTargetedPlaylists: [] as SearchRankPlaylistInput[],
    collabTargetedPlaylists: [] as SearchRankPlaylistInput[],
  };
  if (!params.query || (!params.needArtists && !params.needPlaylists) || params.signal.aborted) {
    return empty;
  }

  const initialTiers = extractSongEntityTiers({
    query: params.query,
    tracks: params.tracks,
    rawArtists: params.rawArtists,
  });

  if (initialTiers.needsEnrichment.length === 0 && initialTiers.collaboratorArtists.length === 0) {
    return empty;
  }

  const tasks: Array<
    Promise<{
      artists: SearchRankArtistInput[];
      tracks: SearchRankTrackInput[];
      primaryPlaylists: SearchRankPlaylistInput[];
      collabPlaylists: SearchRankPlaylistInput[];
    }>
  > = [];

  for (const target of initialTiers.needsEnrichment.slice(0, 2)) {
    const preferScOnly = target.source === 'soundcloud' && !params.allowYoutube;
    const includeSc = params.allowSoundCloud && (target.source === 'soundcloud' || !params.allowYoutube);
    const includeYt = params.allowYoutube && !preferScOnly;

    tasks.push(
      raceWithTimeout(
        (async () => {
          const [ytRes, scUsersRes, scTracksRes, scPlRes] = await Promise.allSettled([
            includeYt
              ? searchYoutubeFastJSON(target.name, {
                  filter: 'all',
                  includeTracks: true,
                  includeArtists: params.needArtists,
                  includePlaylists: params.needPlaylists,
                  tracksTimeoutMs: ENTITY_ENRICH_TIMEOUT_MS - 100,
                  entityTimeoutMs: ENTITY_ENRICH_TIMEOUT_MS - 100,
                })
              : Promise.resolve(null),
            includeSc && params.needArtists
              ? searchSoundCloudUsers(target.name, {
                  limit: 3,
                  timeoutMs: ENTITY_ENRICH_TIMEOUT_MS - 150,
                  signal: params.signal,
                })
              : Promise.resolve([] as SoundCloudUserSummary[]),
            includeSc
              ? searchSoundCloudTracks(target.name, {
                  limit: 10,
                  timeoutMs: ENTITY_ENRICH_TIMEOUT_MS - 150,
                  signal: params.signal,
                })
              : Promise.resolve([] as SoundCloudNormalizedTrack[]),
            includeSc && params.needPlaylists
              ? searchSoundCloudPlaylists(target.name, {
                  limit: 4,
                  timeoutMs: ENTITY_ENRICH_TIMEOUT_MS - 150,
                  signal: params.signal,
                })
              : Promise.resolve([] as SoundCloudPlaylistSummary[]),
          ]);

          const ytData = ytRes.status === 'fulfilled' ? ytRes.value : null;
          const scUsers = scUsersRes.status === 'fulfilled' ? scUsersRes.value : [];
          const scTracks = scTracksRes.status === 'fulfilled' ? scTracksRes.value : [];
          const scPls = scPlRes.status === 'fulfilled' ? scPlRes.value : [];

          return {
            artists: toRankArtistInputs(ytData?.artists || [], scUsers),
            tracks: [...(ytData?.tracks || []), ...scTracks],
            primaryPlaylists: toRankPlaylistInputs(ytData?.playlists || [], scPls),
            collabPlaylists: [],
          };
        })(),
        ENTITY_ENRICH_TIMEOUT_MS,
        { artists: [], tracks: [], primaryPlaylists: [], collabPlaylists: [] }
      )
    );
  }

  // If Phase 1 already revealed a top Tier 2 Collaborator and playlists are requested,
  // fetch a few playlists for that collaborator in the same parallel wave (0 extra sequential latency)
  const topCollab = initialTiers.collaboratorArtists[0];
  if (params.needPlaylists && topCollab && tasks.length < 3) {
    tasks.push(
      raceWithTimeout(
        (async () => {
          const [ytCollab, scCollabPl] = await Promise.allSettled([
            params.allowYoutube
              ? searchYoutubeFastJSON(topCollab.name, {
                  filter: 'playlists',
                  includeTracks: false,
                  includeArtists: params.needArtists,
                  includePlaylists: true,
                  entityTimeoutMs: ENTITY_ENRICH_TIMEOUT_MS - 150,
                })
              : Promise.resolve(null),
            params.allowSoundCloud && topCollab.source === 'soundcloud'
              ? searchSoundCloudPlaylists(topCollab.name, {
                  limit: 3,
                  timeoutMs: ENTITY_ENRICH_TIMEOUT_MS - 150,
                  signal: params.signal,
                })
              : Promise.resolve([] as SoundCloudPlaylistSummary[]),
          ]);
          const ytData = ytCollab.status === 'fulfilled' ? ytCollab.value : null;
          const scPls = scCollabPl.status === 'fulfilled' ? scCollabPl.value : [];
          return {
            artists: toRankArtistInputs(ytData?.artists || [], []),
            tracks: [],
            primaryPlaylists: [],
            collabPlaylists: toRankPlaylistInputs(ytData?.playlists || [], scPls),
          };
        })(),
        ENTITY_ENRICH_TIMEOUT_MS,
        { artists: [], tracks: [], primaryPlaylists: [], collabPlaylists: [] }
      )
    );
  }

  if (tasks.length === 0) return empty;
  const settled = await Promise.allSettled(tasks);

  const extraArtists: SearchRankArtistInput[] = [];
  const extraTracks: SearchRankTrackInput[] = [];
  const artistTargetedPlaylists: SearchRankPlaylistInput[] = [];
  const collabTargetedPlaylists: SearchRankPlaylistInput[] = [];

  for (const res of settled) {
    if (res.status !== 'fulfilled') continue;
    extraArtists.push(...res.value.artists);
    extraTracks.push(...res.value.tracks);
    artistTargetedPlaylists.push(...res.value.primaryPlaylists);
    collabTargetedPlaylists.push(...res.value.collabPlaylists);
  }

  return {
    extraArtists,
    extraTracks,
    artistTargetedPlaylists,
    collabTargetedPlaylists,
  };
}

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

async function executeWithProviderBreaker<T>(
  providerId: MusicSourceId,
  ms: number,
  fn: () => Promise<T>,
  fallbackValue: T
): Promise<T> {
  const breaker = getProviderCircuitBreaker(providerId);
  try {
    return await breaker.execute(
      () =>
        new Promise<T>((resolve, reject) => {
          const timer = setTimeout(() => {
            reject(new DOMException(`${providerId} search timed out after ${ms}ms`, 'TimeoutError'));
          }, ms);
          fn().then(
            (val) => {
              clearTimeout(timer);
              resolve(val);
            },
            (err) => {
              clearTimeout(timer);
              reject(err);
            }
          );
        })
    );
  } catch (err) {
    if (err instanceof CircuitBreakerOpenError) {
      return fallbackValue;
    }
    return fallbackValue;
  }
}

async function fetchAudiusFast(endpoint: string): Promise<AudiusListResponse | null> {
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
        return (await res.json()) as AudiusListResponse;
      }
    } catch {
      // Try next healthy host quickly within budget
    }
  }
  return null;
}

function normalizeAudiusTracks(audiusData: AudiusListResponse | null): SearchTrackItem[] {
  if (!audiusData?.data || !Array.isArray(audiusData.data)) return [];
  return audiusData.data.slice(0, 20).map((t: AudiusTrack): SearchTrackItem => {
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
): Promise<NormalizedTrackItem[]> {
  if (!targetQuery || timeoutMs < 350) return [];

  const fallbackQuery = buildYoutubeWebFallbackQuery(targetQuery);
  if (!fallbackQuery) return [];

  let videos: YtWebVideoCandidate[] = [];

  // Last-resort YouTube web fallback via youtubei.js ONLY if YouTube Music failed or returned < 3 tracks
  const ytResults = await searchYoutubeWebVideos(fallbackQuery, {
    timeoutMs,
    limit: 24,
    onError: (err) => {
      console.warn('[SEARCH youtubei web fallback]', err instanceof Error ? err.message : err);
    },
  });
  if (ytResults.videos.length > 0) {
    videos = ytResults.videos.slice(0, 24);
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
        source: 'youtube' as const,
        bitrate: '256 kbps',
        sampleRate: '48.0 kHz',
      };
    });

  // Strictly enforce youtube-web music-only rules (40..540s + stop-list + music markers)
  return filterMusicOnlyTracks(normalizedCandidates, { origin: 'youtube-web' }).map((item) => {
    const copy = { ...item };
    delete (copy as { channel?: string }).channel;
    return copy;
  });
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
  tracks: NormalizedTrackItem[];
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
    tracks: [] as NormalizedTrackItem[],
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

  const ytTracks = needYtTracks ? [...ytFastResult.tracks] : [];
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
        let resolvedTracks: SearchTrackItem[] = scResolved?.tracks || [];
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
        let resolvedTracks: SearchTrackItem[] = [];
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
        const catalogTracks = await executeWithProviderBreaker(
          'spotify',
          SPOTIFY_CATALOG_TIMEOUT_MS + 150,
          () =>
            searchSpotifyCatalog(catalogQuery, {
              limit: 15,
              timeoutMs: SPOTIFY_CATALOG_TIMEOUT_MS,
              signal: req.signal,
            }),
          []
        );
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

      // Dedicated Native SoundCloud Search mode (preserved for imports & internal callers)
      if (source === 'soundcloud') {
        const scQuery = query || 'phonk dark electronic';
        const wantTracks = filter === 'all' || filter === 'tracks';
        const wantArtists = Boolean(query) && (filter === 'all' || filter === 'artists');
        const wantPlaylists = Boolean(query) && (filter === 'all' || filter === 'playlists');
        const [tracksRes, usersRes, playlistsRes] = await Promise.allSettled([
          wantTracks
            ? executeWithProviderBreaker(
                'soundcloud',
                SOUNDCLOUD_ONLY_TIMEOUT_MS + 150,
                () =>
                  searchSoundCloudTracks(scQuery, {
                    limit: 20,
                    timeoutMs: SOUNDCLOUD_ONLY_TIMEOUT_MS,
                    signal: req.signal,
                  }),
                []
              )
            : Promise.resolve([]),
          wantArtists
            ? executeWithProviderBreaker(
                'soundcloud',
                ENTITY_TIMEOUT_MS + 150,
                () =>
                  searchSoundCloudUsers(scQuery, {
                    limit: 6,
                    timeoutMs: ENTITY_TIMEOUT_MS,
                    signal: req.signal,
                  }),
                []
              )
            : Promise.resolve([]),
          wantPlaylists
            ? executeWithProviderBreaker(
                'soundcloud',
                ENTITY_TIMEOUT_MS + 150,
                () =>
                  searchSoundCloudPlaylists(scQuery, {
                    limit: 6,
                    timeoutMs: ENTITY_TIMEOUT_MS,
                    signal: req.signal,
                  }),
                []
              )
            : Promise.resolve([]),
        ]);
        const scTracks = tracksRes.status === 'fulfilled' ? tracksRes.value : [];
        const rawScArtists = toRankArtistInputs(
          [],
          usersRes.status === 'fulfilled' ? usersRes.value : []
        );
        const rawScPlaylists = toRankPlaylistInputs(
          [],
          playlistsRes.status === 'fulfilled' ? playlistsRes.value : []
        );
        const scArtists = wantArtists
          ? rankSearchArtistsBySongTiers({
              query,
              tracks: scTracks,
              rawArtists: rawScArtists,
              maxTotal: 12,
            })
          : [];
        const scPlaylists = wantPlaylists
          ? rankSearchPlaylistsBySongTiers({
              query,
              tracks: scTracks,
              rawPlaylists: rawScPlaylists,
              maxTotal: 14,
            })
          : [];
        jobDebug = `sc=${scTracks.length},scUsers=${scArtists.length},scPl=${scPlaylists.length}`;
        return {
          tracks: scTracks,
          artists: scArtists,
          playlists: scPlaylists,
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
      const needOfficialCatalog =
        !isDirectYoutubeUrl && needTracks && source === 'all' && Boolean(query);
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
      const needScUsers = needArtists && source === 'all';
      const needScPlaylists = needPlaylists && source === 'all';

      const DEFAULT_YT_QUERY = 'phonk dark synthwave';
      const targetYtQuery = query || (needYtTracks ? DEFAULT_YT_QUERY : '');
      const needAnyYt = (needYtTracks || needArtists || needPlaylists) && Boolean(targetYtQuery);

      const audiusTask: Promise<SearchTrackItem[]> = needAudius
        ? executeWithProviderBreaker(
            'audius',
            AUDIUS_TIMEOUT_MS,
            async () => {
              const res = await fetchAudiusFast(
                query && source !== 'trending'
                  ? `/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=MONOLITH`
                  : '/v1/tracks/trending?app_name=MONOLITH'
              );
              if (!res) {
                throw new Error('Audius upstream hosts unavailable');
              }
              return normalizeAudiusTracks(res);
            },
            []
          )
        : Promise.resolve([]);

      const soundCloudTask: Promise<SoundCloudNormalizedTrack[]> = needSoundCloud
        ? executeWithProviderBreaker(
            'soundcloud',
            SOUNDCLOUD_ALL_TIMEOUT_MS + 100,
            () =>
              searchSoundCloudTracks(query || DEFAULT_YT_QUERY, {
                limit: 14,
                timeoutMs: SOUNDCLOUD_ALL_TIMEOUT_MS,
                signal: req.signal,
              }),
            []
          )
        : Promise.resolve([]);

      const catalogTask: Promise<CatalogTrackResult[]> = needOfficialCatalog
        ? executeWithProviderBreaker(
            'spotify',
            SPOTIFY_CATALOG_TIMEOUT_MS + 100,
            () =>
              searchSpotifyCatalog(query, {
                limit: 10,
                timeoutMs: SPOTIFY_CATALOG_TIMEOUT_MS,
                signal: req.signal,
              }),
            []
          )
        : Promise.resolve([]);

      const scUsersTask: Promise<SoundCloudUserSummary[]> = needScUsers
        ? executeWithProviderBreaker(
            'soundcloud',
            ENTITY_TIMEOUT_MS + 100,
            () =>
              searchSoundCloudUsers(query, {
                limit: 6,
                timeoutMs: ENTITY_TIMEOUT_MS,
                signal: req.signal,
              }),
            []
          )
        : Promise.resolve([]);

      const scPlaylistsTask: Promise<SoundCloudPlaylistSummary[]> = needScPlaylists
        ? executeWithProviderBreaker(
            'soundcloud',
            ENTITY_TIMEOUT_MS + 100,
            () =>
              searchSoundCloudPlaylists(query, {
                limit: 6,
                timeoutMs: ENTITY_TIMEOUT_MS,
                signal: req.signal,
              }),
            []
          )
        : Promise.resolve([]);

      const emptyYtResult = {
        tracks: [] as NormalizedTrackItem[],
        artists: [] as ArtistSummary[],
        playlists: [] as PlaylistSummary[],
        debug: { initMs: 0, musicMs: 0, videoMs: 0, fallbackMs: 0 },
      };

      const ytFastTask = needAnyYt
        ? executeWithProviderBreaker(
            'youtube',
            TRACKS_TIMEOUT_MS + 350,
            () =>
              fetchYoutubeTracksFast(targetYtQuery, {
                filter,
                needYtTracks,
                needArtists,
                needPlaylists,
              }),
            emptyYtResult
          )
        : Promise.resolve(emptyYtResult);

      // Parallel execution across YouTube Music, SoundCloud Native, Official Catalog, Audius, SC Users & SC Playlists
      const [
        audiusSettled,
        scSettled,
        catalogSettled,
        scUsersSettled,
        scPlaylistsSettled,
        ytSettled,
      ] = await Promise.allSettled([
        audiusTask,
        soundCloudTask,
        catalogTask,
        scUsersTask,
        scPlaylistsTask,
        ytFastTask,
      ]);

      const audiusTracks = audiusSettled.status === 'fulfilled' ? audiusSettled.value : [];
      const scTracks = scSettled.status === 'fulfilled' ? scSettled.value : [];
      const catalogTracks = catalogSettled.status === 'fulfilled' ? catalogSettled.value : [];
      const scUsers = scUsersSettled.status === 'fulfilled' ? scUsersSettled.value : [];
      const scPlaylists = scPlaylistsSettled.status === 'fulfilled' ? scPlaylistsSettled.value : [];
      const ytFastResult = ytSettled.status === 'fulfilled' ? ytSettled.value : emptyYtResult;

      const ytTracks = needYtTracks ? ytFastResult.tracks : [];
      jobDebug = `init=${ytFastResult.debug.initMs},music=${ytFastResult.debug.musicMs},video=${ytFastResult.debug.videoMs},fallback=${ytFastResult.debug.fallbackMs},sc=${scTracks.length},cat=${catalogTracks.length},scU=${scUsers.length},scP=${scPlaylists.length}`;

      const rankedTracks =
        source === 'youtube' || isDirectYoutubeUrl
          ? ytTracks.filter((t) => t?.source === 'youtube')
          : source === 'audius' || source === 'trending'
          ? audiusTracks
          : mergeMultiProviderSearchTracks<SearchTrackItem>({
              query,
              youtubeTracks: ytTracks,
              soundcloudTracks: scTracks,
              catalogTracks,
              audiusTracks,
              maxTotal: 40,
            });

      const rawCombinedArtists = toRankArtistInputs(ytFastResult.artists, scUsers);
      const rawCombinedPlaylists = toRankPlaylistInputs(ytFastResult.playlists, scPlaylists);

      const enriched =
        (needArtists || needPlaylists) && query && rankedTracks.length > 0
          ? await enrichSongEntitiesForSearch({
              query,
              tracks: rankedTracks,
              rawArtists: rawCombinedArtists,
              needArtists,
              needPlaylists,
              allowYoutube: source === 'all' || source === 'youtube',
              allowSoundCloud: source === 'all',
              signal: req.signal,
            })
          : {
              extraArtists: [],
              extraTracks: [],
              artistTargetedPlaylists: [],
              collabTargetedPlaylists: [],
            };

      const artists = needArtists
        ? rankSearchArtistsBySongTiers({
            query,
            tracks: rankedTracks,
            extraArtistTracks: enriched.extraTracks,
            rawArtists: [...rawCombinedArtists, ...enriched.extraArtists],
            maxTotal: 12,
          })
        : [];
      const playlists = needPlaylists
        ? rankSearchPlaylistsBySongTiers({
            query,
            tracks: rankedTracks,
            extraArtistTracks: enriched.extraTracks,
            rawPlaylists: rawCombinedPlaylists,
            artistTargetedPlaylists: enriched.artistTargetedPlaylists,
            collabTargetedPlaylists: enriched.collabTargetedPlaylists,
            maxTotal: 14,
          })
        : [];

      const tracks = stripInternalTrackFields(rankedTracks);

      return {
        tracks,
        artists,
        playlists,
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
