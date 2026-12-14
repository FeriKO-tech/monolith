// MONOLITH — Shared Anonymous YouTube Music Helpers & Bounded Caches
import dns from 'node:dns';
import ytSearch from 'yt-search';
import {
  cleanArtistName,
  extractCleanVideoId,
  getAnonymousInnertube,
  isTransientInnertubeSocketError,
  resetAnonymousInnertube,
  runWithAnonymousInnertubeRetry,
} from './yt-recommend';
import { generateSyntheticWaveform } from './waveformUtils';
import {
  doesTrackMatchRequestedArtists,
  isFanJunkTrackForArtist,
  isGenericArtistName,
  isMatchingArtistProfileName,
  isOfficialDistributorChannel,
  normalizeArtistForMatch,
  splitCollabArtists,
} from './artistUtils';
import { normalizeTrackDedupeKey } from './trackFilterUtils';
import { upgradeSafeBaseCoverUrl } from './coverArt';

const LIGHT_INNERTUBE_INIT_TIMEOUT_MS = 5000;

try {
  // Prevent Node.js IPv6 connection stalls on Oracle/cloud VPS instances
  dns.setDefaultResultOrder?.('ipv4first');
} catch {
  // Ignore on runtimes that do not support setDefaultResultOrder
}

export interface NormalizedTrackItem {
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
  source: 'youtube';
  bitrate: string;
  sampleRate: string;
  recommendReason?: string;
}

export interface ArtistSummary {
  id: string;
  name: string;
  subscribers?: string;
  avatarUrl?: string;
}

export interface AlbumSummary {
  id: string;
  title: string;
  artist: string;
  year?: string;
  type?: string;
  coverUrl?: string;
}

export interface PlaylistSummary {
  id: string;
  title: string;
  author?: string;
  itemCount?: string;
  coverUrl?: string;
}

export interface ArtistProfileResponse {
  id: string;
  name: string;
  description: string;
  avatarUrl?: string;
  bannerUrl?: string;
  subscribers?: string;
  topTracks: NormalizedTrackItem[];
  albums: AlbumSummary[];
  relatedArtists: ArtistSummary[];
}

export interface AlbumDetailResponse {
  id: string;
  title: string;
  artist: string;
  year?: string;
  subtitle?: string;
  coverUrl?: string;
  tracks: NormalizedTrackItem[];
}

interface TtlCacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface YtMusicHelperCacheStore {
  suggest: Map<string, TtlCacheEntry<string[]>>;
  artist: Map<string, TtlCacheEntry<ArtistProfileResponse>>;
  album: Map<string, TtlCacheEntry<AlbumDetailResponse>>;
  searchEntities: Map<
    string,
    TtlCacheEntry<{ artists: ArtistSummary[]; playlists: PlaylistSummary[] }>
  >;
}

const SUGGEST_TTL_MS = 15 * 60 * 1000;
const ARTIST_TTL_MS = 2 * 60 * 60 * 1000;
const ALBUM_TTL_MS = 2 * 60 * 60 * 1000;
const ENTITY_SEARCH_TTL_MS = 10 * 60 * 1000;

const globalHelperStore = globalThis as typeof globalThis & {
  __monolithYtMusicHelpers?: YtMusicHelperCacheStore;
};

function getHelperStore(): YtMusicHelperCacheStore {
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

function getCached<T>(map: Map<string, TtlCacheEntry<T>>, key: string): T | null {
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

function setCached<T>(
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

function extractText(val: unknown): string {
  if (!val) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'object') {
    const obj = val as { text?: unknown; toString?: () => string };
    if (typeof obj.text === 'string') return obj.text.trim();
    if (typeof obj.toString === 'function') {
      const s = obj.toString().trim();
      if (s && s !== '[object Object]' && s !== 'undefined') return s;
    }
  }
  return '';
}

function extractThumbnails(node: any): string[] {
  const candidates: { url: string; width: number }[] = [];
  const pushList = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const entry of arr) {
      if (entry && typeof entry === 'object' && typeof (entry as any).url === 'string') {
        const url = (entry as any).url.trim();
        if (url.startsWith('http')) {
          candidates.push({
            url,
            width: Number((entry as any).width) || 0,
          });
        }
      }
    }
  };

  pushList(node?.thumbnails);
  pushList(node?.thumbnail?.contents);
  pushList(node?.thumbnail);
  pushList(node?.foreground_thumbnail);

  candidates.sort((a, b) => b.width - a.width);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of candidates) {
    if (!seen.has(c.url)) {
      seen.add(c.url);
      out.push(c.url);
    }
  }
  return out;
}

function extractBrowseId(node: any): string | undefined {
  const direct = typeof node?.id === 'string' ? node.id.trim() : '';
  const ep =
    typeof node?.endpoint?.payload?.browseId === 'string'
      ? node.endpoint.payload.browseId.trim()
      : '';
  return ep || direct || undefined;
}

const DURATION_TOKEN_RE = /(?:^|[^:\d])(\d{1,2}:[0-5]\d(?::[0-5]\d)?)(?!\d)/;

