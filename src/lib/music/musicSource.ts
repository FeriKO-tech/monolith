// ECHOLITH - Unified MusicSource Provider Contract, Circuit-Breaker-Protected Adapters & Registry
import {
  fetchArtistProfile,
  fetchDirectYoutubeTrackById,
  fetchYoutubePlaylistPaginated,
  searchYoutubeFastJSON,
} from '../yt-music-helpers';
import {
  extractSoundCloudUrl,
  fetchSoundCloudArtistProfile,
  fetchSoundCloudPlaylistByIdOrUrl,
  resolveSoundCloudUrl,
  searchSoundCloudTracks,
} from '../soundcloud';
import {
  extractSpotifyTrackId,
  fetchSpotifyTrackMetadata,
  resolveCatalogTrackAudio,
  searchSpotifyCatalog,
} from '../spotifyCatalog';
import { extractDirectYoutubeUrlVideoId } from '../musicContentFilter';
import { generateSyntheticWaveform } from '../waveformUtils';
import {
  getProviderCircuitBreaker,
  type CircuitBreakerConfig,
  type CircuitBreakerSnapshot,
} from './circuitBreaker';

export type MusicSourceId = 'youtube' | 'soundcloud' | 'spotify' | 'audius';

export interface MusicSourceCapabilities {
  tracks: boolean;
  artists: boolean;
  playlists: boolean;
  artistProfile: boolean;
  playlistDetail: boolean;
  urlResolve: boolean;
}

export interface MusicSourceTrack {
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
  waveform: number[];
  streamUrl: string;
  source: MusicSourceId;
  catalogMeta?: boolean;
  bitrate: string;
  sampleRate: string;
  externalUrl?: string;
}

