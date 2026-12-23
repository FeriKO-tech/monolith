// ECHOLITH - Pure Types & Result Aggregation Helpers for Playlist Imports
import type { TrackItem } from '@/lib/store';
import type { SpotifyTrackPreviewItem } from '@/lib/spotifyMatch';
import { classifyImportedTrackSource } from './playlistViewHelpers';

export type ImportTab = 'youtube' | 'spotify' | 'soundcloud' | 'text';

export interface YoutubeImportPreview {
  playlistName: string;
  tracks: TrackItem[];
  sourceUrl: string;
  skippedUnavailableCount?: number;
}

export interface ExternalImportSummary {
  playlistId: string;
  playlistName: string;
  sourceLabel: string;
  loaded: number;
  totalTracks?: number;
  truncatedBySpotifyLimit?: boolean;
  matched: number;
  matchedYoutube: number;
  matchedSoundcloud: number;
  matchedCatalog: number;
  unmatched: SpotifyTrackPreviewItem[];
}

export interface PartitionedMatchResult {
  matched: TrackItem[];
  unmatched: SpotifyTrackPreviewItem[];
  matchedYoutube: number;
  matchedSoundcloud: number;
  matchedCatalog: number;
}

/**
 * Deduplicates matched batch slots by track ID, classifies each matched track by source
 * (catalog / soundcloud / youtube), and collects unmatched preview entries.
 */
export function partitionMatchedExternalSlots(
  sourceItems: SpotifyTrackPreviewItem[],
  resolvedSlots: Array<TrackItem | null>
): PartitionedMatchResult {
  const matched: TrackItem[] = [];
  const unmatched: SpotifyTrackPreviewItem[] = [];
  const seenTrackIds = new Set<string>();
  let matchedYoutube = 0;
  let matchedSoundcloud = 0;
  let matchedCatalog = 0;

  for (let idx = 0; idx < sourceItems.length; idx++) {
    const hit = resolvedSlots[idx];
    const st = sourceItems[idx];
    if (hit) {
      if (!seenTrackIds.has(hit.id)) {
        seenTrackIds.add(hit.id);
        matched.push(hit);
        const bucket = classifyImportedTrackSource(hit);
        if (bucket === 'catalog') matchedCatalog += 1;
        else if (bucket === 'soundcloud') matchedSoundcloud += 1;
        else matchedYoutube += 1;
      }
    } else if (st) {
      unmatched.push(st);
    }
  }

  return {
    matched,
    unmatched,
    matchedYoutube,
    matchedSoundcloud,
    matchedCatalog,
  };
}

export function stripPlaylistFileExtension(fileName: string): string {
  return fileName.trim().replace(/\.(csv|txt)$/i, '').trim();
}
