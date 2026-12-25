import type { Dictionary, Locale } from './types';
import { SUPPORTED_LOCALES } from './types';
import { en } from './en';

export type { Locale, Dictionary };
export { SUPPORTED_LOCALES };

type NestedKeys<T> = {
  [K in keyof T & string]: T[K] extends string
    ? K
    : T[K] extends Record<string, unknown>
    ? `${K}.${NestedKeys<T[K]>}`
    : never;
}[keyof T & string];

export type TranslationKey = NestedKeys<Dictionary>;

const loadedDictionaries: Partial<Record<Locale, Dictionary>> = {
  en,
};

const inflightLocaleLoads = new Map<Locale, Promise<Dictionary>>();
const dictionaryListeners = new Set<() => void>();
let dictionaryRevision = 0;

function notifyDictionaryListeners(): void {
  dictionaryRevision += 1;
  for (const listener of dictionaryListeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function isLocaleLoaded(locale: Locale): boolean {
  return Boolean(loadedDictionaries[locale]);
}

export function getDictionaryRevision(): number {
  return dictionaryRevision;
}

export function subscribeLocaleDictionaries(listener: () => void): () => void {
  dictionaryListeners.add(listener);
  return () => {
    dictionaryListeners.delete(listener);
  };
}

/**
 * Lazily loads the dictionary chunk for non-English locales ('ru' / 'uk') on demand
 * and caches it in memory. Concurrent calls share a single in-flight import promise.
 */
export async function ensureLocaleLoaded(locale: Locale): Promise<Dictionary> {
  const safeLocale = normalizeLocale(locale);
  const cached = loadedDictionaries[safeLocale];
  if (cached) {
    return cached;
  }

  const inflight = inflightLocaleLoads.get(safeLocale);
  if (inflight) {
    return inflight;
  }

  const loaderPromise: Promise<Dictionary> = (
    safeLocale === 'ru'
      ? import('./ru').then((m) => m.ru)
      : safeLocale === 'uk'
      ? import('./uk').then((m) => m.uk)
      : Promise.resolve(en)
  )
    .then((dict) => {
      loadedDictionaries[safeLocale] = dict;
      notifyDictionaryListeners();
      return dict;
    })
    .catch((err) => {
      console.warn(`[i18n] Failed to load locale "${safeLocale}", falling back to "en":`, err);
      return en;
    })
    .finally(() => {
      inflightLocaleLoads.delete(safeLocale);
    });

  inflightLocaleLoads.set(safeLocale, loaderPromise);
  return loaderPromise;
}

/**
 * Test helper: unloads cached non-English locale dictionaries to verify lazy loading deterministically.
 */
export function resetLazyLocalesForTest(): void {
  delete loadedDictionaries.ru;
  delete loadedDictionaries.uk;
  inflightLocaleLoads.clear();
  notifyDictionaryListeners();
}

export const LOCALE_BUTTON_LABELS: Record<Locale, string> = {
  en: 'EN',
  uk: 'UA',
  ru: 'RU',
};

export function normalizeLocale(raw?: string | null): Locale {
  if (!raw || typeof raw !== 'string') return 'en';
  const base = raw.trim().toLowerCase().split(/[-_]/)[0];
  if (base === 'uk' || base === 'ua') return 'uk';
  if (base === 'ru') return 'ru';
  return 'en';
}

export function detectBrowserLocale(): Locale {
  if (typeof navigator === 'undefined') return 'en';
  const candidates: string[] = [];
  if (Array.isArray(navigator.languages)) {
    candidates.push(...navigator.languages);
  }
  if (navigator.language) {
    candidates.push(navigator.language);
  }

  for (const lang of candidates) {
    const base = String(lang || '').trim().toLowerCase().split(/[-_]/)[0];
    if (base === 'uk' || base === 'ua') return 'uk';
    if (base === 'ru') return 'ru';
    if (base === 'en') return 'en';
  }
  return 'en';
}

export function applyLocaleToDocument(locale: Locale): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = locale;
  }
}

