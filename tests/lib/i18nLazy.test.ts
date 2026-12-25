import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ensureLocaleLoaded,
  getDictionaryRevision,
  isLocaleLoaded,
  resetLazyLocalesForTest,
  subscribeLocaleDictionaries,
  t,
} from '@/lib/i18n/core';

describe('i18n lazy locale loading', () => {
  afterEach(() => {
    resetLazyLocalesForTest();
  });

  it('keeps English statically loaded while Russian and Ukrainian load lazily on demand', async () => {
    resetLazyLocalesForTest();

    expect(isLocaleLoaded('en')).toBe(true);
    expect(isLocaleLoaded('ru')).toBe(false);
    expect(isLocaleLoaded('uk')).toBe(false);

    // Before ru/uk are loaded, synchronous t() falls back cleanly to English (never raw keys)
    expect(t('ru', 'nav.discover')).toBe(t('en', 'nav.discover'));
    expect(t('uk', 'nav.discover')).toBe(t('en', 'nav.discover'));

    const listener = vi.fn();
    const unsub = subscribeLocaleDictionaries(listener);
    const revBefore = getDictionaryRevision();

    // Concurrent calls for the same locale coalesce and notify subscribers once
    const [ruDictA, ruDictB] = await Promise.all([
      ensureLocaleLoaded('ru'),
      ensureLocaleLoaded('ru'),
    ]);
    expect(ruDictA).toBe(ruDictB);
    expect(isLocaleLoaded('ru')).toBe(true);
    expect(isLocaleLoaded('uk')).toBe(false);
    expect(getDictionaryRevision()).toBe(revBefore + 1);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(t('ru', 'nav.discover')).not.toBe(t('en', 'nav.discover'));
    expect(t('ru', 'auth.deleteAccountBtn')).toContain('Удалить');

    // Now load Ukrainian lazily
    await ensureLocaleLoaded('uk');
    expect(isLocaleLoaded('uk')).toBe(true);
    expect(t('uk', 'auth.deleteAccountBtn')).toContain('Видалити');

    // Cached repeat calls do not bump revision again
    const revAfterUk = getDictionaryRevision();
    await ensureLocaleLoaded('ru');
    await ensureLocaleLoaded('uk');
    expect(getDictionaryRevision()).toBe(revAfterUk);

    unsub();
  });
});
