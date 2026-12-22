// ECHOLITH — Synchronized & Auto-Flow Lyrics Provider
// Server cascade (/api/music/lyrics: LRCLIB -> YouTube Music -> Netease -> lyrics.ovh / Genius)
// with direct client LRCLIB collab fallback when offline / server unreachable.
'use client';

import { resolveApiUrl } from './streamNode';
import { extractYtVideoId } from './tasteEngine';
import {
  AutoFlowAnchor,
  AutoFlowLyricLine,
  buildAutoFlowLines,
  buildKaraokeWordSegments,
  cleanArtistForLyrics,
  cleanTrackTitleForLyrics,
  computeActiveLineProgress,
  computeAutoFlowActiveIndex,
  computeKaraokeLineProgress,
  computeLyricsScrollTarget,
  computeScrollDampingStep,
  computeSyncedLineSweepWindow,
  extractEmbeddedArtistAndTitle,
  isSectionHeaderLine,
  isStrictArtistMatchForLyrics,
  isStrictTitleMatchForLyrics,
  KaraokeWordSegment,
  LyricsCandidate,
  LyricsResult,
  LyricsSearchAttempt,
  LyricsSource,
  NormalizedTrackLyricsQuery,
  normalizeLyricsCompareText,
  normalizeTrackQuery,
  parseLrc,
  scoreLyricsCandidate,
  stripAnyBracketsForLyrics,
  SyncedLyricLine,
  SyncedLyricWord,
} from './lyricsUtils';
import { splitCollabArtists } from './artistUtils';

export type {
  AutoFlowAnchor,
  AutoFlowLyricLine,
  KaraokeWordSegment,
  LyricsCandidate,
  LyricsResult,
  LyricsSearchAttempt,
  LyricsSource,
  NormalizedTrackLyricsQuery,
  SyncedLyricLine,
  SyncedLyricWord,
};

export {
  buildAutoFlowLines,
  buildKaraokeWordSegments,
  cleanArtistForLyrics,
  cleanTrackTitleForLyrics,
  computeActiveLineProgress,
  computeAutoFlowActiveIndex,
  computeKaraokeLineProgress,
  computeLyricsScrollTarget,
  computeScrollDampingStep,
  computeSyncedLineSweepWindow,
  extractEmbeddedArtistAndTitle,
  isSectionHeaderLine,
  isStrictArtistMatchForLyrics,
  isStrictTitleMatchForLyrics,
  normalizeTrackQuery,
  parseLrc,
  scoreLyricsCandidate,
  stripAnyBracketsForLyrics,
};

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

const LYRICS_CACHE_KEY = 'monolith_lyrics_cache_v7';
const NEGATIVE_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour (faster recovery for newly added lyrics)
const POSITIVE_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const MAX_LYRICS_CACHE_ENTRIES = 120;

function buildTrackLyricsCacheKey(track: { id: string; title?: string; artist?: string }): string {
  const id = (track?.id || '').trim();
  const normArtist = normalizeLyricsCompareText(track?.artist || '').slice(0, 60);
  const normTitle = normalizeLyricsCompareText(track?.title || '').slice(0, 80);
  return normTitle || normArtist ? `${id}::${normArtist}::${normTitle}` : id;
}

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