function parseDurationTextToSeconds(raw: unknown): number {
  if (!raw) return 0;
  if (typeof raw === 'object' && raw !== null && Array.isArray((raw as { runs?: unknown[] }).runs)) {
    const runs = (raw as { runs: unknown[] }).runs;
    for (let i = runs.length - 1; i >= 0; i--) {
      const parsed = parseDurationTextToSeconds(runs[i]);
      if (parsed > 0) return parsed;
    }
  }
  const text = extractText(raw);
  if (!text) return 0;
  const match = text.match(DURATION_TOKEN_RE);
  if (!match?.[1]) return 0;
  const parts = match[1]
    .split(':')
    .map((p) => Number.parseInt(p, 10))
    .filter((n) => Number.isFinite(n) && n >= 0);
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function parseDurationSeconds(item: any): number {
  if (!item || typeof item !== 'object') return 0;

  // 1. Explicit numeric seconds fields
  const secCandidates = [
    item?.duration?.seconds,
    item?.durationSeconds,
    item?.duration_sec,
    item?.duration_seconds,
    item?.lengthSeconds,
    item?.length_seconds,
    item?.length?.seconds,
    item?.seconds,
  ];
  for (const rawSec of secCandidates) {
    const sec = Number(rawSec);
    if (Number.isFinite(sec) && sec > 0) return Math.round(sec);
  }

  // 2. Explicit numeric millisecond fields
  const msCandidates = [
    item?.duration_ms,
    item?.durationMs,
    item?.trackTimeMillis,
    item?.lengthMs,
    item?.approxDurationMs,
  ];
  for (const rawMs of msCandidates) {
    const ms = Number(rawMs);
    if (Number.isFinite(ms) && ms > 0) return Math.round(ms / 1000);
  }

  // 3. Direct duration/subtitle/overlay text fields
  const textCandidates = [
    item?.duration?.text,
    item?.duration,
    item?.lengthText,
    item?.length_text,
    item?.length?.text,
    item?.length,
    item?.timestamp,
    item?.overlay?.content?.text,
    item?.overlay?.text,
    item?.overlay,
    item?.subtitle,
    item?.second_subtitle,
  ];
  for (const cand of textCandidates) {
    const parsed = parseDurationTextToSeconds(cand);
    if (parsed > 0) return parsed;
  }

  // 4. Thumbnail overlays (e.g. ThumbnailOverlayTimeStatus)
  if (Array.isArray(item?.thumbnail_overlays)) {
    for (const ov of item.thumbnail_overlays) {
      const parsed =
        parseDurationTextToSeconds(ov?.text) ||
        parseDurationTextToSeconds(ov?.content?.text) ||
        parseDurationTextToSeconds(ov);
      if (parsed > 0) return parsed;
    }
  }

  // 5. YouTube Music album/playlist rows often place track length in fixed_columns[0].title
  if (Array.isArray(item?.fixed_columns)) {
    for (const col of item.fixed_columns) {
      const parsed =
        parseDurationTextToSeconds(col?.title) ||
        parseDurationTextToSeconds(col?.text) ||
        parseDurationTextToSeconds(col);
      if (parsed > 0) return parsed;
    }
  }

  // 6. Fallback scan across flex_columns from right to left (where YTMusic puts duration metadata)
  if (Array.isArray(item?.flex_columns)) {
    for (let i = item.flex_columns.length - 1; i >= 0; i--) {
      const col = item.flex_columns[i];
      const parsed =
        parseDurationTextToSeconds(col?.title) ||
        parseDurationTextToSeconds(col?.text) ||
        parseDurationTextToSeconds(col);
      if (parsed > 0) return parsed;
    }
  }

  return 0;
}

function computeSeed(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash) || 1;
}

export function normalizePlaylistId(raw?: string | null): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  // YTMusic playlist browseIds are prefixed with 'VL' (e.g., VLPL... -> PL...)
  if (trimmed.startsWith('VL') && trimmed.length > 10) {
    return trimmed.slice(2);
  }
  return trimmed;
}

