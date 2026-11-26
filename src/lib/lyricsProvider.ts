// MONOLITH — Synchronized Lyrics Provider (LRCLIB + Smart Cleaner + Local Cache)
'use client';

export interface SyncedLyricLine {
  time: number;
  text: string;
}

export interface LyricsResult {
  success: boolean;
  syncedLyrics: SyncedLyricLine[] | null;
  plainLyrics: string | null;
  instrumental: boolean;
  resolvedArtist?: string;
  resolvedTitle?: string;
  cached?: boolean;
}

interface CachedLyricsEntry {
  result: LyricsResult;
  cachedAt: number;
}

const LYRICS_CACHE_KEY = 'monolith_lyrics_cache_v1';
const NEGATIVE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const POSITIVE_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const MAX_LYRICS_CACHE_ENTRIES = 120;

const CHANNEL_HINT_RE =
  /(?:VEVO|Topic|Official|Records|Recordings|Music|Audio|TV|Channel|Network|Archives?|Studios?|812Legion|Sounds|Phonk|Beats|Productions?|Media)$/i;

const GENERIC_ARTIST_RE =
  /^(?:youtube\s*(?:artist|creator|audio|music)?|unknown(?:\s*artist)?|various\s*artists?|audius\s*creator)$/i;

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

export function cleanTrackTitleForLyrics(raw: string): string {
  return (raw || '')
    .replace(
      /\s*[\(\[]\s*(?:official\s*(?:music\s*)?(?:video|audio|visualizer|lyric\s*video|hd|4k|8k|remaster(?:ed)?|clip|mv)?|lyric\s*video|lyrics?|audio\s*only|visualizer|explicit|clean|hq|hd|4k|remastered(?:\s*\d{4})?|clip\s*officiel)\s*[\)\]]/gi,
      ''
    )
    .replace(
      /\s*[\(\[]\s*(?:slowed\s*(?:&|\+|and)?\s*reverb|slowed|reverb|sped\s*up|nightcore|8d\s*audio|bass\s*boosted)\s*[\)\]]/gi,
      ''
    )
    .replace(/\s*[\(\[]\s*(?:prod\.?|produced\s+by|feat\.?|ft\.?)[^)\]]*[\)\]]/gi, '')
    .replace(/\s+(?:feat\.?|ft\.?)\s+[^-–—\n]+$/gi, '')
    .replace(/\s*[-–—|]\s*(?:official\s*(?:music\s*)?(?:video|audio)|lyrics?|hd|4k)\s*$/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanArtistForLyrics(raw: string): string {
  return (raw || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s*VEVO$/i, '')
    .replace(/\s*Official$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract clean { artist, title } for LRCLIB lookups.
 * When uploader looks like a channel name and title follows "Artist - Track", split it smartly.
 */
export function parseTrackLyricsQuery(
  rawTitle: string,
  rawArtist: string
): { title: string; artist: string } {
  const cleanedTitle = cleanTrackTitleForLyrics(rawTitle);
  const cleanedArtist = cleanArtistForLyrics(rawArtist);

  const looksLikeChannel =
    !cleanedArtist ||
    GENERIC_ARTIST_RE.test(cleanedArtist) ||
    CHANNEL_HINT_RE.test(rawArtist.trim()) ||
    /[0-9]/.test(cleanedArtist);

  const dashMatch = cleanedTitle.match(/^(.{2,60}?)\s[-–—]\s(.{2,100})$/);
  if (dashMatch) {
    const [, leftSide, rightSide] = dashMatch;
    if (looksLikeChannel || !cleanedTitle.toLowerCase().includes(cleanedArtist.toLowerCase())) {
      return {
        artist: cleanArtistForLyrics(leftSide),
        title: cleanTrackTitleForLyrics(rightSide),
      };
    }
  }

  return {
    artist: GENERIC_ARTIST_RE.test(cleanedArtist) ? '' : cleanedArtist,
    title: cleanedTitle,
  };
}

export function parseLrc(lrcText: string): SyncedLyricLine[] {
  if (!lrcText) return [];
  const lines = lrcText.split(/\r?\n/);
  const result: SyncedLyricLine[] = [];
  const timeTagRegex = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

  for (const rawLine of lines) {
    const matches = Array.from(rawLine.matchAll(timeTagRegex));
    if (matches.length === 0) continue;

    const cleanText = rawLine.replace(timeTagRegex, '').trim();
    if (!cleanText) continue;

    for (const m of matches) {
      const minutes = parseInt(m[1], 10);
      const seconds = parseInt(m[2], 10);
      const fracRaw = m[3] || '0';
      const frac = Number.parseInt(fracRaw.padEnd(3, '0').slice(0, 3), 10) / 1000;
      const time = Math.round((minutes * 60 + seconds + frac) * 100) / 100;
      result.push({ time, text: cleanText });
    }
  }

  return result.sort((a, b) => a.time - b.time);
}

function readCacheMap(): Record<string, CachedLyricsEntry> {
  if (!isBrowser()) return {};
  try {
    const raw = localStorage.getItem(LYRICS_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeCacheMap(map: Record<string, CachedLyricsEntry>): void {
  if (!isBrowser()) return;
  try {
    const entries = Object.entries(map);
    if (entries.length > MAX_LYRICS_CACHE_ENTRIES) {
      entries.sort((a, b) => (a[1]?.cachedAt || 0) - (b[1]?.cachedAt || 0));
      const trimmed = entries.slice(entries.length - MAX_LYRICS_CACHE_ENTRIES);
      localStorage.setItem(LYRICS_CACHE_KEY, JSON.stringify(Object.fromEntries(trimmed)));
      return;
    }
    localStorage.setItem(LYRICS_CACHE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota pressure safely
  }
}

function getCachedLyrics(trackId: string): LyricsResult | null {
  if (!trackId) return null;
  const map = readCacheMap();
  const entry = map[trackId];
  if (!entry) return null;

  const age = Date.now() - (entry.cachedAt || 0);
  const ttl = entry.result.success ? POSITIVE_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS;
  if (age > ttl) {
    delete map[trackId];
    writeCacheMap(map);
    return null;
  }

  return { ...entry.result, cached: true };
}

function setCachedLyrics(trackId: string, result: LyricsResult): void {
  if (!trackId) return;
  const map = readCacheMap();
  map[trackId] = {
    result: {
      success: result.success,
      syncedLyrics: result.syncedLyrics,
      plainLyrics: result.plainLyrics,
      instrumental: result.instrumental,
      resolvedArtist: result.resolvedArtist,
      resolvedTitle: result.resolvedTitle,
    },
    cachedAt: Date.now(),
  };
  writeCacheMap(map);
}

function pickBestSearchMatch(list: any[], targetDuration?: number): any | null {
  if (!Array.isArray(list) || list.length === 0) return null;
  const withLyrics = list.filter((item) => item?.syncedLyrics || item?.plainLyrics || item?.instrumental);
  const pool = withLyrics.length > 0 ? withLyrics : list;

  // Prefer entries with syncedLyrics and close duration
  const scored = pool.map((item) => {
    let score = item.syncedLyrics ? 50 : item.plainLyrics ? 20 : 0;
    if (targetDuration && targetDuration > 0 && typeof item.duration === 'number') {
      const diff = Math.abs(item.duration - targetDuration);
      score -= Math.min(35, diff);
    }
    return { item, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.item || null;
}

async function queryLrclib(
  artist: string,
  title: string,
  duration?: number
): Promise<LyricsResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);

  try {
    let matched: any = null;

    // 1. Exact endpoint /api/get when both artist and title are known
    if (artist && title) {
      const params = new URLSearchParams({
        artist_name: artist,
        track_name: title,
      });
      if (duration && duration > 0) {
        params.set('duration', String(Math.round(duration)));
      }
      try {
        const res = await fetch(`https://lrclib.net/api/get?${params.toString()}`, {
          signal: controller.signal,
        });
        if (res.ok) {
          matched = await res.json();
        }
      } catch {
        // Continue to search fallback
      }
    }

    // 2. Fuzzy /api/search fallback with artist + title
    if (!matched && (artist || title)) {
      const q = `${artist} ${title}`.trim();
      const sRes = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`, {
        signal: controller.signal,
      });
      if (sRes.ok) {
        const list = await sRes.json();
        matched = pickBestSearchMatch(list, duration);
      }
    }

    // 3. Last attempt with title-only search if artist mismatch prevented match
    if (!matched && title && artist) {
      const tRes = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(title)}`, {
        signal: controller.signal,
      });
      if (tRes.ok) {
        const list = await tRes.json();
        matched = pickBestSearchMatch(list, duration);
      }
    }

    if (!matched) {
      return {
        success: false,
        syncedLyrics: null,
        plainLyrics: null,
        instrumental: false,
        resolvedArtist: artist,
        resolvedTitle: title,
      };
    }

    const parsedSynced = matched.syncedLyrics ? parseLrc(matched.syncedLyrics) : [];
    return {
      success: Boolean(parsedSynced.length > 0 || matched.plainLyrics || matched.instrumental),
      syncedLyrics: parsedSynced.length > 0 ? parsedSynced : null,
      plainLyrics: matched.plainLyrics || null,
      instrumental: Boolean(matched.instrumental),
      resolvedArtist: matched.artistName || artist,
      resolvedTitle: matched.trackName || title,
    };
  } catch {
    return {
      success: false,
      syncedLyrics: null,
      plainLyrics: null,
      instrumental: false,
      resolvedArtist: artist,
      resolvedTitle: title,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchTrackLyrics(
  track: { id: string; title: string; artist: string; duration?: number },
  options?: { bypassCache?: boolean; customArtist?: string; customTitle?: string }
): Promise<LyricsResult> {
  if (!track?.id) {
    return { success: false, syncedLyrics: null, plainLyrics: null, instrumental: false };
  }

  if (!options?.bypassCache) {
    const cached = getCachedLyrics(track.id);
    if (cached) return cached;
  }

  const parsed =
    options?.customTitle || options?.customArtist
      ? {
          title: (options.customTitle ?? track.title).trim(),
          artist: (options.customArtist ?? track.artist).trim(),
        }
      : parseTrackLyricsQuery(track.title, track.artist);

  const result = await queryLrclib(parsed.artist, parsed.title, track.duration);
  setCachedLyrics(track.id, result);
  return result;
}
