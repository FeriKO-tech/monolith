import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { extractCleanVideoId, getAnonymousInnertube } from '@/lib/yt-recommend';
import { withTimeout } from '@/lib/yt-music-helpers';
import { asRecord, readArray, readRecord, readString } from '@/lib/typeGuards';
import {
  cleanArtistForLyrics,
  cleanTrackTitleForLyrics,
  extractGeniusLyricsFromHtml,
  extractLyricsFromYoutubeDescription,
  extractMusicAttributionFromDescription,
  extractVideoDetailsFromYtNextRaw,
  ExtractedVideoSongIdentity,
  isStrictArtistMatchForLyrics,
  isStrictTitleMatchForLyrics,
  LyricsCandidate,
  LyricsResult,
  LyricsSearchAttempt,
  LyricsSource,
  normalizeLyricsCompareText,
  normalizeTrackQuery,
  parseLrc,
  scoreLyricsCandidate,
  SyncedLyricLine,
} from '@/lib/lyricsUtils';

const LYRICS_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const LYRICS_MISS_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MAX_LYRICS_SERVER_CACHE = 500;
const SOURCE_TIMEOUT_MS = 2600;
const PLAIN_FALLBACK_TIMEOUT_MS = 2200;

const LRCLIB_HEADERS = {
  'User-Agent': 'ECHOLITH-Audio-Lab/3.2 (https://echolith.web.app)',
};

const NETEASE_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Referer: 'https://music.163.com/',
  Origin: 'https://music.163.com',
};

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'application/json, text/html;q=0.9, */*;q=0.8',
};

interface LyricsCacheEntry {
  value: LyricsResult;
  expiresAt: number;
}

interface LyricsServerCacheStore {
  map: Map<string, LyricsCacheEntry>;
  inflight: Map<string, Promise<LyricsResult>>;
}

const globalLyricsStore = globalThis as typeof globalThis & {
  __monolithMusicLyricsCache?: LyricsServerCacheStore;
};

function getLyricsCacheStore(): LyricsServerCacheStore {
  if (!globalLyricsStore.__monolithMusicLyricsCache) {
    globalLyricsStore.__monolithMusicLyricsCache = {
      map: new Map(),
      inflight: new Map(),
    };
  }
  return globalLyricsStore.__monolithMusicLyricsCache;
}

function getCachedServerLyrics(key: string): LyricsResult | null {
  const store = getLyricsCacheStore();
  const hit = store.map.get(key);
  if (!hit) return null;
  if (Date.now() >= hit.expiresAt) {
    store.map.delete(key);
    return null;
  }
  store.map.delete(key);
  store.map.set(key, hit);
  return hit.value;
}

function setCachedServerLyrics(key: string, value: LyricsResult): void {
  const store = getLyricsCacheStore();
  if (store.map.has(key)) store.map.delete(key);
  while (store.map.size >= MAX_LYRICS_SERVER_CACHE) {
    const oldest = store.map.keys().next().value;
    if (!oldest) break;
    store.map.delete(oldest);
  }
  store.map.set(key, {
    value,
    expiresAt: Date.now() + (value.success ? LYRICS_CACHE_TTL_MS : LYRICS_MISS_TTL_MS),
  });
}

interface LrclibRawItem {
  id?: string | number;
  trackName?: string;
  name?: string;
  artistName?: string;
  duration?: number;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
  instrumental?: boolean;
  statusCode?: number;
}

interface NeteaseSongItem {
  id?: number | string;
  name?: string;
  duration?: number;
  artists?: Array<{ name?: string }>;
}

interface NeteaseSearchResponse {
  result?: {
    songs?: NeteaseSongItem[];
  };
}

interface NeteaseLyricResponse {
  lrc?: {
    lyric?: string;
  };
}

interface GeniusHitResult {
  url?: string;
  title?: string;
  artist_names?: string;
  primary_artist?: {
    name?: string;
  };
}

interface GeniusSearchSection {
  type?: string;
  hits?: Array<{
    type?: string;
    result?: GeniusHitResult;
  }>;
}

interface GeniusSearchResponse {
  response?: {
    sections?: GeniusSearchSection[];
  };
}

interface LyricsOvhResponse {
  lyrics?: string;
}

async function fetchJsonWithTimeout<T = unknown>(
  url: string,
  init: RequestInit,
  timeoutMs = SOURCE_TIMEOUT_MS
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) return null;
    return (await res.json().catch(() => null)) as T | null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTextWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = SOURCE_TIMEOUT_MS
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) return null;
    return await res.text().catch(() => null);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function toCandidate(item: LrclibRawItem, idx: number, source: LyricsSource): LyricsCandidate {
  const syncedStr =
    typeof item?.syncedLyrics === 'string' && item.syncedLyrics.trim().length > 0
      ? item.syncedLyrics
      : null;
  const plainStr =
    typeof item?.plainLyrics === 'string' && item.plainLyrics.trim().length > 0
      ? item.plainLyrics.trim()
      : null;
  return {
    id: item?.id ?? `${source}-${idx}`,
    trackName: String(item?.trackName || item?.name || 'Track'),
    artistName: String(item?.artistName || 'Unknown'),
    duration: Number.isFinite(Number(item?.duration)) ? Math.round(Number(item.duration)) : 0,
    hasSynced: Boolean(syncedStr && parseLrc(syncedStr).length > 0),
    syncedLyrics: syncedStr,
    plainLyrics: plainStr,
    source,
  };
}

