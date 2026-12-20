// ECHOLITH - Native SoundCloud Engine (Auto-Rotating Client ID, Search, URL Resolver & Stream Resolver)
// Strictly lightweight HTTP fetch (zero yt-dlp, zero ffmpeg) with bounded LRU caches for 1 GB Oracle VPS.

import { generateSyntheticWaveform } from './waveformUtils';
import { pickBestTrackMatchWithScore } from './trackMatchScore';

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SC_API_BASE = 'https://api-v2.soundcloud.com';
const SC_HOME_URL = 'https://soundcloud.com';

const CLIENT_ID_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const CLIENT_ID_REFRESH_COOLDOWN_MS = 60_000; // 60s cooldown on 401/403 rotation
const STREAM_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const STREAM_CACHE_MAX = 400;
const META_CACHE_TTL_MS = 20 * 60 * 1000; // 20 minutes
const META_CACHE_MAX = 400;
const URL_RESOLVE_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const URL_RESOLVE_CACHE_MAX = 150;
const ARTIST_PROFILE_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const ARTIST_PROFILE_CACHE_MAX = 100;
const PLAYLIST_DETAIL_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const PLAYLIST_DETAIL_CACHE_MAX = 100;
const RELATED_TRACKS_CACHE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const RELATED_TRACKS_CACHE_MAX = 250;

const MIN_TRACK_DURATION_MS = 20_000; // 20s
const MAX_TRACK_DURATION_MS = 5_400_000; // 90m

const ALLOWED_SC_HOSTS = new Set([
  'soundcloud.com',
  'www.soundcloud.com',
  'm.soundcloud.com',
  'on.soundcloud.com',
]);

const RESOLVED_SC_HOSTS = new Set([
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

interface SoundCloudCachedMeta {
  transcodings: SoundCloudTranscoding[];
  trackAuthorization?: string;
  durationSec: number;
}

interface LruItem<T> {
  value: T;
  expiresAt: number;
}

interface SoundCloudGlobalState {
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

const globalScStore = globalThis as typeof globalThis & {
  __monolithSoundCloud?: SoundCloudGlobalState;
};

function getScState(): SoundCloudGlobalState {
  if (!globalScStore.__monolithSoundCloud) {
    globalScStore.__monolithSoundCloud = {
      clientId: null,
      clientIdExpiresAt: 0,
      clientIdFromEnvFailed: false,
      clientIdInflight: null,
      clientIdWarmAttempted: false,
      lastClientIdRefreshAt: 0,
      streamCache: new Map(),
      metaCache: new Map(),
      resolveUrlCache: new Map(),
      artistProfileCache: new Map(),
      playlistDetailCache: new Map(),
      relatedTracksCache: new Map(),
    };
  }
  const state = globalScStore.__monolithSoundCloud;
  if (!state.artistProfileCache) state.artistProfileCache = new Map();
  if (!state.playlistDetailCache) state.playlistDetailCache = new Map();
  if (!state.relatedTracksCache) state.relatedTracksCache = new Map();
  return state;
}

function lruGet<T>(map: Map<string, LruItem<T>>, key: string): T | null {
  const hit = map.get(key);
  if (!hit) return null;
  if (Date.now() >= hit.expiresAt) {
    map.delete(key);
    return null;
  }
  map.delete(key);
  map.set(key, hit);
  return hit.value;
}

function lruSet<T>(
  map: Map<string, LruItem<T>>,
  key: string,
  value: T,
  ttlMs: number,
  maxEntries: number
): void {
  if (map.has(key)) {
    map.delete(key);
  }
  while (map.size >= maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  map.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function createTimedSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onExtAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExtAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    controller.abort(new DOMException('SoundCloud request timed out', 'TimeoutError'));
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExtAbort);
      }
    },
  };
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0) || 77;
}

function cleanText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

export function isValidSoundCloudTrackId(raw: string): boolean {
  return /^\d{4,16}$/.test((raw || '').trim());
}

export function upgradeSoundCloudArtworkUrl(rawUrl?: string | null): string | undefined {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith('https://') && !trimmed.startsWith('http://')) {
    return undefined;
  }
  if (/default_avatar/i.test(trimmed)) return undefined;
  return trimmed
    .replace(/^http:\/\//i, 'https://')
    .replace(/-large\./gi, '-t500x500.')
    .replace(/-(?:small|mini|tiny|badge|t120x120|t200x200|t300x300)\./gi, '-t500x500.');
}

/**
 * Cleanly remove redundant leading "Artist - " prefix from SoundCloud track titles
 * without damaging remixes, features, or collaborations.
 */
export function cleanSoundCloudTitle(rawTitle: string, artist: string): string {
  const title = cleanText(rawTitle);
  const cleanArtist = cleanText(artist);
  if (!title || !cleanArtist) return title;

  const sepMatch = title.match(/^(.{1,80}?)\s+[-–—|:]\s+(.{2,200})$/);
  if (!sepMatch) return title;

  const [, left, right] = sepMatch;
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9а-яёіїєґ]+/gi, '')
      .trim();
  const leftNorm = norm(left);
  const artistNorm = norm(cleanArtist);

  if (leftNorm && artistNorm && (leftNorm === artistNorm || artistNorm.includes(leftNorm))) {
    return cleanText(right) || title;
  }
  return title;
}

/**
 * Strict filter rejecting SoundCloud Go+ 30-second previews (SNIP), unstreamable tracks,
 * and tracks outside [20s, 90m].
 */
export function isSoundCloudGoPlusSnipOrInvalid(raw: RawSoundCloudTrack): boolean {
  if (!raw || typeof raw !== 'object') return true;
  if (raw.streamable === false) return true;

  const policy = typeof raw.policy === 'string' ? raw.policy.trim().toUpperCase() : '';
  if (policy === 'SNIP' || policy === 'BLOCK') return true;

  const durationMs = Number(raw.duration ?? 0);
  const fullDurationMs = Number(raw.full_duration ?? durationMs);
  if (!Number.isFinite(durationMs) || durationMs < MIN_TRACK_DURATION_MS) return true;
  if (durationMs > MAX_TRACK_DURATION_MS || fullDurationMs > MAX_TRACK_DURATION_MS) return true;

  const monetization =
    typeof raw.monetization_model === 'string' ? raw.monetization_model.trim().toUpperCase() : '';
  if (monetization === 'SUB_HIGH_TIER' && fullDurationMs > durationMs + 15_000) {
    return true;
  }

  // Also reject obvious preview truncation where full_duration vastly exceeds playable duration
  if (fullDurationMs > 45_000 && durationMs <= 35_000 && fullDurationMs > durationMs + 15_000) {
    return true;
  }

  const transcodings = raw.media?.transcodings;
  if (!Array.isArray(transcodings) || transcodings.length === 0) {
    return true;
  }

  if (rankSoundCloudTranscodings(transcodings).length === 0) {
    return true;
  }

  return false;
}

function getTranscodingBaseMime(tr: SoundCloudTranscoding): string {
  return (tr.format?.mime_type || '').split(';')[0].trim().toLowerCase();
}

function extractTranscodingKbps(tr: SoundCloudTranscoding): number {
  const preset = (tr.preset || '').toLowerCase();
  const presetMatch = preset.match(/(\d{2,3})k\b/);
  if (presetMatch) return Number.parseInt(presetMatch[1], 10) || 0;
  const urlMatch = (tr.url || '').toLowerCase().match(/(?:aac|mp3|opus)_(\d{2,3})k/);
  if (urlMatch) return Number.parseInt(urlMatch[1], 10) || 0;
  return 0;
}

export function isUnsupportedSoundCloudTranscoding(tr: SoundCloudTranscoding): boolean {
  if (!tr || typeof tr.url !== 'string' || !tr.url.startsWith('https://')) return true;
  if (tr.snipped === true) return true;

  const proto = (tr.format?.protocol || '').trim().toLowerCase();
  if (proto !== 'progressive' && proto !== 'hls') return true;

  const rawMime = (tr.format?.mime_type || '').trim().toLowerCase();
  const baseMime = getTranscodingBaseMime(tr);
  const preset = (tr.preset || '').trim().toLowerCase();

  // Exclude broken/unsupported adaptive presets (e.g. abr_sq / audio/mpegurl which return 404)
  if (
    baseMime === 'audio/mpegurl' ||
    rawMime.includes('mpegurl') ||
    preset === 'abr_sq' ||
    preset.startsWith('abr_')
  ) {
    return true;
  }

  return false;
}

