// ECHOLITH - Pure Isomorphic Taste Migration Extractor (Spotify / YouTube / SoundCloud / CSV)
import { parseUniversalTrackList } from './universalImport';

export interface TasteMigrationTrackInput {
  id?: string;
  title: string;
  artist: string;
  durationSec?: number;
  source?: string;
  coverUrl?: string;
  streamUrl?: string;
}

export interface MigratedArtistWeight {
  name: string;
  norm: string;
  count: number;
  weight: number;
}

export interface ExtractedTasteSummary {
  topArtists: MigratedArtistWeight[];
  representativeTracks: TasteMigrationTrackInput[];
  totalTracksAnalyzed: number;
}

export type MigrationLinkProvider = 'spotify' | 'youtube' | 'soundcloud';

export interface DetectedMigrationLink {
  url: string;
  provider: MigrationLinkProvider;
}

const GENERIC_ARTIST_NAMES = new Set([
  'unknown',
  'unknown artist',
  'various artists',
  'various',
  'youtube artist',
  'youtube creator',
  'youtube audio',
  'youtube music',
  'soundcloud',
  'soundcloud artist',
  'spotify',
  'shared track',
  'audio',
  'music',
  'topic',
]);

export function normalizeMigrationArtistKey(raw: string): string {
  return (raw || '')
    .normalize('NFKC')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\bVEVO$/i, '')
    .replace(/\s+Official$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function cleanMigrationArtistDisplay(raw: string): string {
  return (raw || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\bVEVO$/i, '')
    .replace(/\s+Official$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function splitMigrationArtists(rawArtist: string): string[] {
  const cleaned = (rawArtist || '').trim();
  if (!cleaned) return [];
  const parts = cleaned
    .split(/\s*(?:,|&|;|\/|\bx\b|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b)\s*/i)
    .map((p) => cleanMigrationArtistDisplay(p))
    .filter((p) => {
      if (p.length < 2) return false;
      const norm = normalizeMigrationArtistKey(p);
      return Boolean(norm && !GENERIC_ARTIST_NAMES.has(norm));
    });
  if (parts.length > 0) return parts;
  const fallback = cleanMigrationArtistDisplay(cleaned);
  const fallbackNorm = normalizeMigrationArtistKey(fallback);
  if (fallback.length >= 2 && fallbackNorm && !GENERIC_ARTIST_NAMES.has(fallbackNorm)) {
    return [fallback];
  }
  return [];
}

/**
 * Pure extractor: analyzes any number of imported tracks (e.g. 100-500 tracks from Spotify/YT/SC/CSV),
 * ranks up to `maxArtists` (default 20) most frequent artists with calibrated weights for tasteEngine,
 * and selects `maxTracks` (default 15) diverse representative tracks (max 2 per artist, unique artists first).
 */
export function extractTasteProfileFromTracks(
  tracks: TasteMigrationTrackInput[],
  options?: { maxArtists?: number; maxTracks?: number }
): ExtractedTasteSummary {
  const maxArtists = Math.max(1, Math.min(30, options?.maxArtists ?? 20));
  const maxTracks = Math.max(1, Math.min(25, options?.maxTracks ?? 15));

  const validTracks = (tracks || []).filter(
    (tr) => tr && typeof tr.title === 'string' && tr.title.trim().length > 0
  );

  const artistStats = new Map<
    string,
    { norm: string; count: number; displayCounts: Map<string, number> }
  >();

  for (const tr of validTracks) {
    const artists = splitMigrationArtists(tr.artist || '');
    const seenInTrack = new Set<string>();
    for (let i = 0; i < artists.length; i++) {
      const display = artists[i];
      const norm = normalizeMigrationArtistKey(display);
      if (!norm || seenInTrack.has(norm)) continue;
      seenInTrack.add(norm);
      // Primary artist gets full credit (1), featured collaborators get 0.65 so mains lead ranking
      const credit = i === 0 ? 1 : 0.65;
      let entry = artistStats.get(norm);
      if (!entry) {
        entry = { norm, count: 0, displayCounts: new Map() };
        artistStats.set(norm, entry);
      }
      entry.count += credit;
      entry.displayCounts.set(display, (entry.displayCounts.get(display) || 0) + 1);
    }
  }

  const rankedRaw = Array.from(artistStats.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, maxArtists);

  const maxCount = rankedRaw[0]?.count || 1;
  const topArtists: MigratedArtistWeight[] = rankedRaw.map((entry, idx) => {
    let bestDisplay = entry.norm;
    let bestDisplayCount = -1;
    for (const [disp, cnt] of entry.displayCounts.entries()) {
      if (cnt > bestDisplayCount) {
        bestDisplay = disp;
        bestDisplayCount = cnt;
      }
    }
    const rel = entry.count / maxCount;
    const rankFactor = Math.max(0.35, 1 - idx * 0.03);
    // Strong positive weights (6..18) so migrated taste immediately dominates cold-start defaults
    const weight = Number(Math.max(5.5, Math.min(18, 6 + rel * 10 * rankFactor)).toFixed(2));
    return {
      name: bestDisplay,
      norm: entry.norm,
      count: Math.max(1, Math.round(entry.count)),
      weight,
    };
  });

  const artistRankMap = new Map<string, number>();
  topArtists.forEach((a, idx) => artistRankMap.set(a.norm, idx));

  // Score tracks for representativeness: prefer tracks by top artists & tracks with native YT/SC IDs
  const scoredTracks = validTracks.map((tr, origIdx) => {
    const primaryArtist = splitMigrationArtists(tr.artist || '')[0] || '';
    const artistNorm = normalizeMigrationArtistKey(primaryArtist);
    const rank = artistRankMap.has(artistNorm) ? artistRankMap.get(artistNorm)! : 999;
    const hasDirectId = Boolean(
      tr.id && (tr.id.startsWith('yt-') || tr.id.startsWith('sc-'))
    );
    const baseScore = (rank < 999 ? (maxArtists - rank) * 10 : 0) + (hasDirectId ? 3 : 0);
    return { tr, artistNorm, baseScore, origIdx };
  });

  scoredTracks.sort((a, b) => b.baseScore - a.baseScore || a.origIdx - b.origIdx);

  const representativeTracks: TasteMigrationTrackInput[] = [];
  const usedTrackKeys = new Set<string>();
  const pickedPerArtist = new Map<string, number>();

  const tryPick = (maxPerArtist: number) => {
    for (const item of scoredTracks) {
      if (representativeTracks.length >= maxTracks) break;
      const dedupeKey = `${item.artistNorm}::${item.tr.title.trim().toLowerCase()}`;
      if (usedTrackKeys.has(dedupeKey)) continue;
      if (item.artistNorm && (pickedPerArtist.get(item.artistNorm) || 0) >= maxPerArtist) {
        continue;
      }
      usedTrackKeys.add(dedupeKey);
      if (item.artistNorm) {
        pickedPerArtist.set(item.artistNorm, (pickedPerArtist.get(item.artistNorm) || 0) + 1);
      }
      representativeTracks.push(item.tr);
    }
  };

  // Pass 1: maximize artist diversity (1 representative track per distinct top artist)
  tryPick(1);
  // Pass 2: fill remaining slots up to maxTracks (at most 2 tracks per artist)
  if (representativeTracks.length < maxTracks) {
    tryPick(2);
  }

  return {
    topArtists,
    representativeTracks,
    totalTracksAnalyzed: validTracks.length,
  };
}

export function detectMigrationUrlKind(rawUrl: string): MigrationLinkProvider | null {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;

  if (/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:playlist|album)\/[A-Za-z0-9]+/i.test(trimmed) || /^spotify:(?:playlist|album):[A-Za-z0-9]+$/i.test(trimmed)) {
    return 'spotify';
  }
  if (
    /(?:youtube\.com|music\.youtube\.com|youtu\.be)/i.test(trimmed) &&
    /[?&]list=[A-Za-z0-9_-]{10,}/i.test(trimmed)
  ) {
    return 'youtube';
  }
  if (/^https?:\/\/(?:www\.|m\.|on\.)?soundcloud\.com\/.+/i.test(trimmed)) {
    return 'soundcloud';
  }
  return null;
}

export function extractMigrationLinks(rawText: string, maxLinks = 3): DetectedMigrationLink[] {
  const tokens = (rawText || '')
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const out: DetectedMigrationLink[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const provider = detectMigrationUrlKind(token);
    if (!provider) continue;
    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ url: token, provider });
    if (out.length >= maxLinks) break;
  }
  return out;
}