function buildTrackFromYtItem(
  item: any,
  fallbackArtist?: string,
  fallbackAlbum?: string,
  fallbackCover?: string
): NormalizedTrackItem | null {
  const rawId =
    item?.id ||
    item?.video_id ||
    item?.endpoint?.payload?.videoId ||
    item?.overlay?.content?.endpoint?.payload?.videoId ||
    item?.flex_columns?.[0]?.title?.runs?.[0]?.endpoint?.payload?.videoId;
  const videoId = extractCleanVideoId(typeof rawId === 'string' ? rawId : null);
  if (!videoId) return null;

  const title =
    extractText(item?.title) ||
    extractText(item?.name) ||
    extractText(item?.flex_columns?.[0]?.title) ||
    'Unknown Track';

  const artistFromArray = Array.isArray(item?.artists)
    ? item.artists
        .map((a: any) => cleanArtistName(extractText(a?.name ?? a)))
        .filter(Boolean)
        .join(', ')
    : '';
  const artistFromAuthors = Array.isArray(item?.authors)
    ? item.authors
        .map((a: any) => cleanArtistName(extractText(a?.name ?? a)))
        .filter(Boolean)
        .join(', ')
    : '';
  const artist =
    artistFromArray ||
    artistFromAuthors ||
    cleanArtistName(extractText(item?.author?.name)) ||
    cleanArtistName(fallbackArtist) ||
    'YouTube Music';

  const albumName =
    extractText(item?.album?.name) ||
    fallbackAlbum ||
    '';

  const duration = parseDurationSeconds(item);
  const thumbs = extractThumbnails(item);
  const rawPrimaryCover =
    thumbs[0] ||
    fallbackCover ||
    `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  const primaryCover =
    upgradeSafeBaseCoverUrl(rawPrimaryCover, 'lg') ||
    `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  const fallbacks = [
    rawPrimaryCover !== primaryCover ? rawPrimaryCover : '',
    ...thumbs.slice(1).map((u) => upgradeSafeBaseCoverUrl(u, 'lg')),
    `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
  ].filter((u, i, arr) => Boolean(u) && u !== primaryCover && arr.indexOf(u) === i);

  return {
    id: `yt-${videoId}`,
    title,
    artist,
    album: albumName,
    genre: 'YouTube Music',
    bpm: 0,
    duration,
    mood: { x: 0.1, y: 0 },
    tags: ['youtube', 'stream'],
    coverSeed: computeSeed(videoId),
    coverUrl: primaryCover,
    coverFallbacks: fallbacks.length > 0 ? fallbacks : undefined,
    waveform: generateSyntheticWaveform(videoId, 100),
    streamUrl: `/api/music/stream?provider=youtube&id=${videoId}`,
    source: 'youtube',
    bitrate: '256 kbps',
    sampleRate: '48.0 kHz',
  };
}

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
        const contents = (section as any)?.contents;
        if (!Array.isArray(contents)) continue;
        for (const item of contents) {
          const text =
            extractText((item as any)?.suggestion) ||
            extractText((item as any)?.title) ||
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

const FAST_NON_MUSIC_RE =
  /\b(?:[1-9]\d*\s*hours?|full\s*album|playlist\s*mix|10\s*hours)\b/i;

const LONG_LIVE_MARKER_RE =
  /(?:\b24\s*\/\s*7\b|\blive\s*stream\b|\blofi\s+hip\s+hop\s+radio\b)/i;

export const MAX_YT_TRACK_DURATION_SEC = 5400;
export const LONG_MARKER_MAX_DURATION_SEC = 3600;

function extractBadgeLabel(badge: unknown): string {
  if (!badge || typeof badge !== 'object') return '';
  const b = badge as Record<string, any>;
  const parts = [
    b.label,
    b.text,
    b.tooltip,
    b.style,
    b.icon_type,
    b.metadataBadgeRenderer?.label,
    b.metadataBadgeRenderer?.style,
    b.metadataBadgeRenderer?.tooltip,
    b.metadataBadgeRenderer?.icon?.iconType,
  ];
  return parts
    .map((p) => (typeof p === 'string' ? p : extractText(p)))
    .filter(Boolean)
    .join(' ');
}

function isLiveBadgeText(text: string): boolean {
  if (!text) return false;
  return /\bBADGE_STYLE_TYPE_LIVE_NOW\b/i.test(text) || /(?:^|[\s|/•-])LIVE(?:\s+NOW)?(?:$|[\s|/•-])/i.test(text);
}

/**
 * Returns true if a yt-search or Innertube item represents a live broadcast / upcoming stream.
 */
export function isLiveYtItem(item: unknown): boolean {
  if (!item || typeof item !== 'object') return false;
  const obj = item as Record<string, any>;

  if (
    obj.live === true ||
    obj.isLive === true ||
    obj.is_live === true ||
    obj.is_live_content === true ||
    obj.isLiveContent === true ||
    obj.is_upcoming === true ||
    obj.isUpcoming === true ||
    obj.type === 'live' ||
    obj.live_status === 'is_live' ||
    obj.live_status === 'is_upcoming' ||
    obj.status === 'LIVE' ||
    obj.status === 'UPCOMING' ||
    (typeof obj.watching === 'number' && obj.watching > 0) ||
    obj.basic_info?.is_live === true ||
    obj.basic_info?.is_live_content === true ||
    obj.basic_info?.is_upcoming === true ||
    obj.playability_status?.live_streamability != null
  ) {
    return true;
  }

  const timeLabels = [
    typeof obj.timestamp === 'string' ? obj.timestamp : '',
    typeof obj.duration?.timestamp === 'string' ? obj.duration.timestamp : '',
    extractText(obj.length_text),
  ];
  if (timeLabels.some((lbl) => /^\s*LIVE(?:\s+NOW)?\s*$/i.test(lbl))) {
    return true;
  }

  const badgeLists = [obj.badges, obj.metadata?.badges, obj.owner?.badges];
  for (const list of badgeLists) {
    if (!Array.isArray(list)) continue;
    for (const badge of list) {
      if (isLiveBadgeText(extractBadgeLabel(badge))) return true;
    }
  }

  const overlays = obj.thumbnail_overlays || obj.thumbnailOverlays;
  if (Array.isArray(overlays)) {
    for (const overlay of overlays) {
      const style = String(
        overlay?.style || overlay?.thumbnailOverlayTimeStatusRenderer?.style || ''
      );
      const text =
        extractText(overlay?.text) ||
        extractText(overlay?.thumbnailOverlayTimeStatusRenderer?.text) ||
        String(overlay?.time_status || '');
      if (/^LIVE$/i.test(style) || /^\s*LIVE(?:\s+NOW)?\s*$/i.test(text)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Validates that a parsed YouTube result is a finite music track (not a live broadcast or 24/7 radio).
 */
export function isAcceptableYtAudioTrack(
  durationSec: number,
  title: string,
  item?: unknown
): boolean {
  if (item && isLiveYtItem(item)) return false;
  if (!title || FAST_NON_MUSIC_RE.test(title)) return false;
  if (!Number.isFinite(durationSec) || durationSec <= 0 || durationSec > MAX_YT_TRACK_DURATION_SEC) {
    return false;
  }
  if (durationSec > LONG_MARKER_MAX_DURATION_SEC && LONG_LIVE_MARKER_RE.test(title)) {
    return false;
  }
  return true;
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

function isAcceptableSearchTrack(
  parsedDurationSec: number,
  title: string,
  item?: unknown
): boolean {
  return isAcceptableYtAudioTrack(parsedDurationSec, title, item);
}

function collectArtistsAndPlaylistsFromItem(
  item: any,
  kind: 'artist' | 'playlist',
  artists: ArtistSummary[],
  playlists: PlaylistSummary[],
  seenArtists: Set<string>,
  seenPlaylists: Set<string>
): void {
  if (kind === 'artist') {
    if (artists.length >= 8) return;
    const browseId = extractBrowseId(item);
    const name = cleanArtistName(extractText(item?.name || item?.title));
    if (!browseId || !name || seenArtists.has(browseId)) return;
    seenArtists.add(browseId);
    const thumbs = extractThumbnails(item);
    artists.push({
      id: browseId,
      name,
      subscribers: item?.subscribers || extractText(item?.subtitle) || undefined,
      avatarUrl: thumbs[0] ? upgradeSafeBaseCoverUrl(thumbs[0], 'lg') : undefined,
    });
    return;
  }

  if (playlists.length >= 8) return;
  const rawId = extractBrowseId(item);
  const listId = normalizePlaylistId(rawId);
  const title = extractText(item?.title || item?.name);
  if (!listId || !title || seenPlaylists.has(listId)) return;
  seenPlaylists.add(listId);
  const thumbs = extractThumbnails(item);
  const author =
    extractText(item?.author?.name) ||
    (Array.isArray(item?.authors) ? extractText(item.authors[0]?.name) : '');
  playlists.push({
    id: listId,
    title,
    author: author || undefined,
    itemCount: item?.item_count || item?.song_count || undefined,
    coverUrl: thumbs[0] ? upgradeSafeBaseCoverUrl(thumbs[0], 'lg') : undefined,
  });
}

function parseMusicSearchPayload(
  musicRes: any,
  opts: {
    needTracks: boolean;
    needArtists: boolean;
    needPlaylists: boolean;
    tracks: NormalizedTrackItem[];
    artists: ArtistSummary[];
    playlists: PlaylistSummary[];
    seenVideoIds: Set<string>;
    seenArtists: Set<string>;
    seenPlaylists: Set<string>;
  }
): void {
  if (!musicRes || typeof musicRes !== 'object') return;
  const {
    needTracks,
    needArtists,
    needPlaylists,
    tracks,
    artists,
    playlists,
    seenVideoIds,
    seenArtists,
    seenPlaylists,
  } = opts;

  const pushMusicTrack = (item: any) => {
    if (!needTracks || tracks.length >= 24) return;
    if (isLiveYtItem(item)) return;
    const parsedSec = parseDurationSeconds(item);
    const normalized = buildTrackFromYtItem(item);
    if (!normalized) return;
    const effectiveSec = parsedSec > 0 ? parsedSec : normalized.duration;
    if (!isAcceptableSearchTrack(effectiveSec, normalized.title, item)) return;
    const videoId = normalized.id.replace(/^yt-/, '');
    if (seenVideoIds.has(videoId)) return;
    seenVideoIds.add(videoId);
    tracks.push(normalized);
  };

  // 1. Direct typed buckets when returned by yt.music.search
  if (needTracks) {
    for (const item of musicRes?.songs?.contents || []) pushMusicTrack(item);
    for (const item of musicRes?.videos?.contents || []) pushMusicTrack(item);
  }
  if (needArtists) {
    for (const item of musicRes?.artists?.contents || []) {
      collectArtistsAndPlaylistsFromItem(item, 'artist', artists, playlists, seenArtists, seenPlaylists);
    }
  }
  if (needPlaylists) {
    const plLists = [
      ...(musicRes?.playlists?.contents || []),
      ...(musicRes?.featured_playlists?.contents || []),
      ...(musicRes?.community_playlists?.contents || []),
    ];
    for (const item of plLists) {
      collectArtistsAndPlaylistsFromItem(item, 'playlist', artists, playlists, seenArtists, seenPlaylists);
    }
  }

  // 2. General untyped YTMusic shelves (res.contents / res.results)
  const sections = [
    ...(Array.isArray(musicRes?.contents) ? musicRes.contents : []),
    ...(Array.isArray(musicRes?.results) ? musicRes.results : []),
  ];

  for (const section of sections) {
    if (!section || typeof section !== 'object') continue;
    const shelfTitle = extractText(section?.title || section?.header?.title).toLowerCase();

    // Check MusicCardShelf top result card if it exposes a direct endpoint
    const topBrowseId =
      typeof section?.on_tap?.payload?.browseId === 'string'
        ? section.on_tap.payload.browseId.trim()
        : '';
    if (needArtists && topBrowseId.startsWith('UC') && artists.length < 8) {
      collectArtistsAndPlaylistsFromItem(
        {
          id: topBrowseId,
          title: section?.title,
          subtitle: section?.subtitle,
          thumbnail: section?.thumbnail,
        },
        'artist',
        artists,
        playlists,
        seenArtists,
        seenPlaylists
      );
    }
    const topVideoId = extractCleanVideoId(
      typeof section?.on_tap?.payload?.videoId === 'string'
        ? section.on_tap.payload.videoId
        : null
    );
    if (needTracks && topVideoId && !isLiveYtItem(section)) {
      const subtitleText = extractText(section?.subtitle);
      const clockMatch = subtitleText.match(/\b(\d{1,3}:\d{2}(?::\d{2})?)\b/);
      pushMusicTrack({
        id: topVideoId,
        title: section?.title,
        is_live: section?.is_live,
        is_upcoming: section?.is_upcoming,
        badges: section?.badges,
        duration: clockMatch ? clockMatch[1] : undefined,
        artists: section?.subtitle ? [{ name: subtitleText.split('•')[1] || subtitleText }] : undefined,
        thumbnail: section?.thumbnail,
      });
    }

    const items = Array.isArray(section?.contents) ? section.contents : [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const itemType = String(item?.item_type || '').toLowerCase();
      const rawVid =
        item?.id ||
        item?.video_id ||
        item?.endpoint?.payload?.videoId ||
        item?.overlay?.content?.endpoint?.payload?.videoId;
      const hasVideoId = Boolean(extractCleanVideoId(typeof rawVid === 'string' ? rawVid : null));

      if (itemType === 'artist' || (!itemType && shelfTitle.includes('artist'))) {
        if (needArtists) {
          collectArtistsAndPlaylistsFromItem(item, 'artist', artists, playlists, seenArtists, seenPlaylists);
        }
        continue;
      }

      if (itemType === 'playlist' || (!itemType && shelfTitle.includes('playlist'))) {
        if (needPlaylists) {
          collectArtistsAndPlaylistsFromItem(item, 'playlist', artists, playlists, seenArtists, seenPlaylists);
        }
        continue;
      }

      if (
        needTracks &&
        (itemType === 'song' ||
          itemType === 'video' ||
          (!itemType.includes('album') && hasVideoId))
      ) {
        pushMusicTrack(item);
      }
    }
  }
}

function parseVideoSearchPayload(
  videoRes: any,
  tracks: NormalizedTrackItem[],
  seenVideoIds: Set<string>,
  limit = 24
): void {
  if (!videoRes || typeof videoRes !== 'object') return;

  const rawNodes = [
    ...(Array.isArray(videoRes?.videos) ? videoRes.videos : []),
    ...(Array.isArray(videoRes?.results) ? videoRes.results : []),
  ];

  const flattened: any[] = [];
  for (const node of rawNodes) {
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node.contents)) {
      flattened.push(...node.contents);
    } else {
      flattened.push(node);
    }
  }

  for (const node of flattened) {
    if (tracks.length >= limit) break;
    if (!node || typeof node !== 'object') continue;
    if (isLiveYtItem(node)) continue;

    const nodeType = String(
      node?.type || (node?.constructor as { type?: string } | undefined)?.type || ''
    ).toLowerCase();
    if (
      nodeType === 'channel' ||
      nodeType === 'playlist' ||
      nodeType === 'reel' ||
      nodeType === 'shorts' ||
      nodeType.includes('shelf')
    ) {
      continue;
    }

    const rawVid =
      node?.video_id ||
      node?.id ||
      node?.content_id ||
      node?.endpoint?.payload?.videoId;
    const videoId = extractCleanVideoId(typeof rawVid === 'string' ? rawVid : null);
    if (!videoId || seenVideoIds.has(videoId)) continue;

    const title = extractText(node?.title) || extractText(node?.metadata?.title);
    const parsedDuration =
      parseDurationSeconds(node) || parseDurationSeconds({ duration: node?.length_text });
    if (!isAcceptableSearchTrack(parsedDuration, title, node)) continue;

    const authorText =
      extractText(node?.author?.name) ||
      extractText(node?.author) ||
      extractText(node?.metadata?.metadata?.metadata_rows?.[0]?.metadata_parts?.[0]?.text);
    const artist = cleanArtistName(authorText || 'YouTube Audio');

    const thumbs = [
      ...extractThumbnails(node),
      ...extractThumbnails({ thumbnails: node?.content_image?.image?.sources }),
    ];
    const rawPrimaryCover = thumbs[0] || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
    const primaryCover =
      upgradeSafeBaseCoverUrl(rawPrimaryCover, 'lg') ||
      `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
    const fallbacks = [
      rawPrimaryCover !== primaryCover ? rawPrimaryCover : '',
      ...thumbs.slice(1).map((u) => upgradeSafeBaseCoverUrl(u, 'lg')),
      `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
      `https://img.youtube.com/vi/${videoId}/0.jpg`,
    ].filter((u, i, arr) => Boolean(u) && u !== primaryCover && arr.indexOf(u) === i);

    seenVideoIds.add(videoId);
    tracks.push({
      id: `yt-${videoId}`,
      title,
      artist,
      album: '',
      genre: 'Stream Audio',
      bpm: 0,
      duration: parsedDuration,
      mood: { x: 0.1, y: 0 },
      tags: ['youtube', 'stream'],
      coverSeed: computeSeed(videoId),
      coverUrl: primaryCover,
      coverFallbacks: fallbacks.length > 0 ? fallbacks : undefined,
      waveform: generateSyntheticWaveform(videoId, 100),
      streamUrl: `/api/music/stream?provider=youtube&id=${videoId}`,
      source: 'youtube',
      bitrate: '256 kbps',
      sampleRate: '48.0 kHz',
    });
  }
}

