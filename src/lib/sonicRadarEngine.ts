// ECHOLITH - Pure Isomorphic Sonic Radar 2D Vector, Filtering, Blip Layout & Auto-Vibe DSP Engine

import type { DSPPreset } from './audioEngine';
import type { AmbienceLayerId } from './ambienceEngine';

export type RadarScopeMode = 'taste' | 'track' | 'discover' | 'vault';

export type RadarQuadrantId =
  | 'dark-energetic'
  | 'bright-energetic'
  | 'dark-calm'
  | 'bright-calm'
  | 'balanced';

export type RadarPresetId = 'night-drift' | 'focus-coding' | 'gym-overdrive' | 'nostalgia';

export type AutoVibeProfileId =
  | 'night-slowed'
  | 'overdrive-bass'
  | 'club-spark'
  | 'warm-lofi';

export interface RadarPresetConfig {
  id: RadarPresetId;
  x: number;
  y: number;
  quadrant: RadarQuadrantId;
  labelKey: string;
  descKey: string;
}

export interface RadarVectorProfile {
  x: number;
  y: number;
  quadrant: RadarQuadrantId;
  zoneKey: string;
  targetBpmMin: number;
  targetBpmMax: number;
  idealBpm: number;
  soundcloudRatio: number; // 0..1 target share of SoundCloud tracks
  ytKeywords: string;
  scKeywords: string;
  scFallbackQueries: string[];
  artistShiftToken: string;
  radioFilter: 'all' | 'discover' | 'energy' | 'chill' | 'underground';
}

export interface RadarTrackLike {
  id: string;
  title: string;
  artist: string;
  duration?: number;
  bpm?: number;
  genre?: string;
  tags?: string[];
  source?: string;
  coverUrl?: string;
  mood?: { x: number; y: number };
}

export interface RadarDspSnapshot {
  dspPreset: DSPPreset;
  eqGains: number[];
  playbackRate: number;
  reverbWet: number;
  is8D: boolean;
  preservesPitch: boolean;
  ambienceLayer: AmbienceLayerId | null;
  ambienceVolume: number;
}

export interface AutoVibeDspProfile {
  id: AutoVibeProfileId;
  quadrant: Exclude<RadarQuadrantId, 'balanced'>;
  labelKey: string;
  dspPreset: DSPPreset;
  eqGains: number[];
  playbackRate: number;
  reverbWet: number;
  is8D: boolean;
  preservesPitch: boolean;
  ambienceLayer: AmbienceLayerId | null;
  ambienceVolume: number | null; // null => preserve baseline ambience volume
}

export const MIN_RADAR_TRACK_DURATION_SEC = 35;
export const MAX_RADAR_TRACK_DURATION_SEC = 720; // Strictly reject >12m mixes and 24/7 livestreams
export const RADAR_CENTER_DEADZONE = 0.22;

const LIVESTREAM_OR_LONG_MIX_RE =
  /\b(?:24\/7|24x7|live\s*stream|livestream|live\s*radio|lofi\s*girl|beats\s+to\s+(?:relax|study|sleep)|radio\s*station|1\s*hour|2\s*hours?|3\s*hours?|10\s*hours?|full\s+album|continuous\s+mix|dj\s+set\s+live|boiler\s+room\s+full|podcast\s+episode)\b/i;

const DARK_ENERGETIC_RE =
  /\b(?:phonk|drift|hardtekk|tekk|dark\s*trap|trap\s*metal|industrial|rage|opium|cyberpunk|hardstyle|hardwave|drill|aggressive|dnb|drum\s*&?\s*bass|metal|rock|breakcore|hyperpop|overdrive|bass|808|underground|memphis|sigilkore|witch\s*house)\b/i;

const BRIGHT_ENERGETIC_RE =
  /\b(?:dance|pop|electro|electropop|upbeat|sped\s*up|nightcore|house|disco|nu-disco|synthpop|future\s*bass|eurodance|club|party|summer|happy|euphoric|edm|outrun|hyper|melodic)\b/i;

const DARK_CALM_RE =
  /\b(?:slowed|reverb|dark\s*ambient|ambient|night|nocturne|noir|melancholic|sad|doomer|post-punk|post\s*punk|coldwave|darkwave|shoegaze|dream\s*pop|witch|deep|drone|midnight|alone|rain|synthwave|atmospheric|wave)\b/i;

