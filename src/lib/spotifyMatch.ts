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
  tracks: SpotifyTrackPreviewItem[];
}

function normalizeForMatch(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[\(\[\{][^)\]}]*(?:official|video|audio|lyric|lyrics|visualizer|hd|4k|remaster(?:ed)?|explicit)[^)\]}]*[\)\]\}]/gi, ' ')
    .replace(/\b(?:feat|ft|featuring)\.?\b/gi, ' ')
    .replace(/[^a-z0-9а-яё\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(str: string): string[] {
  return normalizeForMatch(str)
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

export function pickBestYouTubeMatch(
  spotifyTrack: SpotifyTrackPreviewItem,
  candidates: TrackItem[]
): TrackItem | null {
  if (!candidates || candidates.length === 0) return null;

  const ytOnly = candidates.filter((c) => c.source === 'youtube' || c.id.startsWith('yt-'));
  const pool = ytOnly.length > 0 ? ytOnly : candidates;

  const normTitle = normalizeForMatch(spotifyTrack.title);
  const titleTokens = tokenize(spotifyTrack.title);
  const primaryArtist = spotifyTrack.artist.split(',')[0]?.trim() || spotifyTrack.artist;
  const artistTokens = tokenize(primaryArtist);

  const undesirableMods = ['karaoke', 'nightcore', 'slowed', 'reverb', '8d', 'cover', 'instrumental'];
  const wantsModifier = undesirableMods.filter((m) => normTitle.includes(m));

  let best: TrackItem | null = null;
  let bestScore = -Infinity;

  for (const candidate of pool) {
    let score = 0;
    const candTitleNorm = normalizeForMatch(candidate.title);
    const candArtistNorm = normalizeForMatch(candidate.artist);
    const combinedNorm = `${candTitleNorm} ${candArtistNorm}`;

    // Title containment & token overlap
    if (normTitle && candTitleNorm.includes(normTitle)) {
      score += 65;
    } else if (titleTokens.length > 0) {
      const hits = titleTokens.filter((t) => combinedNorm.includes(t)).length;
      score += Math.round((hits / titleTokens.length) * 55);
    }

    // Artist overlap
    if (artistTokens.length > 0) {
      const artistHits = artistTokens.filter((t) => combinedNorm.includes(t)).length;
      score += Math.round((artistHits / artistTokens.length) * 40);
    }

    // Penalize unwanted covers/remixes unless original title requests them
    for (const mod of undesirableMods) {
      if (candTitleNorm.includes(mod) && !wantsModifier.includes(mod)) {
        score -= 28;
      }
    }

    // Topic channels / official audio boost
    if (/topic|vevo|official/i.test(candidate.artist)) {
      score += 8;
    }

    // Duration proximity
    if (spotifyTrack.durationSec > 0 && candidate.duration > 0) {
      const diff = Math.abs(candidate.duration - spotifyTrack.durationSec);
      if (diff <= 4) score += 45;
      else if (diff <= 10) score += 30;
      else if (diff <= 20) score += 15;
      else if (diff <= 40) score += 0;
      else if (diff <= 90) score -= 25;
      else score -= 60;
    }

    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  return best || pool[0] || null;
}
