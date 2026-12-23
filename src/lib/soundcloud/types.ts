// ECHOLITH - SoundCloud Provider Types & Constants

export const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const SC_API_BASE = 'https://api-v2.soundcloud.com';
export const SC_HOME_URL = 'https://soundcloud.com';

export const CLIENT_ID_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
export const CLIENT_ID_REFRESH_COOLDOWN_MS = 60_000; // 60s cooldown on 401/403 rotation
export const STREAM_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const STREAM_CACHE_MAX = 400;
export const META_CACHE_TTL_MS = 20 * 60 * 1000; // 20 minutes
export const META_CACHE_MAX = 400;
export const URL_RESOLVE_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const URL_RESOLVE_CACHE_MAX = 150;
export const ARTIST_PROFILE_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const ARTIST_PROFILE_CACHE_MAX = 100;
export const PLAYLIST_DETAIL_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const PLAYLIST_DETAIL_CACHE_MAX = 100;
export const RELATED_TRACKS_CACHE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
export const RELATED_TRACKS_CACHE_MAX = 250;

export const MIN_TRACK_DURATION_MS = 20_000; // 20s
export const MAX_TRACK_DURATION_MS = 5_400_000; // 90m
export const MAX_SOUNDCLOUD_PLAYLIST_TRACKS = 500;

export const ALLOWED_SC_HOSTS = new Set([
  'soundcloud.com',
  'www.soundcloud.com',
  'm.soundcloud.com',
  'on.soundcloud.com',
]);

export const RESOLVED_SC_HOSTS = new Set([
  'soundcloud.com',
  'www.soundcloud.com',
  'm.soundcloud.com',
]);

export interface SoundCloudTranscoding {
  url: string;
  preset?: string;
  duration?: number;
  snipped?: boolean;
  format?: {
    protocol?: string;
    mime_type?: string;
  };
}

export interface RawSoundCloudUser {
  id?: number | string;
  kind?: string;
  username?: string;
  full_name?: string;
  permalink?: string;
  permalink_url?: string;
  avatar_url?: string | null;
  visuals?: {
    visuals?: Array<{ visual_url?: string }>;
  } | null;
  description?: string | null;
  followers_count?: number;
  track_count?: number;
  playlist_count?: number;
  verified?: boolean;
  badges?: {
    pro?: boolean;
    pro_unlimited?: boolean;
    verified?: boolean;
  };
}

export interface RawSoundCloudTrack {
  id?: number | string;
  kind?: string;
  title?: string;
  duration?: number;
  full_duration?: number;
  genre?: string;
  artwork_url?: string | null;
  permalink_url?: string;
  streamable?: boolean;
  policy?: string;
  monetization_model?: string;
  track_authorization?: string;
  tag_list?: string;
  playback_count?: number;
  likes_count?: number;
  user?: RawSoundCloudUser;
  publisher_metadata?: {
    artist?: string;
    album_title?: string;
  };
  media?: {
    transcodings?: SoundCloudTranscoding[];
  };
}

export interface RawSoundCloudPlaylist {
  id?: number | string;
  kind?: string;
  title?: string;
  permalink?: string;
  permalink_url?: string;
  artwork_url?: string | null;
  is_album?: boolean;
  set_type?: string;
  track_count?: number;
  created_at?: string;
  release_date?: string | null;
  display_date?: string | null;
  description?: string | null;
  user?: RawSoundCloudUser;
  tracks?: RawSoundCloudTrack[];
}

export interface SoundCloudNormalizedTrack {
  id: string;
  scTrackId: string;
  title: string;
  artist: string;
  artistId?: string;
  artistUrl?: string;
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
  source: 'soundcloud';
  catalogMeta?: boolean;
  bitrate: string;
  sampleRate: string;
  externalUrl?: string;
  playbackCount?: number;
}

export interface SoundCloudUserSummary {
  id: string;
  scUserId: string;
  name: string;
  avatarUrl?: string;
  bannerUrl?: string;
  subscribers?: string;
  followersCount: number;
  trackCount: number;
  verified: boolean;
  permalinkUrl?: string;
  source: 'soundcloud';
}

export interface SoundCloudPlaylistSummary {
  id: string;
  scPlaylistId: string;
  title: string;
  author: string;
  authorId?: string;
  authorUrl?: string;
  coverUrl?: string;
  itemCount?: string;
  trackCount: number;
  year?: string;
  isAlbum: boolean;
  setType?: string;
  permalinkUrl?: string;
  source: 'soundcloud';
}

export interface SoundCloudReleaseCard {
  id: string;
  title: string;
  year?: string;
  coverUrl?: string;
  subtitle?: string;
  source: 'soundcloud';
  permalinkUrl?: string;
  trackCount?: number;
}

export interface SoundCloudArtistProfile {
  id: string;
  scUserId: string;
  name: string;
  description?: string;
  avatarUrl?: string;
  bannerUrl?: string;
  subscribers?: string;
  followersCount: number;
  trackCount: number;
  verified: boolean;
  permalinkUrl?: string;
  source: 'soundcloud';
  topTracks: SoundCloudNormalizedTrack[];
  allTracks: SoundCloudNormalizedTrack[];
  albums: SoundCloudReleaseCard[];
  playlists: SoundCloudReleaseCard[];
  relatedArtists: SoundCloudUserSummary[];
}

export interface SoundCloudPlaylistDetail {
  id: string;
  scPlaylistId: string;
  title: string;
  artist: string;
  artistId?: string;
  artistUrl?: string;
  year?: string;
  subtitle?: string;
  coverUrl?: string;
  permalinkUrl?: string;
  isAlbum: boolean;
  source: 'soundcloud';
  tracks: SoundCloudNormalizedTrack[];
  snipTracks: SoundCloudSnipEntry[];
  tracksUnavailable?: boolean;
}

export interface SoundCloudSnipEntry {
  scTrackId: string;
  title: string;
  artist: string;
  durationSec: number;
  coverUrl?: string;
  externalUrl?: string;
  isSnip: true;
}

export interface ResolvedSoundCloudStream {
  url: string;
  protocol: 'progressive' | 'hls';
  mimeType: string;
  preset?: string;
  durationSec: number;
  isHls: boolean;
  cached?: boolean;
}

export interface SoundCloudResolvedResource {
  kind: 'track' | 'playlist';
  title: string;
  coverUrl?: string;
  tracks: SoundCloudNormalizedTrack[];
  snipTracks: SoundCloudSnipEntry[];
}

export interface SoundCloudCachedMeta {
  transcodings: SoundCloudTranscoding[];
  trackAuthorization?: string;
  durationSec: number;
}

export interface LruItem<T> {
  value: T;
  expiresAt: number;
}

export interface SoundCloudGlobalState {
  clientId: string | null;
  clientIdExpiresAt: number;
  clientIdFromEnvFailed: boolean;
  clientIdInflight: Promise<string | null> | null;
  clientIdWarmAttempted: boolean;
  lastClientIdRefreshAt: number;
  streamCache: Map<string, LruItem<ResolvedSoundCloudStream>>;
  metaCache: Map<string, LruItem<SoundCloudCachedMeta>>;
  resolveUrlCache: Map<string, LruItem<SoundCloudResolvedResource>>;
  artistProfileCache: Map<string, LruItem<SoundCloudArtistProfile>>;
  playlistDetailCache: Map<string, LruItem<SoundCloudPlaylistDetail>>;
  relatedTracksCache: Map<string, LruItem<SoundCloudNormalizedTrack[]>>;
}