export interface MusicSourceSearchOptions {
  limit?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface MusicSourceArtistQuery {
  id?: string;
  name?: string;
  url?: string;
  signal?: AbortSignal;
}

export interface MusicSource {
  readonly id: MusicSourceId;
  readonly capabilities: MusicSourceCapabilities;
  searchTracks(query: string, options?: MusicSourceSearchOptions): Promise<MusicSourceTrack[]>;
  getArtist?(params: MusicSourceArtistQuery): Promise<unknown | null>;
  getPlaylist?(
    idOrUrl: string,
    options?: { timeoutMs?: number; signal?: AbortSignal }
  ): Promise<unknown | null>;
  resolveUrl?(
    rawUrl: string,
    options?: { timeoutMs?: number; signal?: AbortSignal }
  ): Promise<MusicSourceTrack[]>;
  getHealthSnapshot(): CircuitBreakerSnapshot;
}

export interface MusicSourceAdapterDefinition {
  id: MusicSourceId;
  capabilities: MusicSourceCapabilities;
  breakerConfig?: CircuitBreakerConfig;
  searchTracks(query: string, options?: MusicSourceSearchOptions): Promise<MusicSourceTrack[]>;
  getArtist?(params: MusicSourceArtistQuery): Promise<unknown | null>;
  getPlaylist?(
    idOrUrl: string,
    options?: { timeoutMs?: number; signal?: AbortSignal }
  ): Promise<unknown | null>;
  resolveUrl?(
    rawUrl: string,
    options?: { timeoutMs?: number; signal?: AbortSignal }
  ): Promise<MusicSourceTrack[]>;
}

const DEFAULT_PROVIDER_BREAKER_CONFIGS: Record<MusicSourceId, CircuitBreakerConfig> = {
  youtube: { failureThreshold: 4, cooldownMs: 25_000 },
  soundcloud: { failureThreshold: 4, cooldownMs: 30_000 },
  spotify: { failureThreshold: 4, cooldownMs: 30_000 },
  audius: { failureThreshold: 3, cooldownMs: 30_000 },
};

const SERVER_AUDIUS_HOSTS = [
  'https://discoveryprovider.audius.co',
  'https://discoveryprovider2.audius.co',
  'https://discoveryprovider3.audius.co',
];

interface RawAudiusTrack {
  id: string;
  title?: string;
  duration?: number;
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

interface RawAudiusResponse {
  data?: RawAudiusTrack[];
}

async function searchAudiusServerTracks(
  query: string,
  options?: MusicSourceSearchOptions
): Promise<MusicSourceTrack[]> {
  const cleanQuery = query.trim();
  const limit = Math.max(1, Math.min(25, options?.limit ?? 15));
  const totalBudgetMs = Math.max(500, Math.min(4000, options?.timeoutMs ?? 2200));
  const endpoint = cleanQuery
    ? `/v1/tracks/search?query=${encodeURIComponent(cleanQuery)}&app_name=MONOLITH`
    : '/v1/tracks/trending?app_name=MONOLITH';

  const startedAt = Date.now();
  let lastError: unknown = null;

  for (const host of SERVER_AUDIUS_HOSTS) {
    if (options?.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const elapsed = Date.now() - startedAt;
    const budget = Math.min(1600, totalBudgetMs - elapsed);
    if (budget <= 150) break;

    const controller = new AbortController();
    const onExtAbort = () => controller.abort(options?.signal?.reason);
    options?.signal?.addEventListener('abort', onExtAbort, { once: true });
    const timer = setTimeout(
      () => controller.abort(new DOMException('Audius request timed out', 'TimeoutError')),
      budget
    );
    try {
      const res = await fetch(`${host}${endpoint}`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) {
        const err = new Error(`Audius host responded with ${res.status}`) as Error & {
          status?: number;
        };
        err.status = res.status;
        lastError = err;
        continue;
      }
      const payload = (await res.json()) as RawAudiusResponse;
      const items = Array.isArray(payload?.data) ? payload.data.slice(0, limit) : [];
      return items.map((t): MusicSourceTrack => {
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
          bpm:
            typeof t.bpm === 'number' && Number.isFinite(t.bpm) && t.bpm > 0
              ? Math.round(t.bpm)
              : 0,
          duration: typeof t.duration === 'number' && t.duration > 0 ? Math.round(t.duration) : 0,
          mood: { x: 0, y: 0.1 },
          tags,
          coverSeed: Math.abs(parseInt(t.id, 10)) || 42,
          ...(coverUrl ? { coverUrl } : {}),
          ...(fallbacks.length > 0 ? { coverFallbacks: fallbacks } : {}),
          waveform: generateSyntheticWaveform(t.id, 100),
          streamUrl: `/api/music/stream?provider=audius&id=${t.id}`,
          source: 'audius',
          bitrate: '320 kbps',
          sampleRate: '48.0 kHz',
        };
      });
    } catch (err) {
      if (options?.signal?.aborted) throw err;
      lastError = err;
    } finally {
      clearTimeout(timer);
      options?.signal?.removeEventListener('abort', onExtAbort);
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Audius upstream hosts unavailable');
}

/**
 * Wraps a provider adapter definition with its shared per-provider CircuitBreaker.
 */
export function createMusicSourceAdapter(def: MusicSourceAdapterDefinition): MusicSource {
  const getBreaker = () =>
    getProviderCircuitBreaker(def.id, def.breakerConfig ?? DEFAULT_PROVIDER_BREAKER_CONFIGS[def.id]);

  return {
    id: def.id,
    capabilities: def.capabilities,
    searchTracks: (query, options) => getBreaker().execute(() => def.searchTracks(query, options)),
    ...(def.getArtist
      ? {
          getArtist: (params: MusicSourceArtistQuery) =>
            getBreaker().execute(() => def.getArtist!(params)),
        }
      : {}),
    ...(def.getPlaylist
      ? {
          getPlaylist: (
            idOrUrl: string,
            options?: { timeoutMs?: number; signal?: AbortSignal }
          ) => getBreaker().execute(() => def.getPlaylist!(idOrUrl, options)),
        }
      : {}),
    ...(def.resolveUrl
      ? {
          resolveUrl: (
            rawUrl: string,
            options?: { timeoutMs?: number; signal?: AbortSignal }
          ) => getBreaker().execute(() => def.resolveUrl!(rawUrl, options)),
        }
      : {}),
    getHealthSnapshot: () => getBreaker().getSnapshot(),
  };
}

const BUILTIN_SOURCES: Record<MusicSourceId, MusicSource> = {
  youtube: createMusicSourceAdapter({
    id: 'youtube',
    capabilities: {
      tracks: true,
      artists: true,
      playlists: true,
      artistProfile: true,
      playlistDetail: true,
      urlResolve: true,
    },
    async searchTracks(query, options) {
      const res = await searchYoutubeFastJSON(query, {
        filter: 'tracks',
        includeTracks: true,
        includeArtists: false,
        includePlaylists: false,
        tracksTimeoutMs: options?.timeoutMs ?? 2800,
      });
      const limit = options?.limit ?? 24;
      return res.tracks.slice(0, limit);
    },
    async getArtist(params) {
      return fetchArtistProfile({ id: params.id, name: params.name });
    },
    async getPlaylist(idOrUrl, options) {
      return fetchYoutubePlaylistPaginated(idOrUrl, { signal: options?.signal });
    },
    async resolveUrl(rawUrl, options) {
      const videoId = extractDirectYoutubeUrlVideoId(rawUrl);
      if (!videoId) return [];
      const track = await fetchDirectYoutubeTrackById(videoId, options?.timeoutMs ?? 2600);
      return track ? [track] : [];
    },
  }),

  soundcloud: createMusicSourceAdapter({
    id: 'soundcloud',
    capabilities: {
      tracks: true,
      artists: true,
      playlists: true,
      artistProfile: true,
      playlistDetail: true,
      urlResolve: true,
    },
    async searchTracks(query, options) {
      return searchSoundCloudTracks(query, options);
    },
    async getArtist(params) {
      return fetchSoundCloudArtistProfile({
        scUserId: params.id,
        permalinkUrl: params.url,
        name: params.name,
        signal: params.signal,
      });
    },
    async getPlaylist(idOrUrl, options) {
      return fetchSoundCloudPlaylistByIdOrUrl(idOrUrl, options);
    },
    async resolveUrl(rawUrl, options) {
      const valid = extractSoundCloudUrl(rawUrl);
      if (!valid) return [];
      const resolved = await resolveSoundCloudUrl(valid, options);
      return resolved?.tracks ?? [];
    },
  }),

  spotify: createMusicSourceAdapter({
    id: 'spotify',
    capabilities: {
      tracks: true,
      artists: false,
      playlists: false,
      artistProfile: false,
      playlistDetail: false,
      urlResolve: true,
    },
    async searchTracks(query, options) {
      return searchSpotifyCatalog(query, options);
    },
    async resolveUrl(rawUrl, options) {
      const spotifyId = extractSpotifyTrackId(rawUrl);
      if (!spotifyId) return [];
      const meta = await fetchSpotifyTrackMetadata(spotifyId, options);
      if (!meta) return [];
      const track = await resolveCatalogTrackAudio(
        {
          title: meta.title,
          artist: meta.artist,
          durationSec: meta.durationSec,
          coverUrl: meta.coverUrl,
          album: meta.album,
        },
        { signal: options?.signal }
      );
      return track ? [track] : [];
    },
  }),

  audius: createMusicSourceAdapter({
    id: 'audius',
    capabilities: {
      tracks: true,
      artists: false,
      playlists: false,
      artistProfile: false,
      playlistDetail: false,
      urlResolve: false,
    },
    async searchTracks(query, options) {
      return searchAudiusServerTracks(query, options);
    },
  }),
};

export const MUSIC_SOURCE_IDS: readonly MusicSourceId[] = [
  'youtube',
  'soundcloud',
  'spotify',
  'audius',
] as const;

export function getMusicSource(id: MusicSourceId): MusicSource {
  return BUILTIN_SOURCES[id];
}

export function listMusicSources(): MusicSource[] {
  return MUSIC_SOURCE_IDS.map((id) => BUILTIN_SOURCES[id]);
}

export function listMusicSourceHealth(): Record<MusicSourceId, CircuitBreakerSnapshot> {
  return {
    youtube: BUILTIN_SOURCES.youtube.getHealthSnapshot(),
    soundcloud: BUILTIN_SOURCES.soundcloud.getHealthSnapshot(),
    spotify: BUILTIN_SOURCES.spotify.getHealthSnapshot(),
    audius: BUILTIN_SOURCES.audius.getHealthSnapshot(),
  };
}
