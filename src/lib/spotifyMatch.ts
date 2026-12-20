// ECHOLITH - Client Cross-Provider Track Matching Helper (Scored Title, Artist & Duration Match)
'use client';

import type { TrackItem } from './store';
import { resolveApiUrl } from './streamNode';
import { generateSyntheticWaveform } from './waveformUtils';
import {
  buildMultiProviderSearchQueries,
  buildTransliteratedSearchQuery,
  extractPrimaryArtistName,
  pickBestTrackMatch,
  pickBestTrackMatchWithScore,
  simplifyTrackTitleForFallback,
  type PickTrackMatchOptions,
  type ScoredTrackMatch,
} from './trackMatchScore';

export {
  buildMultiProviderSearchQueries,
  buildTransliteratedSearchQuery,
  pickBestTrackMatch,
  pickBestTrackMatchWithScore,
  type PickTrackMatchOptions,
  type ScoredTrackMatch,
};

export interface SpotifyTrackPreviewItem {
  title: string;
  artist: string;
  durationSec: number;
  coverUrl?: string;
  spotifyTrackId?: string;
  id?: string;
  uri?: string;
  nativeTrack?: TrackItem;
  needsYoutubeMatch?: boolean;
}

export interface SpotifyImportPreviewData {
  kind: 'playlist' | 'album';
  spotifyId: string;
  title: string;
  ownerOrArtist: string;
  coverUrl?: string;
  totalTracks?: number;
  fetchedTracks?: number;
  truncatedBySpotifyLimit?: boolean;
  tracks: SpotifyTrackPreviewItem[];
}

export interface MatchImportedTrackOptions {
  /**
   * When true, tracks that still have no direct YouTube/SoundCloud match after all tiers
   * are preserved as catalog tracks (`catalogMeta: true`, `/api/music/resolve-track?...`)
   * so they auto-resolve on play instead of being silently dropped.
   */
  keepUnmatchedAsCatalog?: boolean;
  /** Injectable fetch implementation for offline unit tests. */
  fetcher?: typeof fetch;
  /** Injectable API URL resolver for offline unit tests. */
  resolveUrl?: (path: string) => string;
  /** Retry backoff delays in ms for HTTP 429/502/503 or transient timeouts (default [1200, 2500]). */
  retryDelaysMs?: number[];
  /** Per-attempt timeout in ms (default 8000). */
  requestTimeoutMs?: number;
}

export const IMPORT_MATCH_CONCURRENCY = 2;
export const IMPORT_MATCH_BATCH_PAUSE_MS = 150;
const DEFAULT_RETRY_DELAYS_MS = [1200, 2500];
const DEFAULT_REQUEST_TIMEOUT_MS = 8000;
const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504]);

export function extractPrimaryArtist(artist: string): string {
  return extractPrimaryArtistName(artist);
}

export function simplifyTitleForFallback(title: string): string {
  return simplifyTrackTitleForFallback(title);
}

export function buildSpotifySearchQueries(track: SpotifyTrackPreviewItem): {
  primary: string;
  fallback: string | null;
} {
  return buildMultiProviderSearchQueries(track);
}

export interface MatchYouTubeOptions {
  relaxed?: boolean;
}

export function pickBestYouTubeMatch(
  spotifyTrack: SpotifyTrackPreviewItem,
  candidates: TrackItem[],
  options: MatchYouTubeOptions = {}
): TrackItem | null {
  return pickBestTrackMatch(spotifyTrack, candidates, {
    relaxed: Boolean(options.relaxed),
    provider: 'youtube',
  });
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0) || 42;
}

/**
 * Converts an unmatched imported track with valid artist + title into a playable catalog
 * TrackItem routed through `/api/music/resolve-track` so rare tracks are never lost on import.
 */
