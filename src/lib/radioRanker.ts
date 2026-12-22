// ECHOLITH - Isomorphic Dual-Graph Radio Ranker (YouTube Music + SoundCloud Related)
// Pure deterministic ranking, live filter tuning, version-aware deduplication, and artist spacing.

import { buildVersionAwareDedupeKey } from './trackMatchScore';
import {
  DEFAULT_MIN_ARTIST_GAP,
  isHardNonMusicTrack,
  isJunkRecommendationTrack,
  normalizePrimaryArtistKey,
  spaceTracksByArtist,
} from './trackFilterUtils';

export type RadioFilter =
  | 'all'
  | 'familiar'
  | 'discover'
  | 'energy'
  | 'chill'
  | 'underground';

export const RADIO_FILTERS: readonly RadioFilter[] = [
  'all',
  'familiar',
  'discover',
  'energy',
  'chill',
  'underground',
] as const;

export function normalizeRadioFilter(raw: unknown): RadioFilter {
  if (typeof raw !== 'string') return 'all';
  const low = raw.trim().toLowerCase();
  if (
    low === 'familiar' ||
    low === 'discover' ||
    low === 'energy' ||
    low === 'chill' ||
    low === 'underground'
  ) {
    return low;
  }
  return 'all';
}

export interface RadioCandidateTrack {
  id: string;
  title: string;
  artist: string;
  artistId?: string;
  artistUrl?: string;
  duration: number;
  bpm?: number;
  genre?: string;
  source?: string;
  coverUrl?: string;
  tags?: string[];
  recommendReason?: string;
}

export interface RadioRankOptions {
  filter?: RadioFilter;
  seedId?: string;
  seedArtist?: string;
  seedTitle?: string;
  seedSource?: 'youtube' | 'soundcloud' | 'other';
  familiarIds?: string[];
  familiarArtists?: string[];
  excludeIds?: string[];
  excludeKeys?: string[];
  dislikedIds?: string[];
  dislikedArtists?: string[];
  skippedArtists?: string[];
  limit?: number;
}

export interface RadioRankResult<T extends RadioCandidateTrack> {
  tracks: T[];
  sourceMix: {
    youtube: number;
    soundcloud: number;
  };
}

const ENERGY_SIGNAL_RE =
  /\b(?:hardstyle|hardtekk|hardcore|phonk|dnb|drum\s*&?\s*bass|sped\s*up|speed\s*up|nightcore|remix|rmx|club|techno|rave|hyperpop|dubstep|trap|rage|bass\s*boost|jumpstyle|jersey|electro|bounce|uptempo|workout|hype)\b/i;

const CHILL_SIGNAL_RE =
  /\b(?:slowed|reverb|ambient|lo-?fi|chill|acoustic|unplugged|piano|sleep|dream|night|soft|downtempo|shoegaze|ballad|calm|study|melanchol|ethereal|atmospheric|minimal|instrumental)\b/i;

const UNDERGROUND_SIGNAL_RE =
  /\b(?:remix|rmx|edit|flip|bootleg|mashup|vip|unreleased|leak|leaked|slowed|sped\s*up|speed\s*up|prod\.?|underground|demo|archive|rare|type\s*beat|chopped|screwed|rework)\b/i;

function extractRawIdVariants(rawId?: string | null): string[] {
  if (!rawId || typeof rawId !== 'string') return [];
  const trimmed = rawId.trim();
  if (!trimmed) return [];
  const out = [trimmed];
  if (trimmed.startsWith('yt-')) {
    out.push(trimmed.slice(3));
  } else if (trimmed.startsWith('sc-cat-')) {
    const num = trimmed.slice(7);
    out.push(num, `sc-${num}`);
  } else if (trimmed.startsWith('sc-')) {
    out.push(trimmed.slice(3));
  } else if (trimmed.startsWith('audius-')) {
    out.push(trimmed.slice(7));
  } else if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    out.push(`yt-${trimmed}`);
  } else if (/^\d{4,16}$/.test(trimmed)) {
    out.push(`sc-${trimmed}`);
  }
  return out;
}

function buildIdSet(ids?: string[]): Set<string> {
  const set = new Set<string>();
  if (!Array.isArray(ids)) return set;
  for (const id of ids) {
    for (const variant of extractRawIdVariants(id)) {
      set.add(variant);
    }
  }
  return set;
}

function buildArtistSet(artists?: string[]): Set<string> {
  const set = new Set<string>();
  if (!Array.isArray(artists)) return set;
  for (const raw of artists) {
    if (typeof raw !== 'string') continue;
    const low = raw.trim().toLowerCase();
    if (low) set.add(low);
    const prim = normalizePrimaryArtistKey(raw);
    if (prim) set.add(prim);
  }
  return set;
}

function matchesArtistSet(artist: string, set: Set<string>): boolean {
  if (!artist || set.size === 0) return false;
  const low = artist.trim().toLowerCase();
  if (low && set.has(low)) return true;
  const prim = normalizePrimaryArtistKey(artist);
  return Boolean(prim && set.has(prim));
}

