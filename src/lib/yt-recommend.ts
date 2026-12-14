import dns from 'node:dns';
import { Innertube, Log } from 'youtubei.js';
import ytSearch from 'yt-search';
import { generateSyntheticWaveform } from './waveformUtils';
import { isValidYtVideoId } from './yt-stream-resolver';
import { upgradeSafeBaseCoverUrl } from './coverArt';

try {
  // Prevent Node.js IPv6 connection stalls / UND_ERR_SOCKET resets on Oracle/cloud VPS
  dns.setDefaultResultOrder?.('ipv4first');
} catch {
  // Ignore on runtimes without setDefaultResultOrder
}
import {
  DEFAULT_MIN_ARTIST_GAP,
  MAX_RECOMMEND_DURATION_SEC,
  MIN_RECOMMEND_DURATION_SEC,
  isHardNonMusicTrack,
  isJunkRecommendationTrack,
  normalizePrimaryArtistKey,
  normalizeTrackDedupeKey,
  spaceTracksByArtist,
} from './trackFilterUtils';

export interface RecommendedTrack {
  id: string;
  videoId: string;
  title: string;
  artist: string;
  album: string;
  genre: string;
  bpm: number;
  duration: number;
  mood: { x: number; y: number };
  tags: string[];
  coverSeed: number;
  coverUrl: string;
  coverFallbacks: string[];
  waveform: number[];
  streamUrl: string;
  source: 'youtube';
  bitrate: string;
  sampleRate: string;
  recommendReason?: string;
}

export interface ForYouSeedInput {
  id: string;
  weight?: number;
  title?: string;
  artist?: string;
}

export type ForYouMixMode = 'wave' | 'discover' | 'night' | 'energy';

export interface BuildForYouParams {
  seeds?: ForYouSeedInput[];
  excludeIds?: string[];
  excludeKeys?: string[];
  libraryIds?: string[];
  dislikedIds?: string[];
  dislikedArtists?: string[];
  favoriteArtists?: string[];
  limit?: number;
  refresh?: boolean;
  mode?: ForYouMixMode;
}

export interface BuildForYouResult {
  tracks: RecommendedTrack[];
  basedOn: string[];
  coldStart: boolean;
  generatedAt: number;
}

interface CacheEntry {
  tracks: RecommendedTrack[];
  expiresAt: number;
}

interface MonolithYtRecommendState {
  cache: Map<string, CacheEntry>;
  inflight: Map<string, Promise<RecommendedTrack[]>>;
  anonInnertubePromise: Promise<Innertube> | null;
}

const RECOMMEND_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const MAX_RECOMMEND_CACHE_ENTRIES = 500;
const SEED_TIMEOUT_MS = 3500;
const FOR_YOU_BUILD_BUDGET_MS = 3500;
const FOR_YOU_MAX_CONCURRENT_SEEDS = 2;
const FOR_YOU_EARLY_RETURN_TRACKS = 15;
const ANON_INNERTUBE_INIT_TIMEOUT_MS = 5000;
const ANON_INNERTUBE_RETRY_DELAY_MS = 300;
const MIN_DURATION_SEC = MIN_RECOMMEND_DURATION_SEC; // 60s
const MAX_DURATION_SEC = MAX_RECOMMEND_DURATION_SEC; // 600s (10 min)

const COLD_START_QUERIES = [
  'top music hits',
  'trending pop electronic songs',
  'popular synthwave indie tracks',
  'top chart songs',
];

const globalRecommendStore = globalThis as typeof globalThis & {
  __monolithYtRecommend?: MonolithYtRecommendState;
};

function getRecommendState(): MonolithYtRecommendState {
  if (!globalRecommendStore.__monolithYtRecommend) {
    globalRecommendStore.__monolithYtRecommend = {
      cache: new Map<string, CacheEntry>(),
      inflight: new Map<string, Promise<RecommendedTrack[]>>(),
      anonInnertubePromise: null,
    };
  }
  return globalRecommendStore.__monolithYtRecommend;
}

export function getRecommendCacheSize(): number {
  return getRecommendState().cache.size;
}

export function isTransientInnertubeSocketError(err: unknown): boolean {
  const parts: string[] = [];
  let cur: unknown = err;
  for (let i = 0; i < 4 && cur; i++) {
    if (typeof cur === 'string') {
      parts.push(cur);
      break;
    }
    if (typeof cur === 'object') {
      const o = cur as { code?: unknown; message?: unknown; cause?: unknown };
      if (typeof o.code === 'string') parts.push(o.code);
      if (typeof o.message === 'string') parts.push(o.message);
      cur = o.cause;
    } else {
      parts.push(String(cur));
      break;
    }
  }
  const text = parts.join(' ').toLowerCase();
  return (
    text.includes('und_err_socket') ||
    text.includes('other side closed') ||
    text.includes('fetch failed') ||
    text.includes('econnreset') ||
    text.includes('etimedout') ||
    text.includes('socket hang up') ||
    text.includes('timed out')
  );
}