export function parseTrackLyricsQuery(
  rawTitle: string,
  rawArtist: string
): NormalizedTrackLyricsQuery {
  return normalizeTrackQuery(rawTitle, rawArtist);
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
  const syncedLines = result.syncedLyrics && result.syncedLyrics.length > 0 ? result.syncedLyrics : null;
  map[trackId] = {
    result: {
      success: result.success,
      source: result.source,
      synced: Boolean(syncedLines),
      lines: syncedLines || undefined,
      syncedLyrics: syncedLines,
      syncedDurationSec: result.syncedDurationSec,
      plainLyrics: result.plainLyrics,
      instrumental: result.instrumental,
      resolvedArtist: result.resolvedArtist,
      resolvedTitle: result.resolvedTitle,
      candidates: result.candidates?.slice(0, 8),
    },
    cachedAt: Date.now(),
  };
  writeCacheMap(map);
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

function rankLrclibMatches(
  list: LrclibRawItem[],
  opts: {
    artist?: string;
    artists?: string[];
    allowedArtists?: string[];
    title?: string;
    targetDuration?: number;
    strictArtist?: boolean;
  }
): { item: LrclibRawItem; score: number }[] {
  if (!Array.isArray(list) || list.length === 0) return [];
  return list
    .map((item) => ({ item, score: scoreLyricsCandidate(item, opts) }))
    .filter((entry) => entry.score > -500)
    .sort((a, b) => b.score - a.score);
}

function toLrclibCandidate(item: LrclibRawItem, idx: number): LyricsCandidate {
  const syncedStr =
    typeof item?.syncedLyrics === 'string' && item.syncedLyrics.trim().length > 0
      ? item.syncedLyrics
      : null;
  const plainStr =
    typeof item?.plainLyrics === 'string' && item.plainLyrics.trim().length > 0
      ? item.plainLyrics.trim()
      : null;
  return {
    id: item?.id ?? `${item?.trackName || 'lrc'}-${idx}`,
    trackName: String(item?.trackName || 'Track'),
    artistName: String(item?.artistName || 'Unknown'),
    duration: Number.isFinite(Number(item?.duration)) ? Math.round(Number(item.duration)) : 0,
    hasSynced: Boolean(syncedStr && parseLrc(syncedStr).length > 0),
    syncedLyrics: syncedStr,
    plainLyrics: plainStr,
    source: 'lrclib',
  };
}

function toLyricsResult(
  matched: LrclibRawItem,
  fallbackArtist: string,
  fallbackTitle: string,
  candidates?: LyricsCandidate[]
): LyricsResult {
  const parsedSynced = matched?.syncedLyrics ? parseLrc(matched.syncedLyrics) : [];
  const plain =
    typeof matched?.plainLyrics === 'string' && matched.plainLyrics.trim()
      ? matched.plainLyrics.trim()
      : null;
  const instrumental = Boolean(matched?.instrumental);
  const synced = parsedSynced.length > 0;
  return {
    success: Boolean(synced || plain || instrumental),
    source: 'lrclib',
    synced,
    lines: synced ? parsedSynced : undefined,
    syncedLyrics: synced ? parsedSynced : null,
    plainLyrics: plain,
    instrumental,
    resolvedArtist: matched?.artistName || fallbackArtist,
    resolvedTitle: matched?.trackName || fallbackTitle,
    candidates: candidates && candidates.length > 0 ? candidates : undefined,
  };
}

async function fetchLyricsOvhFallback(
  artist: string,
  title: string,
  externalSignal?: AbortSignal
): Promise<LyricsResult | null> {
  if (!artist || !title) return null;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), 3800);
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
      source: 'lyrics_ovh',
      synced: false,
      syncedLyrics: null,
      plainLyrics: rawLyrics.replace(/^Paroles de la chanson[^\n]*\n+/i, '').trim(),
      instrumental: false,
      resolvedArtist: artist,
      resolvedTitle: title,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Direct client-side LRCLIB multi-attempt cascade fallback (used when Oracle node is offline/unreachable).
 * Iterates prioritized reupload / bracket-stripped attempts (`embeddedArtist + baseTitle`, then `trackArtist + cleanTitle`).
 */
