// ECHOLITH - YouTube Music Innertube AST Node Types, API Contracts & Bounded Caches
import dns from 'node:dns';

export const LIGHT_INNERTUBE_INIT_TIMEOUT_MS = 5000;
export const SUGGEST_TTL_MS = 15 * 60 * 1000;
export const ARTIST_TTL_MS = 2 * 60 * 60 * 1000;
export const ALBUM_TTL_MS = 2 * 60 * 60 * 1000;
export const ENTITY_SEARCH_TTL_MS = 10 * 60 * 1000;

try {
  // Prevent Node.js IPv6 connection stalls on Oracle/cloud VPS instances
  dns.setDefaultResultOrder?.('ipv4first');
} catch {
  // Ignore on runtimes that do not support setDefaultResultOrder
}

export interface YtEndpointLike {
  payload?: {
    browseId?: unknown;
    videoId?: unknown;
    playlistId?: unknown;
  };
}

export interface YtArtistNodeLike {
  name?: unknown;
  channel_id?: unknown;
  id?: unknown;
  endpoint?: YtEndpointLike;
}

export interface YtOverlayLike {
  text?: unknown;
  style?: unknown;
  time_status?: unknown;
  content?: {
    text?: unknown;
    time_status?: unknown;
    endpoint?: YtEndpointLike;
  };
  thumbnailOverlayTimeStatusRenderer?: {
    style?: unknown;
    text?: unknown;
  };
}

export interface YtColumnLike {
  title?: unknown;
  text?: unknown;
}

export interface YtMusicNodeLike {
  id?: unknown;
  video_id?: unknown;
  title?: unknown;
  name?: unknown;
  subtitle?: unknown;
  second_subtitle?: unknown;
  item_type?: unknown;
  subscribers?: string;
  year?: string;
  item_count?: string;
  song_count?: string;
  endpoint?: YtEndpointLike;
  on_tap?: YtEndpointLike;
  thumbnails?: unknown;
  thumbnail?: unknown;
  foreground_thumbnail?: unknown;
  artists?: YtArtistNodeLike[];
  authors?: YtArtistNodeLike[];
  author?: { name?: unknown } | unknown;
  channel?: { name?: unknown };
  album?: { name?: unknown };
  duration?: { seconds?: unknown; text?: unknown; timestamp?: unknown } | unknown;
  durationSeconds?: unknown;
  duration_sec?: unknown;
  duration_seconds?: unknown;
  lengthSeconds?: unknown;
  length_seconds?: unknown;
  length?: { seconds?: unknown; text?: unknown } | unknown;
  lengthText?: unknown;
  length_text?: unknown;
  seconds?: unknown;
  duration_ms?: unknown;
  durationMs?: unknown;
  trackTimeMillis?: unknown;
  lengthMs?: unknown;
  approxDurationMs?: unknown;
  timestamp?: unknown;
  overlay?: YtOverlayLike;
  thumbnail_overlay?: YtOverlayLike;
  thumbnail_overlays?: YtOverlayLike[];
  thumbnailOverlays?: YtOverlayLike[];
  fixed_columns?: YtColumnLike[];
  flex_columns?: YtColumnLike[];
  suggestion?: unknown;
  contents?: YtMusicNodeLike[];
  results?: YtMusicNodeLike[];
  sections?: YtMusicNodeLike[];
  songs?: { contents?: YtMusicNodeLike[] };
  videos?: YtMusicNodeLike[] | { contents?: YtMusicNodeLike[] };
  artists_bucket?: { contents?: YtMusicNodeLike[] };
  albums?: { contents?: YtMusicNodeLike[] };
  playlists?: { contents?: YtMusicNodeLike[] };
  featured_playlists?: { contents?: YtMusicNodeLike[] };
  community_playlists?: { contents?: YtMusicNodeLike[] };
  header?: YtMusicNodeLike;
  info?: YtMusicNodeLike;
  background?: unknown;
  play_button?: { endpoint?: YtEndpointLike };
  buttons?: Array<{ endpoint?: YtEndpointLike }>;
  audio_playlist_id?: unknown;
  playlist_id?: unknown;
  url?: unknown;
  strapline_text_one?: unknown;
  description?: unknown;
  subscription_button?: {
    subscriber_count?: unknown;
    subscribe_accessibility_label?: unknown;
  };
  items?: YtMusicNodeLike[];
  has_continuation?: boolean;
  getContinuation?: () => Promise<YtMusicNodeLike | null>;
}

export function asYtNode(value: unknown): YtMusicNodeLike | null {
  return value && typeof value === 'object' ? (value as YtMusicNodeLike) : null;
}

export function getRecordProp(obj: unknown, key: string): unknown {
  return obj && typeof obj === 'object' ? (obj as Record<string, unknown>)[key] : undefined;
}