/**
 * Parses either a CSV/Exportify/Artist-Track list OR a plain list of artist names
 * (comma or newline separated) for Method B of the Taste Migration wizard.
 */
export function parseMigrationArtistOrTrackText(rawText: string): {
  tracks: TasteMigrationTrackInput[];
  artistNames: string[];
} {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return { tracks: [], artistNames: [] };

  const parsedTracks = parseUniversalTrackList(trimmed);
  const realTracks: TasteMigrationTrackInput[] = parsedTracks
    .filter((tr) => tr.title && tr.artist && tr.artist !== 'Unknown Artist')
    .map((tr) => ({
      title: tr.title,
      artist: tr.artist,
      durationSec: tr.durationSec || 0,
    }));

  if (realTracks.length > 0) {
    return { tracks: realTracks, artistNames: [] };
  }

  // Otherwise treat lines or comma-separated tokens as favorite artist names
  const rawNames = trimmed
    .split(/[\r\n,;]+/)
    .map((s) => cleanMigrationArtistDisplay(s.replace(/^\d+[.)]\s*/, '')))
    .filter((s) => s.length >= 2 && s.length <= 80);

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const name of rawNames) {
    const norm = normalizeMigrationArtistKey(name);
    if (!norm || GENERIC_ARTIST_NAMES.has(norm) || seen.has(norm)) continue;
    seen.add(norm);
    unique.push(name);
    if (unique.length >= 20) break;
  }

  return { tracks: [], artistNames: unique };
}