export function buildCatalogFallbackTrackFromImport(
  st: SpotifyTrackPreviewItem
): TrackItem | null {
  const cleanTitle = (st.title || '').trim();
  const cleanArtist = (st.artist || '').trim();
  if (!cleanTitle || !cleanArtist) return null;

  const durationSec =
    typeof st.durationSec === 'number' && Number.isFinite(st.durationSec) && st.durationSec > 0
      ? Math.round(st.durationSec)
      : 0;

  const stableKey =
    (st.spotifyTrackId && st.spotifyTrackId.trim()) ||
    `${cleanArtist.toLowerCase()}::${cleanTitle.toLowerCase()}::${durationSec}`;
  const catalogId = `sp-cat-${hashSeed(stableKey).toString(36)}`;

  const params = new URLSearchParams({
    title: cleanTitle.slice(0, 140),
    artist: cleanArtist.slice(0, 140),
  });
  if (durationSec > 0) {
    params.set('duration', String(durationSec));
  }

  return {
    id: catalogId,
    title: cleanTitle,
    artist: cleanArtist,
    album: 'Imported Catalog',
    genre: 'Catalog Auto',
    bpm: 0,
    duration: durationSec,
    mood: { x: 0.1, y: 0 },
    tags: ['online', 'spotify'] as any,
    coverSeed: hashSeed(catalogId),
    ...(st.coverUrl ? { coverUrl: st.coverUrl } : {}),
    waveform: generateSyntheticWaveform(catalogId, 100),
    streamUrl: `/api/music/resolve-track?${params.toString()}`,
    source: 'spotify',
    catalogMeta: true,
    bitrate: 'Auto Resolve',
    sampleRate: '48.0 kHz',
  };
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isUserAbortError(err: unknown, externalSignal?: AbortSignal): boolean {
  if (externalSignal?.aborted) return true;
  return (err as { name?: string })?.name === 'AbortError' && !externalSignal;
}

/**
 * Shared cross-provider matcher for imported tracks (Spotify, SoundCloud Go+ SNIP, Text/CSV):
 * - Automatic exponential retry (`1200ms -> 2500ms`) on HTTP 429/502/503 or transient timeouts
 * - Stage 1: Strict YouTube search (`Artist - CleanTitle`)
 * - Stage 2: Simplified YouTube search (`±30s` relaxed) + Cyrillic-to-Latin transliteration fallback
 * - Stage 3: Native SoundCloud fallback (skipped for Go+ SNIP tracks that require full YT versions)
 * - Stage 4 (optional): Catalog track fallback (`catalogMeta: true`) that auto-resolves on Play
 */
export async function matchImportedTrack(
  st: SpotifyTrackPreviewItem,
  signal?: AbortSignal,
  options?: MatchImportedTrackOptions
): Promise<TrackItem | null> {
  if (st.nativeTrack) {
    return st.nativeTrack;
  }

  const fetcher = options?.fetcher ?? fetch;
  const urlResolver = options?.resolveUrl ?? resolveApiUrl;
  const retryDelays = options?.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const requestTimeoutMs = options?.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  const { primary, fallback } = buildSpotifySearchQueries(st);
  const translitQuery = buildTransliteratedSearchQuery(st);

  const runQueryWithRetry = async (
    query: string,
    provider: 'youtube' | 'soundcloud',
    relaxed: boolean
  ): Promise<TrackItem | null> => {
    if (signal?.aborted || !query) return null;
    const url = urlResolver(
      `/api/music/search?q=${encodeURIComponent(query)}&source=${provider}`
    );

    const maxAttempts = retryDelays.length + 1;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      }

      const attemptController = new AbortController();
      let timedOut = false;
      const onExternalAbort = () => attemptController.abort(signal?.reason);
      if (signal) {
        signal.addEventListener('abort', onExternalAbort, { once: true });
      }
      const timeoutTimer =
        requestTimeoutMs > 0
          ? setTimeout(() => {
              timedOut = true;
              attemptController.abort();
            }, requestTimeoutMs)
          : null;

      try {
        const res = await fetcher(url, { signal: attemptController.signal });
        if (RETRYABLE_HTTP_STATUSES.has(res.status)) {
          if (attempt < retryDelays.length) {
            await sleepAbortable(retryDelays[attempt], signal);
            continue;
          }
          return null;
        }
        if (!res.ok) return null;
        const data = await res.json().catch(() => ({}));
        const candidates: TrackItem[] = Array.isArray(data?.tracks) ? data.tracks : [];
        return pickBestTrackMatch(st, candidates, { provider, relaxed });
      } catch (err) {
        if (signal?.aborted) {
          throw err;
        }
        if (timedOut || !isUserAbortError(err, signal)) {
          if (attempt < retryDelays.length) {
            await sleepAbortable(retryDelays[attempt], signal);
            continue;
          }
          return null;
        }
        throw err;
      } finally {
        if (timeoutTimer) clearTimeout(timeoutTimer);
        if (signal) {
          signal.removeEventListener('abort', onExternalAbort);
        }
      }
    }

    return null;
  };

  // Tier 1: Strict YouTube
  const ytStage1 = await runQueryWithRetry(primary, 'youtube', false);
  if (ytStage1) return ytStage1;

  // Tier 2: Simplified YouTube (relaxed +-30s) + Cyrillic->Latin transliteration
  if (fallback && !signal?.aborted) {
    const ytStage2 = await runQueryWithRetry(fallback, 'youtube', true);
    if (ytStage2) return ytStage2;
  }

  if (
    translitQuery &&
    translitQuery.toLowerCase() !== primary.toLowerCase() &&
    translitQuery.toLowerCase() !== (fallback || '').toLowerCase() &&
    !signal?.aborted
  ) {
    const ytTranslit = await runQueryWithRetry(translitQuery, 'youtube', true);
    if (ytTranslit) return ytTranslit;
  }

  // Tier 3: Native SoundCloud fallback (skip for SC Go+ SNIP tracks)
  if (!st.needsYoutubeMatch && !signal?.aborted) {
    const scStage1 = await runQueryWithRetry(primary, 'soundcloud', false);
    if (scStage1) {
      return !scStage1.coverUrl && st.coverUrl
        ? { ...scStage1, coverUrl: st.coverUrl }
        : scStage1;
    }

    if (fallback && !signal?.aborted) {
      const scStage2 = await runQueryWithRetry(fallback, 'soundcloud', true);
      if (scStage2) {
        return !scStage2.coverUrl && st.coverUrl
          ? { ...scStage2, coverUrl: st.coverUrl }
          : scStage2;
      }
    }

    if (
      translitQuery &&
      translitQuery.toLowerCase() !== primary.toLowerCase() &&
      translitQuery.toLowerCase() !== (fallback || '').toLowerCase() &&
      !signal?.aborted
    ) {
      const scTranslit = await runQueryWithRetry(translitQuery, 'soundcloud', true);
      if (scTranslit) {
        return !scTranslit.coverUrl && st.coverUrl
          ? { ...scTranslit, coverUrl: st.coverUrl }
          : scTranslit;
      }
    }
  }

  // Tier 4: Optional catalog auto-resolve fallback so rare tracks are never dropped
  if (options?.keepUnmatchedAsCatalog && !signal?.aborted) {
    return buildCatalogFallbackTrackFromImport(st);
  }

  return null;
}