/**
 * Primary fast JSON search via singleton Innertube (retrieve_player: false, ipv4first).
 * Runs at most 2 parallel requests: 1 unified yt.music.search() + 1 yt.search({ type: 'video' }).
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
  const needArtists =
    options?.includeArtists ?? (filter === 'all' || filter === 'artists');
  const needPlaylists =
    options?.includePlaylists ?? (filter === 'all' || filter === 'playlists');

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

  try {
    const initStart = performance.now();
    const yt = await withTimeout(
      getAnonymousInnertube(),
      LIGHT_INNERTUBE_INIT_TIMEOUT_MS,
      'Innertube init'
    );
    initMs = Math.max(0, Math.round(performance.now() - initStart));

    const remainingBudget = Math.max(1200, overallBudget - (performance.now() - startedAt));

    const runMusic = async (client: Awaited<ReturnType<typeof getAnonymousInnertube>>) =>
      isArtistsOnly
        ? client.music.search(clean, { type: 'artist' })
        : isPlaylistsOnly
        ? client.music.search(clean, { type: 'playlist' })
        : client.music.search(clean);

    const musicCall = (() => {
      const t0 = performance.now();
      const rawPromise = runMusic(yt).catch(async (err) => {
        if (!isTransientInnertubeSocketError(err)) throw err;
        resetAnonymousInnertube();
        const freshYt = await withTimeout(
          getAnonymousInnertube(),
          LIGHT_INNERTUBE_INIT_TIMEOUT_MS,
          'Innertube retry init'
        );
        return runMusic(freshYt);
      });
      return withTimeout(rawPromise, remainingBudget, 'YTMusic JSON search').finally(() => {
        musicMs = Math.max(0, Math.round(performance.now() - t0));
      });
    })();

    const videoCall = needTracks
      ? (() => {
          const t0 = performance.now();
          const rawVideo = yt.search(clean, { type: 'video' }).catch(async (err) => {
            if (!isTransientInnertubeSocketError(err)) throw err;
            resetAnonymousInnertube();
            const freshYt = await withTimeout(
              getAnonymousInnertube(),
              LIGHT_INNERTUBE_INIT_TIMEOUT_MS,
              'Innertube retry init'
            );
            return freshYt.search(clean, { type: 'video' });
          });
          return withTimeout(
            rawVideo,
            remainingBudget,
            'YouTube video JSON search'
          ).finally(() => {
            videoMs = Math.max(0, Math.round(performance.now() - t0));
          });
        })()
      : Promise.resolve(null);

    const [musicSettled, videoSettled] = await Promise.allSettled([musicCall, videoCall]);

    const seenVideoIds = new Set<string>();
    const seenArtists = new Set<string>();
    const seenPlaylists = new Set<string>();

    // Official YTMusic tracks + artists + playlists take priority
    if (musicSettled.status === 'fulfilled' && musicSettled.value) {
      parseMusicSearchPayload(musicSettled.value, {
        needTracks,
        needArtists,
        needPlaylists,
        tracks,
        artists,
        playlists,
        seenVideoIds,
        seenArtists,
        seenPlaylists,
      });
    }

    // Standard YouTube video results supplement remixes / underground uploads
    if (needTracks && videoSettled.status === 'fulfilled' && videoSettled.value) {
      parseVideoSearchPayload(videoSettled.value, tracks, seenVideoIds, 24);
    }

    if (needArtists && needPlaylists && (artists.length > 0 || playlists.length > 0)) {
      const store = getHelperStore();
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

  const items: any[] = songRes?.songs?.contents || [];
  const tracks: NormalizedTrackItem[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (isLiveYtItem(item)) continue;
    const normalized = buildTrackFromYtItem(item);
    if (!normalized || seen.has(normalized.id)) continue;
    if (!isAcceptableYtAudioTrack(normalized.duration, normalized.title, item)) {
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
      const items = artistRes.value?.artists?.contents || [];
      for (const item of items) {
        const browseId = extractBrowseId(item);
        const name = cleanArtistName(extractText(item.name || item.title));
        if (!browseId || !name) continue;
        if (seenArtists.has(browseId)) continue;
        seenArtists.add(browseId);

        const thumbs = extractThumbnails(item);
        artists.push({
          id: browseId,
          name,
          subscribers: item.subscribers || extractText(item.subtitle) || undefined,
          avatarUrl: thumbs[0] ? upgradeSafeBaseCoverUrl(thumbs[0], 'lg') : undefined,
        });
        if (artists.length >= 8) break;
      }
    }

    if (includePlaylists && playlistRes.status === 'fulfilled' && playlistRes.value) {
      const items = playlistRes.value?.playlists?.contents || [];
      for (const item of items) {
        const rawId = extractBrowseId(item);
        const listId = normalizePlaylistId(rawId);
        const title = extractText(item.title || item.name);
        if (!listId || !title) continue;
        if (seenPlaylists.has(listId)) continue;
        seenPlaylists.add(listId);

        const thumbs = extractThumbnails(item);
        const author =
          extractText(item.author?.name) ||
          (Array.isArray(item.authors) ? extractText(item.authors[0]?.name) : '');

        playlists.push({
          id: listId,
          title,
          author: author || undefined,
          itemCount: item.item_count || item.song_count || undefined,
          coverUrl: thumbs[0] ? upgradeSafeBaseCoverUrl(thumbs[0], 'lg') : undefined,
        });
        if (playlists.length >= 8) break;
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

/**
 * Fetch an Artist profile (header, topTracks, albums, relatedArtists) using anonymous Innertube.
 * Prioritizes verified YouTube Music artist profiles (browseId) and applies strict artist-match
 * and fan-junk filtering on any search fallback so unrelated tracks never pollute discographies.
 */