const BRIGHT_CALM_RE =
  /\b(?:chill|chillout|acoustic|lofi|lo-fi|warm|indie|soft|piano|study|focus|relax|bossa|jazz|soul|r&b|folk|dreamy|serene|downtempo|sunset|morning|cozy)\b/i;

export const RADAR_PRESETS: readonly RadarPresetConfig[] = [
  {
    id: 'night-drift',
    x: -0.68,
    y: -0.62,
    quadrant: 'dark-calm',
    labelKey: 'radar.presetNightDrift',
    descKey: 'radar.presetNightDriftDesc',
  },
  {
    id: 'focus-coding',
    x: 0.58,
    y: -0.66,
    quadrant: 'bright-calm',
    labelKey: 'radar.presetFocusCoding',
    descKey: 'radar.presetFocusCodingDesc',
  },
  {
    id: 'gym-overdrive',
    x: -0.66,
    y: 0.74,
    quadrant: 'dark-energetic',
    labelKey: 'radar.presetGymOverdrive',
    descKey: 'radar.presetGymOverdriveDesc',
  },
  {
    id: 'nostalgia',
    x: 0.58,
    y: 0.54,
    quadrant: 'bright-energetic',
    labelKey: 'radar.presetNostalgia',
    descKey: 'radar.presetNostalgiaDesc',
  },
] as const;

export function clampCoord(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Number(Math.max(-1, Math.min(1, v)).toFixed(3));
}

/**
 * Classifies 2D Sonic Radar coordinates:
 * - X: -1 (Dark / Underground) <-> +1 (Bright / Melodic)
 * - Y: -1 (Calm / Night)       <-> +1 (Energetic / Drive)
 */
export function classifyRadarQuadrant(rawX: number, rawY: number): RadarQuadrantId {
  const x = clampCoord(rawX);
  const y = clampCoord(rawY);
  if (Math.abs(x) <= RADAR_CENTER_DEADZONE && Math.abs(y) <= RADAR_CENTER_DEADZONE) {
    return 'balanced';
  }
  if (x < 0 && y >= 0) return 'dark-energetic';
  if (x >= 0 && y >= 0) return 'bright-energetic';
  if (x < 0 && y < 0) return 'dark-calm';
  return 'bright-calm';
}

export function getRadarZoneKey(rawX: number, rawY: number): string {
  const x = clampCoord(rawX);
  const y = clampCoord(rawY);
  const q = classifyRadarQuadrant(x, y);
  if (q === 'balanced') return 'radar.zoneBalancedWave';
  if (q === 'dark-energetic') {
    return Math.abs(x) > 0.65 && y > 0.65 ? 'radar.zoneOverdrivePhonk' : 'radar.zoneDarkDrive';
  }
  if (q === 'bright-energetic') {
    return y > 0.65 ? 'radar.zoneBrightElectroDrive' : 'radar.zoneMelodicUpbeat';
  }
  if (q === 'dark-calm') {
    return x < -0.6 && y < -0.55 ? 'radar.zoneNightSlowedNoir' : 'radar.zoneDarkNightAmbient';
  }
  return y < -0.55 ? 'radar.zoneFocusWarmLofi' : 'radar.zoneChillAcousticIndie';
}