function buildResultFromLrclibItem(
  item: LrclibRawItem,
  fallbackArtist: string,
  fallbackTitle: string,
  candidates: LyricsCandidate[]
): LyricsResult {
  const parsedSynced = typeof item?.syncedLyrics === 'string' ? parseLrc(item.syncedLyrics) : [];
  const plain =
    typeof item?.plainLyrics === 'string' && item.plainLyrics.trim()
      ? item.plainLyrics.trim()
      : null;
  const instrumental = Boolean(item?.instrumental);
  const synced = parsedSynced.length > 0;
  const itemDuration = Number(item?.duration);
  const syncedDurationSec =
    Number.isFinite(itemDuration) && itemDuration > 0 ? Math.round(itemDuration) : undefined;
  return {
    success: Boolean(synced || plain || instrumental),
    source: 'lrclib',
    synced,
    lines: synced ? parsedSynced : undefined,
    syncedLyrics: synced ? parsedSynced : null,
    ...(syncedDurationSec ? { syncedDurationSec } : {}),
    plainLyrics: plain,
    instrumental,
    resolvedArtist: item?.artistName || fallbackArtist,
    resolvedTitle: item?.trackName || fallbackTitle,
    candidates: candidates.length > 0 ? candidates : undefined,
  };
}

/**
 * Stage 1: Smart multi-attempt LRCLIB cascade with YouTube reupload parsing,
 * collab artist iteration, and strict artist verification across embeddedArtist + trackArtist.
 */
async function resolveFromLrclib(params: {
  attempts: LyricsSearchAttempt[];
  fallbackArtist: string;
  fallbackTitle: string;
  duration?: number;
  album?: string;
}): Promise<{ best: LyricsResult | null; candidates: LyricsCandidate[] }> {
  const { attempts, fallbackArtist, fallbackTitle, duration, album } = params;
  const allCandidatesMap = new Map<string, { item: LrclibRawItem; score: number }>();

  const registerItems = (
    items: LrclibRawItem[],
    attempt: LyricsSearchAttempt,
    strictArtist: boolean
  ) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      const score = scoreLyricsCandidate(item, {
        artist: attempt.artist,
        artists: attempt.artists,
        allowedArtists: attempt.allowedArtists,
        title: attempt.title,
        targetDuration: duration,
        strictArtist,
      });
      if (score <= -500) continue;
      const key = String(
        item?.id ??
          `${normalizeLyricsCompareText(item?.artistName || '')}::${normalizeLyricsCompareText(
            item?.trackName || ''
          )}::${Math.round(Number(item?.duration) || 0)}`
      );
      const prev = allCandidatesMap.get(key);
      if (!prev || score > prev.score) {
        allCandidatesMap.set(key, { item, score });
      }
    }
  };

  const getRankedBest = () =>
    Array.from(allCandidatesMap.values()).sort((a, b) => b.score - a.score);

  const hasSyncedWinner = () => {
    const top = getRankedBest()[0];
    return Boolean(
      top &&
        typeof top.item?.syncedLyrics === 'string' &&
        parseLrc(top.item.syncedLyrics).length > 0
    );
  };

  for (const attempt of attempts.slice(0, 3)) {
    if (hasSyncedWinner()) break;
    const { title, artist, artists } = attempt;
    const primaryArtist = artists[0] || artist;
    if (!title) continue;

    // 1A + 1B IN PARALLEL: Exact /api/get AND /api/search(title + primaryArtist) simultaneously
    if (primaryArtist) {
      const qs = new URLSearchParams({
        artist_name: artist || primaryArtist,
        track_name: title,
      });
      if (album) qs.set('album_name', album);
      if (duration && duration > 0) qs.set('duration', String(Math.round(duration)));

      const [exactRes, searchRes] = await Promise.allSettled([
        fetchJsonWithTimeout<LrclibRawItem>(
          `https://lrclib.net/api/get?${qs.toString()}`,
          { headers: LRCLIB_HEADERS },
          SOURCE_TIMEOUT_MS
        ),
        fetchJsonWithTimeout<LrclibRawItem[]>(
          `https://lrclib.net/api/search?q=${encodeURIComponent(`${title} ${primaryArtist}`)}`,
          { headers: LRCLIB_HEADERS },
          SOURCE_TIMEOUT_MS
        ),
      ]);

      if (exactRes.status === 'fulfilled' && exactRes.value && !exactRes.value.statusCode) {
        registerItems([exactRes.value], attempt, true);
      }
      if (searchRes.status === 'fulfilled' && Array.isArray(searchRes.value)) {
        registerItems(searchRes.value, attempt, true);
      }

      if (hasSyncedWinner()) break;
    }

    // 1C + 1D IN PARALLEL: Collab searches + title-only search with STRICT artist validation
    if (!hasSyncedWinner()) {
      const parallelQueries: string[] = [title];
      if (artists.length > 1) {
        parallelQueries.push(`${title} ${artists[1]}`);
      }
      const settled = await Promise.allSettled(
        parallelQueries.map((q) =>
          fetchJsonWithTimeout<LrclibRawItem[]>(
            `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`,
            { headers: LRCLIB_HEADERS },
            SOURCE_TIMEOUT_MS
          )
        )
      );
      for (const s of settled) {
        if (s.status === 'fulfilled' && Array.isArray(s.value)) {
          registerItems(s.value, attempt, true);
        }
      }
    }
  }

  const ranked = getRankedBest();
  const candidates = ranked.slice(0, 8).map((r, i) => toCandidate(r.item, i, 'lrclib'));
  if (ranked.length === 0) {
    return { best: null, candidates };
  }

  return {
    best: buildResultFromLrclibItem(ranked[0].item, fallbackArtist, fallbackTitle, candidates),
    candidates,
  };
}

