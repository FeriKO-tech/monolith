// MONOLITH — Client Spotify Track Matching Helper (Scored Title, Artist & Duration Match)
'use client';

import type { TrackItem } from './store';

export interface SpotifyTrackPreviewItem {
  title: string;
  artist: string;
  durationSec: number;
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

function normalizeForMatch(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[\(\[\{][^)\]}]*(?:official|video|audio|lyric|lyrics|visualizer|hd|4k|remaster(?:ed)?|explicit)[^)\]}]*[\)\]\}]/gi, ' ')
    .replace(/\b(?:feat|ft|featuring)\.?\b/gi, ' ')
    .replace(/[^a-z0-9а-яёіїєґ\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(str: string): string[] {
  return normalizeForMatch(str)
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

export function extractPrimaryArtist(artist: string): string {
  return (
    artist
      .split(/,|&|\b(?:feat|ft|featuring)\b|\s\/\s/i)[0]
      ?.replace(/\s+/g, ' ')
      .trim() || artist.trim()
  );
}

export function simplifyTitleForFallback(title: string): string {
  return title
    .replace(/[\(\[\{][^)\]}]*[\)\]\}]/g, ' ')
    .replace(/\s-\s*(?:remaster(?:ed)?(?:\s*\d{4})?|radio edit|single version|album version|bonus track|explicit|deluxe(?:\s*edition)?).*$/i, ' ')
    .replace(/\b(?:feat|ft|featuring)\b\.?.*$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildSpotifySearchQueries(track: SpotifyTrackPreviewItem): {
  primary: string;
  fallback: string | null;
} {
  const cleanTitle = track.title
    .replace(/[\(\[\{][^)\]}]*(?:official|video|audio|lyric|lyrics|visualizer|hd|4k)[^)\]}]*[\)\]\}]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const primary = `${track.artist} - ${cleanTitle || track.title}`.trim();

  const mainArtist = extractPrimaryArtist(track.artist);
  const simpleTitle = simplifyTitleForFallback(track.title) || cleanTitle || track.title;
  const fallback = `${mainArtist} ${simpleTitle}`.replace(/\s+/g, ' ').trim();

  return {
    primary,
    fallback:
      fallback && fallback.toLowerCase() !== primary.toLowerCase() ? fallback : null,
  };
}

export interface MatchYouTubeOptions {
  relaxed?: boolean;
}

export function pickBestYouTubeMatch(
  spotifyTrack: SpotifyTrackPreviewItem,
  candidates: TrackItem[],
  options: MatchYouTubeOptions = {}
): TrackItem | null {
  if (!candidates || candidates.length === 0) return null;

  const ytOnly = candidates.filter((c) => c.source === 'youtube' || c.id.startsWith('yt-'));
  const pool = ytOnly.length > 0 ? ytOnly : candidates;
  const isRelaxed = Boolean(options.relaxed);

  const rawNormTitle = normalizeForMatch(
    isRelaxed ? simplifyTitleForFallback(spotifyTrack.title) || spotifyTrack.title : spotifyTrack.title
  );
  const titleTokens = tokenize(
    isRelaxed ? simplifyTitleForFallback(spotifyTrack.title) || spotifyTrack.title : spotifyTrack.title
  );
  const primaryArtist = extractPrimaryArtist(spotifyTrack.artist);
  const artistTokens = tokenize(primaryArtist);

  const undesirableMods = ['karaoke', 'nightcore', 'slowed', 'reverb', '8d', 'cover', 'instrumental'];
  const wantsModifier = undesirableMods.filter((m) => rawNormTitle.includes(m));

  let best: TrackItem | null = null;
  let bestScore = -Infinity;

  for (const candidate of pool) {
    let score = 0;
    const candTitleNorm = normalizeForMatch(candidate.title);
    const candArtistNorm = normalizeForMatch(candidate.artist);
    const combinedNorm = `${candTitleNorm} ${candArtistNorm}`;

    let titleRatio = 0;
    if (rawNormTitle && candTitleNorm.includes(rawNormTitle)) {
      score += 65;
      titleRatio = 1;
    } else if (titleTokens.length > 0) {
      const hits = titleTokens.filter((t) => combinedNorm.includes(t)).length;
      titleRatio = hits / titleTokens.length;
      score += Math.round(titleRatio * 55);
    }

    let artistRatio = 0;
    if (artistTokens.length > 0) {
      const artistHits = artistTokens.filter((t) => combinedNorm.includes(t)).length;
      artistRatio = artistHits / artistTokens.length;
      score += Math.round(artistRatio * 40);
    }

    for (const mod of undesirableMods) {
      if (candTitleNorm.includes(mod) && !wantsModifier.includes(mod)) {
        score -= 28;
      }
    }

    if (/topic|vevo|official/i.test(candidate.artist)) {
      score += 8;
    }

    if (spotifyTrack.durationSec > 0 && candidate.duration > 0) {
      const diff = Math.abs(candidate.duration - spotifyTrack.durationSec);
      if (isRelaxed) {
        if (diff <= 10) score += 40;
        else if (diff <= 25) score += 28;
        else if (diff <= 45) score += 0;
        else if (diff <= 90) score -= 25;
        else score -= 60;
      } else {
        if (diff <= 4) score += 45;
        else if (diff <= 10) score += 30;
        else if (diff <= 20) score += 15;
        else if (diff <= 40) score += 0;
        else if (diff <= 90) score -= 25;
        else score -= 60;
      }
    }

    // Require minimum semantic overlap so unrelated results trigger Stage 2 / unmatched retry
    const hasBasicRelevance =
      (titleTokens.length === 0 && artistTokens.length === 0) ||
      titleRatio > 0 ||
      artistRatio > 0;

    if (hasBasicRelevance && score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  const minScore = isRelaxed ? 22 : 34;
  return best && bestScore >= minScore ? best : null;
}