export interface NormalizedTrackItem {
  id: string;
  title: string;
  artist: string;
  artistId?: string;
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
  source: 'youtube';
  catalogMeta?: boolean;
  bitrate: string;
  sampleRate: string;
  recommendReason?: string;
}

export interface ArtistSummary {
  id: string;
  name: string;
  subscribers?: string;
  avatarUrl?: string;
  source?: 'youtube' | 'soundcloud' | 'merged';
  artistUrl?: string;
  scUserId?: string;
}

export interface AlbumSummary {
  id: string;
  title: string;
  artist: string;
  year?: string;
  type?: string;
  coverUrl?: string;
  source?: 'youtube' | 'soundcloud';
  subtitle?: string;
  permalinkUrl?: string;
  trackCount?: number;
}

export interface PlaylistSummary {
  id: string;
  title: string;
  author?: string;
  authorId?: string;
  authorUrl?: string;
  itemCount?: string;
  coverUrl?: string;
  source?: 'youtube' | 'soundcloud';
  permalinkUrl?: string;
  trackCount?: number;
  year?: string;
  isAlbum?: boolean;
}

export interface ArtistProfileResponse {
  id: string;
  name: string;
  description: string;
  avatarUrl?: string;
  bannerUrl?: string;
  subscribers?: string;
  source?: 'youtube' | 'soundcloud' | 'merged';
  scUserId?: string;
  permalinkUrl?: string;
  followersCount?: number;
  trackCount?: number;
  verified?: boolean;
  topTracks: NormalizedTrackItem[];
  allTracks?: NormalizedTrackItem[];
  albums: AlbumSummary[];
  playlists?: AlbumSummary[];
  relatedArtists: ArtistSummary[];
}

export interface AlbumDetailResponse {
  id: string;
  title: string;
  artist: string;
  artistId?: string;
  artistUrl?: string;
  year?: string;
  subtitle?: string;
  coverUrl?: string;
  source?: 'youtube' | 'soundcloud';
  isPlaylist?: boolean;
  permalinkUrl?: string;
  tracks: NormalizedTrackItem[];
}

export interface FastJsonSearchOptions {
  filter?: string;
  includeTracks?: boolean;
  includeArtists?: boolean;
  includePlaylists?: boolean;
  tracksTimeoutMs?: number;
  entityTimeoutMs?: number;
}

export interface FastJsonSearchDebug {
  initMs: number;
  musicMs: number;
  videoMs: number;
}

export interface FastJsonSearchResult {
  tracks: NormalizedTrackItem[];
  artists: ArtistSummary[];
  playlists: PlaylistSummary[];
  debug: FastJsonSearchDebug;
}

export interface YtMusicVideoCandidateItem {
  videoId: string;
  title: string;
  artist: string;
  rawChannel: string;
  duration: number;
}

export interface YoutubePlaylistPaginatedResult {
  playlistName: string;
  playlistId: string;
  coverUrl?: string;
  tracks: NormalizedTrackItem[];
  skippedUnavailableCount: number;
}

export interface TtlCacheEntry<T> {
  value: T;
  expiresAt: number;
}

export interface YtMusicHelperCacheStore {
  suggest: Map<string, TtlCacheEntry<string[]>>;
  artist: Map<string, TtlCacheEntry<ArtistProfileResponse>>;
  album: Map<string, TtlCacheEntry<AlbumDetailResponse>>;
  searchEntities: Map<
    string,
    TtlCacheEntry<{ artists: ArtistSummary[]; playlists: PlaylistSummary[] }>
  >;
}

const globalHelperStore = globalThis as typeof globalThis & {
  __monolithYtMusicHelpers?: YtMusicHelperCacheStore;
};

export function getHelperStore(): YtMusicHelperCacheStore {
  if (!globalHelperStore.__monolithYtMusicHelpers) {
    globalHelperStore.__monolithYtMusicHelpers = {
      suggest: new Map(),
      artist: new Map(),
      album: new Map(),
      searchEntities: new Map(),
    };
  }
  return globalHelperStore.__monolithYtMusicHelpers;
}

export function getCached<T>(map: Map<string, TtlCacheEntry<T>>, key: string): T | null {
  const hit = map.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    map.delete(key);
    return null;
  }
  // Refresh insertion order for LRU eviction
  map.delete(key);
  map.set(key, hit);
  return hit.value;
}

export function setCached<T>(
  map: Map<string, TtlCacheEntry<T>>,
  key: string,
  value: T,
  ttlMs: number,
  maxEntries: number
): void {
  if (map.has(key)) {
    map.delete(key);
  }
  while (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (!oldestKey) break;
    map.delete(oldestKey);
  }
  map.set(key, {
    value,
    expiresAt: Date.now() + ttlMs,
  });
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}