/**
 * Recursively walks a YouTube Music browse payload looking for timed lyrics cues or description text.
 */
function extractYtMusicLyricsFromRaw(root: unknown): {
  syncedLyrics: SyncedLyricLine[] | null;
  plainLyrics: string | null;
} {
  const synced: SyncedLyricLine[] = [];
  let plainText = '';
  const visited = new Set<unknown>();

  const readRunsText = (node: unknown): string => {
    if (!node) return '';
    if (typeof node === 'string') return node;
    const rec = asRecord(node);
    if (!rec) return '';
    const simple = readString(rec, 'simpleText');
    if (simple !== undefined) return simple;
    const text = readString(rec, 'text');
    if (text !== undefined) return text;
    if (Array.isArray(rec.runs)) {
      return rec.runs.map((r) => readString(asRecord(r), 'text') ?? '').join('');
    }
    return '';
  };

  const walk = (node: unknown, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 18 || visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }

    const rec = node as Record<string, unknown>;

    // Check timed lyrics array (timedLyricsData / cueGroup) with both startTime & endTime!
    if (Array.isArray(rec.timedLyricsData)) {
      for (const rawEntry of rec.timedLyricsData) {
        const entry = asRecord(rawEntry);
        const cueRange = readRecord(entry, 'cueRange');
        const lineText = String(entry?.lyricLine || '').trim();
        const startMs = Number(cueRange?.startTimeMilliseconds);
        const endMs = Number(cueRange?.endTimeMilliseconds);
        if (lineText && Number.isFinite(startMs) && startMs >= 0) {
          const startSec = Math.round((startMs / 1000) * 1000) / 1000;
          const endSec =
            Number.isFinite(endMs) && endMs > startMs + 150
              ? Math.round((endMs / 1000) * 1000) / 1000
              : undefined;
          synced.push({
            time: startSec,
            ...(endSec !== undefined ? { endTime: endSec } : {}),
            text: lineText,
          });
        }
      }
    }

    // Check MusicDescriptionShelf plain lyrics
    const descShelf = readRecord(rec, 'musicDescriptionShelfRenderer');
    if (descShelf?.description && !plainText) {
      const desc = readRunsText(descShelf.description).trim();
      if (desc.length >= 20) {
        plainText = desc;
      }
    }

    for (const val of Object.values(rec)) {
      if (val && typeof val === 'object') {
        walk(val, depth + 1);
      }
    }
  };

  walk(root, 0);

  if (synced.length >= 3) {
    synced.sort((a, b) => a.time - b.time);
    return {
      syncedLyrics: synced,
      plainLyrics: plainText || synced.map((l) => l.text).join('\n'),
    };
  }

  return {
    syncedLyrics: null,
    plainLyrics: plainText || null,
  };
}

/**
 * Stage 2: Official YouTube Music / Innertube Lyrics via existing youtubei.js singleton.
 */
