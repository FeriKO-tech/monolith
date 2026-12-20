// ECHOLITH - Client Cross-Provider Track Matching Helper (Scored Title, Artist & Duration Match)
'use client';

import type { TrackItem } from './store';
import { resolveApiUrl } from './streamNode';
import {
  buildMultiProviderSearchQueries,
  extractPrimaryArtistName,
  pickBestTrackMatch,
  pickBestTrackMatchWithScore,
  simplifyTrackTitleForFallback,
  type PickTrackMatchOptions,
  type ScoredTrackMatch,
} from './trackMatchScore';

export {
  buildMultiProviderSearchQueries,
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
  tracks: SpotifyTrackPreviewItem[];
}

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

/**
 * Shared cross-provider matcher for imported tracks (Spotify, SoundCloud Go+ SNIP, Text/CSV):
 * Stage 1: YouTube (strict primary -> relaxed fallback)
 * Stage 2: Native SoundCloud fallback (skipped for SoundCloud Go+ SNIP tracks that need full YT versions)
 */
export async function matchImportedTrack(
  st: SpotifyTrackPreviewItem,
  signal?: AbortSignal
): Promise<TrackItem | null> {
  if (st.nativeTrack) {
    return st.nativeTrack;
  }

  const { primary, fallback } = buildSpotifySearchQueries(st);

  const runQuery = async (
    query: string,
    provider: 'youtube' | 'soundcloud',
    relaxed: boolean
  ): Promise<TrackItem | null> => {
    if (signal?.aborted || !query) return null;
    try {
      const res = await fetch(
        resolveApiUrl(`/api/music/search?q=${encodeURIComponent(query)}&source=${provider}`),
        { signal }
      );
      if (!res.ok) return null;
      const data = await res.json().catch(() => ({}));
      const candidates: TrackItem[] = Array.isArray(data?.tracks) ? data.tracks : [];
      return pickBestTrackMatch(st, candidates, { provider, relaxed });
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        throw err;
      }
      return null;
    }
  };

  const ytStage1 = await runQuery(primary, 'youtube', false);
  if (ytStage1) return ytStage1;

  if (fallback && !signal?.aborted) {
    const ytStage2 = await runQuery(fallback, 'youtube', true);
    if (ytStage2) return ytStage2;
  }

  if (!st.needsYoutubeMatch && !signal?.aborted) {
    const scStage1 = await runQuery(primary, 'soundcloud', false);
    if (scStage1) {
      return !scStage1.coverUrl && st.coverUrl
        ? { ...scStage1, coverUrl: st.coverUrl }
        : scStage1;
    }

    if (fallback && !signal?.aborted) {
      const scStage2 = await runQuery(fallback, 'soundcloud', true);
      if (scStage2) {
        return !scStage2.coverUrl && st.coverUrl
          ? { ...scStage2, coverUrl: st.coverUrl }
          : scStage2;
      }
    }
  }

  return null;
}
