// ECHOLITH - Client Cross-Provider Track Matching Helper (Scored Title, Artist & Duration Match)
'use client';

import type { TrackItem } from './store';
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