function scoreTranscodingPriority(tr: SoundCloudTranscoding): { tier: number; kbps: number } {
  const proto = (tr.format?.protocol || '').trim().toLowerCase();
  const rawMime = (tr.format?.mime_type || '').trim().toLowerCase();
  const baseMime = getTranscodingBaseMime(tr);
  const preset = (tr.preset || '').trim().toLowerCase();
  const kbps = extractTranscodingKbps(tr);

  // 1. progressive + audio/mpeg
  if (proto === 'progressive' && baseMime === 'audio/mpeg') {
    return { tier: 1, kbps: kbps || 128 };
  }

  // 2. hls + audio/mp4 with aac_160k (or highest-bitrate >=128k mp4a)
  if (proto === 'hls' && baseMime === 'audio/mp4') {
    const isHighBitrateMp4 =
      preset === 'aac_160k' ||
      kbps >= 128 ||
      (kbps === 0 && rawMime.includes('mp4a') && !preset.includes('96') && !preset.includes('64'));
    if (isHighBitrateMp4) {
      return { tier: 2, kbps: kbps || 160 };
    }
  }

  // 3. hls + audio/mpeg
  if (proto === 'hls' && baseMime === 'audio/mpeg') {
    return { tier: 3, kbps: kbps || 128 };
  }

  // 4. hls + audio/mp4 (aac_96k / any other audio/mp4)
  if (proto === 'hls' && baseMime === 'audio/mp4') {
    return { tier: 4, kbps: kbps || 96 };
  }

  // 5. hls + audio/ogg
  if (proto === 'hls' && baseMime === 'audio/ogg') {
    return { tier: 5, kbps: kbps || 64 };
  }

  // 6. Fallback: any remaining supported non-snipped progressive or HLS stream
  return { tier: proto === 'progressive' ? 6 : 7, kbps };
}

export function rankSoundCloudTranscodings(
  transcodings: SoundCloudTranscoding[]
): SoundCloudTranscoding[] {
  if (!Array.isArray(transcodings) || transcodings.length === 0) return [];
  const supported = transcodings.filter((tr) => !isUnsupportedSoundCloudTranscoding(tr));
  return supported
    .map((tr, idx) => ({ tr, idx, ...scoreTranscodingPriority(tr) }))
    .sort((a, b) => a.tier - b.tier || b.kbps - a.kbps || a.idx - b.idx)
    .map((entry) => entry.tr);
}

export function selectPreferredSoundCloudTranscoding(
  transcodings: SoundCloudTranscoding[]
): SoundCloudTranscoding | null {
  return rankSoundCloudTranscodings(transcodings)[0] || null;
}

function cacheTrackMetaFromRaw(raw: RawSoundCloudTrack): void {
  const idStr = raw?.id !== undefined && raw?.id !== null ? String(raw.id).trim() : '';
  if (!isValidSoundCloudTrackId(idStr)) return;
  const transcodings = raw.media?.transcodings;
  if (!Array.isArray(transcodings) || transcodings.length === 0) return;

  const durationMs = Number(raw.full_duration || raw.duration || 0);
  const durationSec = durationMs > 0 ? Math.max(1, Math.round(durationMs / 1000)) : 0;
  lruSet(
    getScState().metaCache,
    idStr,
    {
      transcodings,
      ...(typeof raw.track_authorization === 'string' && raw.track_authorization
        ? { trackAuthorization: raw.track_authorization }
        : {}),
      durationSec,
    },
    META_CACHE_TTL_MS,
    META_CACHE_MAX
  );
}