export async function fetchArtistProfile(params: {
  id?: string;
  name?: string;
}): Promise<ArtistProfileResponse | null> {
  const rawId = params.id?.trim() || '';
  const rawNameInput = params.name?.trim() || '';
  const rawName = rawNameInput ? cleanArtistName(rawNameInput) : '';
  if (!rawId && (!rawName || isGenericArtistName(rawName))) return null;

  const requestedTokens = rawName ? splitCollabArtists(rawName) : [];
  const primaryToken = requestedTokens[0] || rawName;
  const requestedCorpus = [rawName, ...requestedTokens].filter(Boolean).join(' ');

  const store = getHelperStore();
  const normalizedCacheName = normalizeArtistForMatch(rawName) || rawName.toLowerCase();
  const cacheKey = rawId ? `v2:id:${rawId}` : `v2:name:${normalizedCacheName}`;
  const cached = getCached(store.artist, cacheKey);
  if (cached) return cached;

  let resolvedId = rawId;
  let artistName = rawName || 'Artist';
  let description = '';
  let avatarUrl: string | undefined;
  let bannerUrl: string | undefined;
  let subscribers: string | undefined;
  let officialProfileLoaded = false;

  const topTracks: NormalizedTrackItem[] = [];
  const seenTrackIds = new Set<string>();
  const seenTrackKeys = new Set<string>();
  const albums: AlbumSummary[] = [];
  const seenAlbumIds = new Set<string>();
  const relatedArtists: ArtistSummary[] = [];
  const seenRelatedIds = new Set<string>();

  const enrichExistingTrackMeta = (t: NormalizedTrackItem): boolean => {
    if (!seenTrackIds.has(t.id)) return false;
    const existing = topTracks.find((x) => x.id === t.id);
    if (existing) {
      if ((!existing.duration || existing.duration <= 0) && t.duration > 0) {
        existing.duration = t.duration;
      }
      if (!existing.album && t.album) {
        existing.album = t.album;
      }
    }
    return true;
  };

  const pushTrack = (t: NormalizedTrackItem | null) => {
    if (!t) return;
    if (enrichExistingTrackMeta(t)) return;
    const dedupeKey = normalizeTrackDedupeKey(t.artist, t.title);
    if (dedupeKey && seenTrackKeys.has(dedupeKey)) {
      // Backfill duration on already-accepted duplicate if needed
      const existingByKey = topTracks.find(
        (x) => normalizeTrackDedupeKey(x.artist, x.title) === dedupeKey
      );
      if (existingByKey && (!existingByKey.duration || existingByKey.duration <= 0) && t.duration > 0) {
        existingByKey.duration = t.duration;
      }
      return;
    }
    seenTrackIds.add(t.id);
    if (dedupeKey) seenTrackKeys.add(dedupeKey);
    topTracks.push(t);
  };

  try {
    const yt = await withTimeout(
      getAnonymousInnertube(),
      LIGHT_INNERTUBE_INIT_TIMEOUT_MS,
      'Innertube init'
    );

    const lookupVerifiedArtist = async (
      queryText: string,
      matchTargets: string[]
    ): Promise<{
      id: string;
      name: string;
      subscribers?: string;
      avatarUrl?: string;
    } | null> => {
      const cleanQuery = queryText.trim();
      if (!cleanQuery || isGenericArtistName(cleanQuery)) return null;
      try {
        const searchRes: any = await withTimeout(
          yt.music.search(cleanQuery, { type: 'artist' }),
          3500,
          'Artist lookup'
        );

        const rawCandidates: any[] = [
          ...(Array.isArray(searchRes?.artists?.contents) ? searchRes.artists.contents : []),
        ];

        // Also inspect top card / general shelves if artists bucket was empty
        for (const section of Array.isArray(searchRes?.contents) ? searchRes.contents : []) {
          const topBrowseId =
            typeof section?.on_tap?.payload?.browseId === 'string'
              ? section.on_tap.payload.browseId.trim()
              : '';
          if (topBrowseId.startsWith('UC')) {
            rawCandidates.push({
              id: topBrowseId,
              name: section?.title,
              subtitle: section?.subtitle,
              thumbnail: section?.thumbnail,
            });
          }
          for (const item of Array.isArray(section?.contents) ? section.contents : []) {
            const itemType = String(item?.item_type || '').toLowerCase();
            if (itemType === 'artist' || extractBrowseId(item)?.startsWith('UC')) {
              rawCandidates.push(item);
            }
          }
        }

        const normalizedTargets = matchTargets
          .map((t) => normalizeArtistForMatch(t))
          .filter(Boolean);

        let bestMatch: {
          score: number;
          id: string;
          name: string;
          subscribers?: string;
          avatarUrl?: string;
        } | null = null;

        for (const cand of rawCandidates) {
          const candId = extractBrowseId(cand);
          const candName = cleanArtistName(extractText(cand?.name || cand?.title));
          if (!candId || !candName || isGenericArtistName(candName)) continue;
          if (!isMatchingArtistProfileName(candName, matchTargets)) continue;

          const candNorm = normalizeArtistForMatch(candName);
          const isExact = normalizedTargets.some((t) => t === candNorm);
          const isPrimaryExact = normalizedTargets[0] === candNorm;
          const score = (isPrimaryExact ? 30 : isExact ? 20 : 10) + (candId.startsWith('UC') ? 5 : 0);

          if (!bestMatch || score > bestMatch.score) {
            const thumbs = extractThumbnails(cand);
            bestMatch = {
              score,
              id: candId,
              name: candName,
              subscribers: cand?.subscribers || extractText(cand?.subtitle) || undefined,
              avatarUrl: thumbs[0] ? upgradeSafeBaseCoverUrl(thumbs[0], 'lg') : undefined,
            };
          }
        }

        if (!bestMatch) return null;
        return {
          id: bestMatch.id,
          name: bestMatch.name,
          subscribers: bestMatch.subscribers,
          avatarUrl: bestMatch.avatarUrl,
        };
      } catch (err) {
        console.warn('[ARTIST SEARCH LOOKUP]', err instanceof Error ? err.message : err);
        return null;
      }
    };

    // Step 1: Resolve verified YouTube Music browseId (NEVER blindly accept unrelated candidates[0])
    if (!resolvedId && rawName) {
      let matchedArtist = await lookupVerifiedArtist(
        rawName,
        requestedTokens.length > 1 ? [rawName, ...requestedTokens] : [rawName]
      );
      // If a joined collab string ("A, B") has no single combined channel, resolve primary artist cleanly
      if (!matchedArtist && requestedTokens.length > 1 && primaryToken) {
        matchedArtist = await lookupVerifiedArtist(primaryToken, [primaryToken]);
      }
      if (matchedArtist) {
        resolvedId = matchedArtist.id;
        artistName = matchedArtist.name;
        subscribers = matchedArtist.subscribers;
        if (matchedArtist.avatarUrl) avatarUrl = matchedArtist.avatarUrl;
      }
    }

    // Step 2: Load full YouTube Music Artist profile via getArtist(browseId)
    if (resolvedId) {
      try {
        const artistPage = await withTimeout(
          yt.music.getArtist(resolvedId),
          4500,
          'YTMusic getArtist'
        );
        const header: any = artistPage?.header;
        if (header) {
          const headerName = cleanArtistName(extractText(header.title));
          if (headerName && !isGenericArtistName(headerName)) artistName = headerName;

          const headerDesc = extractText(header.description);
          if (headerDesc) description = headerDesc;

          const headerThumbs = extractThumbnails(header);
          if (headerThumbs.length > 0) {
            bannerUrl = upgradeSafeBaseCoverUrl(headerThumbs[0], 'xl');
            avatarUrl =
              avatarUrl ||
              upgradeSafeBaseCoverUrl(
                headerThumbs[headerThumbs.length - 1] || headerThumbs[0],
                'lg'
              );
          }

          if (!subscribers) {
            subscribers =
              extractText(header.subscription_button?.subscriber_count) ||
              extractText(header.subscription_button?.subscribe_accessibility_label) ||
              undefined;
          }
        }

        const officialSongs: NormalizedTrackItem[] = [];
        const officialVideos: NormalizedTrackItem[] = [];

        const sections = artistPage?.sections || [];
        for (const section of sections) {
          const secAny: any = section;
          const shelfTitle = extractText(secAny?.title || secAny?.header?.title).toLowerCase();
          const items: any[] = Array.isArray(secAny?.contents) ? secAny.contents : [];
          const isPlaylistShelf =
            shelfTitle.includes('playlist') ||
            shelfTitle.includes('featured on') ||
            shelfTitle.includes('плейлист');

          for (const item of items) {
            const itemType = String(item?.item_type || '').toLowerCase();
            const hasVideoId = Boolean(
              item?.id &&
                extractCleanVideoId(typeof item.id === 'string' ? item.id : null) &&
                itemType !== 'album' &&
                itemType !== 'artist' &&
                itemType !== 'playlist'
            );

            if (!isPlaylistShelf && (itemType === 'song' || itemType === 'video' || hasVideoId)) {
              const built = buildTrackFromYtItem(item, artistName);
              if (!built) continue;
              if (itemType === 'song') {
                officialSongs.push(built);
              } else if (!isFanJunkTrackForArtist(built.title, built.artist, artistName)) {
                officialVideos.push(built);
              }
              continue;
            }

            if (
              itemType === 'album' ||
              shelfTitle.includes('album') ||
              shelfTitle.includes('single') ||
              shelfTitle.includes('ep')
            ) {
              const albId = extractBrowseId(item);
              const albTitle = extractText(item?.title || item?.name);
              if (albId && albTitle && !seenAlbumIds.has(albId)) {
                seenAlbumIds.add(albId);
                const thumbs = extractThumbnails(item);
                albums.push({
                  id: albId,
                  title: albTitle,
                  artist: artistName,
                  year: item?.year || extractText(item?.subtitle) || undefined,
                  type: itemType === 'album' ? 'Release' : shelfTitle || 'Release',
                  coverUrl: thumbs[0] ? upgradeSafeBaseCoverUrl(thumbs[0], 'lg') : undefined,
                });
              }
              continue;
            }

            if (
              itemType === 'artist' ||
              shelfTitle.includes('fans') ||
              shelfTitle.includes('similar') ||
              shelfTitle.includes('related')
            ) {
              const relId = extractBrowseId(item);
              const relName = cleanArtistName(extractText(item?.title || item?.name));
              if (relId && relName && relId !== resolvedId && !seenRelatedIds.has(relId)) {
                seenRelatedIds.add(relId);
                const thumbs = extractThumbnails(item);
                relatedArtists.push({
                  id: relId,
                  name: relName,
                  subscribers: item?.subscribers || extractText(item?.subtitle) || undefined,
                  avatarUrl: thumbs[0] ? upgradeSafeBaseCoverUrl(thumbs[0], 'lg') : undefined,
                });
              }
            }
          }
        }

        // Prioritize official Songs over Videos
        for (const s of officialSongs) {
          if (topTracks.length < 20) pushTrack(s);
        }
        for (const v of officialVideos) {
          if (topTracks.length < 20) pushTrack(v);
        }

        // Expand top tracks & enrich missing durations via official artist Songs playlist
        if (
          (topTracks.length < 12 || topTracks.some((t) => !t.duration || t.duration <= 0)) &&
          typeof artistPage?.getAllSongs === 'function'
        ) {
          try {
            const allSongs = await withTimeout(artistPage.getAllSongs(), 3000, 'Artist all songs');
            const songItems = (allSongs as any)?.contents || [];
            for (const item of songItems) {
              const built = buildTrackFromYtItem(item, artistName);
              if (!built) continue;
              if (topTracks.length < 20 || seenTrackIds.has(built.id)) {
                pushTrack(built);
              }
            }
          } catch {
            // Optional expansion failed cleanly
          }
        }

        if (topTracks.length > 0 || albums.length > 0) {
          officialProfileLoaded = true;
        }
      } catch (err) {
        console.warn('[ARTIST PROFILE ERROR]', err instanceof Error ? err.message : err);
      }
    }

    // Step 3: Official profile already has tracks -> NEVER mix in arbitrary search tracks;
    // only backfill missing duration/album metadata for already-present official track IDs.
    const needsDurationBackfillOnly =
      officialProfileLoaded &&
      topTracks.length >= 4 &&
      topTracks.some((t) => !t.duration || t.duration <= 0);

    if (needsDurationBackfillOnly && artistName && artistName !== 'Artist') {
      try {
        const songRes = await withTimeout(
          yt.music.search(artistName, { type: 'song' }),
          2800,
          'Artist duration backfill'
        );
        for (const item of songRes?.songs?.contents || []) {
          const built = buildTrackFromYtItem(item, artistName);
          if (built && seenTrackIds.has(built.id)) {
            enrichExistingTrackMeta(built);
          }
        }
      } catch {
        // Optional metadata enrichment failed cleanly
      }
    }

    // Step 4: Strictly-filtered fallback ONLY when official profile is absent or yielded < 4 tracks
    if (!officialProfileLoaded || topTracks.length < 4) {
      const matchTargets =
        officialProfileLoaded && artistName && !isGenericArtistName(artistName)
          ? [artistName]
          : requestedTokens.length > 0
          ? requestedTokens
          : [artistName];

      const fallbackQueries = Array.from(
        new Set(
          (officialProfileLoaded
            ? [artistName]
            : requestedTokens.length > 1
            ? [rawName, primaryToken]
            : [primaryToken || artistName]
          )
            .map((q) => q.trim())
            .filter((q) => q.length >= 2 && !isGenericArtistName(q))
        )
      );

      const scoredCandidates: Array<{ track: NormalizedTrackItem; score: number }> = [];
      const seenCandidateIds = new Set<string>(seenTrackIds);

      const considerFallbackCandidate = (
        track: NormalizedTrackItem,
        rawAuthor: string,
        isYtMusicSong: boolean
      ) => {
        if (seenCandidateIds.has(track.id)) {
          enrichExistingTrackMeta(track);
          return;
        }
        if (track.duration > 0 && !isAcceptableYtAudioTrack(track.duration, track.title)) {
          return;
        }
        if (isFanJunkTrackForArtist(track.title, rawAuthor || track.artist, requestedCorpus)) {
          return;
        }
        const match = doesTrackMatchRequestedArtists({
          trackArtist: track.artist,
          rawAuthor,
          title: track.title,
          targetArtistNames: matchTargets,
          isYtMusicSong,
        });
        if (!match.matched) return;

        let score = 0;
        if (isYtMusicSong) score += 100;
        if (match.exactArtistField) score += 45;
        score += Math.min(2, match.matchedCount) * 30;
        if (isOfficialDistributorChannel(rawAuthor)) score += 35;
        if (track.duration >= 60 && track.duration <= 600) score += 20;
        else if (track.duration > 0) score += 5;

        seenCandidateIds.add(track.id);
        scoredCandidates.push({ track, score });
      };

      // 4A. YouTube Music song search (strictly filtered)
      for (const q of fallbackQueries) {
        try {
          const songRes = await withTimeout(
            yt.music.search(q, { type: 'song' }),
            3200,
            'Artist songs fallback'
          );
          for (const item of songRes?.songs?.contents || []) {
            if (isLiveYtItem(item)) continue;
            const rawAuthor = Array.isArray(item?.artists)
              ? item.artists.map((a: any) => extractText(a?.name ?? a)).filter(Boolean).join(', ')
              : extractText(item?.author?.name);
            const built = buildTrackFromYtItem(item);
            if (!built) continue;
            considerFallbackCandidate(built, rawAuthor, true);
          }
        } catch {
          // Continue to next query / yt-search below
        }
      }

      // 4B. yt-search fallback ONLY if still fewer than 6 verified tracks (strictly filtered)
      if (topTracks.length + scoredCandidates.length < 6) {
        for (const q of fallbackQueries) {
          try {
            const ytRes = await withTimeout(ytSearch(q), 3500, 'Artist yt-search fallback');
            for (const v of ytRes?.videos?.slice(0, 20) || []) {
              if (!v?.videoId) continue;
              const rawSec =
                v.seconds || (v as { duration?: { seconds?: number } }).duration?.seconds || 0;
              const sec =
                typeof rawSec === 'number' && Number.isFinite(rawSec) ? Math.round(rawSec) : 0;
              if (!isAcceptableYtAudioTrack(sec, v.title || '', v)) continue;

              const rawAuthor = v.author?.name || '';
              const cleanedAuthor = cleanArtistName(rawAuthor);
              const rawThumb =
                v.thumbnail || v.image || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`;
              const primaryCover =
                upgradeSafeBaseCoverUrl(rawThumb, 'lg') ||
                `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`;

              const candidateTrack: NormalizedTrackItem = {
                id: `yt-${v.videoId}`,
                title: v.title || 'YouTube Audio',
                artist: cleanedAuthor,
                album: '',
                genre: 'Stream Audio',
                bpm: 0,
                duration: sec,
                mood: { x: 0.1, y: 0 },
                tags: ['youtube', 'stream'],
                coverSeed: computeSeed(v.videoId),
                coverUrl: primaryCover,
                coverFallbacks: [
                  `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
                  `https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg`,
                ].filter((u, idx, arr) => u !== primaryCover && arr.indexOf(u) === idx),
                waveform: generateSyntheticWaveform(v.videoId, 100),
                streamUrl: `/api/music/stream?provider=youtube&id=${v.videoId}`,
                source: 'youtube',
                bitrate: '256 kbps',
                sampleRate: '48.0 kHz',
              };

              considerFallbackCandidate(candidateTrack, rawAuthor, false);
            }
          } catch {
            // Non-fatal
          }
          if (topTracks.length + scoredCandidates.length >= 10) break;
        }
      }

      scoredCandidates.sort((a, b) => b.score - a.score);
      for (const entry of scoredCandidates) {
        if (topTracks.length >= 16) break;
        pushTrack(entry.track);
      }
    }
  } catch (err) {
    console.warn('[ARTIST INNERTUBE UNAVAILABLE]', err instanceof Error ? err.message : err);
  }

  if (topTracks.length === 0 && albums.length === 0 && !description) {
    return null;
  }

  if (!avatarUrl && topTracks[0]?.coverUrl) {
    avatarUrl = upgradeSafeBaseCoverUrl(topTracks[0].coverUrl, 'lg');
  }
  if (!bannerUrl) {
    bannerUrl = avatarUrl;
  }

  const profile: ArtistProfileResponse = {
    id: resolvedId || `name:${artistName.toLowerCase()}`,
    name: artistName,
    description,
    avatarUrl,
    bannerUrl,
    subscribers,
    topTracks: topTracks.slice(0, 20),
    albums: albums.slice(0, 16),
    relatedArtists: relatedArtists.slice(0, 12),
  };

  setCached(store.artist, cacheKey, profile, ARTIST_TTL_MS, 250);
  if (resolvedId) {
    setCached(store.artist, `v2:id:${resolvedId}`, profile, ARTIST_TTL_MS, 250);
  }
  return profile;
}