function isSoundCloudTrack(track: RadioCandidateTrack): boolean {
  return track.source === 'soundcloud' || track.id.startsWith('sc-');
}

function buildCandidateSignalText(track: RadioCandidateTrack): string {
  const tagText = Array.isArray(track.tags) ? track.tags.join(' ') : '';
  return `${track.title || ''} ${track.genre || ''} ${tagText}`;
}

export function isEnergyCandidate(track: RadioCandidateTrack): boolean {
  const bpm = typeof track.bpm === 'number' && Number.isFinite(track.bpm) ? track.bpm : 0;
  if (bpm >= 118) return true;
  return ENERGY_SIGNAL_RE.test(buildCandidateSignalText(track));
}

export function isChillCandidate(track: RadioCandidateTrack): boolean {
  const bpm = typeof track.bpm === 'number' && Number.isFinite(track.bpm) ? track.bpm : 0;
  if (bpm > 0 && bpm <= 105) return true;
  return CHILL_SIGNAL_RE.test(buildCandidateSignalText(track));
}

export function isUndergroundCandidate(track: RadioCandidateTrack): boolean {
  if (isSoundCloudTrack(track)) return true;
  return UNDERGROUND_SIGNAL_RE.test(buildCandidateSignalText(track));
}

/**
 * Merge, deduplicate (preserving remixes/slowed/sped-up edits), filter, score, and artist-space
 * a dual-graph recommendation pool from YouTube Music and SoundCloud Related.
 */
