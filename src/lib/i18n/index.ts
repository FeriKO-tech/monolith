'use client';

import { useCallback } from 'react';
import { useMonolithStore } from '@/lib/store';
import {
  t,
  formatTracksCount,
  formatDaysCount,
  formatPlaysCount,
  formatDurationHuman,
  Locale,
  Dictionary,
  TranslationKey,
  SUPPORTED_LOCALES,
  LOCALE_BUTTON_LABELS,
  normalizeLocale,
  detectBrowserLocale,
  applyLocaleToDocument,
} from './core';

export type { Locale, Dictionary, TranslationKey };
export {
  SUPPORTED_LOCALES,
  LOCALE_BUTTON_LABELS,
  normalizeLocale,
  detectBrowserLocale,
  applyLocaleToDocument,
  t,
  formatTracksCount,
  formatDaysCount,
  formatPlaysCount,
  formatDurationHuman,
};

export function useTranslation() {
  const locale = useMonolithStore((s) => s.locale);
  const setLocale = useMonolithStore((s) => s.setLocale);

  const translate = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      t(locale, key, params),
    [locale]
  );

  const formatTracks = useCallback(
    (count: number) => formatTracksCount(locale, count),
    [locale]
  );

  const formatDays = useCallback(
    (count: number) => formatDaysCount(locale, count),
    [locale]
  );

  const formatPlays = useCallback(
    (count: number) => formatPlaysCount(locale, count),
    [locale]
  );

  const formatDuration = useCallback(
    (seconds: number) => formatDurationHuman(locale, seconds),
    [locale]
  );

  return {
    locale,
    setLocale,
    t: translate,
    formatTracksCount: formatTracks,
    formatDaysCount: formatDays,
    formatPlaysCount: formatPlays,
    formatDurationHuman: formatDuration,
  };
}