export function normalizeSoundCloudTrack(
  raw: RawSoundCloudTrack,
  options?: { allowCatalogFallback?: boolean }
): SoundCloudNormalizedTrack | null {
  const isBlockedForDirect = isSoundCloudGoPlusSnipOrInvalid(raw);
  if (isBlockedForDirect && !options?.allowCatalogFallback) return null;

  const idStr = raw?.id !== undefined && raw?.id !== null ? String(raw.id).trim() : '';
  if (!isValidSoundCloudTrackId(idStr)) return null;

  const rawTitle = cleanText(raw.title);
  if (!rawTitle) return null;

  const publisherArtist = cleanText(raw.publisher_metadata?.artist);
  const username = cleanText(raw.user?.username);
  if (isBlockedForDirect && !publisherArtist && !username) return null;
  let artist = publisherArtist || username || 'SoundCloud Artist';
  let title = cleanSoundCloudTitle(rawTitle, artist);
  let overriddenFromSplit = false;

  // If no publisher artist and title has "Artist - Track", split cleanly when uploader looks like a repost/label channel
  if (!publisherArtist && title === rawTitle) {
    const dashMatch = rawTitle.match(/^(.{2,60}?)\s+[-–—]\s+(.{2,140})$/);
    if (dashMatch) {
      const left = cleanText(dashMatch[1]);
      const right = cleanText(dashMatch[2]);
      if (left && right && !/^(?:prod\.?|feat\.?|ft\.?)/i.test(right)) {
        artist = left;
        title = right;
        overriddenFromSplit = true;
      }
    }
  }

  const rawUserId =
    raw.user?.id !== undefined && raw.user?.id !== null ? String(raw.user.id).trim() : '';
  const validUserId = /^\d{3,16}$/.test(rawUserId) ? rawUserId : '';
  const rawUserPermalink =
    typeof raw.user?.permalink_url === 'string' && raw.user.permalink_url.startsWith('https://')
      ? raw.user.permalink_url
      : undefined;
  const uploaderMatchesArtist =
    Boolean(validUserId) &&
    (!overriddenFromSplit
      ? !publisherArtist ||
        !username ||
        isStrictSoundCloudArtistNameMatch(
          publisherArtist,
          username,
          raw.user?.permalink || rawUserPermalink
        )
      : isStrictSoundCloudArtistNameMatch(
          artist,
          username,
          raw.user?.permalink || rawUserPermalink
        ));
  const artistId = uploaderMatchesArtist ? `sc-user-${validUserId}` : undefined;
  const artistUrl = uploaderMatchesArtist ? rawUserPermalink : undefined;
  const playbackCount =
    typeof raw.playback_count === 'number' && Number.isFinite(raw.playback_count) && raw.playback_count > 0
      ? Math.round(raw.playback_count)
      : undefined;

  // Always prefer full_duration over truncated 30s Go+ preview duration
  const fullDurMs = Number(raw.full_duration ?? 0);
  const rawDurMs = Number(raw.duration ?? 0);
  const durationMs =
    Number.isFinite(fullDurMs) && fullDurMs > 0
      ? fullDurMs
      : Number.isFinite(rawDurMs) && rawDurMs > 0
      ? rawDurMs
      : 0;
  if (isBlockedForDirect) {
    if (durationMs > MAX_TRACK_DURATION_MS) return null;
    if (durationMs > 0 && durationMs < 10_000) return null;
  }
  const duration = durationMs > 0 ? Math.max(1, Math.round(durationMs / 1000)) : 0;

  const primaryArt =
    upgradeSoundCloudArtworkUrl(raw.artwork_url) ||
    upgradeSoundCloudArtworkUrl(raw.user?.avatar_url);
  const largeFallback =
    typeof raw.artwork_url === 'string' && raw.artwork_url.startsWith('http')
      ? raw.artwork_url.replace(/^http:\/\//i, 'https://')
      : undefined;
  const coverFallbacks =
    largeFallback && largeFallback !== primaryArt ? [largeFallback] : undefined;

  const genre = cleanText(raw.genre) || 'SoundCloud';
  const album = cleanText(raw.publisher_metadata?.album_title) || 'SoundCloud';
  const externalUrl =
    typeof raw.permalink_url === 'string' && raw.permalink_url.startsWith('https://')
      ? raw.permalink_url
      : undefined;

  // Go+ SNIP / BLOCK / unstreamable track on an artist or album page:
  // Emit a catalog-resolvable track routed through /api/music/resolve-track (never plays 30s snip).
  if (isBlockedForDirect) {
    const resolveParams = new URLSearchParams({
      title: title.slice(0, 140),
      artist: artist.slice(0, 140),
    });
    if (duration > 0) {
      resolveParams.set('duration', String(duration));
    }
    if (album && album !== 'SoundCloud') {
      resolveParams.set('album', album.slice(0, 120));
    }
    const catalogId = `sc-cat-${idStr}`;
    return {
      id: catalogId,
      scTrackId: idStr,
      title,
      artist,
      ...(artistId ? { artistId } : {}),
      ...(artistUrl ? { artistUrl } : {}),
      album,
      genre,
      bpm: 0,
      duration,
      mood: { x: 0.15, y: 0.1 },
      tags: ['soundcloud', 'catalog'],
      coverSeed: hashSeed(catalogId),
      ...(primaryArt ? { coverUrl: primaryArt } : {}),
      ...(coverFallbacks ? { coverFallbacks } : {}),
      waveform: generateSyntheticWaveform(catalogId, 100),
      streamUrl: `/api/music/resolve-track?${resolveParams.toString()}`,
      source: 'soundcloud',
      catalogMeta: true,
      bitrate: 'Catalog Auto',
      sampleRate: '48.0 kHz',
      ...(externalUrl ? { externalUrl } : {}),
      ...(playbackCount ? { playbackCount } : {}),
    };
  }

  cacheTrackMetaFromRaw(raw);

  return {
    id: `sc-${idStr}`,
    scTrackId: idStr,
    title,
    artist,
    ...(artistId ? { artistId } : {}),
    ...(artistUrl ? { artistUrl } : {}),
    album,
    genre,
    bpm: 0,
    duration,
    mood: { x: 0.15, y: 0.1 },
    tags: ['soundcloud', 'stream'],
    coverSeed: hashSeed(`sc-${idStr}`),
    ...(primaryArt ? { coverUrl: primaryArt } : {}),
    ...(coverFallbacks ? { coverFallbacks } : {}),
    waveform: generateSyntheticWaveform(`sc-${idStr}`, 100),
    streamUrl: `/api/music/stream?provider=soundcloud&id=${idStr}`,
    source: 'soundcloud',
    bitrate: '128-256 kbps SC',
    sampleRate: '44.1 kHz',
    ...(externalUrl ? { externalUrl } : {}),
    ...(playbackCount ? { playbackCount } : {}),
  };
}

function toSnipEntry(raw: RawSoundCloudTrack): SoundCloudSnipEntry | null {
  const idStr = raw?.id !== undefined && raw?.id !== null ? String(raw.id).trim() : '';
  const rawTitle = cleanText(raw?.title);
  if (!rawTitle) return null;
  const artist =
    cleanText(raw.publisher_metadata?.artist) ||
    cleanText(raw.user?.username) ||
    'SoundCloud Artist';
  const title = cleanSoundCloudTitle(rawTitle, artist);
  const rawFullMs = Number(raw.full_duration || 0);
  const rawDurMs = Number(raw.duration || 0);
  // On Go+ SNIP tracks, `duration` is often the 30s preview while `full_duration` holds the real length
  const effectiveMs = rawFullMs > 0 ? rawFullMs : rawDurMs > 35_000 ? rawDurMs : 0;
  const durationSec = effectiveMs > 0 ? Math.max(1, Math.round(effectiveMs / 1000)) : 0;
  const coverUrl =
    upgradeSoundCloudArtworkUrl(raw.artwork_url) ||
    upgradeSoundCloudArtworkUrl(raw.user?.avatar_url);
  return {
    scTrackId: idStr,
    title,
    artist,
    durationSec,
    ...(coverUrl ? { coverUrl } : {}),
    ...(typeof raw.permalink_url === 'string' && raw.permalink_url.startsWith('https://')
      ? { externalUrl: raw.permalink_url }
      : {}),
    isSnip: true,
  };
}

async function validateSoundCloudClientId(
  clientId: string,
  signal?: AbortSignal
): Promise<boolean> {
  const { signal: timedSignal, cleanup } = createTimedSignal(2200, signal);
  try {
    const res = await fetch(
      `${SC_API_BASE}/search/tracks?q=a&limit=1&client_id=${encodeURIComponent(clientId)}`,
      {
        headers: {
          'User-Agent': DESKTOP_UA,
          Accept: 'application/json',
        },
        signal: timedSignal,
      }
    );
    try {
      await res.body?.cancel();
    } catch {}
    return res.status === 200;
  } catch {
    return false;
  } finally {
    cleanup();
  }
}

async function scrapeFreshSoundCloudClientId(signal?: AbortSignal): Promise<string | null> {
  const { signal: homeSignal, cleanup: cleanupHome } = createTimedSignal(3500, signal);
  let html = '';
  try {
    const homeRes = await fetch(SC_HOME_URL, {
      headers: {
        'User-Agent': DESKTOP_UA,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: homeSignal,
    });
    if (!homeRes.ok) return null;
    html = await homeRes.text();
  } catch {
    return null;
  } finally {
    cleanupHome();
  }

  const scriptRe =
    /<script[^>]*\bsrc=["'](https:\/\/a-v2\.sndcdn\.com\/assets\/[^"']+\.js)["'][^>]*>/gi;
  const scriptUrls: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = scriptRe.exec(html)) !== null) {
    if (m[1]) scriptUrls.push(m[1]);
  }
  if (scriptUrls.length === 0) return null;

  // SoundCloud places its public web client_id inside one of the last 4 asset bundles
  const targetBundles = scriptUrls.slice(-4).reverse();
  const seenCandidates = new Set<string>();

  for (const bundleUrl of targetBundles) {
    if (signal?.aborted) return null;
    const { signal: jsSignal, cleanup: cleanupJs } = createTimedSignal(3000, signal);
    let jsText = '';
    try {
      const jsRes = await fetch(bundleUrl, {
        headers: {
          'User-Agent': DESKTOP_UA,
          Accept: '*/*',
        },
        signal: jsSignal,
      });
      if (!jsRes.ok) continue;
      jsText = await jsRes.text();
    } catch {
      continue;
    } finally {
      cleanupJs();
    }

    const patterns = [
      /client_id\s*:\s*["']([a-zA-Z0-9]{32})["']/g,
      /client_id=([a-zA-Z0-9]{32})/g,
    ];
    for (const pat of patterns) {
      let hit: RegExpExecArray | null;
      while ((hit = pat.exec(jsText)) !== null) {
        const candidate = hit[1];
        if (!candidate || seenCandidates.has(candidate)) continue;
        seenCandidates.add(candidate);
        const valid = await validateSoundCloudClientId(candidate, signal);
        if (valid) {
          return candidate;
        }
      }
    }
  }

  return null;
}

export async function getSoundCloudClientId(options?: {
  forceRefresh?: boolean;
  signal?: AbortSignal;
}): Promise<string | null> {
  const state = getScState();
  const now = Date.now();
  const envClientId = (process.env.SOUNDCLOUD_CLIENT_ID || '').trim();

  if (envClientId && !state.clientIdFromEnvFailed && !options?.forceRefresh) {
    return envClientId;
  }

  if (!options?.forceRefresh && state.clientId && now < state.clientIdExpiresAt) {
    return state.clientId;
  }

  // Respect 60s cooldown on forced rotation to avoid hammering soundcloud.com
  if (
    options?.forceRefresh &&
    state.lastClientIdRefreshAt > 0 &&
    now - state.lastClientIdRefreshAt < CLIENT_ID_REFRESH_COOLDOWN_MS
  ) {
    return state.clientId || (envClientId && !state.clientIdFromEnvFailed ? envClientId : null);
  }

  if (state.clientIdInflight) {
    return await state.clientIdInflight;
  }

  state.lastClientIdRefreshAt = now;
  const job = (async (): Promise<string | null> => {
    try {
      const fresh = await scrapeFreshSoundCloudClientId(options?.signal);
      if (fresh) {
        state.clientId = fresh;
        state.clientIdExpiresAt = Date.now() + CLIENT_ID_TTL_MS;
        return fresh;
      }
      return state.clientId;
    } catch {
      return state.clientId;
    } finally {
      state.clientIdInflight = null;
    }
  })();

  state.clientIdInflight = job;
  return await job;
}

export function invalidateSoundCloudClientId(): void {
  const state = getScState();
  if ((process.env.SOUNDCLOUD_CLIENT_ID || '').trim() && !state.clientId) {
    state.clientIdFromEnvFailed = true;
  }
  state.clientId = null;
  state.clientIdExpiresAt = 0;
}

/**
 * Non-blocking fire-and-forget background warmup for SoundCloud public client_id
 * (singleflight, runs at most once per server lifecycle so the first SoundCloud request
 * after deploy does not pay ~1.5s scraping soundcloud.com HTML/JS).
 */
export function warmSoundCloudClientIdOnce(): void {
  if (typeof window !== 'undefined') return;
  if (process.env.NEXT_PHASE === 'phase-production-build') return;

  const state = getScState();
  if (state.clientIdWarmAttempted) return;
  if (state.clientId && Date.now() < state.clientIdExpiresAt) {
    state.clientIdWarmAttempted = true;
    return;
  }
  state.clientIdWarmAttempted = true;

  const timer = setTimeout(() => {
    void (async () => {
      const start = Date.now();
      try {
        const id = await getSoundCloudClientId();
        if (id) {
          console.log(
            `[SC RESOLVER] Client ID warmed in background in ${Date.now() - start}ms`
          );
        }
      } catch {
        // Silent background warmup failure; will retry lazily on first SoundCloud call
      }
    })();
  }, 0);
  timer.unref?.();
}

async function scApiFetchJsonDetailed<T>(
  buildUrl: (clientId: string) => string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<{ data: T | null; status: number }> {
  const timeoutMs = options.timeoutMs ?? 2800;
  let clientId = await getSoundCloudClientId({ signal: options.signal });
  if (!clientId) return { data: null, status: 0 };

  let lastStatus = 0;

  for (let attempt = 0; attempt < 2; attempt++) {
    const { signal: timedSignal, cleanup } = createTimedSignal(timeoutMs, options.signal);
    try {
      const res = await fetch(buildUrl(clientId), {
        headers: {
          'User-Agent': DESKTOP_UA,
          Accept: 'application/json',
          Origin: SC_HOME_URL,
          Referer: `${SC_HOME_URL}/`,
        },
        signal: timedSignal,
      });

      lastStatus = res.status;

      if ((res.status === 401 || res.status === 403) && attempt === 0) {
        try {
          await res.body?.cancel();
        } catch {}
        invalidateSoundCloudClientId();
        const refreshed = await getSoundCloudClientId({
          forceRefresh: true,
          signal: options.signal,
        });
        if (!refreshed || refreshed === clientId) {
          return { data: null, status: lastStatus };
        }
        clientId = refreshed;
        continue;
      }

      if (res.status === 429 && attempt === 0 && !options.signal?.aborted) {
        try {
          await res.body?.cancel();
        } catch {}
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 700);
          options.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true }
          );
        });
        if (options.signal?.aborted) {
          return { data: null, status: 429 };
        }
        continue;
      }

      if (!res.ok) {
        try {
          await res.body?.cancel();
        } catch {}
        return { data: null, status: lastStatus };
      }

      return { data: (await res.json()) as T, status: res.status };
    } catch {
      return { data: null, status: lastStatus };
    } finally {
      cleanup();
    }
  }

  return { data: null, status: lastStatus };
}

