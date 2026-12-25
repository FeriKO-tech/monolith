'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';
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
  ensureLocaleLoaded,
  isLocaleLoaded,
  getDictionaryRevision,
  subscribeLocaleDictionaries,
} from './core';

export type { Locale, Dictionary, TranslationKey };
export {
  SUPPORTED_LOCALES,
  LOCALE_BUTTON_LABELS,
  normalizeLocale,
  detectBrowserLocale,
  applyLocaleToDocument,
  ensureLocaleLoaded,
  isLocaleLoaded,
  t,
  formatTracksCount,
  formatDaysCount,
  formatPlaysCount,
  formatDurationHuman,
};

export function useTranslation() {
  const locale = useMonolithStore((s) => s.locale);
  const setLocale = useMonolithStore((s) => s.setLocale);
  const dictRevision = useSyncExternalStore(
    subscribeLocaleDictionaries,
    getDictionaryRevision,
    getDictionaryRevision
  );

  useEffect(() => {
    if (locale !== 'en' && !isLocaleLoaded(locale)) {
      void ensureLocaleLoaded(locale);
    }
  }, [locale]);

  const translate = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) => {
      void dictRevision;
      return t(locale, key, params);
    },
    [locale, dictRevision]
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