async function queryClientLrclibCascade(
  attempts: LyricsSearchAttempt[],
  fallbackArtist: string,
  fallbackTitle: string,
  duration?: number,
  externalSignal?: AbortSignal
): Promise<LyricsResult> {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), 9500);

  const candidatePool = new Map<string, { item: LrclibRawItem; score: number }>();

  const ingest = (items: LrclibRawItem[], attempt: LyricsSearchAttempt, strictArtist: boolean) => {
    const ranked = rankLrclibMatches(items, {
      artist: attempt.artist,
      artists: attempt.artists,
      allowedArtists: attempt.allowedArtists,
      title: attempt.title,
      targetDuration: duration,
      strictArtist,
    });
    for (const entry of ranked) {
      const key = String(
        entry.item?.id ??
          `${normalizeLyricsCompareText(entry.item?.artistName || '')}::${normalizeLyricsCompareText(
            entry.item?.trackName || ''
          )}`
      );
      const prev = candidatePool.get(key);
      if (!prev || entry.score > prev.score) {
        candidatePool.set(key, entry);
      }
    }
  };

  const getRanked = () => Array.from(candidatePool.values()).sort((a, b) => b.score - a.score);
  const hasSynced = () => {
    const top = getRanked()[0];
    return Boolean(
      top &&
        typeof top.item?.syncedLyrics === 'string' &&
        parseLrc(top.item.syncedLyrics).length > 0
    );
  };

  try {
    for (const attempt of attempts) {
      if (controller.signal.aborted || hasSynced()) break;
      const primaryArtist = attempt.artists[0] || attempt.artist;
      const title = attempt.title;
      if (!title) continue;

      // 1. Exact /api/get
      if (primaryArtist) {
        const params = new URLSearchParams({
          artist_name: attempt.artist || primaryArtist,
          track_name: title,
        });
        if (duration && duration > 0) params.set('duration', String(Math.round(duration)));
        try {
          const res = await fetch(`https://lrclib.net/api/get?${params.toString()}`, {
            signal: controller.signal,
          });
          if (res.ok) {
            const exact = await res.json();
            if (exact && !exact.statusCode) {
              ingest([exact], attempt, false);
              if (hasSynced()) {
                const ranked = getRanked();
                const candidates = ranked.slice(0, 8).map((r, i) => toLrclibCandidate(r.item, i));
                return toLyricsResult(ranked[0].item, primaryArtist, title, candidates);
              }
            }
          }
        } catch {}
      }

      // 2. Search title + primaryArtist
      if (primaryArtist && !controller.signal.aborted && !hasSynced()) {
        try {
          const res = await fetch(
            `https://lrclib.net/api/search?q=${encodeURIComponent(`${title} ${primaryArtist}`)}`,
            { signal: controller.signal }
          );
          if (res.ok) {
            ingest(await res.json().catch(() => []), attempt, true);
          }
        } catch {}
      }

      // 3. Collab searches: title + secondArtist / swapped order
      if (!hasSynced() && attempt.artists.length > 1 && !controller.signal.aborted) {
        for (const q of [
          `${title} ${attempt.artists[1]}`,
          `${attempt.artists[1]} ${attempt.artists[0]} ${title}`,
        ]) {
          if (controller.signal.aborted || hasSynced()) break;
          try {
            const res = await fetch(
              `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`,
              { signal: controller.signal }
            );
            if (res.ok) {
              ingest(await res.json().catch(() => []), attempt, true);
            }
          } catch {}
        }
      }

      // 4. Title-only search with STRICT artist check (accepts embeddedArtist OR trackArtist)
      if (!hasSynced() && !controller.signal.aborted) {
        try {
          const res = await fetch(
            `https://lrclib.net/api/search?q=${encodeURIComponent(title)}`,
            { signal: controller.signal }
          );
          if (res.ok) {
            ingest(await res.json().catch(() => []), attempt, true);
          }
        } catch {}
      }
    }

    const ranked = getRanked();
    const candidates = ranked.slice(0, 8).map((r, i) => toLrclibCandidate(r.item, i));
    if (ranked.length > 0) {
      return toLyricsResult(ranked[0].item, fallbackArtist, fallbackTitle, candidates);
    }
  } catch {
    // Fall through to lyrics.ovh
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onAbort);
  }

  for (const attempt of attempts) {
    if (externalSignal?.aborted) break;
    const primaryArtist = attempt.artists[0] || attempt.artist;
    if (primaryArtist && attempt.title) {
      const ovh = await fetchLyricsOvhFallback(primaryArtist, attempt.title, externalSignal);
      if (ovh) return ovh;
    }
  }

  return {
    success: false,
    synced: false,
    syncedLyrics: null,
    plainLyrics: null,
    instrumental: false,
    resolvedArtist: fallbackArtist,
    resolvedTitle: fallbackTitle,
  };
}