export function getRadarVectorProfile(rawX: number, rawY: number): RadarVectorProfile {
  const x = clampCoord(rawX);
  const y = clampCoord(rawY);
  const quadrant = classifyRadarQuadrant(x, y);
  const zoneKey = getRadarZoneKey(x, y);

  switch (quadrant) {
    case 'dark-energetic':
      return {
        x,
        y,
        quadrant,
        zoneKey,
        targetBpmMin: 128,
        targetBpmMax: 185,
        idealBpm: Math.round(136 + Math.max(0, y) * 28),
        soundcloudRatio: 0.52,
        ytKeywords: 'phonk hardtekk dark trap aggressive electronic',
        scKeywords: 'drift phonk',
        scFallbackQueries: ['hardtekk', 'dark trap', 'phonk'],
        artistShiftToken: 'phonk dark remix',
        radioFilter: 'underground',
      };
    case 'bright-energetic':
      return {
        x,
        y,
        quadrant,
        zoneKey,
        targetBpmMin: 116,
        targetBpmMax: 162,
        idealBpm: Math.round(122 + Math.max(0, y) * 24),
        soundcloudRatio: 0.25,
        ytKeywords: 'dance pop electro upbeat synthpop sped up',
        scKeywords: 'electro pop',
        scFallbackQueries: ['synthpop', 'future bass', 'dance pop'],
        artistShiftToken: 'dance electro upbeat',
        radioFilter: 'energy',
      };
    case 'dark-calm':
      return {
        x,
        y,
        quadrant,
        zoneKey,
        targetBpmMin: 58,
        targetBpmMax: 108,
        idealBpm: Math.round(92 + Math.min(0, y) * 20),
        soundcloudRatio: 0.42,
        ytKeywords: 'slowed reverb dark ambient night synthwave',
        scKeywords: 'slowed reverb',
        scFallbackQueries: ['darkwave', 'night ambient', 'post punk'],
        artistShiftToken: 'slowed reverb night',
        radioFilter: 'chill',
      };
    case 'bright-calm':
      return {
        x,
        y,
        quadrant,
        zoneKey,
        targetBpmMin: 64,
        targetBpmMax: 112,
        idealBpm: Math.round(94 + Math.min(0, y) * 18),
        soundcloudRatio: 0.25,
        ytKeywords: 'chill acoustic lofi warm indie soft',
        scKeywords: 'lofi chill',
        scFallbackQueries: ['indie acoustic', 'chillout', 'downtempo'],
        artistShiftToken: 'chill acoustic lofi',
        radioFilter: 'chill',
      };
    case 'balanced':
    default:
      return {
        x,
        y,
        quadrant: 'balanced',
        zoneKey,
        targetBpmMin: 92,
        targetBpmMax: 138,
        idealBpm: 116,
        soundcloudRatio: 0.28,
        ytKeywords: 'electronic indie synthwave melodic hits',
        scKeywords: 'synthwave',
        scFallbackQueries: ['electronic', 'indie electronic', 'dream pop'],
        artistShiftToken: 'music mix',
        radioFilter: 'all',
      };
  }
}

/**
 * Fetches SoundCloud candidates for Sonic Radar with automatic fallback to short,
 * high-yield quadrant tag queries whenever personalized/seed queries yield too few valid tracks.
 */
export async function fetchRadarSoundCloudWithFallback<T extends RadarTrackLike>(params: {
  vector: RadarVectorProfile;
  primaryQuery?: string | null;
  seedRelatedTracks?: T[];
  minValidCount?: number;
  limit: number;
  maxAttempts?: number;
  searchFn: (query: string, limit: number) => Promise<T[]>;
}): Promise<T[]> {
  const minValid = Math.max(1, params.minValidCount ?? 4);
  const maxAttempts = Math.max(1, Math.min(4, params.maxAttempts ?? 3));
  const collected: T[] = [];
  const seenIds = new Set<string>();

  const ingest = (items: T[] | null | undefined) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item?.id || seenIds.has(item.id)) continue;
      if (!isValidRadarTrack(item)) continue;
      seenIds.add(item.id);
      collected.push(item);
      if (collected.length >= params.limit) break;
    }
  };

  ingest(params.seedRelatedTracks);
  if (collected.length >= minValid) {
    return collected.slice(0, params.limit);
  }

  const candidateQueries: string[] = [];
  const seenQueries = new Set<string>();
  const pushQuery = (q?: string | null) => {
    const clean = (q || '').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seenQueries.has(key)) return;
    seenQueries.add(key);
    candidateQueries.push(clean);
  };

  pushQuery(params.primaryQuery);
  pushQuery(params.vector.scKeywords);
  for (const fallback of params.vector.scFallbackQueries) {
    pushQuery(fallback);
  }

  let attempts = 0;
  for (const query of candidateQueries) {
    if (collected.length >= minValid || attempts >= maxAttempts) break;
    attempts += 1;
    try {
      const batch = await params.searchFn(query, params.limit);
      ingest(batch);
    } catch {
      // Continue to next fallback tag query
    }
  }

  return collected.slice(0, params.limit);
}

/**
 * Interleaves scored YouTube and SoundCloud candidates while honoring the quadrant
 * SoundCloud quota so valid SoundCloud tracks are never starved out of the radar mix.
 */
