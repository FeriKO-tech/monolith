// ECHOLITH - Spotify Catalog Bridge & Cross-Provider Audio Cascade (YT Music -> YouTube UGC -> SoundCloud -> Audius)
// Strictly lightweight HTTP fetch (zero yt-dlp, zero Playwright, zero ffmpeg) with bounded LRU caches.

import ytSearch from 'yt-search';
import { generateSyntheticWaveform } from './waveformUtils';
import { isLiveYtItem, searchYoutubeFastJSON } from './yt-music-helpers';
import { filterMusicOnlyTracks } from './musicContentFilter';
import { findBestSoundCloudMatch } from './soundcloud';
import {
  buildMultiProviderSearchQueries,
  normalizeTextForMatch,
  pickBestTrackMatchWithScore,
} from './trackMatchScore';

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SPOTIFY_TRACK_URL_RE =
  /^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:embed\/)?track\/([A-Za-z0-9]{10,40})(?:[/?#].*)?$/i;
const SPOTIFY_TRACK_URI_RE = /^spotify:track:([A-Za-z0-9]{10,40})$/i;

const AUDIUS_HOSTS = [
  'https://discoveryprovider.audius.co',
  'https://discoveryprovider2.audius.co',
];

const META_CACHE_MAX = 300;
const META_CACHE_TTL_MS = 30 * 60 * 1000;
const CATALOG_CACHE_MAX = 300;
const CATALOG_CACHE_TTL_MS = 15 * 60 * 1000;
const RESOLVE_CACHE_MAX = 400;
const RESOLVE_CACHE_TTL_MS = 30 * 60 * 1000;

export interface SpotifyTrackMetadata {
  spotifyId: string;
  title: string;
  artist: string;
  album?: string;
  coverUrl?: string;
  durationSec: number;
}

export interface CatalogTrackResult {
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
  source: 'spotify' | 'youtube' | 'soundcloud' | 'audius';
  bitrate: string;
  sampleRate: string;
  externalUrl?: string;
  catalogMeta?: boolean;
}

interface LruEntry<T> {
  value: T;
  expiresAt: number;
}

interface SpotifyCatalogGlobalState {
  trackMetaCache: Map<string, LruEntry<SpotifyTrackMetadata>>;
  catalogSearchCache: Map<string, LruEntry<CatalogTrackResult[]>>;
  resolveAudioCache: Map<string, LruEntry<CatalogTrackResult>>;
}

const globalCatalogStore = globalThis as typeof globalThis & {
  __monolithSpotifyCatalog?: SpotifyCatalogGlobalState;
};

function getCatalogState(): SpotifyCatalogGlobalState {
  if (!globalCatalogStore.__monolithSpotifyCatalog) {
    globalCatalogStore.__monolithSpotifyCatalog = {
      trackMetaCache: new Map(),
      catalogSearchCache: new Map(),
      resolveAudioCache: new Map(),
    };
  }
  return globalCatalogStore.__monolithSpotifyCatalog;
}

function lruGet<T>(map: Map<string, LruEntry<T>>, key: string): T | null {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    map.delete(key);
    return null;
  }
  map.delete(key);
  map.set(key, entry);
  return entry.value;
}

function lruSet<T>(
  map: Map<string, LruEntry<T>>,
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
  const onAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort(externalSignal.reason);
    else externalSignal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    controller.abort(new DOMException('Catalog request timed out', 'TimeoutError'));
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
    },
  };
}

function cleanText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0) || 101;
}

export function extractSpotifyTrackId(raw: string): string | null {
  const trimmed = (raw || '').trim();
  const webMatch = trimmed.match(SPOTIFY_TRACK_URL_RE);
  if (webMatch?.[1]) return webMatch[1];
  const uriMatch = trimmed.match(SPOTIFY_TRACK_URI_RE);
  if (uriMatch?.[1]) return uriMatch[1];
  return null;
}