async function scApiFetchJson<T>(
  buildUrl: (clientId: string) => string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<T | null> {
  const res = await scApiFetchJsonDetailed<T>(buildUrl, options);
  return res.data;
}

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
 * Validate & extract a public https SoundCloud URL (supports soundcloud.com, m.soundcloud.com, on.soundcloud.com).
 */
export function extractSoundCloudUrl(raw: string): string | null {
  const trimmed = (raw || '').trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password || parsed.port) return null;
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_SC_HOSTS.has(host)) return null;
    if (parsed.pathname === '/' || parsed.pathname.trim().length < 2) return null;
    parsed.protocol = 'https:';
    return parsed.toString();
  } catch {
    return null;
  }
}

function validateHttpsScHost(raw: string, allowed: Set<string>): URL | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password || parsed.port) return null;
    if (!allowed.has(parsed.hostname.toLowerCase())) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function expandSoundCloudShortUrl(
  rawUrl: string,
  options?: { timeoutMs?: number; signal?: AbortSignal }
): Promise<string | null> {
  const initialStr = extractSoundCloudUrl(rawUrl);
  if (!initialStr) return null;
  let current = validateHttpsScHost(initialStr, ALLOWED_SC_HOSTS);
  if (!current) return null;

  if (current.hostname.toLowerCase() === 'on.soundcloud.com') {
    let hops = 0;
    while (hops < 3) {
      const { signal: timedSignal, cleanup } = createTimedSignal(
        options?.timeoutMs ?? 4500,
        options?.signal
      );
      try {
        const res = await fetch(current.toString(), {
          method: 'GET',
          redirect: 'manual',
          headers: { 'User-Agent': DESKTOP_UA },
          signal: timedSignal,
        });
        const location = res.headers.get('location');
        try {
          await res.body?.cancel();
        } catch {}
        if (res.status >= 300 && res.status < 400 && location) {
          const nextRaw = new URL(location, current).toString();
          const nextVerified = validateHttpsScHost(nextRaw, ALLOWED_SC_HOSTS);
          if (!nextVerified) return null;
          current = nextVerified;
          hops += 1;
          if (RESOLVED_SC_HOSTS.has(current.hostname.toLowerCase())) break;
          continue;
        }
        break;
      } catch {
        return null;
      } finally {
        cleanup();
      }
    }
    const finalVerified = validateHttpsScHost(current.toString(), RESOLVED_SC_HOSTS);
    if (!finalVerified) return null;
    current = finalVerified;
  }

  for (const key of Array.from(current.searchParams.keys())) {
    if (
      key.startsWith('utm_') ||
      key === 'si' ||
      key === 'ref' ||
      key === 'in_system_playlist'
    ) {
      current.searchParams.delete(key);
    }
  }
  return current.toString();
}

const MAX_SOUNDCLOUD_PLAYLIST_TRACKS = 500;

async function fetchSoundCloudTracksByIds(
  ids: string[],
  options?: { timeoutMs?: number; signal?: AbortSignal }
): Promise<RawSoundCloudTrack[]> {
  const cleanIds = Array.from(new Set(ids.filter(isValidSoundCloudTrackId))).slice(
    0,
    MAX_SOUNDCLOUD_PLAYLIST_TRACKS
  );
  if (cleanIds.length === 0) return [];

  const results: RawSoundCloudTrack[] = [];
  for (let i = 0; i < cleanIds.length; i += 50) {
    if (options?.signal?.aborted) break;
    if (i >= 100) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 80);
        options?.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
      });
      if (options?.signal?.aborted) break;
    }
    const chunk = cleanIds.slice(i, i + 50);
    const batch = await scApiFetchJson<RawSoundCloudTrack[]>(
      (clientId) =>
        `${SC_API_BASE}/tracks?ids=${encodeURIComponent(chunk.join(','))}&client_id=${encodeURIComponent(
          clientId
        )}`,
      { timeoutMs: options?.timeoutMs ?? 4000, signal: options?.signal }
    );
    if (Array.isArray(batch)) {
      results.push(...batch);
    }
  }
  return results;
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
      lruSet(state.resolveUrlCache, expanded, resource, URL_RESOLVE_CACHE_TTL_MS, URL_RESOLVE_CACHE_MAX);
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
      lruSet(state.resolveUrlCache, expanded, resource, URL_RESOLVE_CACHE_TTL_MS, URL_RESOLVE_CACHE_MAX);
      return resource;
    }
    return null;
  }

  if (resolved.kind === 'playlist' && Array.isArray(resolved.tracks)) {
    const rawItems = resolved.tracks.slice(0, MAX_SOUNDCLOUD_PLAYLIST_TRACKS);
    const stubIds: string[] = [];
    for (const item of rawItems) {
      const hasMedia = Array.isArray(item?.media?.transcodings) && item.media.transcodings.length > 0;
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
    lruSet(state.resolveUrlCache, expanded, resource, URL_RESOLVE_CACHE_TTL_MS, URL_RESOLVE_CACHE_MAX);
    return resource;
  }

  return null;
}

export function invalidateSoundCloudStream(trackId: string): void {
  const cleanId = (trackId || '').trim();
  if (!cleanId) return;
  const state = getScState();
  state.streamCache.delete(cleanId);
  state.metaCache.delete(cleanId);
}

export function getCachedSoundCloudDurationSec(trackId: string): number {
  const cleanId = (trackId || '').trim();
  if (!cleanId) return 0;
  const state = getScState();
  const streamHit = lruGet(state.streamCache, cleanId);
  if (streamHit && streamHit.durationSec > 0) return streamHit.durationSec;
  const metaHit = lruGet(state.metaCache, cleanId);
  if (metaHit && metaHit.durationSec > 0) return metaHit.durationSec;
  return 0;
}

/**
 * Resolve a playable SoundCloud CDN audio URL using ranked transcoding priority
 * (progressive MP3 -> HLS AAC 160k -> HLS MP3 -> HLS AAC/MP4 -> HLS OGG),
 * automatically stepping through fallback transcodings if one returns 404/invalid.
 */