export function balanceRadarDualSourceTracks<T>(params: {
  ytRanked: Array<{ track: T; score: number }>;
  scRanked: Array<{ track: T; score: number }>;
  limit: number;
  targetScRatio: number;
  headroom?: number;
}): T[] {
  const { ytRanked, scRanked, limit, targetScRatio } = params;
  const maxOut = limit + (params.headroom ?? 6);
  const desiredSc = Math.min(
    scRanked.length,
    Math.max(scRanked.length > 0 ? Math.min(2, limit) : 0, Math.round(limit * targetScRatio))
  );
  const desiredYt = Math.min(ytRanked.length, Math.max(0, limit - desiredSc));

  const mergedOrdered: T[] = [];
  let yi = 0;
  let si = 0;

  while (mergedOrdered.length < maxOut && (yi < ytRanked.length || si < scRanked.length)) {
    const scQuotaLeft = desiredSc - si;
    const ytQuotaLeft = desiredYt - yi;
    const pickSc =
      si < scRanked.length &&
      (yi >= ytRanked.length ||
        (scQuotaLeft > 0 &&
          (ytQuotaLeft <= 0 ||
            (mergedOrdered.length % 2 === 1 && targetScRatio >= 0.4) ||
            (mergedOrdered.length % 3 === 2 && targetScRatio < 0.4))));
    if (pickSc) {
      mergedOrdered.push(scRanked[si++].track);
    } else if (yi < ytRanked.length) {
      mergedOrdered.push(ytRanked[yi++].track);
    } else if (si < scRanked.length) {
      mergedOrdered.push(scRanked[si++].track);
    }
  }

  return mergedOrdered;
}

/**
 * Strictly rejects 24/7 livestreams (duration <= 0), hour-long mixes (> 720s),
 * ultra-short snippets (< 35s), and live-radio/lofi-girl stream titles.
 */
export function isValidRadarTrack(track: RadarTrackLike | null | undefined): boolean {
  if (!track || !track.id || !track.title) return false;
  const duration = Number(track.duration);
  if (
    !Number.isFinite(duration) ||
    duration <= 0 ||
    duration < MIN_RADAR_TRACK_DURATION_SEC ||
    duration > MAX_RADAR_TRACK_DURATION_SEC
  ) {
    return false;
  }
  const titleAndArtist = `${track.title} ${track.artist || ''}`;
  if (LIVESTREAM_OR_LONG_MIX_RE.test(titleAndArtist)) {
    return false;
  }
  return true;
}