export interface MatchBatchOptions extends MatchImportedTrackOptions {
  concurrency?: number;
  interBatchDelayMs?: number;
  signal?: AbortSignal;
  onItemComplete?: (done: number, total: number, matched: number) => void;
}

/**
 * Matches a list of imported tracks in controlled batches (default concurrency = 2,
 * 150ms inter-batch pause) to stay well within Oracle VPS rate limits while preserving order.
 */
export async function matchImportedTracksBatch(
  tracks: SpotifyTrackPreviewItem[],
  options?: MatchBatchOptions
): Promise<Array<TrackItem | null>> {
  const total = tracks.length;
  const slots: Array<TrackItem | null> = new Array(total).fill(null);
  const pendingIndices: number[] = [];
  let done = 0;
  let matched = 0;

  for (let i = 0; i < total; i++) {
    const st = tracks[i];
    if (st?.nativeTrack) {
      slots[i] = st.nativeTrack;
      done += 1;
      matched += 1;
    } else {
      pendingIndices.push(i);
    }
  }

  options?.onItemComplete?.(done, total, matched);

  const concurrency = Math.max(1, options?.concurrency ?? IMPORT_MATCH_CONCURRENCY);
  const pauseMs = Math.max(0, options?.interBatchDelayMs ?? IMPORT_MATCH_BATCH_PAUSE_MS);

  for (let i = 0; i < pendingIndices.length; i += concurrency) {
    if (options?.signal?.aborted) break;
    if (i > 0 && pauseMs > 0) {
      try {
        await sleepAbortable(pauseMs, options?.signal);
      } catch {
        break;
      }
    }

    const batch = pendingIndices.slice(i, i + concurrency);
    const hits = await Promise.all(
      batch.map(async (origIdx) => {
        if (options?.signal?.aborted) return { origIdx, hit: null as TrackItem | null };
        try {
          const hit = await matchImportedTrack(tracks[origIdx], options?.signal, options);
          return { origIdx, hit };
        } catch (err) {
          if (options?.signal?.aborted) {
            return { origIdx, hit: null as TrackItem | null };
          }
          throw err;
        }
      })
    );

    for (const { origIdx, hit } of hits) {
      done += 1;
      if (hit) {
        slots[origIdx] = hit;
        matched += 1;
      }
    }
    options?.onItemComplete?.(Math.min(total, done), total, matched);
  }

  return slots;
}
