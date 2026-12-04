// MONOLITH — Synchronized Lyrics Provider (LRCLIB + Smart Normalizer + lyrics.ovh Fallback + Cache)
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

export interface LyricsCandidate {
  id: number | string;
  trackName: string;
  artistName: string;
  duration: number;
  hasSynced: boolean;
  syncedLyrics: string | null;
  plainLyrics: string | null;
}

export interface LyricPhraseMatch {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  matchedSnippet: string;
}

interface CachedLyricsEntry {
  result: LyricsResult;
  cachedAt: number;
}

const LYRICS_CACHE_KEY = 'monolith_lyrics_cache_v2';
const NEGATIVE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const POSITIVE_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const MAX_LYRICS_CACHE_ENTRIES = 120;

const CHANNEL_HINT_RE =
  /(?:VEVO|Topic|Official|Records|Recordings|Music|Audio|TV|Channel|Network|Archives?|Studios?|812Legion|Sounds|Phonk|Beats|Productions?|Media)$/i;

const GENERIC_ARTIST_RE =
  /^(?:release|youtube\s*(?:artist|creator|audio|music)?|unknown(?:\s*artist)?|various\s*artists?|audius\s*creator)$/i;

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

export function cleanTrackTitleForLyrics(raw: string): string {
  return (raw || '')
    .replace(
      /\s*[\(\[\{]\s*(?:official\s*(?:music\s*)?(?:video|audio|visualizer|lyric\s*video|lyrics?|hd|4k|8k|hq|remaster(?:ed)?|clip|mv)?|music\s*video|lyric\s*video|lyrics?|audio(?:\s*only)?|visualizer|explicit|clean|hq|hd|4k|8k|remastered(?:\s*\d{4})?|clip\s*officiel|премьера(?:\s*(?:клипа|трека))?|клип|лирик\s*видео|текст)\s*[\)\]\}]/gi,
      ''
    )
    .replace(
      /\s*[\(\[\{]\s*(?:slowed\s*(?:&|\+|and)?\s*reverb|slowed|reverb|sped\s*up|nightcore|8d\s*audio|bass\s*boosted)\s*[\)\]\}]/gi,
      ''
    )
    .replace(/\s*[\(\[\{]\s*(?:prod\.?|produced\s+by|feat\.?|ft\.?|при\s+уч\.?)[^)\]}]*[\)\]\}]/gi, '')
    .replace(/\s+(?:feat\.?|ft\.?)\s+[^-–—\n]+$/gi, '')
    .replace(
      /\s*[-–—|]\s*(?:official\s*(?:music\s*)?(?:video|audio|lyric\s*video)?|music\s*video|lyric\s*video|lyrics?|audio|visualizer|explicit|clean|slowed|reverb|sped\s*up|hd|4k|hq|премьера|клип)\s*$/gi,
      ''
    )
    .replace(
      /\s+\b(?:official\s*(?:music\s*)?(?:video|audio)|music\s*video|lyric\s*video|lyrics|visualizer|slowed\s*\+?\s*reverb|sped\s*up|explicit|4k|hd|hq|премьера|клип)\b\s*$/gi,
      ''
    )
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanArtistForLyrics(raw: string): string {
  const cleaned = (raw || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s*VEVO$/i, '')
    .replace(/\s+Official$/i, '')
    .replace(/\s+Music$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return GENERIC_ARTIST_RE.test(cleaned) ? '' : cleaned;
}

/**
 * Normalize track title & artist by cleaning YouTube/SoundCloud noise tags
 * and splitting "Artist - Title" headlines cleanly.
 */
export function normalizeTrackQuery(
  rawTitle: string,
  rawArtist: string
): { title: string; artist: string } {
  const cleanedTitle = cleanTrackTitleForLyrics(rawTitle);
  const cleanedArtist = cleanArtistForLyrics(rawArtist);
  const rawTrimmedArtist = (rawArtist || '').trim();

  const looksLikeChannelOrGeneric =
    !cleanedArtist ||
    /^(?:release\s*-\s*topic|release|various\s*artists?|unknown)$/i.test(rawTrimmedArtist) ||
    CHANNEL_HINT_RE.test(rawTrimmedArtist) ||
    /[0-9]/.test(cleanedArtist);

  const dashMatch = cleanedTitle.match(/^(.{2,70}?)\s[-–—]\s(.{2,120})$/);
  if (dashMatch) {
    const [, leftSide, rightSide] = dashMatch;
    const normLeft = normalizeTextForComparison(cleanArtistForLyrics(leftSide));
    const normArtist = normalizeTextForComparison(cleanedArtist);
    const leftMatchesArtist = Boolean(
      normLeft &&
        normArtist &&
        (normLeft === normArtist ||
          normLeft.includes(normArtist) ||
          normArtist.includes(normLeft))
    );
    if (looksLikeChannelOrGeneric || leftMatchesArtist) {
      const parsedArtist = leftMatchesArtist ? cleanedArtist : cleanArtistForLyrics(leftSide);
      const parsedTitle = cleanTrackTitleForLyrics(rightSide);
      if (parsedTitle) {
        return {
          artist: parsedArtist || cleanedArtist,
          title: parsedTitle,
        };
      }
    }
  }

  return {
    artist: cleanedArtist,
    title: cleanedTitle,
  };
}

export function parseTrackLyricsQuery(
  rawTitle: string,
  rawArtist: string
): { title: string; artist: string } {
  return normalizeTrackQuery(rawTitle, rawArtist);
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
      const time = Math.round((minutes * 60 + seconds + frac) * 1000) / 1000;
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

function normalizeTextForComparison(raw: string): string {
  return (raw || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreLrclibCandidate(
  item: any,
  opts: {
    artist?: string;
    title?: string;
    targetDuration?: number;
    penalizeArtistMismatch?: boolean;
  }
): number {
  const hasSynced = typeof item?.syncedLyrics === 'string' && item.syncedLyrics.trim().length > 0;
  const hasPlain = typeof item?.plainLyrics === 'string' && item.plainLyrics.trim().length > 0;
  const isInstrumental = Boolean(item?.instrumental);

  let score = 0;
  if (hasSynced) score += 100;
  else if (hasPlain) score += 25;
  else if (isInstrumental) score += 10;

  if (opts.targetDuration && opts.targetDuration > 0 && typeof item?.duration === 'number' && item.duration > 0) {
    const diff = Math.abs(item.duration - opts.targetDuration);
    if (diff <= 4) score += 45;
    else if (diff <= 10) score += 25;
    else if (diff <= 20) score += 10;
    else score -= Math.min(65, Math.round((diff - 20) * 1.5));
  }

  const targetTitle = normalizeTextForComparison(opts.title || '');
  const candTitle = normalizeTextForComparison(item?.trackName || item?.name || '');
  if (targetTitle && candTitle) {
    if (candTitle === targetTitle) score += 40;
    else if (candTitle.includes(targetTitle) || targetTitle.includes(candTitle)) score += 22;
    else {
      const targetTokens = targetTitle.split(' ').filter((w) => w.length >= 2);
      if (targetTokens.length > 0) {
        const hits = targetTokens.filter((w) => candTitle.includes(w)).length;
        score += Math.round((hits / targetTokens.length) * 18);
      }
    }
  }

  const targetArtist = normalizeTextForComparison(opts.artist || '');
  const candArtist = normalizeTextForComparison(item?.artistName || '');
  const hasSpecificArtist = Boolean(
    targetArtist && !GENERIC_ARTIST_RE.test((opts.artist || '').trim())
  );
  if (targetArtist && candArtist) {
    if (candArtist === targetArtist) score += 35;
    else if (candArtist.includes(targetArtist) || targetArtist.includes(candArtist)) score += 18;
    else {
      const artistTokens = targetArtist.split(' ').filter((w) => w.length >= 2);
      const hits =
        artistTokens.length > 0
          ? artistTokens.filter((w) => candArtist.includes(w)).length
          : 0;
      if (hits > 0) {
        score += Math.round((hits / artistTokens.length) * 14);
      } else if (opts.penalizeArtistMismatch && hasSpecificArtist) {
        score -= 80;
      }
    }
  }

  return score;
}

function rankLrclibMatches(
  list: any[],
  opts: {
    artist?: string;
    title?: string;
    targetDuration?: number;
    penalizeArtistMismatch?: boolean;
  }
): { item: any; score: number }[] {
  if (!Array.isArray(list) || list.length === 0) return [];
  const withLyrics = list.filter(
    (item) =>
      (typeof item?.syncedLyrics === 'string' && item.syncedLyrics.trim().length > 0) ||
      (typeof item?.plainLyrics === 'string' && item.plainLyrics.trim().length > 0) ||
      Boolean(item?.instrumental)
  );
  if (withLyrics.length === 0) return [];

  return withLyrics
    .map((item) => ({ item, score: scoreLrclibCandidate(item, opts) }))
    .sort((a, b) => b.score - a.score);
}

function toLyricsResult(
  matched: any,
  fallbackArtist: string,
  fallbackTitle: string
): LyricsResult {
  const parsedSynced = matched?.syncedLyrics ? parseLrc(matched.syncedLyrics) : [];
  const plain =
    typeof matched?.plainLyrics === 'string' && matched.plainLyrics.trim()
      ? matched.plainLyrics.trim()
      : null;
  const instrumental = Boolean(matched?.instrumental);
  return {
    success: Boolean(parsedSynced.length > 0 || plain || instrumental),
    syncedLyrics: parsedSynced.length > 0 ? parsedSynced : null,
    plainLyrics: plain,
    instrumental,
    resolvedArtist: matched?.artistName || fallbackArtist,
    resolvedTitle: matched?.trackName || fallbackTitle,
  };
}

async function fetchLyricsOvhFallback(
  artist: string,
  title: string
): Promise<LyricsResult | null> {
  if (!artist || !title) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(
      `https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`,
      { signal: controller.signal }
    );
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const rawLyrics = typeof data?.lyrics === 'string' ? data.lyrics.trim() : '';
    if (!rawLyrics) return null;
    return {
      success: true,
      syncedLyrics: null,
      plainLyrics: rawLyrics,
      instrumental: false,
      resolvedArtist: artist,
      resolvedTitle: title,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function queryLrclibAndFallbacks(
  artist: string,
  title: string,
  duration?: number
): Promise<LyricsResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7500);

  let fallbackBest: { item: any; score: number } | null = null;

  try {
    // 1. Exact endpoint /api/get when both artist and title are known (immediate return if syncedLyrics present)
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
          const exact = await res.json();
          const hasSynced =
            typeof exact?.syncedLyrics === 'string' && parseLrc(exact.syncedLyrics).length > 0;
          if (hasSynced) {
            return toLyricsResult(exact, artist, title);
          }
          if (exact?.plainLyrics || exact?.instrumental) {
            fallbackBest = {
              item: exact,
              score: scoreLrclibCandidate(exact, { artist, title, targetDuration: duration }),
            };
          }
        }
      } catch {
        // Continue to search cascade
      }
    }

    // 2. Fuzzy /api/search with "<cleanArtist> <cleanTitle>" and candidate scoring
    if (artist || title) {
      const q = `${artist} ${title}`.trim();
      try {
        const sRes = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`, {
          signal: controller.signal,
        });
        if (sRes.ok) {
          const list = await sRes.json();
          const ranked = rankLrclibMatches(list, {
            artist,
            title,
            targetDuration: duration,
            penalizeArtistMismatch: true,
          });
          const top = ranked[0];
          if (top && (!fallbackBest || top.score > fallbackBest.score)) {
            fallbackBest = top;
          }
          const topHasSynced =
            top && typeof top.item?.syncedLyrics === 'string' && parseLrc(top.item.syncedLyrics).length > 0;
          if (topHasSynced) {
            return toLyricsResult(top.item, artist, title);
          }
        }
      } catch {}
    }

    // 3. Title-only /api/search fallback when prior steps didn't find synced lyrics
    if (title && artist) {
      try {
        const tRes = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(title)}`, {
          signal: controller.signal,
        });
        if (tRes.ok) {
          const list = await tRes.json();
          const ranked = rankLrclibMatches(list, {
            artist,
            title,
            targetDuration: duration,
            penalizeArtistMismatch: true,
          });
          const top = ranked[0];
          if (top && (!fallbackBest || top.score > fallbackBest.score)) {
            fallbackBest = top;
          }
        }
      } catch {}
    }

    if (fallbackBest?.item) {
      return toLyricsResult(fallbackBest.item, artist, title);
    }
  } catch {
    // Continue to plain fallback below
  } finally {
    clearTimeout(timer);
  }

  // 4. Public lyrics.ovh fallback (4s timeout) for plainLyrics when LRCLIB has no matches
  if (artist && title) {
    const ovhResult = await fetchLyricsOvhFallback(artist, title);
    if (ovhResult) return ovhResult;
  }

  return {
    success: false,
    syncedLyrics: null,
    plainLyrics: null,
    instrumental: false,
    resolvedArtist: artist,
    resolvedTitle: title,
  };
}