function normalizeArtistSimple(raw: string): string {
  return (raw || '')
    .split(/,|&|\b(?:feat\.?|ft\.?|featuring)\b|\s\/\s/i)[0]
    ?.replace(/\s*-\s*Topic$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Scores a candidate track against the chosen 2D Sonic Radar vector and scope mode.
 */
export function scoreTrackForRadarVector(
  track: RadarTrackLike,
  vector: RadarVectorProfile,
  options?: {
    radarScope?: RadarScopeMode;
    favoriteArtists?: Set<string>;
    familiarArtists?: Set<string>;
    familiarIds?: Set<string>;
    seedArtistNorm?: string;
    baseRankScore?: number;
  }
): number {
  let score = options?.baseRankScore ?? 10;
  const bpm = Number(track.bpm) || 0;
  const text = `${track.title || ''} ${track.artist || ''} ${track.genre || ''} ${(
    track.tags || []
  ).join(' ')}`.toLowerCase();
  const isSc = track.source === 'soundcloud' || String(track.id).startsWith('sc-');
  const artistNorm = normalizeArtistSimple(track.artist || '');
  const scope = options?.radarScope || 'taste';

  // 1. BPM alignment with Y-axis energy target
  if (bpm > 0) {
    if (bpm >= vector.targetBpmMin && bpm <= vector.targetBpmMax) {
      const dist = Math.abs(bpm - vector.idealBpm);
      score += 14 - Math.min(8, dist * 0.15);
    } else if (vector.y > 0.25 && bpm < 100) {
      score -= 10;
    } else if (vector.y < -0.25 && bpm > 132) {
      score -= 10;
    } else {
      score -= 3;
    }
  }

  // 2. Lexical quadrant mood alignment
  const hitDarkEnergy = DARK_ENERGETIC_RE.test(text);
  const hitBrightEnergy = BRIGHT_ENERGETIC_RE.test(text);
  const hitDarkCalm = DARK_CALM_RE.test(text);
  const hitBrightCalm = BRIGHT_CALM_RE.test(text);

  if (vector.quadrant === 'dark-energetic') {
    if (hitDarkEnergy) score += 12;
    if (hitBrightCalm) score -= 9;
    if (isSc) score += 5.5;
  } else if (vector.quadrant === 'bright-energetic') {
    if (hitBrightEnergy) score += 12;
    if (hitDarkCalm) score -= 8;
    if (hitDarkEnergy) score -= 3;
  } else if (vector.quadrant === 'dark-calm') {
    if (hitDarkCalm) score += 12;
    if (hitBrightEnergy) score -= 8;
    if (isSc) score += 3.5;
  } else if (vector.quadrant === 'bright-calm') {
    if (hitBrightCalm) score += 12;
    if (hitDarkEnergy) score -= 10;
  }

  // 3. Scope-specific weighting
  if (scope === 'taste') {
    if (artistNorm && options?.favoriteArtists?.has(artistNorm)) {
      score += 6;
    }
  } else if (scope === 'track') {
    if (artistNorm && options?.seedArtistNorm && artistNorm === options.seedArtistNorm) {
      score += 3.5;
    }
  } else if (scope === 'discover') {
    if (options?.familiarIds?.has(track.id)) {
      score -= 18;
    }
    if (artistNorm && options?.familiarArtists?.has(artistNorm)) {
      score -= 8;
    } else {
      score += 6;
    }
    if (isSc) score += 5;
  }

  return Number(score.toFixed(3));
}

/**
 * Estimates a track's 2D coordinates on the Sonic Radar field so live cover blips
 * sit naturally around the seeker point without collapsing on top of each other.
 */
export function estimateTrackRadarCoords(
  track: RadarTrackLike,
  targetX: number,
  targetY: number,
  index: number,
  total: number
): { x: number; y: number } {
  const bpm = Number(track.bpm) || 0;
  const text = `${track.title || ''} ${track.genre || ''} ${(track.tags || []).join(' ')}`.toLowerCase();
  const isSc = track.source === 'soundcloud' || String(track.id).startsWith('sc-');

  let biasX = 0;
  let biasY = 0;

  if (DARK_ENERGETIC_RE.test(text)) {
    biasX -= 0.14;
    biasY += 0.14;
  }
  if (BRIGHT_ENERGETIC_RE.test(text)) {
    biasX += 0.14;
    biasY += 0.12;
  }
  if (DARK_CALM_RE.test(text)) {
    biasX -= 0.12;
    biasY -= 0.14;
  }
  if (BRIGHT_CALM_RE.test(text)) {
    biasX += 0.14;
    biasY -= 0.12;
  }
  if (isSc) biasX -= 0.05;

  if (bpm > 0) {
    // Map 65..175 BPM smoothly to -0.18..+0.18 Y offset
    const bpmNorm = Math.max(-1, Math.min(1, (bpm - 118) / 55));
    biasY = biasY * 0.55 + bpmNorm * 0.18;
  }

  // Golden-angle orbit around seeker keeps 6-8 live blips cleanly separated visually
  const safeTotal = Math.max(1, total);
  const angle = index * 2.39996323 + 0.45;
  const ring = index < 4 ? 0.19 : 0.32;
  const radius = Math.min(0.36, ring + (index / safeTotal) * 0.06);
  const orbitX = Math.cos(angle) * radius;
  const orbitY = Math.sin(angle) * radius;

  // Keep inside -0.88..0.88 so circular cover blips never clip the radar edges
  const finalX = Math.max(-0.88, Math.min(0.88, targetX + orbitX + biasX * 0.45));
  const finalY = Math.max(-0.88, Math.min(0.88, targetY + orbitY + biasY * 0.45));

  return {
    x: Number(finalX.toFixed(3)),
    y: Number(finalY.toFixed(3)),
  };
}

/* ========================================================================= */
/*                    Auto-Vibe DSP Pure Profile & State Machine             */
/* ========================================================================= */

const AUTO_VIBE_PROFILES: Record<Exclude<RadarQuadrantId, 'balanced'>, AutoVibeDspProfile> = {
  'dark-calm': {
    id: 'night-slowed',
    quadrant: 'dark-calm',
    labelKey: 'radar.autoVibeNightSlowed',
    dspPreset: 'custom',
    eqGains: [3.5, 2.5, 1.5, 0.5, -1, -2, -2, -1.5, -1, -2],
    playbackRate: 0.92,
    reverbWet: 0.28,
    is8D: false,
    preservesPitch: false,
    ambienceLayer: 'rain',
    ambienceVolume: 0.12,
  },
  'dark-energetic': {
    id: 'overdrive-bass',
    quadrant: 'dark-energetic',
    labelKey: 'radar.autoVibeOverdriveBass',
    dspPreset: 'custom',
    eqGains: [5.5, 4.5, 3, 1, 0, 0.5, 1.5, 2, 1.5, 1],
    playbackRate: 1.0,
    reverbWet: 0.04,
    is8D: false,
    preservesPitch: true,
    ambienceLayer: null,
    ambienceVolume: null,
  },
  'bright-energetic': {
    id: 'club-spark',
    quadrant: 'bright-energetic',
    labelKey: 'radar.autoVibeClubSpark',
    dspPreset: 'custom',
    eqGains: [3, 2.5, 1.5, 0, 0.5, 1.5, 2.5, 3, 2.5, 2],
    playbackRate: 1.0,
    reverbWet: 0.06,
    is8D: false,
    preservesPitch: true,
    ambienceLayer: null,
    ambienceVolume: null,
  },
  'bright-calm': {
    id: 'warm-lofi',
    quadrant: 'bright-calm',
    labelKey: 'radar.autoVibeWarmLofi',
    dspPreset: 'custom',
    eqGains: [1.5, 2, 2, 1.5, 0.5, 0, -1, -2.5, -4, -5.5],
    playbackRate: 1.0,
    reverbWet: 0.14,
    is8D: false,
    preservesPitch: true,
    ambienceLayer: null,
    ambienceVolume: null,
  },
};

export function cloneRadarDspSnapshot(snapshot: RadarDspSnapshot): RadarDspSnapshot {
  return {
    dspPreset: snapshot.dspPreset,
    eqGains: [...snapshot.eqGains],
    playbackRate: snapshot.playbackRate,
    reverbWet: snapshot.reverbWet,
    is8D: snapshot.is8D,
    preservesPitch: snapshot.preservesPitch,
    ambienceLayer: snapshot.ambienceLayer,
    ambienceVolume: snapshot.ambienceVolume,
  };
}

/**
 * Returns the Auto-Vibe DSP profile for the given coordinates, or null at center (0, 0)
 * meaning the user's saved baseline DSP state should be restored cleanly.
 */
export function getAutoVibeDspProfile(rawX: number, rawY: number): AutoVibeDspProfile | null {
  const quadrant = classifyRadarQuadrant(rawX, rawY);
  if (quadrant === 'balanced') return null;
  return AUTO_VIBE_PROFILES[quadrant];
}

export function resolveAutoVibeDspTransition(params: {
  enabled: boolean;
  current: RadarDspSnapshot;
  baseline: RadarDspSnapshot | null;
  x: number;
  y: number;
}): {
  baseline: RadarDspSnapshot | null;
  nextDsp: RadarDspSnapshot;
  activeProfile: AutoVibeDspProfile | null;
} {
  // Turning OFF: faithfully restore the saved baseline snapshot and clear baseline
  if (!params.enabled) {
    return {
      baseline: null,
      nextDsp: params.baseline
        ? cloneRadarDspSnapshot(params.baseline)
        : cloneRadarDspSnapshot(params.current),
      activeProfile: null,
    };
  }

  // Capture user's manual DSP snapshot once on activation
  const savedBaseline = params.baseline
    ? cloneRadarDspSnapshot(params.baseline)
    : cloneRadarDspSnapshot(params.current);

  const profile = getAutoVibeDspProfile(params.x, params.y);
  if (!profile) {
    // Returning to center (0, 0) restores user's exact baseline DSP while keeping toggle armed
    return {
      baseline: savedBaseline,
      nextDsp: cloneRadarDspSnapshot(savedBaseline),
      activeProfile: null,
    };
  }

  return {
    baseline: savedBaseline,
    activeProfile: profile,
    nextDsp: {
      dspPreset: profile.dspPreset,
      eqGains: [...profile.eqGains],
      playbackRate: profile.playbackRate,
      reverbWet: profile.reverbWet,
      is8D: profile.is8D,
      preservesPitch: profile.preservesPitch,
      ambienceLayer: profile.ambienceLayer,
      ambienceVolume:
        profile.ambienceVolume !== null ? profile.ambienceVolume : savedBaseline.ambienceVolume,
    },
  };
}
