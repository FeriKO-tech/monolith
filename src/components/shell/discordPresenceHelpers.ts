// ECHOLITH - Pure Discord Rich Presence formatting helpers
import type { TrackItem } from '@/lib/store';
import { extractYtVideoId } from '@/lib/tasteEngine';

export const DISCORD_RPC_DEBOUNCE_MS = 1300;

const DISCORD_GENERIC_ALBUMS = new Set([
  'stream audio',
  'youtube',
  'youtube music',
  'youtube stream',
  'audius',
  'soundcloud',
  'unknown',
  'unknown album',
  'single',
]);

export function resolveDiscordCoverUrl(ct: TrackItem): string | undefined {
  const raw = ct.coverUrl?.trim();
  if (raw && raw.startsWith('https://lh3.googleusercontent.com/')) {
    const normalized = /=w\d+-h\d+[^/?#]*$/i.test(raw)
      ? raw.replace(/=w\d+-h\d+[^/?#]*$/i, '=w544-h544-l90-rj')
      : /=s\d+[^/?#]*$/i.test(raw)
      ? raw.replace(/=s\d+[^/?#]*$/i, '=w544-h544-l90-rj')
      : raw;
    if (normalized.length < 250) {
      return normalized;
    }
  }

  const isDirectHttps =
    Boolean(raw) &&
    raw!.startsWith('https://') &&
    !raw!.startsWith('blob:') &&
    !raw!.startsWith('data:') &&
    !raw!.includes('/api/') &&
    !raw!.includes('localhost') &&
    !raw!.includes('127.0.0.1') &&
    raw!.length < 250;
  if (isDirectHttps) return raw;

  const ytId =
    extractYtVideoId(ct.id, ct.source) ||
    extractYtVideoId((ct as { sourceId?: string }).sourceId, ct.source);
  if (ytId) return `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;
  return undefined;
}

export function resolveActiveDspModeLabel(state: {
  dspPreset: string;
  playbackRate: number;
  reverbWet: number;
  is8D: boolean;
  vocalCutEnabled: boolean;
  eqGains: number[];
}): string | null {
  if (state.dspPreset === 'slowed-reverb') return 'Slowed + Reverb';
  if (state.dspPreset === 'sped-up') return 'Nightcore';
  if (state.dspPreset === '8d-spatial' || state.is8D) return '8D Spatial';
  if (state.dspPreset === 'bass-boosted') return 'Bass Boost';
  if (state.vocalCutEnabled) return 'Vocal Cut';
  if (state.playbackRate <= 0.94 && state.reverbWet >= 0.15) return 'Slowed + Reverb';
  if (state.playbackRate <= 0.94) return 'Slowed';
  if (state.playbackRate >= 1.08) return 'Nightcore';
  if (state.reverbWet >= 0.25) return 'Reverb';
  if ((state.eqGains[0] ?? 0) >= 4 || (state.eqGains[1] ?? 0) >= 4) return 'Bass Boost';
  if (state.dspPreset === 'custom' && state.eqGains.some((g) => Math.abs(g) >= 3)) {
    return 'Custom EQ';
  }
  return null;
}

export function buildDiscordSubtitle(
  ct: TrackItem,
  displayTitle: string,
  verifiedBpm: number,
  activeDspLabel: string | null,
  hasActiveJam: boolean
): string {
  const segments: string[] = [];
  const rawAlbum = ct.album?.trim() || '';
  const albumLower = rawAlbum.toLowerCase();
  const titleLower = (ct.title || '').trim().toLowerCase();
  const displayTitleLower = displayTitle.trim().toLowerCase();

  if (
    rawAlbum.length >= 2 &&
    !DISCORD_GENERIC_ALBUMS.has(albumLower) &&
    albumLower !== titleLower &&
    albumLower !== displayTitleLower
  ) {
    const cleanAlbum =
      rawAlbum.length > 48 ? `${rawAlbum.slice(0, 47).trimEnd()}…` : rawAlbum;
    segments.push(cleanAlbum);
  }

  if (Number.isFinite(verifiedBpm) && verifiedBpm > 0) {
    segments.push(`${Math.round(verifiedBpm)} BPM`);
  }

  if (activeDspLabel) {
    segments.push(activeDspLabel);
  }

  if (hasActiveJam) {
    segments.push('Live Jam');
  }

  const finalSegments = segments.length > 3 ? segments.slice(segments.length - 3) : segments;
  return finalSegments.length > 0 ? finalSegments.join(' • ') : 'ECHOLITH // Audio Lab';
}

export function resolveDiscordButtonLabels(
  locale: 'ru' | 'uk' | 'en',
  hasActiveJam: boolean
): { jamLabel?: string; trackLabel: string } {
  if (locale === 'ru') {
    return {
      ...(hasActiveJam ? { jamLabel: 'Слушать вместе' } : {}),
      trackLabel: 'Открыть в ECHOLITH',
    };
  }
  if (locale === 'uk') {
    return {
      ...(hasActiveJam ? { jamLabel: 'Слухати разом (Jam)' } : {}),
      trackLabel: 'Відкрити в ECHOLITH',
    };
  }
  return {
    ...(hasActiveJam ? { jamLabel: 'Join Live Jam' } : {}),
    trackLabel: hasActiveJam ? 'Open Track' : 'Listen in ECHOLITH',
  };
}