export async function resolveSoundCloudStream(
  trackId: string,
  options?: { signal?: AbortSignal; bypassCache?: boolean }
): Promise<ResolvedSoundCloudStream | null> {
  const cleanId = (trackId || '').trim();
  if (!isValidSoundCloudTrackId(cleanId)) return null;

  const state = getScState();
  if (!options?.bypassCache) {
    const cachedStream = lruGet(state.streamCache, cleanId);
    if (cachedStream) {
      return { ...cachedStream, cached: true };
    }
  }

  const fetchFreshMeta = async (): Promise<SoundCloudCachedMeta | null> => {
    const trackRes = await scApiFetchJsonDetailed<RawSoundCloudTrack>(
      (clientId) =>
        `${SC_API_BASE}/tracks/${encodeURIComponent(cleanId)}?client_id=${encodeURIComponent(
          clientId
        )}`,
      { timeoutMs: 3500, signal: options?.signal }
    );
    if (!trackRes.data) {
      console.warn(`[SC RESOLVER] Track metadata fetch failed for ${cleanId} (status=${trackRes.status})`);
      return null;
    }
    if (isSoundCloudGoPlusSnipOrInvalid(trackRes.data)) {
      console.warn(
        `[SC RESOLVER] Track ${cleanId} rejected as Go+ SNIP/unstreamable (policy=${trackRes.data.policy || '?'}, streamable=${String(trackRes.data.streamable)})`
      );
      return null;
    }
    cacheTrackMetaFromRaw(trackRes.data);
    return lruGet(state.metaCache, cleanId);
  };

  const tryMetaTranscodings = async (
    meta: SoundCloudCachedMeta
  ): Promise<ResolvedSoundCloudStream | null> => {
    const ranked = rankSoundCloudTranscodings(meta.transcodings);
    if (ranked.length === 0) {
      console.warn(`[SC RESOLVER] No supported transcodings for ${cleanId}`);
      return null;
    }

    for (const candidate of ranked) {
      if (options?.signal?.aborted) return null;
      const protoRaw = (candidate.format?.protocol || '').trim().toLowerCase();
      const mimeRaw = (candidate.format?.mime_type || 'audio/mpeg').trim();
      const preset = (candidate.preset || '').trim() || undefined;

      const transcodingRes = await scApiFetchJsonDetailed<{ url?: string }>(
        (clientId) => {
          const u = new URL(candidate.url);
          u.searchParams.set('client_id', clientId);
          if (meta.trackAuthorization) {
            u.searchParams.set('track_authorization', meta.trackAuthorization);
          }
          return u.toString();
        },
        { timeoutMs: 3500, signal: options?.signal }
      );

      const mediaUrl =
        typeof transcodingRes.data?.url === 'string' ? transcodingRes.data.url.trim() : '';
      if (mediaUrl.startsWith('https://')) {
        const protocol: 'progressive' | 'hls' = protoRaw === 'progressive' ? 'progressive' : 'hls';
        const baseMime = mimeRaw.split(';')[0].trim().toLowerCase();
        const mimeType = baseMime.startsWith('audio/') ? baseMime : 'audio/mpeg';

        const resolved: ResolvedSoundCloudStream = {
          url: mediaUrl,
          protocol,
          mimeType,
          ...(preset ? { preset } : {}),
          durationSec: meta.durationSec,
          isHls: protocol === 'hls',
        };
        lruSet(state.streamCache, cleanId, resolved, STREAM_CACHE_TTL_MS, STREAM_CACHE_MAX);
        return resolved;
      }

      console.warn(
        `[SC RESOLVER] Transcoding failed for ${cleanId} (status=${transcodingRes.status}, protocol=${protoRaw || '?'}, mime=${mimeRaw || '?'}, preset=${preset || '?'})`
      );
    }

    return null;
  };

  let usedCachedMeta = false;
  let meta = options?.bypassCache ? null : lruGet(state.metaCache, cleanId);
  if (meta) {
    usedCachedMeta = true;
  } else {
    meta = await fetchFreshMeta();
  }

  if (!meta || meta.transcodings.length === 0) return null;

  const firstAttempt = await tryMetaTranscodings(meta);
  if (firstAttempt) return firstAttempt;

  // If cached meta failed across all transcodings (e.g. expired track_authorization), refresh metadata once
  if (usedCachedMeta && !options?.signal?.aborted) {
    state.metaCache.delete(cleanId);
    const freshMeta = await fetchFreshMeta();
    if (freshMeta) {
      const retryAttempt = await tryMetaTranscodings(freshMeta);
      if (retryAttempt) return retryAttempt;
    }
  }

  console.warn(`[SC RESOLVER] All transcodings exhausted for ${cleanId}`);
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
  const query = cleanArtist && cleanTitle ? `${cleanArtist} ${cleanTitle}` : cleanTitle || cleanArtist;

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

const SC_GENERIC_ARTIST_RE =
  /^(?:soundcloud\s*artist|youtube\s*(?:audio|artist|music)?|unknown(?:\s*artist)?|various\s*artists?|audius\s*creator|release)$/i;

const SC_OFFICIAL_SUFFIXES = [
  'official',
  'music',
  'records',
  'beats',
  'sound',
  'sounds',
  'archive',
  'tv',
  'vevo',
];

function formatCompactCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '0';
  if (count >= 1_000_000) {
    const val = (count / 1_000_000).toFixed(count >= 10_000_000 ? 0 : 1);
    return `${val.replace(/\.0$/, '')}M`;
  }
  if (count >= 1_000) {
    const val = (count / 1_000).toFixed(count >= 100_000 ? 0 : 1);
    return `${val.replace(/\.0$/, '')}K`;
  }
  return String(Math.round(count));
}

function normalizeScArtistCompare(raw: string): string {
  return (raw || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s*-\s*topic$/i, '')
    .replace(/\s*vevo$/i, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeScArtistSlug(raw: string): string {
  return normalizeScArtistCompare(raw).replace(/\s+/g, '');
}

function extractPermalinkSlug(permalinkOrUrl?: string | null): string {
  if (!permalinkOrUrl || typeof permalinkOrUrl !== 'string') return '';
  const trimmed = permalinkOrUrl.trim();
  if (!trimmed) return '';
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const u = new URL(trimmed);
      const firstSeg = u.pathname.split('/').filter(Boolean)[0] || '';
      return normalizeScArtistSlug(decodeURIComponent(firstSeg));
    }
  } catch {
    // fallback to plain text slug normalization
  }
  return normalizeScArtistSlug(trimmed);
}

/**
 * Strict SoundCloud artist name matcher (normalizes yo -> e, punctuation, and case).
 * Prevents blindly accepting candidates[0] when searching SoundCloud users by artist name.
 */
export function isStrictSoundCloudArtistNameMatch(
  requestedName: string,
  candidateName?: string | null,
  candidatePermalink?: string | null
): boolean {
  const cleanReq = cleanText(requestedName);
  if (!cleanReq || SC_GENERIC_ARTIST_RE.test(cleanReq)) return false;

  const reqNorm = normalizeScArtistCompare(cleanReq);
  const reqSlug = normalizeScArtistSlug(cleanReq);
  if (!reqNorm || !reqSlug) return false;

  const candNorm = normalizeScArtistCompare(candidateName || '');
  const candSlug = normalizeScArtistSlug(candidateName || '');
  const permSlug = extractPermalinkSlug(candidatePermalink);

  if (candNorm && reqNorm === candNorm) return true;
  if (reqSlug.length >= 2 && candSlug && reqSlug === candSlug) return true;
  if (reqSlug.length >= 3 && permSlug && reqSlug === permSlug) return true;

  if (candNorm) {
    for (const suffix of SC_OFFICIAL_SUFFIXES) {
      if (candNorm === `${reqNorm} ${suffix}`) return true;
      if (reqSlug.length >= 3 && candSlug === `${reqSlug}${suffix}`) return true;
    }
  }
  if (reqSlug.length >= 3 && permSlug) {
    for (const suffix of SC_OFFICIAL_SUFFIXES) {
      if (permSlug === `${reqSlug}${suffix}`) return true;
    }
  }

  return false;
}

export function classifySoundCloudSetKind(
  raw: Pick<RawSoundCloudPlaylist, 'is_album' | 'set_type'> | null | undefined
): 'album' | 'playlist' {
  if (!raw) return 'playlist';
  if (raw.is_album === true) return 'album';
  const setType = typeof raw.set_type === 'string' ? raw.set_type.trim().toLowerCase() : '';
  if (setType === 'album' || setType === 'ep' || setType === 'single' || setType === 'compilation') {
    return 'album';
  }
  return 'playlist';
}

/**
 * Pure helper hydrating SoundCloud playlist track arrays where items after #5 may be ID-only stubs.
 */
export function hydrateSoundCloudPlaylistTracks(
  rawItems: RawSoundCloudTrack[],
  hydratedById: Map<string, RawSoundCloudTrack>,
  options?: { allowCatalogFallback?: boolean }
): { tracks: SoundCloudNormalizedTrack[]; snipTracks: SoundCloudSnipEntry[] } {
  const tracks: SoundCloudNormalizedTrack[] = [];
  const snipTracks: SoundCloudSnipEntry[] = [];
  const seenTrackIds = new Set<string>();
  const allowCatalogFallback = Boolean(options?.allowCatalogFallback);

  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const idStr = item.id !== undefined && item.id !== null ? String(item.id).trim() : '';
    const hasFullMedia =
      Boolean(item.title) &&
      Array.isArray(item.media?.transcodings) &&
      item.media.transcodings.length > 0;
    const fullRaw = hasFullMedia ? item : idStr ? hydratedById.get(idStr) || item : item;
    if (!fullRaw) continue;

    const normalized = normalizeSoundCloudTrack(fullRaw, { allowCatalogFallback });
    if (normalized) {
      if (!seenTrackIds.has(normalized.id)) {
        seenTrackIds.add(normalized.id);
        tracks.push(normalized);
      }
    } else {
      const snip = toSnipEntry(fullRaw);
      if (snip && (!snip.scTrackId || !seenTrackIds.has(`snip-${snip.scTrackId}`))) {
        if (snip.scTrackId) seenTrackIds.add(`snip-${snip.scTrackId}`);
        snipTracks.push(snip);
      }
    }
  }

  return { tracks, snipTracks };
}