async function resolveFromYouTubeMusic(
  videoId: string,
  artist: string,
  title: string
): Promise<LyricsResult | null> {
  const cleanId = extractCleanVideoId(videoId);
  if (!cleanId) return null;

  try {
    const yt = await withTimeout(getAnonymousInnertube(), 3000, 'Innertube lyrics init');

    // Step A: Raw /next -> find MUSIC_PAGE_TYPE_TRACK_LYRICS browseId -> /browse
    try {
      const nextRaw: unknown = await withTimeout(
        yt.actions.execute('/next', { videoId: cleanId, client: 'YTMUSIC' }),
        SOURCE_TIMEOUT_MS,
        'YTMusic lyrics next'
      );

      let lyricsBrowseId = '';
      const nextData = readRecord(asRecord(nextRaw), 'data');
      const contents = readRecord(nextData, 'contents');
      const watchNext = readRecord(contents, 'singleColumnMusicWatchNextResultsRenderer');
      const tabbed = readRecord(watchNext, 'tabbedRenderer');
      const tabbedResults = readRecord(tabbed, 'watchNextTabbedResultsRenderer');
      const tabs = readArray(tabbedResults, 'tabs');
      for (const tab of tabs) {
        const ep = readRecord(
          readRecord(readRecord(asRecord(tab), 'tabRenderer'), 'endpoint'),
          'browseEndpoint'
        );
        const configs = readRecord(ep, 'browseEndpointContextSupportedConfigs');
        const musicConfig = readRecord(configs, 'browseEndpointContextMusicConfig');
        const pageType = readString(musicConfig, 'pageType');
        const browseId = readString(ep, 'browseId');
        if (pageType === 'MUSIC_PAGE_TYPE_TRACK_LYRICS' && browseId) {
          lyricsBrowseId = browseId;
          break;
        }
      }

      if (lyricsBrowseId) {
        const browseRaw: unknown = await withTimeout(
          yt.actions.execute('/browse', { browseId: lyricsBrowseId, client: 'YTMUSIC' }),
          SOURCE_TIMEOUT_MS,
          'YTMusic lyrics browse'
        );
        const extracted = extractYtMusicLyricsFromRaw(readRecord(asRecord(browseRaw), 'data'));
        if (extracted.syncedLyrics && extracted.syncedLyrics.length > 0) {
          return {
            success: true,
            source: 'ytmusic',
            synced: true,
            lines: extracted.syncedLyrics,
            syncedLyrics: extracted.syncedLyrics,
            plainLyrics: extracted.plainLyrics,
            instrumental: false,
            resolvedArtist: artist,
            resolvedTitle: title,
          };
        }
        if (extracted.plainLyrics) {
          return {
            success: true,
            source: 'ytmusic',
            synced: false,
            syncedLyrics: null,
            plainLyrics: extracted.plainLyrics,
            instrumental: false,
            resolvedArtist: artist,
            resolvedTitle: title,
          };
        }
      }
    } catch {
      // Fallback cleanly to yt.music.getLyrics below
    }

    // Step B: High-level yt.music.getLyrics fallback
    const shelf: unknown = await withTimeout(
      yt.music.getLyrics(cleanId),
      SOURCE_TIMEOUT_MS,
      'YTMusic getLyrics'
    );
    const shelfDesc = readRecord(asRecord(shelf), 'description');
    const descText = readString(shelfDesc, 'text');
    const desc =
      descText !== undefined
        ? descText.trim()
        : shelfDesc && typeof shelfDesc.toString === 'function'
        ? String(shelfDesc.toString()).trim()
        : '';

    if (desc && desc.length >= 20 && desc !== '[object Object]') {
      return {
        success: true,
        source: 'ytmusic',
        synced: false,
        syncedLyrics: null,
        plainLyrics: desc,
        instrumental: false,
        resolvedArtist: artist,
        resolvedTitle: title,
      };
    }
  } catch {
    // Non-fatal; proceed to Stage 3
  }

  return null;
}

const NETEASE_CREDIT_LINE_RE = /^(?:作词|作曲|编曲|制作人|混音|母带|录音|和声|吉他|贝斯|鼓)\s*[:：]/;

/**
 * Stage 3: Netease Cloud Music synced/plain lyrics with STRICT artist & title validation
 * so unrelated or mismatched Chinese songs are never returned.
 */
async function resolveFromNetease(params: {
  title: string;
  artist: string;
  artists: string[];
  allowedArtists?: string[];
  duration?: number;
}): Promise<LyricsResult | null> {
  const { title, artist, artists, allowedArtists, duration } = params;
  const primaryArtist = artists[0] || artist;
  const validationArtists =
    allowedArtists && allowedArtists.length > 0
      ? allowedArtists
      : artists.length > 0
      ? artists
      : primaryArtist
      ? [primaryArtist]
      : [];
  if (!title || !primaryArtist) return null;

  const query = `${primaryArtist} ${title}`.trim();
  const searchUrl = `https://music.163.com/api/search/get/web?s=${encodeURIComponent(
    query
  )}&type=1&offset=0&total=true&limit=8`;

  const searchJson = await fetchJsonWithTimeout<NeteaseSearchResponse>(
    searchUrl,
    { headers: NETEASE_HEADERS },
    SOURCE_TIMEOUT_MS
  );
  const songs = searchJson?.result?.songs;
  if (!Array.isArray(songs) || songs.length === 0) return null;

  let bestSong: { id: number; name: string; artist: string; score: number } | null = null;

  for (const song of songs) {
    const songId = Number(song?.id);
    const songName = String(song?.name || '').trim();
    const songArtists = Array.isArray(song?.artists)
      ? song.artists.map((a) => String(a?.name || '').trim()).filter(Boolean)
      : [];
    const songArtistStr = songArtists.join(', ');
    if (!Number.isFinite(songId) || songId <= 0 || !songName || !songArtistStr) continue;

    // STRICT validation: both artist (embeddedArtist OR trackArtist) AND title must match cleanly
    if (!isStrictArtistMatchForLyrics(songArtistStr, validationArtists)) {
      continue;
    }
    const titleMatch = isStrictTitleMatchForLyrics(songName, title);
    if (!titleMatch.matched) continue;

    const songDurSec = Number(song?.duration) > 0 ? Math.round(Number(song.duration) / 1000) : 0;
    if (duration && duration > 0 && songDurSec > 0 && Math.abs(songDurSec - duration) > 22) {
      continue;
    }

    let score = titleMatch.score + (titleMatch.exact ? 30 : 0);
    if (duration && duration > 0 && songDurSec > 0) {
      const diff = Math.abs(songDurSec - duration);
      if (diff <= 5) score += 30;
      else if (diff <= 15) score += 15;
    }

    if (!bestSong || score > bestSong.score) {
      bestSong = { id: songId, name: songName, artist: songArtistStr, score };
    }
  }

  if (!bestSong) return null;

  const lyricJson = await fetchJsonWithTimeout<NeteaseLyricResponse>(
    `https://music.163.com/api/song/lyric?id=${bestSong.id}&lv=1&tv=-1`,
    { headers: NETEASE_HEADERS },
    SOURCE_TIMEOUT_MS
  );
  const rawLrc: string =
    typeof lyricJson?.lrc?.lyric === 'string' ? lyricJson.lrc.lyric.trim() : '';
  if (!rawLrc) return null;

  const parsedLines = parseLrc(rawLrc).filter((l) => !NETEASE_CREDIT_LINE_RE.test(l.text));
  if (parsedLines.length >= 4) {
    return {
      success: true,
      source: 'netease',
      synced: true,
      lines: parsedLines,
      syncedLyrics: parsedLines,
      plainLyrics: parsedLines.map((l) => l.text).join('\n'),
      instrumental: false,
      resolvedArtist: bestSong.artist,
      resolvedTitle: bestSong.name,
    };
  }

  // Plain text fallback if Netease returned untimed lyrics
  const plain = rawLrc
    .replace(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !NETEASE_CREDIT_LINE_RE.test(l))
    .join('\n');

  if (plain.length >= 30) {
    return {
      success: true,
      source: 'netease',
      synced: false,
      syncedLyrics: null,
      plainLyrics: plain,
      instrumental: false,
      resolvedArtist: bestSong.artist,
      resolvedTitle: bestSong.name,
    };
  }

  return null;
}