function findTrackEntityDeep(node: unknown, depth = 0): Record<string, unknown> | null {
  if (!node || typeof node !== 'object' || depth > 8) return null;
  const rec = node as Record<string, unknown>;
  if (
    (rec.type === 'track' || typeof rec.duration === 'number' || typeof rec.duration_ms === 'number') &&
    (typeof rec.name === 'string' || typeof rec.title === 'string') &&
    (Array.isArray(rec.artists) || typeof rec.subtitle === 'string')
  ) {
    return rec;
  }
  if (rec.entity && typeof rec.entity === 'object') {
    const found = findTrackEntityDeep(rec.entity, depth + 1);
    if (found) return found;
  }
  for (const val of Object.values(rec)) {
    if (val && typeof val === 'object') {
      const hit = findTrackEntityDeep(val, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function extractSpotifyCover(entity: Record<string, unknown>): string | undefined {
  const visual = entity.visualIdentity as { image?: { url?: string }[] } | undefined;
  if (Array.isArray(visual?.image) && visual.image[0]?.url) return visual.image[0].url;
  const coverArt = entity.coverArt as { sources?: { url?: string }[] } | undefined;
  if (Array.isArray(coverArt?.sources) && coverArt.sources[0]?.url) return coverArt.sources[0].url;
  const album = entity.album as { images?: { url?: string }[] } | undefined;
  if (Array.isArray(album?.images) && album.images[0]?.url) return album.images[0].url;
  const images = entity.images as { url?: string }[] | undefined;
  if (Array.isArray(images) && images[0]?.url) return images[0].url;
  return undefined;
}

/**
 * Fetch exact metadata for a Spotify track ID using lightweight keyless embed HTML + oEmbed fallback.
 */
export async function fetchSpotifyTrackMetadata(
  trackId: string,
  options?: { timeoutMs?: number; signal?: AbortSignal }
): Promise<SpotifyTrackMetadata | null> {
  const cleanId = (trackId || '').trim();
  if (!/^[A-Za-z0-9]{10,40}$/.test(cleanId)) return null;

  const state = getCatalogState();
  const cached = lruGet(state.trackMetaCache, cleanId);
  if (cached) return cached;

  const timeoutMs = options?.timeoutMs ?? 2500;
  const { signal, cleanup } = createTimedSignal(timeoutMs, options?.signal);

  try {
    // 1. Primary: Spotify embed page JSON (__NEXT_DATA__ / initial-state / resource)
    const embedRes = await fetch(`https://open.spotify.com/embed/track/${cleanId}`, {
      headers: {
        'User-Agent': DESKTOP_UA,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal,
    }).catch(() => null);

    if (embedRes?.ok) {
      const html = await embedRes.text();
      const jsonCandidates: unknown[] = [];

      const nextData = html.match(/<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
      if (nextData?.[1]) {
        try {
          jsonCandidates.push(JSON.parse(nextData[1]));
        } catch {}
      }

      const initState = html.match(/<script[^>]*id=["']initial-state["'][^>]*>([\s\S]*?)<\/script>/i);
      if (initState?.[1]) {
        const raw = initState[1].trim();
        try {
          jsonCandidates.push(JSON.parse(raw));
        } catch {
          try {
            jsonCandidates.push(JSON.parse(Buffer.from(raw, 'base64').toString('utf8')));
          } catch {}
        }
      }

      const resource = html.match(/<script[^>]*id=["']resource["'][^>]*>([\s\S]*?)<\/script>/i);
      if (resource?.[1]) {
        const raw = resource[1].trim();
        try {
          jsonCandidates.push(JSON.parse(raw));
        } catch {
          try {
            jsonCandidates.push(JSON.parse(decodeURIComponent(raw)));
          } catch {}
        }
      }

      for (const cand of jsonCandidates) {
        const entity = findTrackEntityDeep(cand);
        if (!entity) continue;
        const title = cleanText(entity.name || entity.title);
        if (!title) continue;
        const artistsArr = Array.isArray(entity.artists)
          ? entity.artists
              .map((a) => cleanText((a as { name?: unknown })?.name))
              .filter(Boolean)
          : [];
        const artist = artistsArr.join(', ') || cleanText(entity.subtitle) || 'Spotify Artist';
        const rawDur = Number(entity.duration ?? entity.duration_ms ?? 0);
        const durationSec =
          Number.isFinite(rawDur) && rawDur > 0
            ? Math.max(1, Math.round(rawDur > 2000 ? rawDur / 1000 : rawDur))
            : 0;
        const coverUrl = extractSpotifyCover(entity);
        const albumObj = entity.album as { name?: unknown } | undefined;
        const album = cleanText(albumObj?.name) || undefined;

        const meta: SpotifyTrackMetadata = {
          spotifyId: cleanId,
          title,
          artist,
          ...(album ? { album } : {}),
          ...(coverUrl ? { coverUrl } : {}),
          durationSec,
        };
        lruSet(state.trackMetaCache, cleanId, meta, META_CACHE_TTL_MS, META_CACHE_MAX);
        return meta;
      }
    }

    // 2. Fallback: keyless Spotify oEmbed
    const oembedRes = await fetch(
      `https://open.spotify.com/oembed?url=${encodeURIComponent(
        `https://open.spotify.com/track/${cleanId}`
      )}`,
      {
        headers: { 'User-Agent': DESKTOP_UA, Accept: 'application/json' },
        signal,
      }
    ).catch(() => null);

    if (oembedRes?.ok) {
      const data = (await oembedRes.json().catch(() => null)) as {
        title?: string;
        thumbnail_url?: string;
      } | null;
      const rawTitle = cleanText(data?.title);
      if (rawTitle) {
        const meta: SpotifyTrackMetadata = {
          spotifyId: cleanId,
          title: rawTitle,
          artist: '',
          ...(typeof data?.thumbnail_url === 'string' && data.thumbnail_url.startsWith('https://')
            ? { coverUrl: data.thumbnail_url }
            : {}),
          durationSec: 0,
        };
        lruSet(state.trackMetaCache, cleanId, meta, META_CACHE_TTL_MS, META_CACHE_MAX);
        return meta;
      }
    }

    return null;
  } catch {
    return null;
  } finally {
    cleanup();
  }
}

interface DeezerSearchItem {
  id?: number;
  title?: string;
  duration?: number;
  link?: string;
  artist?: { name?: string };
  album?: {
    title?: string;
    cover_big?: string;
    cover_xl?: string;
    cover_medium?: string;
  };
}

interface ItunesSearchItem {
  trackId?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  primaryGenreName?: string;
  trackTimeMillis?: number;
  artworkUrl100?: string;
  trackViewUrl?: string;
}

/**
 * Search official label catalog (Spotify/Apple/Deezer release metadata) via keyless Deezer Search API
 * with iTunes Search fallback. Strict <= 2200ms timeout, bounded LRU cache.
 */
export async function searchSpotifyCatalog(
  query: string,
  options?: { limit?: number; timeoutMs?: number; signal?: AbortSignal }
): Promise<CatalogTrackResult[]> {
  const cleanQuery = (query || '').trim();
  if (!cleanQuery) return [];
  const limit = Math.max(1, Math.min(20, options?.limit ?? 12));
  const timeoutMs = Math.min(2800, Math.max(500, options?.timeoutMs ?? 2000));

  const state = getCatalogState();
  const cacheKey = `${cleanQuery.toLowerCase()}::${limit}`;
  const cached = lruGet(state.catalogSearchCache, cacheKey);
  if (cached) return cached;

  const { signal, cleanup } = createTimedSignal(timeoutMs, options?.signal);
  try {
    // 1. Primary: Deezer public catalog search (clean studio 500x500 covers + exact label metadata)
    const dzRes = await fetch(
      `https://api.deezer.com/search?q=${encodeURIComponent(cleanQuery)}&limit=${limit}`,
      {
        headers: { 'User-Agent': DESKTOP_UA, Accept: 'application/json' },
        signal,
      }
    ).catch(() => null);

    if (dzRes?.ok) {
      const json = (await dzRes.json().catch(() => null)) as { data?: DeezerSearchItem[] } | null;
      const rows = Array.isArray(json?.data) ? json.data : [];
      if (rows.length > 0) {
        const mapped: CatalogTrackResult[] = [];
        for (const item of rows) {
          if (!item?.id || !item?.title) continue;
          const title = cleanText(item.title);
          const artist = cleanText(item.artist?.name) || 'Unknown Artist';
          const album = cleanText(item.album?.title) || 'Catalog Release';
          const duration =
            typeof item.duration === 'number' && Number.isFinite(item.duration) && item.duration > 0
              ? Math.round(item.duration)
              : 0;
          const coverUrl =
            item.album?.cover_big || item.album?.cover_xl || item.album?.cover_medium || undefined;
          const coverFallbacks = [item.album?.cover_xl, item.album?.cover_medium].filter(
            (u): u is string => Boolean(u) && u !== coverUrl
          );
          const id = `cat-dz-${item.id}`;
          const qs = new URLSearchParams({
            title,
            artist,
            ...(duration > 0 ? { duration: String(duration) } : {}),
            ...(coverUrl ? { coverUrl } : {}),
            ...(album ? { album } : {}),
          });
          mapped.push({
            id,
            title,
            artist,
            album,
            genre: 'Catalog',
            bpm: 0,
            duration,
            mood: { x: 0.1, y: 0.1 },
            tags: ['catalog', 'spotify'],
            coverSeed: hashSeed(id),
            ...(coverUrl ? { coverUrl } : {}),
            ...(coverFallbacks.length > 0 ? { coverFallbacks } : {}),
            waveform: generateSyntheticWaveform(id, 100),
            streamUrl: `/api/music/resolve-track?${qs.toString()}`,
            source: 'spotify',
            bitrate: 'Auto YT / SC',
            sampleRate: '48.0 kHz',
            ...(item.link ? { externalUrl: item.link } : {}),
            catalogMeta: true,
          });
        }
        if (mapped.length > 0) {
          lruSet(state.catalogSearchCache, cacheKey, mapped, CATALOG_CACHE_TTL_MS, CATALOG_CACHE_MAX);
          return mapped;
        }
      }
    }

    // 2. Fallback: keyless Apple iTunes Search API
    const itRes = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(
        cleanQuery
      )}&media=music&entity=song&limit=${limit}`,
      {
        headers: { 'User-Agent': DESKTOP_UA, Accept: 'application/json' },
        signal,
      }
    ).catch(() => null);

    if (itRes?.ok) {
      const json = (await itRes.json().catch(() => null)) as {
        results?: ItunesSearchItem[];
      } | null;
      const rows = Array.isArray(json?.results) ? json.results : [];
      const mapped: CatalogTrackResult[] = [];
      for (const item of rows) {
        if (!item?.trackId || !item?.trackName) continue;
        const title = cleanText(item.trackName);
        const artist = cleanText(item.artistName) || 'Unknown Artist';
        const album = cleanText(item.collectionName) || 'Catalog Release';
        const duration =
          typeof item.trackTimeMillis === 'number' && item.trackTimeMillis > 0
            ? Math.round(item.trackTimeMillis / 1000)
            : 0;
        const coverUrl = item.artworkUrl100
          ? item.artworkUrl100.replace(/100x100bb/i, '500x500bb')
          : undefined;
        const id = `cat-it-${item.trackId}`;
        const qs = new URLSearchParams({
          title,
          artist,
          ...(duration > 0 ? { duration: String(duration) } : {}),
          ...(coverUrl ? { coverUrl } : {}),
          ...(album ? { album } : {}),
        });
        mapped.push({
          id,
          title,
          artist,
          album,
          genre: cleanText(item.primaryGenreName) || 'Catalog',
          bpm: 0,
          duration,
          mood: { x: 0.1, y: 0.1 },
          tags: ['catalog', 'spotify'],
          coverSeed: hashSeed(id),
          ...(coverUrl ? { coverUrl } : {}),
          waveform: generateSyntheticWaveform(id, 100),
          streamUrl: `/api/music/resolve-track?${qs.toString()}`,
          source: 'spotify',
          bitrate: 'Auto YT / SC',
          sampleRate: '48.0 kHz',
          ...(item.trackViewUrl ? { externalUrl: item.trackViewUrl } : {}),
          catalogMeta: true,
        });
      }
      if (mapped.length > 0) {
        lruSet(state.catalogSearchCache, cacheKey, mapped, CATALOG_CACHE_TTL_MS, CATALOG_CACHE_MAX);
        return mapped;
      }
    }

    return [];
  } catch {
    return [];
  } finally {
    cleanup();
  }
}

async function searchYoutubeUgcFallback(
  query: string,
  timeoutMs: number
): Promise<CatalogTrackResult[]> {
  if (!query || timeoutMs < 350) return [];
  try {
    const res = await Promise.race([
      ytSearch(query) as Promise<{
        videos?: Array<{
          videoId?: string;
          title?: string;
          author?: { name?: string };
          seconds?: number;
          thumbnail?: string;
          image?: string;
        }>;
      }>,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    const vids = Array.isArray(res?.videos) ? res.videos.slice(0, 15) : [];
    const normalized = vids
      .filter((v) => Boolean(v?.videoId) && !isLiveYtItem(v))
      .map((v) => {
        const videoId = String(v.videoId);
        const channel = v.author?.name || '';
        const mainCover = v.thumbnail || v.image;
        return {
          id: `yt-${videoId}`,
          title: v.title || 'YouTube Audio',
          artist: channel.replace(/\s*-\s*Topic$/i, '').trim() || 'YouTube Audio',
          channel,
          album: '',
          genre: 'YouTube',
          bpm: 0,
          duration: typeof v.seconds === 'number' && v.seconds > 0 ? Math.round(v.seconds) : 0,
          mood: { x: 0.1, y: 0 },
          tags: ['youtube', 'stream'],
          coverSeed: hashSeed(`yt-${videoId}`),
          ...(mainCover ? { coverUrl: mainCover } : {}),
          coverFallbacks: [
            `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
            `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
          ].filter((u) => u !== mainCover),
          waveform: generateSyntheticWaveform(videoId, 100),
          streamUrl: `/api/music/stream?provider=youtube&id=${videoId}`,
          source: 'youtube' as const,
          bitrate: '256 kbps',
          sampleRate: '48.0 kHz',
        };
      });
    return filterMusicOnlyTracks(normalized, { origin: 'youtube-web' }).map((item) => {
      const copy = { ...item };
      delete (copy as { channel?: string }).channel;
      return copy;
    });
  } catch {
    return [];
  }
}

async function searchAudiusFallback(
  query: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<CatalogTrackResult[]> {
  if (!query || timeoutMs < 350) return [];
  const { signal: timedSignal, cleanup } = createTimedSignal(timeoutMs, signal);
  try {
    for (const host of AUDIUS_HOSTS) {
      const res = await fetch(
        `${host}/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=MONOLITH`,
        {
          headers: { Accept: 'application/json' },
          signal: timedSignal,
        }
      ).catch(() => null);
      if (!res?.ok) continue;
      const json = (await res.json().catch(() => null)) as {
        data?: Array<{
          id?: string;
          title?: string;
          duration?: number;
          genre?: string;
          bpm?: number;
          artwork?: { '480x480'?: string; '1000x1000'?: string; '150x150'?: string };
          user?: { name?: string; handle?: string };
        }>;
      } | null;
      const rows = Array.isArray(json?.data) ? json.data.slice(0, 10) : [];
      return rows
        .filter((r) => Boolean(r?.id && r?.title))
        .map((r) => {
          const aid = String(r.id);
          const coverUrl =
            r.artwork?.['480x480'] || r.artwork?.['1000x1000'] || r.artwork?.['150x150'];
          return {
            id: `audius-${aid}`,
            title: cleanText(r.title) || 'Audius Track',
            artist: cleanText(r.user?.name || r.user?.handle) || 'Audius Creator',
            album: cleanText(r.genre) || 'Audius',
            genre: cleanText(r.genre) || 'Electronic',
            bpm: typeof r.bpm === 'number' && r.bpm > 0 ? Math.round(r.bpm) : 0,
            duration: typeof r.duration === 'number' && r.duration > 0 ? Math.round(r.duration) : 0,
            mood: { x: 0, y: 0.1 },
            tags: ['audius', 'stream'],
            coverSeed: hashSeed(`audius-${aid}`),
            ...(coverUrl ? { coverUrl } : {}),
            waveform: generateSyntheticWaveform(aid, 100),
            streamUrl: `/api/music/stream?provider=audius&id=${aid}`,
            source: 'audius' as const,
            bitrate: '320 kbps',
            sampleRate: '48.0 kHz',
          };
        });
    }
    return [];
  } catch {
    return [];
  } finally {
    cleanup();
  }
}

/**
 * Cross-provider audio resolver for Spotify links & Catalog tracks:
 * Cascade: 1) YouTube Music -> 2) YouTube UGC -> 3) SoundCloud Native -> 4) Audius.
 * Preserves studio cover & clean catalog tags while attaching the winning playable audio stream.
 */
export async function resolveCatalogTrackAudio(
  input: {
    title: string;
    artist: string;
    durationSec?: number;
    coverUrl?: string;
    album?: string;
  },
  options?: { signal?: AbortSignal }
): Promise<CatalogTrackResult | null> {
  const cleanTitle = cleanText(input.title);
  const cleanArtist = cleanText(input.artist);
  const durationSec =
    typeof input.durationSec === 'number' && Number.isFinite(input.durationSec) && input.durationSec > 0
      ? Math.round(input.durationSec)
      : 0;
  if (!cleanTitle && !cleanArtist) return null;

  const state = getCatalogState();
  const cacheKey = `${normalizeTextForMatch(cleanArtist)}::${normalizeTextForMatch(cleanTitle)}::${Math.round(
    durationSec / 5
  )}`;
  const cached = lruGet(state.resolveAudioCache, cacheKey);
  if (cached) return cached;

  const queries = buildMultiProviderSearchQueries({
    title: cleanTitle,
    artist: cleanArtist,
    durationSec,
  });
  const searchQuery = queries.primary || cleanTitle || cleanArtist;

  // Stage 1: Parallel YouTube Music + SoundCloud Native (fast HTTP fetch, zero yt-dlp)
  const [ytMusicSettled, scSettled] = await Promise.allSettled([
    searchYoutubeFastJSON(searchQuery, {
      filter: 'tracks',
      includeTracks: true,
      includeArtists: false,
      includePlaylists: false,
      tracksTimeoutMs: 2500,
      entityTimeoutMs: 0,
    }),
    findBestSoundCloudMatch(cleanTitle, cleanArtist, durationSec, {
      timeoutMs: 2600,
      signal: options?.signal,
      minScore: 38,
    }),
  ]);

  const ytMusicTracks =
    ytMusicSettled.status === 'fulfilled' && Array.isArray(ytMusicSettled.value?.tracks)
      ? (ytMusicSettled.value.tracks as CatalogTrackResult[])
      : [];
  let bestYt = pickBestTrackMatchWithScore(
    { title: cleanTitle, artist: cleanArtist, durationSec },
    ytMusicTracks,
    { provider: 'youtube', minScoreOverride: 34 }
  );

  // Stage 2: If YT Music missed or scored low (< 62), probe regular YouTube UGC (unreleased/official uploads)
  if ((!bestYt || bestYt.score < 62) && !options?.signal?.aborted) {
    const ugcQuery = queries.fallback || `${searchQuery} audio`;
    const ugcTracks = await searchYoutubeUgcFallback(ugcQuery, 1900);
    const bestUgc = pickBestTrackMatchWithScore(
      { title: cleanTitle, artist: cleanArtist, durationSec },
      ugcTracks,
      { provider: 'youtube', relaxed: true, minScoreOverride: 34 }
    );
    if (bestUgc && (!bestYt || bestUgc.score > bestYt.score)) {
      bestYt = bestUgc;
    }
  }

  const bestSc = scSettled.status === 'fulfilled' ? scSettled.value : null;

  let winner: CatalogTrackResult | null = null;
  if (bestYt && (!bestSc || bestYt.score >= 58 || bestYt.score + 12 >= bestSc.score)) {
    winner = bestYt.track;
  } else if (bestSc && bestSc.score >= 42) {
    winner = bestSc.track as CatalogTrackResult;
  } else if (bestYt) {
    winner = bestYt.track;
  } else if (bestSc) {
    winner = bestSc.track as CatalogTrackResult;
  }

  // Stage 3: Audius last-resort fallback
  if (!winner && !options?.signal?.aborted) {
    const audiusTracks = await searchAudiusFallback(searchQuery, 1800, options?.signal);
    const bestAudius = pickBestTrackMatchWithScore(
      { title: cleanTitle, artist: cleanArtist, durationSec },
      audiusTracks,
      { provider: 'audius', relaxed: true, minScoreOverride: 28 }
    );
    if (bestAudius) {
      winner = bestAudius.track;
    }
  }

  if (!winner) return null;

  // Enrich winning audio track with clean studio cover & metadata from Spotify/Catalog
  const studioCover = cleanText(input.coverUrl);
  const fallbacks = [
    ...(studioCover && winner.coverUrl && winner.coverUrl !== studioCover ? [winner.coverUrl] : []),
    ...(Array.isArray(winner.coverFallbacks) ? winner.coverFallbacks : []),
  ];

  const enriched: CatalogTrackResult = {
    ...winner,
    ...(cleanTitle ? { title: cleanTitle } : {}),
    ...(cleanArtist ? { artist: cleanArtist } : {}),
    ...(cleanText(input.album) ? { album: cleanText(input.album) } : {}),
    ...(studioCover ? { coverUrl: studioCover } : {}),
    ...(fallbacks.length > 0 ? { coverFallbacks: Array.from(new Set(fallbacks)) } : {}),
    duration: winner.duration > 0 ? winner.duration : durationSec,
    catalogMeta: false,
  };

  lruSet(state.resolveAudioCache, cacheKey, enriched, RESOLVE_CACHE_TTL_MS, RESOLVE_CACHE_MAX);
  return enriched;
}