export function parseSoundCloudNumericId(
  raw: string | undefined | null,
  prefix: 'sc-user-' | 'sc-pl-'
): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;
  if (trimmed.startsWith(prefix)) {
    const rest = trimmed.slice(prefix.length).trim();
    return /^\d{3,16}$/.test(rest) ? rest : null;
  }
  return /^\d{3,16}$/.test(trimmed) ? trimmed : null;
}

function extractScYear(raw: {
  release_date?: string | null;
  display_date?: string | null;
  created_at?: string | null;
}): string | undefined {
  const src = raw.release_date || raw.display_date || raw.created_at || '';
  const m = String(src).match(/\b(19\d{2}|20\d{2})\b/);
  return m?.[1];
}

function normalizeSoundCloudUserSummary(raw: RawSoundCloudUser): SoundCloudUserSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const uid = raw.id !== undefined && raw.id !== null ? String(raw.id).trim() : '';
  if (!/^\d{3,16}$/.test(uid)) return null;
  const name = cleanText(raw.username) || cleanText(raw.full_name);
  if (!name) return null;

  const followersCount =
    typeof raw.followers_count === 'number' && Number.isFinite(raw.followers_count)
      ? Math.max(0, Math.round(raw.followers_count))
      : 0;
  const trackCount =
    typeof raw.track_count === 'number' && Number.isFinite(raw.track_count)
      ? Math.max(0, Math.round(raw.track_count))
      : 0;
  const verified = Boolean(raw.verified || raw.badges?.verified);
  const avatarUrl = upgradeSoundCloudArtworkUrl(raw.avatar_url);
  const rawBanner = raw.visuals?.visuals?.[0]?.visual_url;
  const bannerUrl =
    typeof rawBanner === 'string' && rawBanner.startsWith('http')
      ? rawBanner.replace(/^http:\/\//i, 'https://')
      : undefined;
  const permalinkUrl =
    typeof raw.permalink_url === 'string' && raw.permalink_url.startsWith('https://')
      ? raw.permalink_url
      : undefined;

  const subscribers =
    followersCount > 0
      ? `${formatCompactCount(followersCount)} followers`
      : trackCount > 0
      ? `${trackCount} tracks`
      : undefined;

  return {
    id: `sc-user-${uid}`,
    scUserId: uid,
    name,
    ...(avatarUrl ? { avatarUrl } : {}),
    ...(bannerUrl ? { bannerUrl } : {}),
    ...(subscribers ? { subscribers } : {}),
    followersCount,
    trackCount,
    verified,
    ...(permalinkUrl ? { permalinkUrl } : {}),
    source: 'soundcloud',
  };
}

function normalizeSoundCloudPlaylistSummary(
  raw: RawSoundCloudPlaylist
): SoundCloudPlaylistSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const pid = raw.id !== undefined && raw.id !== null ? String(raw.id).trim() : '';
  if (!/^\d{3,16}$/.test(pid)) return null;
  const title = cleanText(raw.title);
  if (!title) return null;

  const trackCount =
    typeof raw.track_count === 'number' && Number.isFinite(raw.track_count)
      ? Math.max(0, Math.round(raw.track_count))
      : Array.isArray(raw.tracks)
      ? raw.tracks.length
      : 0;
  if (trackCount <= 0) return null;

  const author = cleanText(raw.user?.username) || cleanText(raw.user?.full_name) || 'SoundCloud';
  const rawAuthorId =
    raw.user?.id !== undefined && raw.user?.id !== null ? String(raw.user.id).trim() : '';
  const authorId = /^\d{3,16}$/.test(rawAuthorId) ? `sc-user-${rawAuthorId}` : undefined;
  const authorUrl =
    typeof raw.user?.permalink_url === 'string' && raw.user.permalink_url.startsWith('https://')
      ? raw.user.permalink_url
      : undefined;
  const firstTrackArt = Array.isArray(raw.tracks)
    ? raw.tracks.find((t) => typeof t?.artwork_url === 'string' && t.artwork_url)?.artwork_url
    : undefined;
  const coverUrl =
    upgradeSoundCloudArtworkUrl(raw.artwork_url) ||
    upgradeSoundCloudArtworkUrl(firstTrackArt) ||
    upgradeSoundCloudArtworkUrl(raw.user?.avatar_url);
  const permalinkUrl =
    typeof raw.permalink_url === 'string' && raw.permalink_url.startsWith('https://')
      ? raw.permalink_url
      : undefined;
  const year = extractScYear(raw);
  const isAlbum = classifySoundCloudSetKind(raw) === 'album';
  const setType = cleanText(raw.set_type) || undefined;

  return {
    id: `sc-pl-${pid}`,
    scPlaylistId: pid,
    title,
    author,
    ...(authorId ? { authorId } : {}),
    ...(authorUrl ? { authorUrl } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    itemCount: `${trackCount} tracks`,
    trackCount,
    ...(year ? { year } : {}),
    isAlbum,
    ...(setType ? { setType } : {}),
    ...(permalinkUrl ? { permalinkUrl } : {}),
    source: 'soundcloud',
  };
}