interface VideoNextAttributionBundle {
  identities: ExtractedVideoSongIdentity[];
  descriptionLyrics: string | null;
  fullTitle: string;
}

/**
 * Extracts verified real song & artist identity + embedded description lyrics directly from
 * a single lightweight YouTube WEB `/next` call (works reliably on Oracle VPS without `/player` bot-gate).
 * Solves clickbait edits / reuploads like "Este remix ruso es lo mejor que..." by "sweetgirl.".
 */
async function resolveVideoNextAttribution(videoId: string): Promise<VideoNextAttributionBundle> {
  const empty: VideoNextAttributionBundle = {
    identities: [],
    descriptionLyrics: null,
    fullTitle: '',
  };
  const cleanId = extractCleanVideoId(videoId);
  if (!cleanId) return empty;

  const found: ExtractedVideoSongIdentity[] = [];
  const seen = new Set<string>();
  const pushUnique = (item: ExtractedVideoSongIdentity) => {
    const key = `${normalizeLyricsCompareText(item.artist)}::${normalizeLyricsCompareText(item.title)}`;
    if (!key || seen.has(key)) return;
    seen.add(key);
    found.push(item);
  };

  try {
    const yt = await withTimeout(getAnonymousInnertube(), 2200, 'Innertube attribution init');
    const nextRes: unknown = await withTimeout(
      yt.actions.execute('/next', { videoId: cleanId, client: 'WEB' }),
      2600,
      'YouTube WEB /next attribution'
    );

    const nextPayload = readRecord(asRecord(nextRes), 'data') ?? nextRes;
    const details = extractVideoDetailsFromYtNextRaw(nextPayload);
    // Explicit description credits ("Song: / Artist:") come first so mashup Content ID claims
    // never push them out of the slice, and Stage B queries all extracted identities in parallel.
    if (details.description) {
      for (const item of extractMusicAttributionFromDescription(details.description)) {
        pushUnique(item);
      }
    }

    for (const item of details.contentIdIdentities) pushUnique(item);

    if (details.fullTitle) {
      const parsedFull = normalizeTrackQuery(details.fullTitle, details.channelName);
      if (parsedFull.embeddedArtist && parsedFull.baseTitle) {
        pushUnique({
          artist: parsedFull.embeddedArtist,
          title: parsedFull.baseTitle,
          source: 'yt-full-title',
        });
      }
    }

    const descriptionLyrics = details.description
      ? extractLyricsFromYoutubeDescription(details.description)
      : null;

    return {
      identities: found.slice(0, 3),
      descriptionLyrics,
      fullTitle: details.fullTitle,
    };
  } catch {
    return empty;
  }
}

/**
 * Stage 4: Fast parallel plain fallback via Genius (balanced-div parser) and lyrics.ovh (<= 2200ms).
 */
