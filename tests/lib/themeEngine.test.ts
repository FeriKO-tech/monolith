import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyThemeToDocument,
  buildThemeCssVars,
  clearThemeFromStorage,
  decodeThemeCode,
  DEFAULT_THEME_CONFIG,
  encodeThemeCode,
  flushThemeStorageNow,
  getContrastForeground,
  getPresetById,
  hexToRgb,
  loadThemeFromStorage,
  normalizeHex,
  normalizeThemeConfig,
  saveThemeToStorage,
  THEME_PRESETS,
  THEME_STORAGE_KEY,
  THEME_ZERO_FOUC_SCRIPT,
} from '@/lib/themeEngine';

describe('themeEngine - normalization, contrast, CSS variables, share codes, and storage', () => {
  const storageMap = new Map<string, string>();
  const styleProps = new Map<string, string>();
  const dispatchedEvents: string[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    storageMap.clear();
    styleProps.clear();
    dispatchedEvents.length = 0;
    clearThemeFromStorage();

    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, v);
      },
      removeItem: (k: string) => {
        storageMap.delete(k);
      },
    });
    vi.stubGlobal('window', {
      btoa: (s: string) => Buffer.from(s, 'binary').toString('base64'),
      atob: (s: string) => Buffer.from(s, 'base64').toString('binary'),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: (ev: { type: string }) => {
        dispatchedEvents.push(ev.type);
        return true;
      },
    });
    vi.stubGlobal('CustomEvent', class MockCustomEvent {
      type: string;
      detail: unknown;
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type;
        this.detail = init?.detail;
      }
    });
    const metaAttrs = new Map<string, string>();
    vi.stubGlobal('document', {
      documentElement: {
        style: {
          setProperty: (k: string, v: string) => {
            styleProps.set(k, v);
          },
        },
        dataset: {} as Record<string, string>,
      },
      querySelector: (sel: string) =>
        sel.includes('theme-color')
          ? {
              isConnected: true,
              setAttribute: (k: string, v: string) => metaAttrs.set(k, v),
            }
          : null,
    });
  });

  afterEach(() => {
    clearThemeFromStorage();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('normalizes hex colors, clamps theme numeric fields, and computes WCAG contrast foreground', () => {
    expect(normalizeHex('#abc', '#000000')).toBe('#aabbcc');
    expect(normalizeHex('  #FF00AA  ', '#000000')).toBe('#ff00aa');
    expect(normalizeHex('invalid', '#112233')).toBe('#112233');
    expect(hexToRgb('#a855f7')).toEqual({ r: 168, g: 85, b: 247 });

    expect(getContrastForeground('#ffffff')).toBe('#000000');
    expect(getContrastForeground('#000000')).toBe('#ffffff');
    expect(getContrastForeground('#eab308')).toBe('#000000');

    const normalized = normalizeThemeConfig({
      presetId: 'unknown-preset',
      accent: '#0f0',
      borderGlow: 999,
      glassBlur: -5,
      glassOpacity: 10,
      radius: 'sharp',
      ambientBg: 'mesh',
      adaptiveCover: 1,
      compactMode: true,
    });
    expect(normalized.presetId).toBe('custom');
    expect(normalized.accent).toBe('#00ff00');
    expect(normalized.borderGlow).toBe(100);
    expect(normalized.glassBlur).toBe(0);
    expect(normalized.glassOpacity).toBe(40);
    expect(normalized.adaptiveCover).toBe(true);
    expect(normalized.compactMode).toBe(true);

    expect(getPresetById('violet-neon')?.name).toBe('Violet Neon');
    expect(THEME_PRESETS.length).toBeGreaterThanOrEqual(8);
  });

  it('builds CSS variables across radius, ambient modes, border glow, and adaptive cover overrides', () => {
    const sharpVars = buildThemeCssVars({
      ...DEFAULT_THEME_CONFIG,
      presetId: 'crimson-void',
      accent: '#f43f5e',
      accentSecondary: '#fb923c',
      borderGlow: 0,
      radius: 'sharp',
      ambientBg: 'mesh',
    });
    expect(sharpVars['--radius-sm']).toBe('2px');
    expect(sharpVars['--glow-shadow']).toBe('none');
    expect(sharpVars['--ambient-gradient']).toContain('radial-gradient(at 14% 18%');

    const softAdaptive = buildThemeCssVars(
      {
        ...DEFAULT_THEME_CONFIG,
        radius: 'soft',
        ambientBg: 'none',
        adaptiveCover: true,
      },
      { accent: '#22d3ee', accentSecondary: '#818cf8' }
    );
    expect(softAdaptive['--accent']).toBe('#22d3ee');
    expect(softAdaptive['--radius-lg']).toBe('28px');
    expect(softAdaptive['--ambient-gradient']).toContain('rgba(34, 211, 238');
  });

  it('encodes and decodes ECHOLITH/legacy MNLTH/raw JSON theme codes and persists cleanly to storage', () => {
    const preset = getPresetById('emerald-matrix')!.config;
    const code = encodeThemeCode(preset);
    expect(code.startsWith('ECHOLITH:')).toBe(true);
    expect(decodeThemeCode(code)).toEqual(preset);

    const legacyCode = code.replace(/^ECHOLITH:/, 'MNLTH:');
    expect(decodeThemeCode(legacyCode)).toEqual(preset);

    expect(decodeThemeCode(JSON.stringify({ accent: '#38bdf8' }))?.accent).toBe('#38bdf8');
    expect(decodeThemeCode('not-valid')).toBeNull();
    expect(decodeThemeCode(JSON.stringify({ unrelated: 1 }))).toBeNull();

    saveThemeToStorage(preset);
    expect(storageMap.has(THEME_STORAGE_KEY)).toBe(false);
    vi.advanceTimersByTime(300);
    expect(storageMap.has(THEME_STORAGE_KEY)).toBe(true);
    expect(loadThemeFromStorage().presetId).toBe('emerald-matrix');

    saveThemeToStorage({ ...preset, compactMode: true });
    flushThemeStorageNow();
    expect(JSON.parse(storageMap.get(THEME_STORAGE_KEY) || '{}').compactMode).toBe(true);

    applyThemeToDocument(preset);
    expect(styleProps.get('--accent')).toBe('#10b981');
    expect(dispatchedEvents).toContain('monolith-theme-applied');
    expect(THEME_ZERO_FOUC_SCRIPT).toContain(THEME_STORAGE_KEY);
  });
});