function toSoundCloudReleaseCard(raw: RawSoundCloudPlaylist): SoundCloudReleaseCard | null {
  const summary = normalizeSoundCloudPlaylistSummary(raw);
  if (!summary) return null;
  const kindLabel = summary.isAlbum
    ? summary.setType && summary.setType.toLowerCase() === 'ep'
      ? 'EP'
      : 'Album'
    : 'Playlist';
  const subtitleParts = [kindLabel, summary.year, `${summary.trackCount} tracks`].filter(Boolean);
  return {
    id: summary.id,
    title: summary.title,
    ...(summary.year ? { year: summary.year } : {}),
    ...(summary.coverUrl ? { coverUrl: summary.coverUrl } : {}),
    subtitle: subtitleParts.join(' · '),
    source: 'soundcloud',
    ...(summary.permalinkUrl ? { permalinkUrl: summary.permalinkUrl } : {}),
    trackCount: summary.trackCount,
  };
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
 * Fetch a full SoundCloud artist profile (header, top tracks, all tracks, albums/EPs,
 * playlists/sets, and related artists) via parallel SoundCloud v2 HTTP calls (zero yt-dlp).
 */
export async function fetchSoundCloudArtistProfile(params: {
  scUserId?: string;
  permalinkUrl?: string;
  name?: string;
  signal?: AbortSignal;
}): Promise<SoundCloudArtistProfile | null> {
  const state = getScState();
  const numericId = parseSoundCloudNumericId(params.scUserId, 'sc-user-');
  const validUrl = params.permalinkUrl ? extractSoundCloudUrl(params.permalinkUrl) : null;
  const cleanName = cleanText(params.name);

  const cacheKeys: string[] = [];
  if (numericId) cacheKeys.push(`id:${numericId}`);
  if (validUrl) cacheKeys.push(`url:${validUrl.toLowerCase()}`);
  if (cleanName) cacheKeys.push(`name:${normalizeScArtistCompare(cleanName)}`);

  for (const key of cacheKeys) {
    const hit = lruGet(state.artistProfileCache, key);
    if (hit) return hit;
  }

  let rawUser: RawSoundCloudUser | null = null;

  if (numericId) {
    rawUser = await scApiFetchJson<RawSoundCloudUser>(
      (clientId) =>
        `${SC_API_BASE}/users/${encodeURIComponent(numericId)}?client_id=${encodeURIComponent(
          clientId
        )}`,
      { timeoutMs: 2800, signal: params.signal }
    );
  } else if (validUrl) {
    const expanded = await expandSoundCloudShortUrl(validUrl, {
      timeoutMs: 2500,
      signal: params.signal,
    });
    if (expanded) {
      const resolved = await scApiFetchJson<RawSoundCloudUser>(
        (clientId) =>
          `${SC_API_BASE}/resolve?url=${encodeURIComponent(expanded)}&client_id=${encodeURIComponent(
            clientId
          )}`,
        { timeoutMs: 2800, signal: params.signal }
      );
      if (resolved && resolved.kind === 'user') {
        rawUser = resolved;
      }
    }
  }

  if (!rawUser && cleanName) {
    const searchRes = await scApiFetchJson<{ collection?: RawSoundCloudUser[] }>(
      (clientId) =>
        `${SC_API_BASE}/search/users?q=${encodeURIComponent(cleanName)}&client_id=${encodeURIComponent(
          clientId
        )}&limit=8&linked_partitioning=1`,
      { timeoutMs: 2500, signal: params.signal }
    );
    const candidates = Array.isArray(searchRes?.collection) ? searchRes.collection : [];
    const strictMatches = candidates.filter((u) =>
      isStrictSoundCloudArtistNameMatch(cleanName, u?.username, u?.permalink || u?.permalink_url)
    );
    if (strictMatches.length > 0) {
      strictMatches.sort((a, b) => {
        const aScore =
          (a.verified || a.badges?.verified ? 1_000_000 : 0) +
          (Number(a.followers_count) || 0) +
          (Number(a.track_count) || 0) * 10;
        const bScore =
          (b.verified || b.badges?.verified ? 1_000_000 : 0) +
          (Number(b.followers_count) || 0) +
          (Number(b.track_count) || 0) * 10;
        return bScore - aScore;
      });
      rawUser = strictMatches[0];
    }
  }

  const userSummary = rawUser ? normalizeSoundCloudUserSummary(rawUser) : null;
  if (!userSummary) return null;

  const uid = userSummary.scUserId;
  const cachedByUid = lruGet(state.artistProfileCache, `id:${uid}`);
  if (cachedByUid) {
    for (const key of cacheKeys) {
      lruSet(state.artistProfileCache, key, cachedByUid, ARTIST_PROFILE_CACHE_TTL_MS, ARTIST_PROFILE_CACHE_MAX);
    }
    return cachedByUid;
  }

  const [tracksRes, topTracksRes, playlistsRes, relatedRes] = await Promise.allSettled([
    scApiFetchJson<{ collection?: RawSoundCloudTrack[] }>(
      (clientId) =>
        `${SC_API_BASE}/users/${uid}/tracks?client_id=${encodeURIComponent(
          clientId
        )}&limit=40&linked_partitioning=1`,
      { timeoutMs: 2800, signal: params.signal }
    ),
    scApiFetchJson<{ collection?: RawSoundCloudTrack[] }>(
      (clientId) =>
        `${SC_API_BASE}/users/${uid}/toptracks?client_id=${encodeURIComponent(
          clientId
        )}&limit=20&linked_partitioning=1`,
      { timeoutMs: 2800, signal: params.signal }
    ),
    scApiFetchJson<{ collection?: RawSoundCloudPlaylist[] }>(
      (clientId) =>
        `${SC_API_BASE}/users/${uid}/playlists?client_id=${encodeURIComponent(
          clientId
        )}&limit=25&linked_partitioning=1`,
      { timeoutMs: 2800, signal: params.signal }
    ),
    scApiFetchJson<{ collection?: RawSoundCloudUser[] }>(
      (clientId) =>
        `${SC_API_BASE}/users/${uid}/relatedartists?client_id=${encodeURIComponent(
          clientId
        )}&limit=10&linked_partitioning=1`,
      { timeoutMs: 2500, signal: params.signal }
    ),
  ]);

  const rawAllTracks =
    tracksRes.status === 'fulfilled' && Array.isArray(tracksRes.value?.collection)
      ? tracksRes.value.collection
      : [];
  const rawTopTracks =
    topTracksRes.status === 'fulfilled' && Array.isArray(topTracksRes.value?.collection)
      ? topTracksRes.value.collection
      : [];
  let rawSets =
    playlistsRes.status === 'fulfilled' && Array.isArray(playlistsRes.value?.collection)
      ? playlistsRes.value.collection
      : [];
  const rawRelated =
    relatedRes.status === 'fulfilled' && Array.isArray(relatedRes.value?.collection)
      ? relatedRes.value.collection
      : [];

  // Fallback when /users/:id/playlists returns empty: check split /albums and /playlists_without_albums
  if (rawSets.length === 0 && !params.signal?.aborted) {
    const [albumsFallback, plFallback] = await Promise.allSettled([
      scApiFetchJson<{ collection?: RawSoundCloudPlaylist[] }>(
        (clientId) =>
          `${SC_API_BASE}/users/${uid}/albums?client_id=${encodeURIComponent(
            clientId
          )}&limit=15&linked_partitioning=1`,
        { timeoutMs: 2000, signal: params.signal }
      ),
      scApiFetchJson<{ collection?: RawSoundCloudPlaylist[] }>(
        (clientId) =>
          `${SC_API_BASE}/users/${uid}/playlists_without_albums?client_id=${encodeURIComponent(
            clientId
          )}&limit=15&linked_partitioning=1`,
        { timeoutMs: 2000, signal: params.signal }
      ),
    ]);
    const extraAlbums =
      albumsFallback.status === 'fulfilled' && Array.isArray(albumsFallback.value?.collection)
        ? albumsFallback.value.collection.map((a) => ({ ...a, is_album: true }))
        : [];
    const extraPlaylists =
      plFallback.status === 'fulfilled' && Array.isArray(plFallback.value?.collection)
        ? plFallback.value.collection
        : [];
    rawSets = [...extraAlbums, ...extraPlaylists];
  }

  const normalizeList = (items: RawSoundCloudTrack[], maxCount: number): SoundCloudNormalizedTrack[] => {
    const out: SoundCloudNormalizedTrack[] = [];
    const seen = new Set<string>();
    for (const raw of items) {
      const norm = normalizeSoundCloudTrack(raw, { allowCatalogFallback: true });
      if (!norm || seen.has(norm.id)) continue;
      // Ensure artist profile tracks carry this verified artistId & artistUrl when artist matches
      const enriched: SoundCloudNormalizedTrack = {
        ...norm,
        artistId: norm.artistId || userSummary.id,
        artistUrl: norm.artistUrl || userSummary.permalinkUrl,
      };
      seen.add(enriched.id);
      out.push(enriched);
      if (out.length >= maxCount) break;
    }
    return out;
  };

  const recentTracks = normalizeList(rawAllTracks, 40);
  const explicitTop = normalizeList(rawTopTracks, 20);

  let topTracks =
    explicitTop.length > 0
      ? explicitTop
      : [...recentTracks]
          .sort((a, b) => (b.playbackCount || 0) - (a.playbackCount || 0))
          .slice(0, 15);

  // Merge allTracks keeping top tracks first then remaining recent tracks (up to 40)
  const allTracksMap = new Map<string, SoundCloudNormalizedTrack>();
  for (const t of topTracks) allTracksMap.set(t.id, t);
  for (const t of recentTracks) {
    if (!allTracksMap.has(t.id)) allTracksMap.set(t.id, t);
  }
  let allTracks = Array.from(allTracksMap.values()).slice(0, 40);

  const albums: SoundCloudReleaseCard[] = [];
  const playlists: SoundCloudReleaseCard[] = [];
  const seenSets = new Set<string>();
  for (const rawSet of rawSets) {
    const card = toSoundCloudReleaseCard(rawSet);
    if (!card || seenSets.has(card.id)) continue;
    seenSets.add(card.id);
    if (classifySoundCloudSetKind(rawSet) === 'album') {
      albums.push(card);
    } else {
      playlists.push(card);
    }
  }

  // Fallback for label/classical SoundCloud pages where /tracks & /toptracks are empty
  // yet the artist has non-empty albums/playlists: pull tracks from the first release (1 fast call).
  if (topTracks.length === 0 && allTracks.length === 0 && !params.signal?.aborted) {
    const firstRelease = albums[0] || playlists[0];
    if (firstRelease) {
      const releaseDetail = await fetchSoundCloudPlaylistByIdOrUrl(firstRelease.id, {
        timeoutMs: 2200,
        signal: params.signal,
        fallbackUrl: firstRelease.permalinkUrl,
      }).catch(() => null);
      if (releaseDetail && releaseDetail.tracks.length > 0) {
        const releaseTracks = releaseDetail.tracks.map((tr) => ({
          ...tr,
          artistId: tr.artistId || userSummary.id,
          artistUrl: tr.artistUrl || userSummary.permalinkUrl,
        }));
        topTracks = releaseTracks.slice(0, 15);
        allTracks = releaseTracks.slice(0, 40);
      }
    }
  }

  const relatedArtists: SoundCloudUserSummary[] = [];
  const seenRel = new Set<string>([userSummary.id]);
  for (const rel of rawRelated) {
    const normRel = normalizeSoundCloudUserSummary(rel);
    if (!normRel || seenRel.has(normRel.id)) continue;
    seenRel.add(normRel.id);
    relatedArtists.push(normRel);
    if (relatedArtists.length >= 10) break;
  }

  const description = cleanText(rawUser?.description || '').slice(0, 500) || undefined;
  const profile: SoundCloudArtistProfile = {
    id: userSummary.id,
    scUserId: userSummary.scUserId,
    name: userSummary.name,
    ...(description ? { description } : {}),
    ...(userSummary.avatarUrl ? { avatarUrl: userSummary.avatarUrl } : {}),
    ...(userSummary.bannerUrl ? { bannerUrl: userSummary.bannerUrl } : {}),
    ...(userSummary.subscribers ? { subscribers: userSummary.subscribers } : {}),
    followersCount: userSummary.followersCount,
    trackCount: userSummary.trackCount,
    verified: userSummary.verified,
    ...(userSummary.permalinkUrl ? { permalinkUrl: userSummary.permalinkUrl } : {}),
    source: 'soundcloud',
    topTracks,
    allTracks,
    albums: albums.slice(0, 20),
    playlists: playlists.slice(0, 20),
    relatedArtists,
  };

  lruSet(
    state.artistProfileCache,
    `id:${uid}`,
    profile,
    ARTIST_PROFILE_CACHE_TTL_MS,
    ARTIST_PROFILE_CACHE_MAX
  );
  for (const key of cacheKeys) {
    lruSet(
      state.artistProfileCache,
      key,
      profile,
      ARTIST_PROFILE_CACHE_TTL_MS,
      ARTIST_PROFILE_CACHE_MAX
    );
  }
  return profile;
}

/**
 * Fetch a full SoundCloud playlist / album / set by `sc-pl-<id>`, numeric ID, or SoundCloud URL.
 * Hydrates stub tracks beyond #5 via `/tracks?ids=...` in batches of 50 (zero yt-dlp).
 */
export async function fetchSoundCloudPlaylistByIdOrUrl(
  idOrUrl: string,
  options?: { timeoutMs?: number; signal?: AbortSignal; fallbackUrl?: string }
): Promise<SoundCloudPlaylistDetail | null> {
  const input = (idOrUrl || '').trim();
  if (!input) return null;

  const state = getScState();
  const numericId = parseSoundCloudNumericId(input, 'sc-pl-');
  const scUrl = !numericId ? extractSoundCloudUrl(input) : null;
  const fallbackScUrl = options?.fallbackUrl ? extractSoundCloudUrl(options.fallbackUrl) : null;
  if (!numericId && !scUrl) return null;

  const cacheKey = numericId ? `id:${numericId}` : `url:${scUrl!.toLowerCase()}`;
  const cached = lruGet(state.playlistDetailCache, cacheKey);
  if (cached) return cached;

  const timeoutMs = Math.min(3500, Math.max(800, options?.timeoutMs ?? 3000));
  let rawPlaylist: RawSoundCloudPlaylist | null = null;

  const resolvePlaylistByUrl = async (urlToResolve: string): Promise<RawSoundCloudPlaylist | null> => {
    const expanded = await expandSoundCloudShortUrl(urlToResolve, {
      timeoutMs: 2500,
      signal: options?.signal,
    });
    if (!expanded) return null;
    const resolved = await scApiFetchJson<RawSoundCloudPlaylist>(
      (clientId) =>
        `${SC_API_BASE}/resolve?url=${encodeURIComponent(expanded)}&client_id=${encodeURIComponent(
          clientId
        )}`,
      { timeoutMs, signal: options?.signal }
    );
    return resolved && resolved.kind === 'playlist' ? resolved : null;
  };

  if (numericId) {
    rawPlaylist = await scApiFetchJson<RawSoundCloudPlaylist>(
      (clientId) =>
        `${SC_API_BASE}/playlists/${encodeURIComponent(numericId)}?representation=full&client_id=${encodeURIComponent(
          clientId
        )}`,
      { timeoutMs, signal: options?.signal }
    );
    // Fallback to /resolve?url= if direct /playlists/:id failed or returned empty tracklist
    const hasTracks = Array.isArray(rawPlaylist?.tracks) && rawPlaylist.tracks.length > 0;
    const resolveTargetUrl =
      fallbackScUrl ||
      (typeof rawPlaylist?.permalink_url === 'string' && rawPlaylist.permalink_url.startsWith('https://')
        ? rawPlaylist.permalink_url
        : null);
    if (!hasTracks && resolveTargetUrl && !options?.signal?.aborted) {
      const resolvedFallback = await resolvePlaylistByUrl(resolveTargetUrl);
      if (resolvedFallback && Array.isArray(resolvedFallback.tracks) && resolvedFallback.tracks.length > 0) {
        rawPlaylist = resolvedFallback;
      } else if (!rawPlaylist && resolvedFallback) {
        rawPlaylist = resolvedFallback;
      }
    }
  } else if (scUrl) {
    rawPlaylist = await resolvePlaylistByUrl(scUrl);
  }

  if (!rawPlaylist) return null;

  const pid =
    rawPlaylist.id !== undefined && rawPlaylist.id !== null
      ? String(rawPlaylist.id).trim()
      : numericId || '';
  if (!/^\d{3,16}$/.test(pid)) return null;

  const rawItems = Array.isArray(rawPlaylist.tracks)
    ? rawPlaylist.tracks.slice(0, MAX_SOUNDCLOUD_PLAYLIST_TRACKS)
    : [];
  const stubIds: string[] = [];
  for (const item of rawItems) {
    const hasMedia =
      Boolean(item?.title) &&
      Array.isArray(item?.media?.transcodings) &&
      item.media.transcodings.length > 0;
    if (!hasMedia && item?.id !== undefined) {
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

  const { tracks, snipTracks } = hydrateSoundCloudPlaylistTracks(rawItems, hydratedById, {
    allowCatalogFallback: true,
  });
  const playlistTitle = cleanText(rawPlaylist.title);
  if (tracks.length === 0 && snipTracks.length === 0 && !playlistTitle) return null;

  const artist =
    cleanText(rawPlaylist.user?.username) ||
    cleanText(rawPlaylist.user?.full_name) ||
    tracks[0]?.artist ||
    'SoundCloud';
  const rawAuthorId =
    rawPlaylist.user?.id !== undefined && rawPlaylist.user?.id !== null
      ? String(rawPlaylist.user.id).trim()
      : '';
  const artistId = /^\d{3,16}$/.test(rawAuthorId) ? `sc-user-${rawAuthorId}` : undefined;
  const artistUrl =
    typeof rawPlaylist.user?.permalink_url === 'string' &&
    rawPlaylist.user.permalink_url.startsWith('https://')
      ? rawPlaylist.user.permalink_url
      : undefined;
  const coverUrl =
    upgradeSoundCloudArtworkUrl(rawPlaylist.artwork_url) ||
    tracks.find((t) => t.coverUrl)?.coverUrl ||
    snipTracks.find((t) => t.coverUrl)?.coverUrl ||
    upgradeSoundCloudArtworkUrl(rawPlaylist.user?.avatar_url);
  const permalinkUrl =
    typeof rawPlaylist.permalink_url === 'string' && rawPlaylist.permalink_url.startsWith('https://')
      ? rawPlaylist.permalink_url
      : scUrl || fallbackScUrl || undefined;
  const year = extractScYear(rawPlaylist);
  const isAlbum = classifySoundCloudSetKind(rawPlaylist) === 'album';
  const subtitleParts = [
    isAlbum ? 'Album' : 'Playlist',
    year,
    `${tracks.length} tracks`,
  ].filter(Boolean);

  const detail: SoundCloudPlaylistDetail = {
    id: `sc-pl-${pid}`,
    scPlaylistId: pid,
    title: playlistTitle || 'SoundCloud Playlist',
    artist,
    ...(artistId ? { artistId } : {}),
    ...(artistUrl ? { artistUrl } : {}),
    ...(year ? { year } : {}),
    subtitle: subtitleParts.join(' · '),
    ...(coverUrl ? { coverUrl } : {}),
    ...(permalinkUrl ? { permalinkUrl } : {}),
    isAlbum,
    source: 'soundcloud',
    tracks,
    snipTracks,
    ...(tracks.length === 0 ? { tracksUnavailable: true } : {}),
  };

  if (tracks.length > 0) {
    lruSet(
      state.playlistDetailCache,
      `id:${pid}`,
      detail,
      PLAYLIST_DETAIL_CACHE_TTL_MS,
      PLAYLIST_DETAIL_CACHE_MAX
    );
    lruSet(
      state.playlistDetailCache,
      cacheKey,
      detail,
      PLAYLIST_DETAIL_CACHE_TTL_MS,
      PLAYLIST_DETAIL_CACHE_MAX
    );
  }
  return detail;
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