/**
 * Search up to 8 LRCLIB candidates so the user can manually pick an alternate version or timing.
 */
export async function searchLyricsCandidates(
  query: string,
  trackDuration?: number
): Promise<LyricsCandidate[]> {
  const cleanQuery = query.trim();
  if (!cleanQuery) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  try {
    const res = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(cleanQuery)}`, {
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const rawList = await res.json().catch(() => []);
    if (!Array.isArray(rawList)) return [];

    const ranked = rankLrclibMatches(rawList, {
      title: cleanQuery,
      targetDuration: trackDuration,
    });

    return ranked.slice(0, 8).map(({ item }, idx) => {
      const syncedStr =
        typeof item.syncedLyrics === 'string' && item.syncedLyrics.trim().length > 0
          ? item.syncedLyrics
          : null;
      const plainStr =
        typeof item.plainLyrics === 'string' && item.plainLyrics.trim().length > 0
          ? item.plainLyrics.trim()
          : null;
      return {
        id: item.id ?? `${item.trackName || 'lrc'}-${idx}`,
        trackName: String(item.trackName || cleanQuery),
        artistName: String(item.artistName || 'Unknown'),
        duration: Number.isFinite(Number(item.duration)) ? Math.round(Number(item.duration)) : 0,
        hasSynced: Boolean(syncedStr && parseLrc(syncedStr).length > 0),
        syncedLyrics: syncedStr,
        plainLyrics: plainStr,
      };
    });
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export function cacheTrackLyricsSelection(
  trackId: string,
  candidate: LyricsCandidate
): LyricsResult {
  const parsedSynced = candidate.syncedLyrics ? parseLrc(candidate.syncedLyrics) : [];
  const result: LyricsResult = {
    success: Boolean(parsedSynced.length > 0 || candidate.plainLyrics),
    syncedLyrics: parsedSynced.length > 0 ? parsedSynced : null,
    plainLyrics: candidate.plainLyrics || null,
    instrumental: false,
    resolvedArtist: candidate.artistName,
    resolvedTitle: candidate.trackName,
  };
  if (trackId && result.success) {
    setCachedLyrics(trackId, result);
  }
  return result;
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
          title: cleanTrackTitleForLyrics((options.customTitle ?? track.title).trim()),
          artist: cleanArtistForLyrics((options.customArtist ?? track.artist).trim()),
        }
      : normalizeTrackQuery(track.title, track.artist);

  const result = await queryLrclibAndFallbacks(parsed.artist, parsed.title, track.duration);
  setCachedLyrics(track.id, result);
  return result;
}

function extractLyricSnippet(rawLyrics: string, phrase: string): string {
  const lines = rawLyrics
    .split(/\r?\n/)
    .map((line) => line.replace(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g, '').trim())
    .filter(Boolean);

  if (lines.length === 0) return '';

  const normPhrase = normalizeTextForComparison(phrase);
  const phraseTokens = normPhrase.split(' ').filter((w) => w.length >= 2);

  let bestIdx = -1;
  let bestScore = 0;

  for (let i = 0; i < lines.length; i++) {
    const normLine = normalizeTextForComparison(lines[i]);
    if (!normLine) continue;
    if (normPhrase && normLine.includes(normPhrase)) {
      bestIdx = i;
      bestScore = 1000;
      break;
    }
    if (phraseTokens.length > 0) {
      const pairText =
        i + 1 < lines.length
          ? `${normLine} ${normalizeTextForComparison(lines[i + 1])}`
          : normLine;
      const hits = phraseTokens.filter((w) => pairText.includes(w)).length;
      if (hits > bestScore) {
        bestScore = hits;
        bestIdx = i;
      }
    }
  }

  if (bestIdx < 0) bestIdx = 0;
  const snippetLines = lines.slice(bestIdx, Math.min(lines.length, bestIdx + 2));
  return snippetLines.join(' / ');
}

export async function searchTracksByLyricPhrase(
  phrase: string,
  externalSignal?: AbortSignal
): Promise<LyricPhraseMatch[]> {
  const cleanPhrase = phrase.trim();
  if (cleanPhrase.length < 3) return [];

  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), 6000);

  try {
    const res = await fetch(
      `https://lrclib.net/api/search?q=${encodeURIComponent(cleanPhrase)}`,
      { signal: controller.signal }
    );
    if (!res.ok) return [];
    const rawList = await res.json().catch(() => []);
    if (!Array.isArray(rawList)) return [];

    const deduped: LyricPhraseMatch[] = [];
    const seen = new Set<string>();

    for (let i = 0; i < rawList.length; i++) {
      const item = rawList[i];
      const title = String(item?.trackName || item?.name || '').trim();
      const artist = String(item?.artistName || '').trim();
      if (!title || !artist) continue;

      const key = `${normalizeTextForComparison(artist)}::${normalizeTextForComparison(title)}`;
      if (!key || seen.has(key)) continue;

      const rawLyrics =
        (typeof item?.plainLyrics === 'string' && item.plainLyrics.trim()) ||
        (typeof item?.syncedLyrics === 'string' && item.syncedLyrics.trim()) ||
        '';
      if (!rawLyrics) continue;

      seen.add(key);
      deduped.push({
        id: String(item?.id ?? `lrc-phrase-${i}`),
        title,
        artist,
        album: String(item?.albumName || '').trim(),
        duration: Number.isFinite(Number(item?.duration)) ? Math.round(Number(item.duration)) : 0,
        matchedSnippet: extractLyricSnippet(rawLyrics, cleanPhrase),
      });

      if (deduped.length >= 10) break;
    }

    return deduped;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}