/**
 * Fetch an Album or EP tracklist & metadata via anonymous Innertube.
 */
export async function fetchAlbumDetail(albumId: string): Promise<AlbumDetailResponse | null> {
  const cleanId = albumId.trim();
  if (!cleanId) return null;

  const store = getHelperStore();
  const cached = getCached(store.album, cleanId);
  if (cached) return cached;

  try {
    const yt = await withTimeout(
      getAnonymousInnertube(),
      LIGHT_INNERTUBE_INIT_TIMEOUT_MS,
      'Innertube init'
    );
    const album = await withTimeout(yt.music.getAlbum(cleanId), 4500, 'YTMusic getAlbum');

    const header: any = album?.header;
    const title = extractText(header?.title) || 'Album';
    const artist =
      cleanArtistName(extractText(header?.author?.name)) ||
      cleanArtistName(extractText(header?.strapline_text_one)) ||
      cleanArtistName(extractText(header?.subtitle)?.split('•')?.[0]) ||
      'Various Artists';
    const year =
      typeof header?.year === 'string' && header.year.trim()
        ? header.year.trim()
        : extractText(header?.subtitle)?.match(/\b(19|20)\d{2}\b/)?.[0];
    const subtitle =
      extractText(header?.second_subtitle) || extractText(header?.subtitle) || undefined;

    const headerThumbs = extractThumbnails(header);
    const bgThumbs = extractThumbnails(album?.background);
    const rawCover = headerThumbs[0] || bgThumbs[0];
    const coverUrl = rawCover ? upgradeSafeBaseCoverUrl(rawCover, 'lg') : undefined;

    const tracks: NormalizedTrackItem[] = [];
    const seen = new Set<string>();
    const rawAlbumItems = [
      ...(Array.isArray(album?.contents) ? album.contents : []),
      ...(Array.isArray((album as any)?.sections)
        ? (album as any).sections.flatMap((s: any) => (Array.isArray(s?.contents) ? s.contents : []))
        : []),
    ];
    for (const item of rawAlbumItems) {
      const normalized = buildTrackFromYtItem(item, artist, title, coverUrl);
      if (normalized && !seen.has(normalized.id)) {
        seen.add(normalized.id);
        tracks.push(normalized);
      }
    }

    if (tracks.length === 0) return null;

    const result: AlbumDetailResponse = {
      id: cleanId,
      title,
      artist,
      year,
      subtitle,
      coverUrl: coverUrl || tracks[0]?.coverUrl,
      tracks,
    };

    setCached(store.album, cleanId, result, ALBUM_TTL_MS, 250);
    return result;
  } catch (err) {
    console.warn('[ALBUM FETCH ERROR]', err instanceof Error ? err.message : err);
    return null;
  }
}