async function fetchFromServerLyricsApi(
  params: {
    title: string;
    artist: string;
    duration?: number;
    videoId?: string;
    album?: string;
    bypassCache?: boolean;
  },
  externalSignal?: AbortSignal
): Promise<LyricsResult | null> {
  const qs = new URLSearchParams();
  if (params.title) qs.set('title', params.title);
  if (params.artist) qs.set('artist', params.artist);
  if (params.duration && params.duration > 0) qs.set('duration', String(Math.round(params.duration)));
  if (params.videoId) qs.set('videoId', params.videoId);
  if (params.album) qs.set('album', params.album);
  if (params.bypassCache) qs.set('bypassCache', '1');

  const endpointUrl = resolveApiUrl(`/api/music/lyrics?${qs.toString()}`);
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), 9500);

  try {
    const res = await fetch(endpointUrl, { signal: controller.signal });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data || typeof data !== 'object') return null;

    const syncedLines = Array.isArray(data.syncedLyrics)
      ? (data.syncedLyrics as SyncedLyricLine[]).filter(
          (l) => typeof l?.time === 'number' && typeof l?.text === 'string'
        )
      : Array.isArray(data.lines)
      ? (data.lines as SyncedLyricLine[]).filter(
          (l) => typeof l?.time === 'number' && typeof l?.text === 'string'
        )
      : [];

    const plainLyrics =
      typeof data.plainLyrics === 'string' && data.plainLyrics.trim()
        ? data.plainLyrics.trim()
        : null;
    const instrumental = Boolean(data.instrumental);
    const synced = syncedLines.length > 0;

    return {
      success: Boolean(data.success && (synced || plainLyrics || instrumental)),
      source: data.source as LyricsSource | undefined,
      synced,
      lines: synced ? syncedLines : undefined,
      syncedLyrics: synced ? syncedLines : null,
      syncedDurationSec:
        typeof data.syncedDurationSec === 'number' && Number.isFinite(data.syncedDurationSec)
          ? Math.round(data.syncedDurationSec)
          : undefined,
      plainLyrics,
      instrumental,
      resolvedArtist: typeof data.resolvedArtist === 'string' ? data.resolvedArtist : params.artist,
      resolvedTitle: typeof data.resolvedTitle === 'string' ? data.resolvedTitle : params.title,
      candidates: Array.isArray(data.candidates) ? data.candidates : undefined,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onAbort);
  }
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
      strictArtist: false,
    });

    return ranked.slice(0, 8).map(({ item }, idx) => toLrclibCandidate(item, idx));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export function cacheTrackLyricsSelection(
  trackOrId: string | { id: string; title?: string; artist?: string },
  candidate: LyricsCandidate
): LyricsResult {
  const parsedSynced = candidate.syncedLyrics ? parseLrc(candidate.syncedLyrics) : [];
  const synced = parsedSynced.length > 0;
  const result: LyricsResult = {
    success: Boolean(synced || candidate.plainLyrics),
    source: candidate.source || 'lrclib',
    synced,
    lines: synced ? parsedSynced : undefined,
    syncedLyrics: synced ? parsedSynced : null,
    syncedDurationSec: candidate.duration > 0 ? candidate.duration : undefined,
    plainLyrics: candidate.plainLyrics || null,
    instrumental: false,
    resolvedArtist: candidate.artistName,
    resolvedTitle: candidate.trackName,
  };
  const cacheKey =
    typeof trackOrId === 'string' ? trackOrId : buildTrackLyricsCacheKey(trackOrId);
  if (cacheKey && result.success) {
    setCachedLyrics(cacheKey, result);
  }
  return result;
}