function lookupNestedKey(dict: Dictionary, parts: string[]): string | undefined {
  let current: unknown = dict;
  for (const part of parts) {
    if (current && typeof current === 'object' && part in (current as Record<string, unknown>)) {
      current = (current as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return typeof current === 'string' ? current : undefined;
}

export function t(
  locale: Locale,
  key: TranslationKey,
  params?: Record<string, string | number>
): string {
  const safeLocale = normalizeLocale(locale);
  const loadedDict = loadedDictionaries[safeLocale];

  // Auto-trigger lazy fetch in browser if a non-English locale was requested before preload completed
  if (!loadedDict && safeLocale !== 'en' && typeof window !== 'undefined') {
    void ensureLocaleLoaded(safeLocale);
  }

  const parts = key.split('.');
  const resolved =
    (loadedDict ? lookupNestedKey(loadedDict, parts) : undefined) ??
    lookupNestedKey(en, parts) ??
    key;

  let output = resolved;
  if (params) {
    for (const [paramKey, paramVal] of Object.entries(params)) {
      output = output.replace(new RegExp(`\\{\\{${paramKey}\\}\\}`, 'g'), String(paramVal));
    }
  }
  return output;
}

const PLURAL_LOCALE_TAG: Record<Locale, string> = {
  en: 'en-US',
  uk: 'uk-UA',
  ru: 'ru-RU',
};

export function formatTracksCount(locale: Locale, count: number): string {
  const safeCount = Math.max(0, Math.round(count));
  try {
    const pr = new Intl.PluralRules(PLURAL_LOCALE_TAG[locale] || 'en-US');
    const rule = pr.select(safeCount);
    if (locale === 'uk') {
      if (rule === 'one') return `${safeCount} трек`;
      if (rule === 'few') return `${safeCount} треки`;
      return `${safeCount} треків`;
    }
    if (locale === 'ru') {
      if (rule === 'one') return `${safeCount} трек`;
      if (rule === 'few') return `${safeCount} трека`;
      return `${safeCount} треков`;
    }
    return rule === 'one' ? `${safeCount} track` : `${safeCount} tracks`;
  } catch {
    return `${safeCount} ${loadedDictionaries[locale]?.common.tracks || 'tracks'}`;
  }
}

export function formatDaysCount(locale: Locale, count: number): string {
  const safeCount = Math.max(0, Math.round(count));
  try {
    const pr = new Intl.PluralRules(PLURAL_LOCALE_TAG[locale] || 'en-US');
    const rule = pr.select(safeCount);
    if (locale === 'uk') {
      if (rule === 'one') return `${safeCount} день`;
      if (rule === 'few') return `${safeCount} дні`;
      return `${safeCount} днів`;
    }
    if (locale === 'ru') {
      if (rule === 'one') return `${safeCount} день`;
      if (rule === 'few') return `${safeCount} дня`;
      return `${safeCount} дней`;
    }
    return rule === 'one' ? `${safeCount} day` : `${safeCount} days`;
  } catch {
    return `${safeCount} days`;
  }
}

export function formatPlaysCount(locale: Locale, count: number): string {
  const safeCount = Math.max(0, Math.round(count));
  try {
    const pr = new Intl.PluralRules(PLURAL_LOCALE_TAG[locale] || 'en-US');
    const rule = pr.select(safeCount);
    if (locale === 'uk') {
      if (rule === 'one') return `${safeCount} запуск`;
      if (rule === 'few') return `${safeCount} запуски`;
      return `${safeCount} запусків`;
    }
    if (locale === 'ru') {
      if (rule === 'one') return `${safeCount} запуск`;
      if (rule === 'few') return `${safeCount} запуска`;
      return `${safeCount} запусков`;
    }
    return rule === 'one' ? `${safeCount} play` : `${safeCount} plays`;
  } catch {
    return `${safeCount} plays`;
  }
}

export function formatDurationHuman(locale: Locale, seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const unitH = locale === 'uk' ? 'г' : locale === 'ru' ? 'ч' : 'h';
  const unitM = locale === 'uk' ? 'хв' : locale === 'ru' ? 'м' : 'm';
  const unitS = locale === 'en' ? 's' : 'с';

  if (hrs > 0) return `${hrs}${unitH} ${mins}${unitM}`;
  if (mins > 0) return `${mins}${unitM} ${secs}${unitS}`;
  return `${secs}${unitS}`;
}