async function resolveFromPlainFallbacks(params: {
  title: string;
  artist: string;
  artists: string[];
  allowedArtists?: string[];
}): Promise<LyricsResult | null> {
  const { title, artist, artists, allowedArtists } = params;
  const primaryArtist = artists[0] || artist;
  const validationArtists =
    allowedArtists && allowedArtists.length > 0
      ? allowedArtists
      : artists.length > 0
      ? artists
      : primaryArtist
      ? [primaryArtist]
      : [];
  if (!title || !primaryArtist) return null;

  const geniusTask = (async (): Promise<LyricsResult | null> => {
    const geniusSearch = await fetchJsonWithTimeout<GeniusSearchResponse>(
      `https://genius.com/api/search/multi?per_page=8&q=${encodeURIComponent(
        `${primaryArtist} ${title}`
      )}`,
      { headers: BROWSER_HEADERS },
      PLAIN_FALLBACK_TIMEOUT_MS
    );
    const sections = geniusSearch?.response?.sections;
    if (!Array.isArray(sections)) return null;

    const songHits: GeniusHitResult[] = [];
    for (const sec of sections) {
      if (sec?.type === 'song' || sec?.type === 'top_hit') {
        for (const hit of Array.isArray(sec?.hits) ? sec.hits : []) {
          if (hit?.type === 'song' && hit?.result?.url) {
            songHits.push(hit.result);
          }
        }
      }
    }

    const matchedHit = songHits.find((hit) => {
      const hitTitle = String(hit?.title || '');
      const hitArtist = String(hit?.artist_names || hit?.primary_artist?.name || '');
      return (
        isStrictArtistMatchForLyrics(hitArtist, validationArtists) &&
        isStrictTitleMatchForLyrics(hitTitle, title).matched
      );
    });

    if (
      matchedHit?.url &&
      typeof matchedHit.url === 'string' &&
      matchedHit.url.startsWith('https://genius.com/')
    ) {
      const html = await fetchTextWithTimeout(
        matchedHit.url,
        { headers: BROWSER_HEADERS },
        PLAIN_FALLBACK_TIMEOUT_MS
      );
      const scraped = html ? extractGeniusLyricsFromHtml(html) : null;
      if (scraped) {
        return {
          success: true,
          source: 'genius',
          synced: false,
          syncedLyrics: null,
          plainLyrics: scraped,
          instrumental: false,
          resolvedArtist: String(matchedHit.artist_names || primaryArtist),
          resolvedTitle: String(matchedHit.title || title),
        };
      }
    }
    return null;
  })();

  const ovhTask = (async (): Promise<LyricsResult | null> => {
    const ovh = await fetchJsonWithTimeout<LyricsOvhResponse>(
      `https://api.lyrics.ovh/v1/${encodeURIComponent(primaryArtist)}/${encodeURIComponent(title)}`,
      { headers: BROWSER_HEADERS },
      PLAIN_FALLBACK_TIMEOUT_MS
    );
    const ovhLyrics = typeof ovh?.lyrics === 'string' ? ovh.lyrics.trim() : '';
    if (ovhLyrics.length >= 25) {
      return {
        success: true,
        source: 'lyrics_ovh',
        synced: false,
        syncedLyrics: null,
        plainLyrics: ovhLyrics.replace(/^Paroles de la chanson[^\n]*\n+/i, '').trim(),
        instrumental: false,
        resolvedArtist: primaryArtist,
        resolvedTitle: title,
      };
    }
    return null;
  })();

  const [geniusSettled, ovhSettled] = await Promise.allSettled([geniusTask, ovhTask]);
  if (geniusSettled.status === 'fulfilled' && geniusSettled.value) return geniusSettled.value;
  if (ovhSettled.status === 'fulfilled' && ovhSettled.value) return ovhSettled.value;
  return null;
}