export async function fetchTrackLyrics(
  track: {
    id: string;
    title: string;
    artist: string;
    album?: string;
    duration?: number;
    source?: string;
    streamUrl?: string;
  },
  options?: {
    bypassCache?: boolean;
    customArtist?: string;
    customTitle?: string;
    signal?: AbortSignal;
  }
): Promise<LyricsResult> {
  if (!track?.id) {
    return {
      success: false,
      synced: false,
      syncedLyrics: null,
      plainLyrics: null,
      instrumental: false,
    };
  }

  const cacheKey = buildTrackLyricsCacheKey(track);

  if (!options?.bypassCache) {
    const cached = getCachedLyrics(cacheKey);
    if (cached) return cached;
  }

  const rawQueryTitle = (options?.customTitle ?? track.title).trim();
  const rawQueryArtist = (options?.customArtist ?? track.artist).trim();
  const parsed =
    options?.customTitle || options?.customArtist
      ? (() => {
          const cleaned = cleanTrackTitleForLyrics(rawQueryTitle);
          const base = stripAnyBracketsForLyrics(rawQueryTitle) || cleaned;
          const cleanArt = cleanArtistForLyrics(rawQueryArtist);
          const artParts = splitCollabArtists(cleanArt);
          const customAttempts: LyricsSearchAttempt[] = [
            { artist: cleanArt, artists: artParts, title: cleaned, allowedArtists: artParts },
          ];
          if (base && base !== cleaned) {
            customAttempts.push({
              artist: cleanArt,
              artists: artParts,
              title: base,
              allowedArtists: artParts,
            });
          }
          return {
            title: cleaned,
            cleanTitle: cleaned,
            baseTitle: base,
            artist: cleanArt,
            artists: artParts,
            embeddedArtist: null,
            embeddedTitle: null,
            trackArtist: cleanArt,
            allAllowedArtists: artParts,
            attempts: customAttempts,
          };
        })()
      : normalizeTrackQuery(rawQueryTitle, rawQueryArtist);

  let videoId = extractYtVideoId(track.id, track.source) || undefined;
  if (!videoId && track.streamUrl) {
    try {
      const u = new URL(track.streamUrl, 'http://localhost');
      const v = u.searchParams.get('id') || u.searchParams.get('v');
      if (v) videoId = extractYtVideoId(v, 'youtube') || undefined;
    } catch {}
  }

  // 1. Primary multi-source server cascade on Oracle (/api/music/lyrics)
  // Pass raw title & artist so the server also sees embedded "Artist - Track" AND uploader channel for its full cascade.
  const serverResult = await fetchFromServerLyricsApi(
    {
      title: rawQueryTitle || parsed.title,
      artist: rawQueryArtist || parsed.artist,
      duration: track.duration,
      videoId,
      album: track.album,
      bypassCache: options?.bypassCache,
    },
    options?.signal
  );

  if (options?.signal?.aborted) {
    return {
      success: false,
      synced: false,
      syncedLyrics: null,
      plainLyrics: null,
      instrumental: false,
    };
  }

  if (serverResult) {
    setCachedLyrics(cacheKey, serverResult);
    return serverResult;
  }

  // 2. Client-side direct LRCLIB + lyrics.ovh fallback if Oracle node is unreachable
  const fallbackResult = await queryClientLrclibCascade(
    parsed.attempts,
    parsed.artist || rawQueryArtist,
    parsed.title || rawQueryTitle,
    track.duration,
    options?.signal
  );

  if (!options?.signal?.aborted) {
    setCachedLyrics(cacheKey, fallbackResult);
  }
  return fallbackResult;
}

function extractLyricSnippet(rawLyrics: string, phrase: string): string {
  const lines = rawLyrics
    .split(/\r?\n/)
    .map((line) => line.replace(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g, '').trim())
    .filter(Boolean);

  if (lines.length === 0) return '';

  const normPhrase = normalizeLyricsCompareText(phrase);
  const phraseTokens = normPhrase.split(' ').filter((w) => w.length >= 2);

  let bestIdx = -1;
  let bestScore = 0;

  for (let i = 0; i < lines.length; i++) {
    const normLine = normalizeLyricsCompareText(lines[i]);
    if (!normLine) continue;
    if (normPhrase && normLine.includes(normPhrase)) {
      bestIdx = i;
      bestScore = 1000;
      break;
    }
    if (phraseTokens.length > 0) {
      const pairText =
        i + 1 < lines.length
          ? `${normLine} ${normalizeLyricsCompareText(lines[i + 1])}`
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

      const key = `${normalizeLyricsCompareText(artist)}::${normalizeLyricsCompareText(title)}`;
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