export function resetAnonymousInnertube(): void {
  getRecommendState().anonInnertubePromise = null;
}

function createAnonInnertubeWithTimeout(): Promise<Innertube> {
  Log.setLevel(Log.Level.ERROR);
  return new Promise<Innertube>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Innertube init timed out after ${ANON_INNERTUBE_INIT_TIMEOUT_MS}ms`)),
      ANON_INNERTUBE_INIT_TIMEOUT_MS
    );
    Innertube.create({
      retrieve_player: false,
      generate_session_locally: true,
    }).then(
      (yt) => {
        clearTimeout(timer);
        resolve(yt);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Anonymous lightweight Innertube singleton WITHOUT cookies.txt (retrieve_player: false,
 * generate_session_locally: true, 5000ms init timeout, 1 fast retry on UND_ERR_SOCKET/fetch failed).
 */
export async function getAnonymousInnertube(): Promise<Innertube> {
  const state = getRecommendState();
  if (state.anonInnertubePromise) {
    return state.anonInnertubePromise;
  }

  const creationPromise = (async (): Promise<Innertube> => {
    try {
      return await createAnonInnertubeWithTimeout();
    } catch (err) {
      if (!isTransientInnertubeSocketError(err)) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, ANON_INNERTUBE_RETRY_DELAY_MS));
      return await createAnonInnertubeWithTimeout();
    }
  })().catch((err) => {
    if (state.anonInnertubePromise === creationPromise) {
      state.anonInnertubePromise = null;
    }
    throw err;
  });

  state.anonInnertubePromise = creationPromise;
  return creationPromise;
}

export async function runWithAnonymousInnertubeRetry<T>(
  operation: (yt: Innertube) => Promise<T>
): Promise<T> {
  const yt = await getAnonymousInnertube();
  try {
    return await operation(yt);
  } catch (err) {
    if (!isTransientInnertubeSocketError(err)) {
      throw err;
    }
    resetAnonymousInnertube();
    await new Promise((r) => setTimeout(r, ANON_INNERTUBE_RETRY_DELAY_MS));
    const freshYt = await getAnonymousInnertube();
    return await operation(freshYt);
  }
}

export function cleanArtistName(rawArtist?: string | null): string {
  const cleaned = (rawArtist || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || 'YouTube Artist';
}

export function normalizeArtistKey(rawArtist?: string | null): string {
  return cleanArtistName(rawArtist).toLowerCase();
}

export function extractCleanVideoId(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/^yt-/, '');
  return isValidYtVideoId(trimmed) ? trimmed : null;
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallbackValue: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallbackValue), ms);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function buildRecommendedTrack(params: {
  videoId: string;
  title?: string | null;
  artist?: string | null;
  duration: number;
  thumbnailUrl?: string | null;
  album?: string;
  tags?: string[];
}): RecommendedTrack | null {
  const { videoId, duration } = params;
  if (!isValidYtVideoId(videoId)) return null;
  if (!Number.isFinite(duration) || duration <= 0) return null;
  if (duration < MIN_DURATION_SEC || duration > MAX_DURATION_SEC) return null;

  const cleanTitle = (params.title || '').replace(/\s+/g, ' ').trim();
  if (!cleanTitle || isHardNonMusicTrack(cleanTitle, duration)) return null;

  const artist = cleanArtistName(params.artist);
  const hqThumb = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  const mqThumb = `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
  const zeroThumb = `https://img.youtube.com/vi/${videoId}/0.jpg`;
  const rawThumb = params.thumbnailUrl?.trim();
  const upgradedThumb =
    rawThumb && rawThumb.startsWith('http') ? upgradeSafeBaseCoverUrl(rawThumb, 'lg') : '';
  const coverUrl = upgradedThumb || hqThumb;
  const coverFallbacks = [
    rawThumb && rawThumb.startsWith('http') && rawThumb !== coverUrl ? rawThumb : '',
    hqThumb,
    mqThumb,
    zeroThumb,
  ].filter((u, idx, arr) => Boolean(u) && u !== coverUrl && arr.indexOf(u) === idx);

  let seed = 0;
  for (let i = 0; i < videoId.length; i++) {
    seed += videoId.charCodeAt(i);
  }

  return {
    id: `yt-${videoId}`,
    videoId,
    title: cleanTitle,
    artist,
    album: params.album || 'YouTube Radio Mix',
    genre: 'Stream Audio',
    bpm: 0,
    duration: Math.round(duration),
    mood: { x: 0.1, y: 0.05 },
    tags: params.tags || ['youtube', 'mix'],
    coverSeed: Math.abs(seed),
    coverUrl,
    coverFallbacks,
    waveform: generateSyntheticWaveform(videoId, 100),
    streamUrl: `/api/music/stream?provider=youtube&id=${videoId}`,
    source: 'youtube',
    bitrate: '256 kbps',
    sampleRate: '48.0 kHz',
  };
}