async function resolveMusicLyricsCascade(params: {
  rawTitle: string;
  rawArtist: string;
  duration?: number;
  videoId?: string;
  album?: string;
}): Promise<LyricsResult> {
  const normalized = normalizeTrackQuery(params.rawTitle, params.rawArtist);
  const title = normalized.title || cleanTrackTitleForLyrics(params.rawTitle);
  const artist = normalized.artist || cleanArtistForLyrics(params.rawArtist);
  const attempts: LyricsSearchAttempt[] =
    normalized.attempts.length > 0
      ? normalized.attempts
      : [
          {
            artist,
            artists: normalized.artists,
            title,
            allowedArtists: normalized.allAllowedArtists,
          },
        ];

  if (!title && !artist) {
    return {
      success: false,
      synced: false,
      syncedLyrics: null,
      plainLyrics: null,
      instrumental: false,
    };
  }

  let bestPlain: LyricsResult | null = null;
  let allCandidates: LyricsCandidate[] = [];

  // STAGE A (PARALLEL at t=0ms): LRCLIB + YouTube Music Official Timed Lyrics + YouTube WEB /next Attribution
  const [lrcSettled, ytSettled, videoAttrSettled] = await Promise.allSettled([
    resolveFromLrclib({
      attempts,
      fallbackArtist: artist,
      fallbackTitle: title,
      duration: params.duration,
      album: params.album,
    }),
    params.videoId
      ? resolveFromYouTubeMusic(params.videoId, artist, title)
      : Promise.resolve(null),
    params.videoId
      ? resolveVideoNextAttribution(params.videoId)
      : Promise.resolve<VideoNextAttributionBundle>({
          identities: [],
          descriptionLyrics: null,
          fullTitle: '',
        }),
  ]);

  const lrc =
    lrcSettled.status === 'fulfilled'
      ? lrcSettled.value
      : { best: null, candidates: [] as LyricsCandidate[] };
  const ytRes = ytSettled.status === 'fulfilled' ? ytSettled.value : null;
  const videoAttr: VideoNextAttributionBundle =
    videoAttrSettled.status === 'fulfilled'
      ? videoAttrSettled.value
      : { identities: [], descriptionLyrics: null, fullTitle: '' };
  allCandidates = lrc.candidates;

  const lrcHasWordSync = Boolean(
    lrc.best?.synced &&
      lrc.best.syncedLyrics?.some((l) => Array.isArray(l.words) && l.words.length >= 2)
  );
  const lrcDurationExact = Boolean(
    params.duration &&
      params.duration > 0 &&
      lrc.best?.syncedDurationSec &&
      Math.abs(lrc.best.syncedDurationSec - params.duration) <= 1
  );

  // Official YouTube Music timedLyricsData is synced directly to THIS exact videoId audio stream!
  if (
    ytRes?.synced &&
    ytRes.syncedLyrics &&
    ytRes.syncedLyrics.length >= 4 &&
    !(lrcHasWordSync && lrcDurationExact)
  ) {
    return {
      ...ytRes,
      syncedDurationSec: params.duration,
      candidates: allCandidates.length > 0 ? allCandidates : undefined,
    };
  }

  if (lrc.best?.synced) {
    return lrc.best;
  }

  if (ytRes?.synced) {
    return {
      ...ytRes,
      syncedDurationSec: params.duration,
      candidates: allCandidates.length > 0 ? allCandidates : undefined,
    };
  }

  if (ytRes?.success && ytRes.plainLyrics) {
    bestPlain = {
      ...ytRes,
      candidates: allCandidates.length > 0 ? allCandidates : undefined,
    };
  } else if (lrc.best?.success) {
    bestPlain = lrc.best;
  }

  // STAGE B (IMMEDIATE Attribution Recovery for clickbait edits/reuploads, runs in parallel < 2.6s!):
  // Queries ALL extracted /next identities (Content ID + description Song/Artist + full title) in parallel
  // so mashup Content ID claims (e.g. "The Lost Soul Down Floki") never hide the real credited track
  // (e.g. "Floki - ворую алкоголь" -> FULL SYNCED LRCLIB KARAOKE LYRICS!).
  if (videoAttr.identities.length > 0) {
    const stageBResults = await Promise.allSettled(
      videoAttr.identities.slice(0, 3).map(async (ident) => {
        const normIdent = normalizeTrackQuery(ident.title, ident.artist);
        const identAttempts: LyricsSearchAttempt[] =
          normIdent.attempts.length > 0
            ? normIdent.attempts
            : [
                {
                  artist: ident.artist,
                  artists: [ident.artist],
                  title: ident.title,
                  allowedArtists: [ident.artist],
                },
              ];

        const [cidLrcSettled, cidNeteaseSettled] = await Promise.allSettled([
          resolveFromLrclib({
            attempts: identAttempts,
            fallbackArtist: ident.artist,
            fallbackTitle: ident.title,
            duration: params.duration,
          }),
          resolveFromNetease({
            title: identAttempts[0].title,
            artist: identAttempts[0].artist,
            artists: identAttempts[0].artists,
            allowedArtists: identAttempts[0].allowedArtists,
            duration: params.duration,
          }),
        ]);

        return {
          ident,
          lrc: cidLrcSettled.status === 'fulfilled' ? cidLrcSettled.value : null,
          netease: cidNeteaseSettled.status === 'fulfilled' ? cidNeteaseSettled.value : null,
        };
      })
    );

    for (const settled of stageBResults) {
      if (settled.status !== 'fulfilled') continue;
      const { lrc: cidLrc } = settled.value;
      if (cidLrc && cidLrc.candidates.length > 0 && allCandidates.length === 0) {
        allCandidates = cidLrc.candidates;
      }
      if (cidLrc?.best?.synced) {
        return cidLrc.best;
      }
    }

    for (const settled of stageBResults) {
      if (settled.status !== 'fulfilled') continue;
      const { netease: cidNetease } = settled.value;
      if (cidNetease?.synced) {
        return {
          ...cidNetease,
          candidates: allCandidates.length > 0 ? allCandidates : undefined,
        };
      }
    }

    for (const settled of stageBResults) {
      if (settled.status !== 'fulfilled') continue;
      const { lrc: cidLrc, netease: cidNetease } = settled.value;
      if (!bestPlain && cidLrc?.best?.success) {
        bestPlain = cidLrc.best;
      } else if (!bestPlain && cidNetease?.success) {
        bestPlain = cidNetease;
      }
    }
  }

  // STAGE C (PARALLEL fast Netease + Genius/lyrics.ovh within <= 2.6s so client never times out)
  const fallbackTargets = [
    ...attempts.slice(0, 1),
    ...videoAttr.identities.slice(0, 2).map((ident) => ({
      artist: ident.artist,
      artists: [ident.artist],
      title: ident.title,
      allowedArtists: [ident.artist],
    })),
    ...attempts.slice(1, 2),
  ];

  const [neteaseResults, plainResults] = await Promise.all([
    Promise.allSettled(
      fallbackTargets.slice(0, 2).map((att) =>
        resolveFromNetease({
          title: att.title,
          artist: att.artist,
          artists: att.artists,
          allowedArtists: att.allowedArtists,
          duration: params.duration,
        })
      )
    ),
    !bestPlain
      ? Promise.allSettled(
          fallbackTargets.slice(0, 2).map((att) =>
            resolveFromPlainFallbacks({
              title: att.title,
              artist: att.artist,
              artists: att.artists,
              allowedArtists: att.allowedArtists,
            })
          )
        )
      : Promise.resolve([] as PromiseSettledResult<LyricsResult | null>[]),
  ]);

  for (const res of neteaseResults) {
    if (res.status === 'fulfilled' && res.value?.synced) {
      return {
        ...res.value,
        candidates: allCandidates.length > 0 ? allCandidates : undefined,
      };
    }
    if (!bestPlain && res.status === 'fulfilled' && res.value?.success) {
      bestPlain = res.value;
    }
  }

  if (bestPlain) {
    return {
      ...bestPlain,
      candidates: allCandidates.length > 0 ? allCandidates : bestPlain.candidates,
    };
  }

  for (const res of plainResults) {
    if (res.status === 'fulfilled' && res.value?.success) {
      return {
        ...res.value,
        candidates: allCandidates.length > 0 ? allCandidates : undefined,
      };
    }
  }

  // STAGE D: Explicit lyrics pasted directly inside the YouTube video description (`Lyrics:` / `Текст:`)
  if (videoAttr.descriptionLyrics) {
    const primaryIdent = videoAttr.identities[0];
    return {
      success: true,
      source: 'ytmusic',
      synced: false,
      syncedLyrics: null,
      plainLyrics: videoAttr.descriptionLyrics,
      instrumental: false,
      resolvedArtist: primaryIdent?.artist || artist,
      resolvedTitle: primaryIdent?.title || title,
      candidates: allCandidates.length > 0 ? allCandidates : undefined,
    };
  }

  return {
    success: false,
    synced: false,
    syncedLyrics: null,
    plainLyrics: null,
    instrumental: false,
    resolvedArtist: artist,
    resolvedTitle: title,
    candidates: allCandidates.length > 0 ? allCandidates : undefined,
  };
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'lyrics', RATE_LIMITS.lyrics);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const rawTitle = (searchParams.get('title') || '').trim().slice(0, 180);
  const rawArtist = (searchParams.get('artist') || '').trim().slice(0, 160);
  const album = (searchParams.get('album') || '').trim().slice(0, 140) || undefined;
  const rawVideoId = (searchParams.get('videoId') || '').trim();
  const videoId = extractCleanVideoId(rawVideoId) || undefined;
  const durationNum = Number.parseFloat(searchParams.get('duration') || '0');
  const duration =
    Number.isFinite(durationNum) && durationNum > 0 && durationNum < 36000
      ? Math.round(durationNum)
      : undefined;
  const bypassCache = searchParams.get('bypassCache') === '1';

  if (!rawTitle && !rawArtist && !videoId) {
    return corsJson({ error: 'Missing title, artist, or videoId' }, { status: 400 }, req);
  }

  const normalized = normalizeTrackQuery(rawTitle, rawArtist);
  const durBucket = duration ? Math.round(duration / 2) * 2 : 0;
  const cacheKey = [
    'v5',
    normalizeLyricsCompareText(normalized.artist),
    normalizeLyricsCompareText(normalized.trackArtist),
    normalizeLyricsCompareText(normalized.baseTitle || normalized.title),
    videoId || '',
    durBucket,
  ].join('::');

  const store = getLyricsCacheStore();

  if (!bypassCache) {
    const cached = getCachedServerLyrics(cacheKey);
    if (cached) {
      return corsJson(
        { ...cached, cached: true },
        { headers: { 'X-Cache': 'HIT' } },
        req
      );
    }

    const existingJob = store.inflight.get(cacheKey);
    if (existingJob) {
      const data = await existingJob;
      return corsJson(data, { headers: { 'X-Cache': 'COALESCED' } }, req);
    }
  }

  const job = resolveMusicLyricsCascade({
    rawTitle,
    rawArtist,
    duration,
    videoId,
    album,
  }).then((res) => {
    setCachedServerLyrics(cacheKey, res);
    return res;
  });

  store.inflight.set(cacheKey, job);
  try {
    const result = await job;
    return corsJson(result, { headers: { 'X-Cache': 'MISS' } }, req);
  } catch (err) {
    console.warn('[MUSIC LYRICS API ERROR]', err instanceof Error ? err.message : err);
    return corsJson(
      {
        success: false,
        synced: false,
        syncedLyrics: null,
        plainLyrics: null,
        instrumental: false,
      },
      undefined,
      req
    );
  } finally {
    if (store.inflight.get(cacheKey) === job) {
      store.inflight.delete(cacheKey);
    }
  }
}
