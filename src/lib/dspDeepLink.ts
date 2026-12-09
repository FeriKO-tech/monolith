// ECHOLITH: Safe parser & validator for Audio Lab / DSP URL deep-links
// Supported params: ?vibe=<slug>&speed=<0.65..1.5>&reverb=<0..100>&bass=<-12..12>&spatial=<0|1>&preset=<name>

export const DSP_SPEED_MIN = 0.65;
export const DSP_SPEED_MAX = 1.5;
export const DSP_REVERB_MIN = 0;
export const DSP_REVERB_MAX = 100;
export const DSP_BASS_MIN = -12;
export const DSP_BASS_MAX = 12;

export const DSP_DEEP_LINK_KEYS = [
  'vibe',
  'speed',
  'reverb',
  'bass',
  'spatial',
  'preset',
] as const;

export type DspVibeId =
  | 'night-drive'
  | '2am-slowed'
  | 'cyberpunk-focus'
  | 'bass-mode'
  | 'lofi-chill';

export interface DspVibeRecipe {
  id: DspVibeId;
  label: string;
  speed: number;
  reverb: number;
  bass: number;
  spatial: boolean;
  preservesPitch: boolean;
  eqGains: number[];
}

export const DSP_VIBE_PRESETS: Record<DspVibeId, DspVibeRecipe> = {
  'night-drive': {
    id: 'night-drive',
    label: 'Night Drive',
    speed: 0.94,
    reverb: 28,
    bass: 4,
    spatial: true,
    preservesPitch: true,
    eqGains: [4, 3, 2, 0.5, 0, 0, 0.5, 1.5, 2, 1.5],
  },
  '2am-slowed': {
    id: '2am-slowed',
    label: '2 AM Slowed',
    speed: 0.84,
    reverb: 45,
    bass: 3,
    spatial: false,
    preservesPitch: false,
    eqGains: [3, 2.5, 1.5, 0, -1, -1, -2, -3, -3.5, -4],
  },
  'cyberpunk-focus': {
    id: 'cyberpunk-focus',
    label: 'Cyberpunk Focus',
    speed: 1.0,
    reverb: 14,
    bass: 2,
    spatial: false,
    preservesPitch: true,
    eqGains: [2, 1.5, 1, 0, 0.5, 1, 1.5, 2, 1.5, 1],
  },
  'bass-mode': {
    id: 'bass-mode',
    label: 'Bass Mode',
    speed: 1.0,
    reverb: 8,
    bass: 8,
    spatial: false,
    preservesPitch: true,
    eqGains: [8, 6.5, 4, 1.5, 0, 0, 0.5, 1.5, 2, 1.5],
  },
  'lofi-chill': {
    id: 'lofi-chill',
    label: 'Lo-Fi Chill',
    speed: 0.9,
    reverb: 34,
    bass: 2,
    spatial: false,
    preservesPitch: false,
    eqGains: [2, 2, 1.5, 1, 0.5, 0, -1.5, -3.5, -5, -6],
  },
};

export interface ParsedDspDeepLink {
  label: string;
  vibeId: DspVibeId | null;
  playbackRate?: number;
  preservesPitch?: boolean;
  reverbWet?: number;
  is8D?: boolean;
  eqGains?: number[];
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function roundStep(value: number, decimals = 2): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function parseFiniteNumber(raw: string | null): number | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function parseSpatialFlag(raw: string | null): boolean | null {
  if (raw === null) return null;
  const norm = raw.trim().toLowerCase();
  if (norm === '1' || norm === 'true') return true;
  if (norm === '0' || norm === 'false') return false;
  return null;
}

export function sanitizePresetName(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[<>"{}[\]\\`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32)
    .trim();
}

export function buildBassEqCurve(bassDb: number, baseGains?: number[]): number[] {
  const base =
    Array.isArray(baseGains) && baseGains.length === 10
      ? [...baseGains]
      : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const b = roundStep(clamp(bassDb, DSP_BASS_MIN, DSP_BASS_MAX), 1);
  base[0] = b;
  base[1] = roundStep(clamp(b * 0.78, DSP_BASS_MIN, DSP_BASS_MAX), 1);
  base[2] = roundStep(clamp(b * 0.45, DSP_BASS_MIN, DSP_BASS_MAX), 1);
  return base;
}

export function hasAnyDspQueryParam(search: string): boolean {
  if (!search) return false;
  const params = new URLSearchParams(search);
  return DSP_DEEP_LINK_KEYS.some((key) => params.has(key));
}

export function parseDspDeepLink(
  search: string,
  currentEqGains?: number[]
): ParsedDspDeepLink | null {
  if (!search) return null;
  const params = new URLSearchParams(search);

  const rawVibe = (params.get('vibe') || '').trim().toLowerCase() as DspVibeId;
  const vibe = Object.prototype.hasOwnProperty.call(DSP_VIBE_PRESETS, rawVibe)
    ? DSP_VIBE_PRESETS[rawVibe]
    : null;

  const speedNum = parseFiniteNumber(params.get('speed'));
  const reverbNum = parseFiniteNumber(params.get('reverb'));
  const bassNum = parseFiniteNumber(params.get('bass'));
  const spatialFlag = parseSpatialFlag(params.get('spatial'));
  const presetName = sanitizePresetName(params.get('preset'));

  if (!vibe && speedNum === null && reverbNum === null && bassNum === null && spatialFlag === null) {
    return null;
  }

  const result: ParsedDspDeepLink = {
    label: presetName || vibe?.label || 'Custom DSP',
    vibeId: vibe ? vibe.id : null,
  };

  if (vibe) {
    result.playbackRate = vibe.speed;
    result.preservesPitch = vibe.preservesPitch;
    result.reverbWet = roundStep(vibe.reverb / 100, 2);
    result.is8D = vibe.spatial;
    result.eqGains = [...vibe.eqGains];
  }

  if (speedNum !== null) {
    const rate = roundStep(clamp(speedNum, DSP_SPEED_MIN, DSP_SPEED_MAX), 2);
    result.playbackRate = rate;
    if (!vibe && rate < 0.94) {
      result.preservesPitch = false;
    }
  }

  if (reverbNum !== null) {
    const pct = clamp(reverbNum, DSP_REVERB_MIN, DSP_REVERB_MAX);
    result.reverbWet = roundStep(pct / 100, 2);
  }

  if (bassNum !== null) {
    result.eqGains = buildBassEqCurve(bassNum, result.eqGains ?? currentEqGains);
  }

  if (spatialFlag !== null) {
    result.is8D = spatialFlag;
  }

  return result;
}

export function buildUrlWithoutDspParams(pathname: string, search: string, hash: string): string {
  const params = new URLSearchParams(search);
  for (const key of DSP_DEEP_LINK_KEYS) {
    params.delete(key);
  }
  const nextSearch = params.toString();
  return `${pathname}${nextSearch ? `?${nextSearch}` : ''}${hash || ''}`;
}
