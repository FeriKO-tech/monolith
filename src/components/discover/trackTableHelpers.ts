// ECHOLITH - Pure formatting and recommendation reason helpers for TrackTable
import type { useTranslation } from '@/lib/i18n';

export type RowFeedbackType = 'v' | 'next' | 'q' | 'sh' | 'pl';

const PROVIDER_ONLY_LABELS = new Set([
  'youtube music',
  'youtube',
  'youtube stream',
  'audius',
  'soundcloud',
  'stream audio',
]);

export function formatTrackAlbumGenre(
  rawAlbum?: string,
  rawGenre?: string
): { primary: string; secondary: string | null; primaryIsGenreOnly: boolean } {
  const albumClean = (rawAlbum || '').trim();
  const genreClean = (rawGenre || '').trim();
  const effectiveAlbum = PROVIDER_ONLY_LABELS.has(albumClean.toLowerCase()) ? '' : albumClean;
  const effectiveGenre = PROVIDER_ONLY_LABELS.has(genreClean.toLowerCase()) ? '' : genreClean;

  if (effectiveAlbum) {
    const isDuplicateGenre =
      !effectiveGenre || effectiveGenre.toLowerCase() === effectiveAlbum.toLowerCase();
    return {
      primary: effectiveAlbum,
      secondary: isDuplicateGenre ? null : effectiveGenre,
      primaryIsGenreOnly: false,
    };
  }

  if (effectiveGenre) {
    return {
      primary: effectiveGenre,
      secondary: null,
      primaryIsGenreOnly: true,
    };
  }

  return {
    primary: '-',
    secondary: null,
    primaryIsGenreOnly: true,
  };
}

function localizeRecommendReasonSegment(
  segment: string,
  t: ReturnType<typeof useTranslation>['t']
): string {
  const s = segment.trim();
  if (!s) return '';

  if (/^Mix$/i.test(s)) {
    return t('table.reasonMixPrefix');
  }

  if (/^(?:YouTube\s+)?Radio\s+Mix$/i.test(s)) {
    return t('table.reasonRadioMix');
  }

  const matchedSeeds = s.match(/^Matched across (\d+) seeds?$/i);
  if (matchedSeeds) {
    return t('table.reasonMatchedSeeds', { count: matchedSeeds[1] });
  }

  const similarTo = s.match(/^Similar to\s+(.+)$/i);
  if (similarTo) {
    return t('table.reasonSimilarTo', { subject: similarTo[1].trim() });
  }

  const becauseListened = s.match(/^Because you listen(?:ed)? to\s+(.+)$/i);
  if (becauseListened) {
    return t('table.reasonBecauseYouListened', { subject: becauseListened[1].trim() });
  }

  const basedOn = s.match(/^(?:Based on|Because you like)\s+(.+)$/i);
  if (basedOn) {
    return t('table.reasonBasedOn', { subject: basedOn[1].trim() });
  }

  if (/^Discovery Mix$/i.test(s) || /^Popular Audio$/i.test(s)) {
    return t('table.reasonDiscoveryMix');
  }

  if (/^Decentralized Trending Wave$/i.test(s)) {
    return t('table.reasonTrendingWave');
  }

  const radarIntensity = s.match(/^Direct Audius Radar(?:\s*[•-]\s*(\d+)%\s*Intensity)?$/i);
  if (radarIntensity) {
    return t('table.reasonRadarIntensity', { pct: radarIntensity[1] || '50' });
  }

  if (/^Up Next(?:\s+Radio)?$/i.test(s)) {
    return t('table.reasonUpNext');
  }

  return s;
}

export function localizeRecommendReason(
  rawReason: string | undefined,
  t: ReturnType<typeof useTranslation>['t']
): string {
  if (!rawReason) return '';
  const trimmed = rawReason.trim();
  if (!trimmed) return '';
  if (/^Discovery Mix\s*•\s*Popular Audio$/i.test(trimmed)) {
    return t('table.reasonDiscoveryMix');
  }
  const radarFull = trimmed.match(/^Direct Audius Radar\s*•\s*(\d+)%\s*Intensity$/i);
  if (radarFull) {
    return t('table.reasonRadarIntensity', { pct: radarFull[1] });
  }
  return trimmed
    .split(/\s*•\s*/)
    .map((seg) => localizeRecommendReasonSegment(seg, t))
    .filter(Boolean)
    .join(' • ');
}
