// MONOLITH — Shared Anonymous YouTube Music Helpers & Bounded Caches
import ytSearch from 'yt-search';
import { cleanArtistName, extractCleanVideoId, getAnonymousInnertube } from './yt-recommend';
import { generateSyntheticWaveform } from './waveformUtils';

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

function parseDurationSeconds(item: any): number {
  const sec = Number(item?.duration?.seconds);
  if (Number.isFinite(sec) && sec > 0) return Math.round(sec);

  const text = extractText(item?.duration?.text ?? item?.duration);
  if (!text) return 0;
  const parts = text
    .split(':')
    .map((p) => Number.parseInt(p.trim(), 10))
    .filter((n) => Number.isFinite(n));
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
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
    item?.overlay?.content?.endpoint?.payload?.videoId;
  const videoId = extractCleanVideoId(typeof rawId === 'string' ? rawId : null);
  if (!videoId) return null;

  const title = extractText(item?.title) || extractText(item?.name) || 'Unknown Track';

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
    'YouTube Music';

  const duration = parseDurationSeconds(item) || 200;
  const thumbs = extractThumbnails(item);
  const primaryCover =
    thumbs[0] ||
    fallbackCover ||
    `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  const fallbacks = [
    ...thumbs.slice(1),
    `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
  ].filter((u, i, arr) => Boolean(u) && u !== primaryCover && arr.indexOf(u) === i);

  return {
    id: `yt-${videoId}`,
    title,
    artist,
    album: albumName,
    genre: 'YouTube Music',
    bpm: 120,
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
    const yt = await withTimeout(getAnonymousInnertube(), 2500, 'Innertube init');
    try {
      const sections = await withTimeout(
        yt.music.getSearchSuggestions(clean),
        2200,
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

/**
 * Fast anonymous Innertube track search fallback (no Python/yt-dlp process spawn).
 */
export async function searchYouTubeSongsFast(
  query: string,
  timeoutMs = 3500
): Promise<NormalizedTrackItem[]> {
  const clean = query.trim();
  if (!clean) return [];

  const controllerTimeout = Math.max(800, timeoutMs);
  const yt = await withTimeout(getAnonymousInnertube(), Math.min(2500, controllerTimeout), 'Innertube init');
  const songRes = await withTimeout(
    yt.music.search(clean, { type: 'song' }),
    controllerTimeout,
    'YTMusic fast song search'
  );

  const items: any[] = songRes?.songs?.contents || [];
  const tracks: NormalizedTrackItem[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const normalized = buildTrackFromYtItem(item);
    if (!normalized || seen.has(normalized.id)) continue;
    if (normalized.duration > 0 && (normalized.duration < 45 || normalized.duration > 600)) {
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
      Math.min(2000, timeoutMs),
      'Innertube init'
    );
    const remainingBudget = Math.max(800, timeoutMs - (Date.now() - startedAt));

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
          avatarUrl: thumbs[0],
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
          coverUrl: thumbs[0],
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
 */
export async function fetchArtistProfile(params: {
  id?: string;
  name?: string;
}): Promise<ArtistProfileResponse | null> {
  const rawId = params.id?.trim() || '';
  const rawName = cleanArtistName(params.name?.trim() || '');
  if (!rawId && !rawName) return null;

  const store = getHelperStore();
  const cacheKey = rawId ? `id:${rawId}` : `name:${rawName.toLowerCase()}`;
  const cached = getCached(store.artist, cacheKey);
  if (cached) return cached;

  let resolvedId = rawId;
  let artistName = rawName || 'Artist';
  let description = '';
  let avatarUrl: string | undefined;
  let bannerUrl: string | undefined;
  let subscribers: string | undefined;

  const topTracks: NormalizedTrackItem[] = [];
  const seenTrackIds = new Set<string>();
  const albums: AlbumSummary[] = [];
  const seenAlbumIds = new Set<string>();
  const relatedArtists: ArtistSummary[] = [];
  const seenRelatedIds = new Set<string>();

  const pushTrack = (t: NormalizedTrackItem | null) => {
    if (!t || seenTrackIds.has(t.id)) return;
    seenTrackIds.add(t.id);
    topTracks.push(t);
  };

  try {
    const yt = await withTimeout(getAnonymousInnertube(), 3500, 'Innertube init');

    // Step 1: Resolve browseId if only artist name was supplied
    if (!resolvedId && rawName) {
      try {
        const searchRes = await withTimeout(
          yt.music.search(rawName, { type: 'artist' }),
          3500,
          'Artist lookup'
        );
        const candidates = searchRes?.artists?.contents || [];
        if (candidates.length > 0) {
          const normalizedTarget = rawName.toLowerCase();
          const best =
            candidates.find((c) => {
              const candName = cleanArtistName(extractText(c.name || c.title)).toLowerCase();
              return candName === normalizedTarget;
            }) || candidates[0];

          const candidateId = extractBrowseId(best);
          if (candidateId) {
            resolvedId = candidateId;
            artistName = cleanArtistName(extractText(best.name || best.title)) || artistName;
            subscribers = best.subscribers || extractText(best.subtitle) || undefined;
            const thumbs = extractThumbnails(best);
            if (thumbs[0]) avatarUrl = thumbs[0];
          }
        }
      } catch (err) {
        console.warn('[ARTIST SEARCH LOOKUP]', err instanceof Error ? err.message : err);
      }
    }

    // Step 2: Load full YouTube Music Artist profile via getArtist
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
          if (headerName) artistName = headerName;

          const headerDesc = extractText(header.description);
          if (headerDesc) description = headerDesc;

          const headerThumbs = extractThumbnails(header);
          if (headerThumbs.length > 0) {
            bannerUrl = headerThumbs[0];
            avatarUrl = avatarUrl || headerThumbs[headerThumbs.length - 1] || headerThumbs[0];
          }

          if (!subscribers) {
            subscribers =
              extractText(header.subscription_button?.subscriber_count) ||
              extractText(header.subscription_button?.subscribe_accessibility_label) ||
              undefined;
          }
        }

        const sections = artistPage?.sections || [];
        for (const section of sections) {
          const secAny: any = section;
          const shelfTitle = extractText(secAny?.title || secAny?.header?.title).toLowerCase();
          const items: any[] = Array.isArray(secAny?.contents) ? secAny.contents : [];

          for (const item of items) {
            const itemType = String(item?.item_type || '').toLowerCase();
            const hasVideoId = Boolean(
              item?.id &&
                extractCleanVideoId(typeof item.id === 'string' ? item.id : null) &&
                itemType !== 'album' &&
                itemType !== 'artist'
            );

            if (itemType === 'song' || itemType === 'video' || hasVideoId) {
              if (topTracks.length < 20) {
                pushTrack(buildTrackFromYtItem(item, artistName));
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
                  coverUrl: thumbs[0],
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
                  avatarUrl: thumbs[0],
                });
              }
            }
          }
        }

        // Expand top tracks when artist has a dedicated Songs playlist shelf
        if (topTracks.length < 8 && typeof artistPage?.getAllSongs === 'function') {
          try {
            const allSongs = await withTimeout(artistPage.getAllSongs(), 3000, 'Artist all songs');
            const songItems = (allSongs as any)?.contents || [];
            for (const item of songItems) {
              if (topTracks.length >= 20) break;
              pushTrack(buildTrackFromYtItem(item, artistName));
            }
          } catch {
            // Optional expansion failed cleanly
          }
        }
      } catch (err) {
        console.warn('[ARTIST PROFILE ERROR]', err instanceof Error ? err.message : err);
      }
    }

    // Step 3: Track search fallback if topTracks remained sparse
    if (topTracks.length < 4 && (artistName || rawName)) {
      const searchName = artistName !== 'Artist' ? artistName : rawName;
      try {
        const songRes = await withTimeout(
          yt.music.search(searchName, { type: 'song' }),
          3200,
          'Artist songs fallback'
        );
        for (const item of songRes?.songs?.contents || []) {
          if (topTracks.length >= 16) break;
          pushTrack(buildTrackFromYtItem(item, searchName));
        }
      } catch {
        // Ignore Innertube song search failure and try yt-search below
      }
    }
  } catch (err) {
    console.warn('[ARTIST INNERTUBE UNAVAILABLE]', err instanceof Error ? err.message : err);
  }

  // Final resilience fallback via yt-search so any clicked artist always yields playable tracks
  if (topTracks.length === 0 && (rawName || artistName)) {
    const queryName = rawName || artistName;
    try {
      const ytRes = await ytSearch(queryName);
      for (const v of ytRes?.videos?.slice(0, 15) || []) {
        if (!v?.videoId) continue;
        if ((v.seconds || 0) < 35 || (v.seconds || 0) > 650) continue;
        pushTrack({
          id: `yt-${v.videoId}`,
          title: v.title || 'YouTube Audio',
          artist: cleanArtistName(v.author?.name) || queryName,
          album: `${queryName} Essentials`,
          genre: 'Stream Audio',
          bpm: 120,
          duration: v.seconds || 200,
          mood: { x: 0.1, y: 0 },
          tags: ['youtube', 'stream'],
          coverSeed: computeSeed(v.videoId),
          coverUrl: v.thumbnail || v.image || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
          coverFallbacks: [`https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg`],
          waveform: generateSyntheticWaveform(v.videoId, 100),
          streamUrl: `/api/music/stream?provider=youtube&id=${v.videoId}`,
          source: 'youtube',
          bitrate: '256 kbps',
          sampleRate: '48.0 kHz',
        });
      }
    } catch {
      // Nothing else to try
    }
  }

  if (topTracks.length === 0 && albums.length === 0 && !description) {
    return null;
  }

  if (!avatarUrl && topTracks[0]?.coverUrl) {
    avatarUrl = topTracks[0].coverUrl;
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
    setCached(store.artist, `id:${resolvedId}`, profile, ARTIST_TTL_MS, 250);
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
    const yt = await withTimeout(getAnonymousInnertube(), 3500, 'Innertube init');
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
    const coverUrl = headerThumbs[0] || bgThumbs[0];

    const tracks: NormalizedTrackItem[] = [];
    const seen = new Set<string>();
    for (const item of album?.contents || []) {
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