function getTextString(val: unknown): string {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'object') {
    const obj = val as { toString?: () => string; text?: string };
    if (typeof obj.text === 'string' && obj.text.length > 0) return obj.text;
    if (typeof obj.toString === 'function') {
      const s = obj.toString();
      if (s && s !== '[object Object]') return s;
    }
  }
  return '';
}

function parseDurationClockText(raw: string): number {
  const match = String(raw || '').match(/(?:^|[^:\d])(\d{1,2}:[0-5]\d(?::[0-5]\d)?)(?!\d)/);
  if (!match) return 0;
  const parts = match[1].split(':').map((n) => parseInt(n, 10));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function extractNodeDurationSeconds(node: Record<string, unknown> | undefined | null): number {
  if (!node) return 0;
  const durationObj = node.duration as { seconds?: number; text?: string } | number | undefined;
  if (typeof durationObj === 'number' && Number.isFinite(durationObj) && durationObj > 0) {
    return Math.round(durationObj);
  }
  if (durationObj && typeof durationObj === 'object') {
    if (typeof durationObj.seconds === 'number' && Number.isFinite(durationObj.seconds) && durationObj.seconds > 0) {
      return Math.round(durationObj.seconds);
    }
    const parsed = parseDurationClockText(getTextString(durationObj));
    if (parsed > 0) return parsed;
  }
  const lengthObj = node.length as { seconds?: number; text?: string } | number | undefined;
  if (typeof lengthObj === 'number' && Number.isFinite(lengthObj) && lengthObj > 0) {
    return Math.round(lengthObj);
  }
  if (lengthObj && typeof lengthObj === 'object') {
    if (typeof lengthObj.seconds === 'number' && Number.isFinite(lengthObj.seconds) && lengthObj.seconds > 0) {
      return Math.round(lengthObj.seconds);
    }
    const parsed = parseDurationClockText(getTextString(lengthObj));
    if (parsed > 0) return parsed;
  }
  for (const key of ['duration_text', 'length_text', 'timestamp_text'] as const) {
    const parsed = parseDurationClockText(getTextString(node[key]));
    if (parsed > 0) return parsed;
  }
  const overlays = Array.isArray(node.thumbnail_overlays)
    ? (node.thumbnail_overlays as Record<string, unknown>[])
    : [];
  for (const ov of overlays) {
    const renderer = (ov?.time_status_renderer as Record<string, unknown> | undefined) || ov;
    const parsed = parseDurationClockText(getTextString(renderer?.text ?? ov?.text));
    if (parsed > 0) return parsed;
  }
  return 0;
}

function extractUpNextFromPanel(panel: unknown, seedVideoId: string): RecommendedTrack[] {
  const contents = (panel as { contents?: unknown[] })?.contents;
  if (!Array.isArray(contents)) return [];

  const results: RecommendedTrack[] = [];
  const seen = new Set<string>([seedVideoId]);

  for (const rawNode of contents) {
    if (!rawNode || typeof rawNode !== 'object') continue;
    const node = rawNode as Record<string, unknown>;
    const item =
      node.primary && typeof node.primary === 'object'
        ? (node.primary as Record<string, unknown>)
        : node;

    const videoId = typeof item.video_id === 'string' ? item.video_id : null;
    if (!videoId || seen.has(videoId) || !isValidYtVideoId(videoId)) continue;

    const duration = extractNodeDurationSeconds(item) || extractNodeDurationSeconds(node);

    const artistsArr = Array.isArray(item.artists)
      ? (item.artists as { name?: string }[])
          .map((a) => a?.name?.trim())
          .filter((name): name is string => Boolean(name))
      : [];
    const artist = artistsArr.length > 0 ? artistsArr.join(', ') : getTextString(item.author);

    const thumbs = Array.isArray(item.thumbnail)
      ? (item.thumbnail as { url?: string }[])
      : [];
    const thumbUrl = thumbs[0]?.url || thumbs[thumbs.length - 1]?.url || null;

    const albumObj = item.album as { name?: string } | undefined;
    const built = buildRecommendedTrack({
      videoId,
      title: getTextString(item.title),
      artist,
      duration,
      thumbnailUrl: thumbUrl,
      album: albumObj?.name || 'YouTube Music Mix',
      tags: ['youtube', 'ytmusic', 'mix'],
    });

    if (built) {
      seen.add(videoId);
      results.push(built);
    }
  }

  return results;
}

function extractFromWatchNextFeed(feed: unknown, seedVideoId: string): RecommendedTrack[] {
  if (!Array.isArray(feed)) return [];

  const results: RecommendedTrack[] = [];
  const seen = new Set<string>([seedVideoId]);

  for (const rawNode of feed) {
    if (!rawNode || typeof rawNode !== 'object') continue;
    const node = rawNode as Record<string, unknown>;
    const nodeType = (node.constructor as { type?: string } | undefined)?.type || (node.type as string | undefined);

    let videoId: string | null = null;
    let title = '';
    let artist = '';
    let duration = 0;
    let thumbnailUrl: string | null = null;
    let isLive = Boolean(node.is_live);

    if (nodeType === 'LockupView' || 'content_id' in node) {
      const contentType = String(node.content_type || 'VIDEO');
      if (contentType !== 'VIDEO' && contentType !== 'UNSPECIFIED') continue;
      videoId = typeof node.content_id === 'string' ? node.content_id : null;
      const metadata = node.metadata as Record<string, unknown> | null | undefined;
      title = getTextString(metadata?.title);
      const contentMetadata = metadata?.metadata as
        | { metadata_rows?: { metadata_parts?: { text?: unknown }[] }[] }
        | null
        | undefined;
      artist = getTextString(contentMetadata?.metadata_rows?.[0]?.metadata_parts?.[0]?.text);
      duration = extractNodeDurationSeconds(node);
      const contentImage = node.content_image as
        | { image?: { url?: string }[]; primary_thumbnail?: { image?: { url?: string }[] } }
        | null
        | undefined;
      const imgs = contentImage?.image || contentImage?.primary_thumbnail?.image || [];
      thumbnailUrl = imgs[0]?.url || null;
    } else {
      videoId = typeof node.video_id === 'string' ? node.video_id : null;
      title = getTextString(node.title);
      const authorObj = node.author as { name?: string } | string | undefined;
      artist =
        typeof authorObj === 'string'
          ? authorObj
          : authorObj?.name || getTextString(node.short_byline_text);
      duration = extractNodeDurationSeconds(node);
      const thumbs = Array.isArray(node.thumbnails)
        ? (node.thumbnails as { url?: string }[])
        : [];
      thumbnailUrl = thumbs[0]?.url || null;
    }

    if (isLive || !videoId || seen.has(videoId) || !isValidYtVideoId(videoId)) continue;

    const built = buildRecommendedTrack({
      videoId,
      title,
      artist,
      duration,
      thumbnailUrl,
      album: 'YouTube Related',
      tags: ['youtube', 'related'],
    });

    if (built) {
      seen.add(videoId);
      results.push(built);
    }
  }

  return results;
}

function setCachedRecommendations(videoId: string, tracks: RecommendedTrack[]): void {
  if (tracks.length === 0) return;
  const { cache } = getRecommendState();

  if (cache.has(videoId)) {
    cache.delete(videoId);
  }
  while (cache.size >= MAX_RECOMMEND_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (!oldestKey) break;
    cache.delete(oldestKey);
  }

  cache.set(videoId, {
    tracks,
    expiresAt: Date.now() + RECOMMEND_TTL_MS,
  });
}

async function queryInnertubeRelated(yt: Innertube, videoId: string): Promise<RecommendedTrack[]> {
  // Strictly use YouTube Music Automix / Up Next (avoid noisy non-music watch_next_feed)
  const panel = await yt.music.getUpNext(videoId, true);
  return extractUpNextFromPanel(panel, videoId);
}

/**
 * Fetch sanitized YouTube related tracks for a single 11-char video ID.
 * Strictly uses lightweight anonymous Innertube (retrieve_player: false, generate_session_locally: true)
 * with 6h LRU cache and 1 fast reset+retry on UND_ERR_SOCKET / fetch failed (never downloads player JS).
 */
export async function getRelatedTracks(rawVideoId: string): Promise<RecommendedTrack[]> {
  const videoId = extractCleanVideoId(rawVideoId);
  if (!videoId) return [];

  const { cache, inflight } = getRecommendState();
  const cached = cache.get(videoId);
  if (cached) {
    if (Date.now() < cached.expiresAt) {
      cache.delete(videoId);
      cache.set(videoId, cached);
      return cached.tracks;
    }
    cache.delete(videoId);
  }

  const existing = inflight.get(videoId);
  if (existing) {
    return existing;
  }

  const job = (async (): Promise<RecommendedTrack[]> => {
    try {
      const tracks = await runWithAnonymousInnertubeRetry((yt) =>
        queryInnertubeRelated(yt, videoId)
      );
      if (tracks.length > 0) {
        setCachedRecommendations(videoId, tracks);
        return tracks;
      }
    } catch (err) {
      console.warn(
        `[YT RECOMMEND] Related lookup failed for ${videoId}:`,
        err instanceof Error ? err.message : err
      );
    }

    return [];
  })();

  inflight.set(videoId, job);
  try {
    return await job;
  } finally {
    inflight.delete(videoId);
  }
}

/**
 * Fast, cookie-free YouTube music search via anonymous Innertube + yt-search fallback (ZERO yt-dlp).
 * Used by both cold-start discovery and `/api/music/recommend` fallback tiers.
 */
export async function searchRecommendedTracksFast(
  query: string,
  limit = 14,
  options?: {
    album?: string;
    tags?: string[];
    recommendReason?: string;
    seedTitles?: string[];
    budgetMs?: number;
  }
): Promise<RecommendedTrack[]> {
  const cleanQuery = (query || '').trim();
  if (!cleanQuery) return [];

  const startedAt = Date.now();
  const totalBudgetMs = Math.max(900, options?.budgetMs ?? FOR_YOU_BUILD_BUDGET_MS);
  const deadline = startedAt + totalBudgetMs;

  const targetCount = Math.max(4, Math.min(30, limit));
  const rawCandidates: RecommendedTrack[] = [];
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  const seedTitles = options?.seedTitles;

  const pushCandidate = (track: RecommendedTrack | null) => {
    if (!track) return;
    if (seenIds.has(track.videoId)) return;
    if (isJunkRecommendationTrack(track.title, track.duration, seedTitles)) return;
    const dedupeKey = normalizeTrackDedupeKey(track.artist, track.title);
    if (dedupeKey && seenKeys.has(dedupeKey)) return;
    seenIds.add(track.videoId);
    if (dedupeKey) seenKeys.add(dedupeKey);
    if (options?.recommendReason) {
      track.recommendReason = options.recommendReason;
    }
    rawCandidates.push(track);
  };

  // 1. Primary: anonymous lightweight YTMusic song search (zero cookies, zero yt-dlp, 1 socket retry)
  try {
    const remainingForYtMusic = Math.max(600, deadline - Date.now());
    const musicSearch = await withTimeout(
      runWithAnonymousInnertubeRetry((yt) => yt.music.search(cleanQuery, { type: 'song' })),
      remainingForYtMusic,
      null as Awaited<ReturnType<Innertube['music']['search']>> | null
    );
    const items = musicSearch?.songs?.contents || [];
    for (const rawNode of items) {
      if (!rawNode || typeof rawNode !== 'object') continue;
      const item = rawNode as unknown as {
        id?: string;
        title?: string;
        duration?: { seconds?: number };
        artists?: { name?: string }[];
        authors?: { name?: string }[];
        author?: { name?: string };
        album?: { name?: string };
        thumbnails?: { url?: string }[];
      };
      const videoId = item.id;
      if (!videoId || seenIds.has(videoId) || !isValidYtVideoId(videoId)) continue;
      const artistName =
        item.artists?.map((a) => a?.name?.trim()).filter(Boolean).join(', ') ||
        item.authors?.map((a) => a?.name?.trim()).filter(Boolean).join(', ') ||
        item.author?.name ||
        '';
      const built = buildRecommendedTrack({
        videoId,
        title: item.title,
        artist: artistName,
        duration: extractNodeDurationSeconds(item as unknown as Record<string, unknown>),
        thumbnailUrl: item.thumbnails?.[0]?.url || null,
        album: item.album?.name || options?.album || 'Recommended Single',
        tags: options?.tags || ['youtube', 'recommendation'],
      });
      pushCandidate(built);
      if (rawCandidates.length >= targetCount * 2) break;
    }
  } catch (err) {
    console.warn(
      '[YT RECOMMEND] Fast YTMusic search fallback:',
      err instanceof Error ? err.message : err
    );
  }

  // 2. Fallback / supplement with lightweight yt-search if still under target and within budget
  const remainingForFallback = deadline - Date.now();
  if (rawCandidates.length < targetCount && remainingForFallback > 400) {
    try {
      const ytQuery = /\bofficial\s+audio\b/i.test(cleanQuery)
        ? cleanQuery
        : `${cleanQuery} official audio`;
      const searchRes = await withTimeout<ytSearch.SearchResult | null>(
        ytSearch(ytQuery),
        remainingForFallback,
        null
      );
      const videos = searchRes?.videos || [];
      for (const v of videos) {
        if (!v?.videoId || seenIds.has(v.videoId) || !isValidYtVideoId(v.videoId)) continue;
        const vExt = v as unknown as {
          live?: boolean;
          isLive?: boolean;
          is_live?: boolean;
          is_upcoming?: boolean;
          type?: string;
          status?: string;
          watching?: number;
          seconds?: number;
          timestamp?: string;
          duration?: { seconds?: number; timestamp?: string };
        };
        if (
          vExt.live === true ||
          vExt.isLive === true ||
          vExt.is_live === true ||
          vExt.is_upcoming === true ||
          vExt.type === 'live' ||
          vExt.status === 'LIVE' ||
          vExt.status === 'UPCOMING' ||
          (typeof vExt.watching === 'number' && vExt.watching > 0) ||
          /^\s*LIVE(?:\s+NOW)?\s*$/i.test(vExt.timestamp || vExt.duration?.timestamp || '')
        ) {
          continue;
        }
        const duration =
          (typeof vExt.seconds === 'number' && vExt.seconds > 0 ? Math.round(vExt.seconds) : 0) ||
          (typeof vExt.duration?.seconds === 'number' && vExt.duration.seconds > 0
            ? Math.round(vExt.duration.seconds)
            : 0) ||
          parseDurationClockText(vExt.timestamp || vExt.duration?.timestamp || '');
        const built = buildRecommendedTrack({
          videoId: v.videoId,
          title: v.title,
          artist: v.author?.name,
          duration,
          thumbnailUrl: v.thumbnail || v.image,
          album: options?.album || 'Recommended Single',
          tags: options?.tags || ['youtube', 'recommendation'],
        });
        pushCandidate(built);
        if (rawCandidates.length >= targetCount * 2) break;
      }
    } catch (err) {
      console.warn('[YT RECOMMEND] Fast yt-search error:', err);
    }
  }

  return rawCandidates.slice(0, targetCount);
}

async function fetchNeutralColdStartTracks(
  refresh: boolean,
  excludeSet: Set<string>,
  excludeKeySet: Set<string>,
  dislikedSet: Set<string>,
  dislikedArtistSet: Set<string>,
  limit: number,
  budgetMs = FOR_YOU_BUILD_BUDGET_MS
): Promise<RecommendedTrack[]> {
  const queryIdx = refresh
    ? Math.floor(Math.random() * COLD_START_QUERIES.length)
    : 0;
  const query = COLD_START_QUERIES[queryIdx];

  let rawCandidates = await searchRecommendedTracksFast(query, Math.max(limit * 2, 24), {
    album: 'Discovery Mix',
    tags: ['youtube', 'discovery'],
    recommendReason: 'Discovery Mix • Popular Audio',
    budgetMs,
  });

  if (refresh && rawCandidates.length > 1) {
    rawCandidates = [...rawCandidates].sort(() => Math.random() - 0.5);
  }

  return selectDiverseTracks(
    rawCandidates.map((track, idx) => ({
      track,
      score: 100 - idx + (refresh ? Math.random() * 14 : Math.random() * 1.5),
    })),
    new Set<string>(),
    excludeSet,
    excludeKeySet,
    dislikedSet,
    dislikedArtistSet,
    [],
    limit
  );
}

interface ScoredCandidate {
  track: RecommendedTrack;
  score: number;
}

function selectDiverseTracks(
  candidates: ScoredCandidate[],
  seedIdSet: Set<string>,
  excludeSet: Set<string>,
  excludeKeySet: Set<string>,
  dislikedSet: Set<string>,
  dislikedArtistSet: Set<string>,
  seedTitles: string[],
  limit: number
): RecommendedTrack[] {
  const hardAllowed: ScoredCandidate[] = [];
  for (const item of candidates) {
    const { track } = item;
    if (seedIdSet.has(track.videoId)) continue;
    if (dislikedSet.has(track.videoId)) continue;
    const artistKey = normalizeArtistKey(track.artist);
    const primaryArtistKey = normalizePrimaryArtistKey(track.artist);
    if (
      (artistKey && dislikedArtistSet.has(artistKey)) ||
      (primaryArtistKey && dislikedArtistSet.has(primaryArtistKey))
    ) {
      continue;
    }
    if (isJunkRecommendationTrack(track.title, track.duration, seedTitles)) {
      continue;
    }
    hardAllowed.push(item);
  }

  const isRecentlyExcluded = (track: RecommendedTrack): boolean => {
    if (excludeSet.has(track.videoId)) return true;
    const dedupeKey = normalizeTrackDedupeKey(track.artist, track.title);
    return Boolean(dedupeKey && excludeKeySet.has(dedupeKey));
  };

  const nonExcluded = hardAllowed.filter(({ track }) => !isRecentlyExcluded(track));
  let pool: ScoredCandidate[];

  // Soft relaxation for recently played exclusions ONLY if < 6 candidates remain
  if (nonExcluded.length < 6 && hardAllowed.length > nonExcluded.length) {
    const excludedRemainder = hardAllowed
      .filter(({ track }) => isRecentlyExcluded(track))
      .map((item) => ({ ...item, score: item.score * 0.45 }));
    pool = [...nonExcluded, ...excludedRemainder];
  } else {
    pool = nonExcluded;
  }

  pool.sort((a, b) => b.score - a.score);

  // Dedupe by both videoId and canonical (artist + title) key, keeping highest-scoring variant
  const dedupedTracks: RecommendedTrack[] = [];
  const seenVideoIds = new Set<string>();
  const seenKeys = new Set<string>();
  for (const { track } of pool) {
    if (seenVideoIds.has(track.videoId)) continue;
    const key = normalizeTrackDedupeKey(track.artist, track.title);
    if (key && seenKeys.has(key)) continue;
    seenVideoIds.add(track.videoId);
    if (key) seenKeys.add(key);
    dedupedTracks.push(track);
  }

  // Never place the same artist closer than 3 other tracks when enough candidates exist
  return spaceTracksByArtist(dedupedTracks, {
    minGap: DEFAULT_MIN_ARTIST_GAP,
    maxPerArtist: 2,
    limit,
  });
}

/**
 * Build a personalized multi-user FOR YOU feed statelessly from user-supplied seeds and filters.
 */
export async function buildForYouFeed(params: BuildForYouParams): Promise<BuildForYouResult> {
  const limit = Math.max(10, Math.min(30, Math.round(params.limit || 20)));
  const refresh = Boolean(params.refresh);

  const dislikedSet = new Set<string>();
  for (const id of params.dislikedIds || []) {
    const clean = extractCleanVideoId(id);
    if (clean) dislikedSet.add(clean);
  }

  const excludeSet = new Set<string>();
  for (const id of params.excludeIds || []) {
    const clean = extractCleanVideoId(id);
    if (clean) excludeSet.add(clean);
  }
  if (params.mode === 'discover' && Array.isArray(params.libraryIds)) {
    for (const id of params.libraryIds) {
      const clean = extractCleanVideoId(id);
      if (clean) excludeSet.add(clean);
    }
  }

  const dislikedArtistSet = new Set<string>();
  for (const artist of params.dislikedArtists || []) {
    const norm = normalizeArtistKey(artist);
    if (norm) dislikedArtistSet.add(norm);
    const primary = normalizePrimaryArtistKey(artist);
    if (primary) dislikedArtistSet.add(primary);
  }

  const excludeKeySet = new Set<string>();
  for (const rawKey of params.excludeKeys || []) {
    if (typeof rawKey !== 'string') continue;
    const trimmed = rawKey.trim().toLowerCase();
    if (trimmed) excludeKeySet.add(trimmed);
  }

  const favoriteArtistSet = new Set<string>();
  for (const artist of params.favoriteArtists || []) {
    const norm = normalizeArtistKey(artist);
    if (norm) favoriteArtistSet.add(norm);
  }

  // Deduplicate and take up to 5 valid 11-char YouTube seed IDs
  const uniqueSeeds: { cleanId: string; weight: number; title?: string; artist?: string }[] = [];
  const seenSeedIds = new Set<string>();

  for (const seed of params.seeds || []) {
    const cleanId = extractCleanVideoId(seed?.id);
    if (!cleanId || seenSeedIds.has(cleanId) || dislikedSet.has(cleanId)) continue;
    seenSeedIds.add(cleanId);
    const weight =
      typeof seed.weight === 'number' && Number.isFinite(seed.weight)
        ? Math.max(0.1, Math.min(10, seed.weight))
        : 1;
    uniqueSeeds.push({
      cleanId,
      weight,
      title: seed.title?.trim(),
      artist: seed.artist?.trim(),
    });
    const seedDedupeKey = normalizeTrackDedupeKey(seed.artist, seed.title);
    if (seedDedupeKey) excludeKeySet.add(seedDedupeKey);
    if (uniqueSeeds.length >= 5) break;
  }

  const seedTitles = uniqueSeeds
    .map((s) => s.title)
    .filter((v): v is string => Boolean(v));

  const startedAt = Date.now();
  const deadline = startedAt + FOR_YOU_BUILD_BUDGET_MS;

  // Cold-start neutral popular feed when user has no valid listening seeds yet
  if (uniqueSeeds.length === 0) {
    const coldTracks = await fetchNeutralColdStartTracks(
      refresh,
      excludeSet,
      excludeKeySet,
      dislikedSet,
      dislikedArtistSet,
      limit,
      FOR_YOU_BUILD_BUDGET_MS
    );
    return {
      tracks: coldTracks,
      basedOn: [],
      coldStart: true,
      generatedAt: Date.now(),
    };
  }

  // Prioritize highest-weighted seeds and crawl strictly max 2 seeds in parallel under a hard 3500ms budget.
  // Stop early as soon as >= 15 eligible unique candidates have been collected or the budget expires.
  const orderedSeeds = [...uniqueSeeds].sort((a, b) => b.weight - a.weight);

  interface AggregatedCandidate {
    track: RecommendedTrack;
    score: number;
    hitCount: number;
    primaryReason: string;
  }

  const aggregated = new Map<string, AggregatedCandidate>();
  const eligibleIds = new Set<string>();
  const contributingLabels: string[] = [];
  const seenLabels = new Set<string>();

  for (let i = 0; i < orderedSeeds.length; i += FOR_YOU_MAX_CONCURRENT_SEEDS) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 150 || eligibleIds.size >= FOR_YOU_EARLY_RETURN_TRACKS) {
      break;
    }

    const batch = orderedSeeds.slice(i, i + FOR_YOU_MAX_CONCURRENT_SEEDS);
    const batchTimeoutMs = Math.min(SEED_TIMEOUT_MS, remainingMs);
    const batchSettled = await Promise.allSettled(
      batch.map((seed) => withTimeout(getRelatedTracks(seed.cleanId), batchTimeoutMs, []))
    );

    batchSettled.forEach((outcome, batchIdx) => {
      if (outcome.status !== 'fulfilled' || outcome.value.length === 0) return;

      const seed = batch[batchIdx];
      const seedLabel =
        (seed.artist && seed.artist !== 'YouTube Artist' ? seed.artist : '') ||
        seed.title ||
        seed.cleanId;
      const labelKey = seedLabel.toLowerCase();
      if (seedLabel && !seenLabels.has(labelKey)) {
        seenLabels.add(labelKey);
        contributingLabels.push(seedLabel);
      }

      outcome.value.forEach((rawTrack, pos) => {
        const posFactor = 1 / (1 + pos * 0.12);
        const contribution = seed.weight * posFactor;
        const existing = aggregated.get(rawTrack.videoId);

        if (existing) {
          existing.score += contribution;
          existing.hitCount += 1;
        } else {
          aggregated.set(rawTrack.videoId, {
            track: { ...rawTrack },
            score: contribution,
            hitCount: 1,
            primaryReason: seedLabel ? `Mix • Based on ${seedLabel}` : 'YouTube Mix',
          });
          const artistKey = normalizeArtistKey(rawTrack.artist);
          const primaryArtistKey = normalizePrimaryArtistKey(rawTrack.artist);
          const isBlocked =
            seenSeedIds.has(rawTrack.videoId) ||
            dislikedSet.has(rawTrack.videoId) ||
            (artistKey && dislikedArtistSet.has(artistKey)) ||
            (primaryArtistKey && dislikedArtistSet.has(primaryArtistKey)) ||
            isJunkRecommendationTrack(rawTrack.title, rawTrack.duration, seedTitles);
          if (!isBlocked) {
            eligibleIds.add(rawTrack.videoId);
          }
        }
      });
    });
  }

  // Fallback to neutral cold-start if every upstream seed call returned empty
  if (aggregated.size === 0) {
    const remainingBudget = Math.max(1200, deadline - Date.now());
    const fallbackTracks = await fetchNeutralColdStartTracks(
      refresh,
      excludeSet,
      excludeKeySet,
      dislikedSet,
      dislikedArtistSet,
      limit,
      remainingBudget
    );
    return {
      tracks: fallbackTracks,
      basedOn: [],
      coldStart: true,
      generatedAt: Date.now(),
    };
  }

  const scoredCandidates: ScoredCandidate[] = [];
  for (const entry of aggregated.values()) {
    const artistKey = normalizeArtistKey(entry.track.artist);
    // Intersection bonus across multiple seeds
    const intersectionBonus = entry.hitCount > 1 ? (entry.hitCount - 1) * 1.4 : 0;
    // Gentle favorite artist affinity without causing single-artist saturation
    const favBoost = artistKey && favoriteArtistSet.has(artistKey) ? 0.5 : 0;
    const baseScore = entry.score + intersectionBonus + favBoost;
    const finalScore = refresh
      ? baseScore * (0.45 + Math.random() * 1.15) + (Math.random() - 0.5) * 1.5
      : baseScore + (Math.random() - 0.5) * 0.35;
    const reason =
      entry.hitCount > 1
        ? `Matched across ${entry.hitCount} seeds`
        : entry.primaryReason;

    scoredCandidates.push({
      track: {
        ...entry.track,
        recommendReason: reason,
      },
      score: finalScore,
    });
  }

  const finalTracks = selectDiverseTracks(
    scoredCandidates,
    seenSeedIds,
    excludeSet,
    excludeKeySet,
    dislikedSet,
    dislikedArtistSet,
    seedTitles,
    limit
  );

  // Fallback label list if contributingLabels didn't populate cleanly
  const basedOn =
    contributingLabels.length > 0
      ? contributingLabels.slice(0, 3)
      : uniqueSeeds
          .map((s) => s.artist || s.title)
          .filter((v): v is string => Boolean(v))
          .slice(0, 3);

  return {
    tracks: finalTracks,
    basedOn,
    coldStart: false,
    generatedAt: Date.now(),
  };
}