export function rankAndMixDualGraphRadio<T extends RadioCandidateTrack>(params: {
  youtubeTracks: T[];
  soundcloudTracks: T[];
  options: RadioRankOptions;
}): RadioRankResult<T> {
  const { youtubeTracks, soundcloudTracks, options } = params;
  const filter = normalizeRadioFilter(options.filter);
  const limit = Math.max(1, Math.min(40, options.limit ?? 20));
  const preferScFirst = filter === 'underground' || options.seedSource === 'soundcloud';

  const excludedIdSet = buildIdSet([...(options.excludeIds || []), ...(options.seedId ? [options.seedId] : [])]);
  const dislikedIdSet = buildIdSet(options.dislikedIds);
  const familiarIdSet = buildIdSet(options.familiarIds);

  const dislikedArtistSet = buildArtistSet(options.dislikedArtists);
  const familiarArtistSet = buildArtistSet(options.familiarArtists);
  const skippedArtistSet = buildArtistSet(options.skippedArtists);

  const excludedKeySet = new Set<string>(
    (options.excludeKeys || [])
      .filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
      .map((k) => k.trim().toLowerCase())
  );
  if (options.seedArtist || options.seedTitle) {
    const seedKey = buildVersionAwareDedupeKey(options.seedArtist || '', options.seedTitle || '');
    if (seedKey) excludedKeySet.add(seedKey);
  }

  const seedTitles = options.seedTitle ? [options.seedTitle] : [];

  interface ScoredCandidate {
    track: T;
    provider: 'youtube' | 'soundcloud';
    providerIndex: number;
    score: number;
    isFamiliar: boolean;
    isSkippedArtist: boolean;
  }

  const seenIds = new Set<string>();
  const seenVersionKeys = new Set<string>();
  const scored: ScoredCandidate[] = [];

  const ingest = (list: T[], provider: 'youtube' | 'soundcloud') => {
    if (!Array.isArray(list)) return;
    for (let idx = 0; idx < list.length; idx++) {
      const tr = list[idx];
      if (!tr?.id || !tr.title) continue;

      const idVariants = extractRawIdVariants(tr.id);
      if (
        idVariants.some(
          (v) => seenIds.has(v) || excludedIdSet.has(v) || dislikedIdSet.has(v)
        )
      ) {
        continue;
      }

      const isSc = provider === 'soundcloud' || isSoundCloudTrack(tr);
      if (matchesArtistSet(tr.artist, dislikedArtistSet)) continue;
      // Preserve intentional slowed/reverb/nightcore edits on SoundCloud and in chill/energy/underground filters
      // while always rejecting hard non-music junk (podcasts, 1h mixes, trailers, interviews, etc.).
      const allowStyleEdits =
        isSc || filter === 'chill' || filter === 'energy' || filter === 'underground';
      if (
        allowStyleEdits
          ? isHardNonMusicTrack(tr.title, tr.duration)
          : isJunkRecommendationTrack(tr.title, tr.duration, seedTitles)
      ) {
        continue;
      }

      const versionKey = buildVersionAwareDedupeKey(tr.artist, tr.title);
      if (versionKey && (seenVersionKeys.has(versionKey) || excludedKeySet.has(versionKey))) {
        continue;
      }

      const isFamiliarTrack = idVariants.some((v) => familiarIdSet.has(v));
      const isFamiliarArtist = matchesArtistSet(tr.artist, familiarArtistSet);
      const isFamiliar = isFamiliarTrack || isFamiliarArtist;

      // Strict 'discover' rule: never include tracks already in user's familiar IDs
      if (filter === 'discover' && isFamiliarTrack) {
        continue;
      }

      for (const v of idVariants) seenIds.add(v);
      if (versionKey) seenVersionKeys.add(versionKey);

      const isSkipped = matchesArtistSet(tr.artist, skippedArtistSet);
      const energy = isEnergyCandidate(tr);
      const chill = isChillCandidate(tr);
      const underground = isUndergroundCandidate(tr);

      // Base relevance score preserving native graph ranking
      let score = Math.max(10, 48 - idx * 2.1);

      if (filter === 'all') {
        if (isFamiliarTrack) score += 8;
        else if (isFamiliarArtist) score += 5;
        // Softly boost top SC picks so dual-graph weave surfaces naturally without overpowering YT
        if (isSc && idx < 6) score += 6;
      } else if (filter === 'familiar') {
        if (isFamiliarTrack) score += 58;
        if (isFamiliarArtist) score += 38;
        if (!isFamiliar) score -= 12;
      } else if (filter === 'discover') {
        if (isFamiliarArtist) score -= 14;
        else score += 12;
        if (isSc) score += 16;
      } else if (filter === 'energy') {
        if (energy) score += 56;
        if (chill && !energy) score -= 32;
        if (isSc && energy) score += 8;
      } else if (filter === 'chill') {
        if (chill) score += 56;
        if (energy && !chill) score -= 32;
        if (isSc && chill) score += 8;
      } else if (filter === 'underground') {
        if (isSc) score += 52;
        if (underground) score += 28;
        if (!isSc && !underground && isFamiliarTrack) score -= 18;
      }

      if (isSkipped) {
        score -= 70;
      }

      scored.push({
        track: tr,
        provider: isSc ? 'soundcloud' : 'youtube',
        providerIndex: idx,
        score,
        isFamiliar,
        isSkippedArtist: isSkipped,
      });
    }
  };

  if (preferScFirst) {
    ingest(soundcloudTracks, 'soundcloud');
    ingest(youtubeTracks, 'youtube');
  } else {
    ingest(youtubeTracks, 'youtube');
    ingest(soundcloudTracks, 'soundcloud');
  }

  if (scored.length === 0) {
    return { tracks: [], sourceMix: { youtube: 0, soundcloud: 0 } };
  }

  scored.sort((a, b) => b.score - a.score || a.providerIndex - b.providerIndex);

  let orderedCandidates: T[];

  if (filter === 'all') {
    // Balanced ~30% familiar / ~70% fresh + soft SC weaving (up to 6-8 SC tracks in a 20-track mix)
    const familiarPool = scored.filter((c) => c.isFamiliar && !c.isSkippedArtist);
    const freshPool = scored.filter((c) => !c.isFamiliar && !c.isSkippedArtist);
    const skippedPool = scored.filter((c) => c.isSkippedArtist);

    const targetFamiliar = Math.min(familiarPool.length, Math.max(1, Math.round(limit * 0.3)));
    const selectedFamiliar = familiarPool.slice(0, targetFamiliar);
    const overflowFamiliar = familiarPool.slice(targetFamiliar);

    const freshYt = freshPool.filter((c) => c.provider === 'youtube');
    const freshSc = freshPool.filter((c) => c.provider === 'soundcloud');

    // Weave ~2 YT : 1 SC among fresh picks so SoundCloud breathes naturally into the mix
    const wovenFresh: ScoredCandidate[] = [];
    let yi = 0;
    let si = 0;
    while (yi < freshYt.length || si < freshSc.length) {
      if (yi < freshYt.length) wovenFresh.push(freshYt[yi++]);
      if (yi < freshYt.length) wovenFresh.push(freshYt[yi++]);
      if (si < freshSc.length) wovenFresh.push(freshSc[si++]);
    }

    // Interleave familiar (~1 every 3 tracks) with fresh picks
    const blended: ScoredCandidate[] = [];
    let fi = 0;
    let wi = 0;
    while (fi < selectedFamiliar.length || wi < wovenFresh.length) {
      if (wi < wovenFresh.length) blended.push(wovenFresh[wi++]);
      if (wi < wovenFresh.length) blended.push(wovenFresh[wi++]);
      if (fi < selectedFamiliar.length) blended.push(selectedFamiliar[fi++]);
    }
    blended.push(...overflowFamiliar, ...skippedPool);
    orderedCandidates = blended.map((c) => c.track);
  } else {
    orderedCandidates = scored.map((c) => c.track);
  }

  const spaced = spaceTracksByArtist(orderedCandidates, {
    minGap: DEFAULT_MIN_ARTIST_GAP,
    maxPerArtist: 2,
    recentTailArtists: options.seedArtist ? [options.seedArtist] : [],
    limit,
  });

  let youtubeCount = 0;
  let soundcloudCount = 0;
  for (const tr of spaced) {
    if (isSoundCloudTrack(tr)) soundcloudCount += 1;
    else youtubeCount += 1;
  }

  return {
    tracks: spaced,
    sourceMix: {
      youtube: youtubeCount,
      soundcloud: soundcloudCount,
    },
  };
}
