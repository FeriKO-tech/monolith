// MONOLITH — Theme Studio Engine, CSS Variables, Adaptive Cover Sync & Zero-FOUC

export type ThemePresetId =
  | 'pure-noir'
  | 'violet-neon'
  | 'electric-blue'
  | 'crimson-void'
  | 'emerald-matrix'
  | 'amber-studio'
  | 'obsidian-gold'
  | 'rose-quartz'
  | 'arctic-prism'
  | 'custom';

export type ThemeRadiusPreset = 'sharp' | 'balanced' | 'soft';
export type ThemeAmbientBg = 'none' | 'radial-glow' | 'mesh';

export interface UserThemeConfig {
  presetId: ThemePresetId;
  accent: string;
  accentSecondary: string;
  bgBase: string;
  bgSurface: string;
  borderGlow: number; // 0..100
  glassBlur: number; // 0..24 px
  glassOpacity: number; // 40..98 %
  radius: ThemeRadiusPreset;
  ambientBg: ThemeAmbientBg;
  adaptiveCover: boolean;
  compactMode: boolean;
}

export interface ThemePresetDefinition {
  id: Exclude<ThemePresetId, 'custom'>;
  name: string;
  tagline: string;
  supporterOnly?: boolean;
  config: UserThemeConfig;
}

export interface DynamicColorOverride {
  accent: string;
  accentSecondary: string;
}

export const THEME_STORAGE_KEY = 'monolith_theme_config';

export const DEFAULT_THEME_CONFIG: UserThemeConfig = {
  presetId: 'pure-noir',
  accent: '#ffffff',
  accentSecondary: '#a1a1aa',
  bgBase: '#000000',
  bgSurface: '#080808',
  borderGlow: 20,
  glassBlur: 24,
  glassOpacity: 82,
  radius: 'balanced',
  ambientBg: 'none',
  adaptiveCover: false,
  compactMode: false,
};

export const THEME_PRESETS: ThemePresetDefinition[] = [
  {
    id: 'pure-noir',
    name: 'Pure Noir',
    tagline: 'OLED Obsidian & Chrome',
    config: { ...DEFAULT_THEME_CONFIG },
  },
  {
    id: 'violet-neon',
    name: 'Violet Neon',
    tagline: 'Ultraviolet Cyberstage',
    config: {
      presetId: 'violet-neon',
      accent: '#a855f7',
      accentSecondary: '#ec4899',
      bgBase: '#05030a',
      bgSurface: '#0d0816',
      borderGlow: 58,
      glassBlur: 22,
      glassOpacity: 80,
      radius: 'balanced',
      ambientBg: 'radial-glow',
      adaptiveCover: false,
      compactMode: false,
    },
  },
  {
    id: 'electric-blue',
    name: 'Electric Blue',
    tagline: 'Cryo Azure Signal',
    config: {
      presetId: 'electric-blue',
      accent: '#38bdf8',
      accentSecondary: '#818cf8',
      bgBase: '#02060d',
      bgSurface: '#07101c',
      borderGlow: 52,
      glassBlur: 22,
      glassOpacity: 80,
      radius: 'balanced',
      ambientBg: 'radial-glow',
      adaptiveCover: false,
      compactMode: false,
    },
  },
  {
    id: 'crimson-void',
    name: 'Crimson Void',
    tagline: 'Nocturnal Redline',
    config: {
      presetId: 'crimson-void',
      accent: '#f43f5e',
      accentSecondary: '#fb923c',
      bgBase: '#080204',
      bgSurface: '#12060a',
      borderGlow: 56,
      glassBlur: 20,
      glassOpacity: 82,
      radius: 'sharp',
      ambientBg: 'radial-glow',
      adaptiveCover: false,
      compactMode: false,
    },
  },
  {
    id: 'emerald-matrix',
    name: 'Emerald Matrix',
    tagline: 'Phosphor Terminal',
    config: {
      presetId: 'emerald-matrix',
      accent: '#10b981',
      accentSecondary: '#34d399',
      bgBase: '#020704',
      bgSurface: '#06120b',
      borderGlow: 48,
      glassBlur: 18,
      glassOpacity: 84,
      radius: 'sharp',
      ambientBg: 'mesh',
      adaptiveCover: false,
      compactMode: false,
    },
  },
  {
    id: 'amber-studio',
    name: 'Amber Studio',
    tagline: 'Analog Warmth Console',
    config: {
      presetId: 'amber-studio',
      accent: '#f59e0b',
      accentSecondary: '#fb7185',
      bgBase: '#080502',
      bgSurface: '#120d06',
      borderGlow: 46,
      glassBlur: 22,
      glassOpacity: 84,
      radius: 'soft',
      ambientBg: 'radial-glow',
      adaptiveCover: false,
      compactMode: false,
    },
  },
  {
    id: 'obsidian-gold',
    name: 'Obsidian Gold',
    tagline: 'Founder Edition Noir & 24K',
    supporterOnly: true,
    config: {
      presetId: 'obsidian-gold',
      accent: '#eab308',
      accentSecondary: '#f59e0b',
      bgBase: '#050402',
      bgSurface: '#0f0c06',
      borderGlow: 58,
      glassBlur: 22,
      glassOpacity: 82,
      radius: 'balanced',
      ambientBg: 'radial-glow',
      adaptiveCover: false,
      compactMode: false,
    },
  },
  {
    id: 'rose-quartz',
    name: 'Rose Quartz',
    tagline: 'Smoked Graphite & Ruby Neon',
    supporterOnly: true,
    config: {
      presetId: 'rose-quartz',
      accent: '#f43f5e',
      accentSecondary: '#fb7185',
      bgBase: '#090507',
      bgSurface: '#140b10',
      borderGlow: 60,
      glassBlur: 22,
      glassOpacity: 80,
      radius: 'soft',
      ambientBg: 'mesh',
      adaptiveCover: false,
      compactMode: false,
    },
  },
  {
    id: 'arctic-prism',
    name: 'Arctic Prism',
    tagline: 'Cryo Obsidian & Crystal Cyan',
    supporterOnly: true,
    config: {
      presetId: 'arctic-prism',
      accent: '#22d3ee',
      accentSecondary: '#38bdf8',
      bgBase: '#02070b',
      bgSurface: '#06121b',
      borderGlow: 56,
      glassBlur: 24,
      glassOpacity: 78,
      radius: 'sharp',
      ambientBg: 'radial-glow',
      adaptiveCover: false,
      compactMode: false,
    },
  },
];

const VALID_PRESET_IDS = new Set<ThemePresetId>([
  'pure-noir',
  'violet-neon',
  'electric-blue',
  'crimson-void',
  'emerald-matrix',
  'amber-studio',
  'obsidian-gold',
  'rose-quartz',
  'arctic-prism',
  'custom',
]);
const VALID_RADII = new Set<ThemeRadiusPreset>(['sharp', 'balanced', 'soft']);
const VALID_AMBIENT = new Set<ThemeAmbientBg>(['none', 'radial-glow', 'mesh']);

export function normalizeHex(input: unknown, fallback: string): string {
  if (typeof input !== 'string') return fallback;
  const trimmed = input.trim().toLowerCase();
  const six = /^#([0-9a-f]{6})$/.exec(trimmed);
  if (six) return `#${six[1]}`;
  const three = /^#([0-9a-f]{3})$/.exec(trimmed);
  if (three) {
    const [r, g, b] = three[1].split('');
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return fallback;
}

function clampNum(val: unknown, min: number, max: number, fallback: number): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export function normalizeThemeConfig(raw: unknown): UserThemeConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_THEME_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  const presetId = VALID_PRESET_IDS.has(obj.presetId as ThemePresetId)
    ? (obj.presetId as ThemePresetId)
    : 'custom';
  const radius = VALID_RADII.has(obj.radius as ThemeRadiusPreset)
    ? (obj.radius as ThemeRadiusPreset)
    : DEFAULT_THEME_CONFIG.radius;
  const ambientBg = VALID_AMBIENT.has(obj.ambientBg as ThemeAmbientBg)
    ? (obj.ambientBg as ThemeAmbientBg)
    : DEFAULT_THEME_CONFIG.ambientBg;

  return {
    presetId,
    accent: normalizeHex(obj.accent, DEFAULT_THEME_CONFIG.accent),
    accentSecondary: normalizeHex(
      obj.accentSecondary,
      DEFAULT_THEME_CONFIG.accentSecondary
    ),
    bgBase: normalizeHex(obj.bgBase, DEFAULT_THEME_CONFIG.bgBase),
    bgSurface: normalizeHex(obj.bgSurface, DEFAULT_THEME_CONFIG.bgSurface),
    borderGlow: clampNum(obj.borderGlow, 0, 100, DEFAULT_THEME_CONFIG.borderGlow),
    glassBlur: clampNum(obj.glassBlur, 0, 24, DEFAULT_THEME_CONFIG.glassBlur),
    glassOpacity: clampNum(obj.glassOpacity, 40, 98, DEFAULT_THEME_CONFIG.glassOpacity),
    radius,
    ambientBg,
    adaptiveCover: Boolean(obj.adaptiveCover),
    compactMode: Boolean(obj.compactMode),
  };
}

export function getPresetById(id: ThemePresetId): ThemePresetDefinition | undefined {
  return THEME_PRESETS.find((p) => p.id === id);
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = normalizeHex(hex, '#ffffff').slice(1);
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
  );
}

function mixHex(hexA: string, hexB: string, ratioB: number): string {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const t = Math.max(0, Math.min(1, ratioB));
  return rgbToHex(
    a.r * (1 - t) + b.r * t,
    a.g * (1 - t) + b.g * t,
    a.b * (1 - t) + b.b * t
  );
}

/**
 * WCAG 2.1 relative luminance contrast foreground (#000000 or #ffffff).
 */
export function getContrastForeground(hex: string): '#000000' | '#ffffff' {
  const { r, g, b } = hexToRgb(hex);
  const linearize = (channel: number) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const lum = 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
  const contrastBlack = (lum + 0.05) / 0.05;
  const contrastWhite = 1.05 / (lum + 0.05);
  return contrastBlack >= contrastWhite ? '#000000' : '#ffffff';
}

export function buildThemeCssVars(
  config: UserThemeConfig,
  dynamicOverride?: DynamicColorOverride | null
): Record<string, string> {
  const safe = normalizeThemeConfig(config);
  const effectiveAccent =
    safe.adaptiveCover && dynamicOverride?.accent
      ? normalizeHex(dynamicOverride.accent, safe.accent)
      : safe.accent;
  const effectiveSecondary =
    safe.adaptiveCover && dynamicOverride?.accentSecondary
      ? normalizeHex(dynamicOverride.accentSecondary, safe.accentSecondary)
      : safe.accentSecondary;

  const { r, g, b } = hexToRgb(effectiveAccent);
  const accentRgb = `${r}, ${g}, ${b}`;
  const sec = hexToRgb(effectiveSecondary);
  const accentSecRgb = `${sec.r}, ${sec.g}, ${sec.b}`;
  const surf = hexToRgb(safe.bgSurface);
  const base = hexToRgb(safe.bgBase);

  const foreground = getContrastForeground(effectiveAccent);
  const opacityFrac = safe.glassOpacity / 100;
  const headerOpacity = Math.min(0.96, Math.max(0.5, opacityFrac + 0.06));
  const glowRatio = safe.borderGlow / 100;

  const isNeutralWhite = effectiveAccent === '#ffffff';
  const borderSubtleAlpha = isNeutralWhite
    ? 0.08 + glowRatio * 0.1
    : 0.1 + glowRatio * 0.24;
  const borderSubtle = isNeutralWhite
    ? `rgba(255, 255, 255, ${borderSubtleAlpha.toFixed(3)})`
    : `rgba(${accentRgb}, ${borderSubtleAlpha.toFixed(3)})`;
  const borderActive = `rgba(${accentRgb}, ${(0.28 + glowRatio * 0.52).toFixed(3)})`;
  const glowShadow =
    safe.borderGlow <= 0
      ? 'none'
      : `0 0 ${Math.round(6 + glowRatio * 22)}px rgba(${accentRgb}, ${(0.08 + glowRatio * 0.42).toFixed(3)})`;

  const radii =
    safe.radius === 'sharp'
      ? { sm: '2px', md: '4px', lg: '6px', pill: '4px' }
      : safe.radius === 'soft'
      ? { sm: '12px', md: '18px', lg: '28px', pill: '9999px' }
      : { sm: '6px', md: '12px', lg: '16px', pill: '9999px' };

  const effectiveAmbient: ThemeAmbientBg =
    safe.ambientBg === 'none' && safe.adaptiveCover && dynamicOverride
      ? 'radial-glow'
      : safe.ambientBg;

  let ambientGradient = 'none';
  if (effectiveAmbient === 'radial-glow') {
    ambientGradient = `radial-gradient(ellipse 80% 55% at 50% -5%, rgba(${accentRgb}, 0.22), transparent 70%), radial-gradient(ellipse 60% 45% at 88% 92%, rgba(${accentSecRgb}, 0.14), transparent 72%)`;
  } else if (effectiveAmbient === 'mesh') {
    ambientGradient = `radial-gradient(at 14% 18%, rgba(${accentRgb}, 0.24) 0px, transparent 55%), radial-gradient(at 86% 14%, rgba(${accentSecRgb}, 0.19) 0px, transparent 52%), radial-gradient(at 52% 90%, rgba(${accentRgb}, 0.14) 0px, transparent 58%)`;
  }

  const glassOpacityStr = opacityFrac.toFixed(2);
  const glassSurfaceColor = `rgba(${surf.r}, ${surf.g}, ${surf.b}, ${glassOpacityStr})`;

  return {
    '--background': safe.bgBase,
    '--bg-base': safe.bgBase,
    '--bg-surface': safe.bgSurface,
    '--surface-1': safe.bgSurface,
    '--surface-2': mixHex(safe.bgSurface, '#ffffff', 0.05),
    '--bg-surface-glass': glassSurfaceColor,
    '--surface-glass': glassSurfaceColor,
    '--surface-header': `rgba(${base.r}, ${base.g}, ${base.b}, ${headerOpacity.toFixed(2)})`,
    '--glass-blur': `${safe.glassBlur}px`,
    '--glass-blur-ratio': (safe.glassBlur / 24).toFixed(3),
    '--glass-opacity': glassOpacityStr,
    '--accent': effectiveAccent,
    '--accent-rgb': accentRgb,
    '--accent-foreground': foreground,
    '--accent-secondary': effectiveSecondary,
    '--accent-secondary-rgb': accentSecRgb,
    '--border-glow': glowRatio.toFixed(2),
    '--border-subtle': borderSubtle,
    '--border-active': borderActive,
    '--border-hover': borderActive,
    '--glow-shadow': glowShadow,
    '--radius-sm': radii.sm,
    '--radius-md': radii.md,
    '--radius-lg': radii.lg,
    '--radius-pill': radii.pill,
    '--ambient-gradient': ambientGradient,
  };
}

let lastAppliedThemeVars: Record<string, string> | null = null;
let lastAppliedPreset: string | null = null;
let lastAppliedCompact: string | null = null;
let lastAppliedAmbient: string | null = null;
let lastAppliedThemeColor: string | null = null;
let cachedThemeMetaEl: Element | null = null;

const THEME_SAVE_DEBOUNCE_MS = 300;
let cachedThemeConfig: UserThemeConfig | null = null;
let pendingThemeConfig: UserThemeConfig | null = null;
let themeSaveTimer: ReturnType<typeof setTimeout> | null = null;
let themeFlushListenersAttached = false;

export function flushThemeStorageNow(): void {
  if (themeSaveTimer !== null) {
    clearTimeout(themeSaveTimer);
    themeSaveTimer = null;
  }
  if (!pendingThemeConfig || typeof window === 'undefined') return;
  const toWrite = pendingThemeConfig;
  pendingThemeConfig = null;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(toWrite));
  } catch (err) {
    console.warn('[THEME ENGINE] Failed to persist theme config:', err);
  }
}

function ensureThemeFlushListeners(): void {
  if (themeFlushListenersAttached || typeof window === 'undefined') return;
  themeFlushListenersAttached = true;
  window.addEventListener('beforeunload', flushThemeStorageNow);
  window.addEventListener('pagehide', flushThemeStorageNow);
}

export function applyThemeToDocument(
  config: UserThemeConfig,
  dynamicOverride?: DynamicColorOverride | null
): void {
  if (typeof document === 'undefined') return;

  const safe = normalizeThemeConfig(config);
  const vars = buildThemeCssVars(safe, dynamicOverride);
  const root = document.documentElement;

  const isFirstApply = lastAppliedThemeVars === null;
  const prevVars = lastAppliedThemeVars || {};
  const nextVars: Record<string, string> = {};
  let anyVarChanged = false;

  for (const [key, value] of Object.entries(vars)) {
    nextVars[key] = value;
    if (isFirstApply || prevVars[key] !== value) {
      root.style.setProperty(key, value);
      anyVarChanged = true;
    }
  }
  lastAppliedThemeVars = nextVars;

  const compactFlag = safe.compactMode ? '1' : '0';
  if (lastAppliedPreset !== safe.presetId) {
    root.dataset.themePreset = safe.presetId;
    lastAppliedPreset = safe.presetId;
  }
  if (lastAppliedCompact !== compactFlag) {
    root.dataset.themeCompact = compactFlag;
    lastAppliedCompact = compactFlag;
  }
  if (lastAppliedAmbient !== safe.ambientBg) {
    root.dataset.themeAmbient = safe.ambientBg;
    lastAppliedAmbient = safe.ambientBg;
  }

  if (lastAppliedThemeColor !== safe.bgBase) {
    if (!cachedThemeMetaEl || !cachedThemeMetaEl.isConnected) {
      cachedThemeMetaEl = document.querySelector('meta[name="theme-color"]');
    }
    if (cachedThemeMetaEl) {
      cachedThemeMetaEl.setAttribute('content', safe.bgBase);
    }
    lastAppliedThemeColor = safe.bgBase;
  }

  if (typeof window !== 'undefined' && (isFirstApply || anyVarChanged)) {
    window.dispatchEvent(
      new CustomEvent('monolith-theme-applied', {
        detail: {
          accent: vars['--accent'],
          accentRgb: vars['--accent-rgb'],
          accentSecondary: vars['--accent-secondary'],
          accentSecondaryRgb: vars['--accent-secondary-rgb'],
          accentForeground: vars['--accent-foreground'],
          bgBase: vars['--bg-base'],
        },
      })
    );
  }
}

export function loadThemeFromStorage(): UserThemeConfig {
  if (typeof window === 'undefined') return { ...DEFAULT_THEME_CONFIG };
  if (cachedThemeConfig !== null) {
    return { ...cachedThemeConfig };
  }
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (!raw) {
      cachedThemeConfig = { ...DEFAULT_THEME_CONFIG };
      return { ...cachedThemeConfig };
    }
    cachedThemeConfig = normalizeThemeConfig(JSON.parse(raw));
    return { ...cachedThemeConfig };
  } catch {
    cachedThemeConfig = { ...DEFAULT_THEME_CONFIG };
    return { ...cachedThemeConfig };
  }
}

export function saveThemeToStorage(config: UserThemeConfig): void {
  if (typeof window === 'undefined') return;
  const normalized = normalizeThemeConfig(config);
  cachedThemeConfig = normalized;
  pendingThemeConfig = normalized;
  ensureThemeFlushListeners();
  if (themeSaveTimer !== null) {
    clearTimeout(themeSaveTimer);
  }
  themeSaveTimer = setTimeout(() => {
    flushThemeStorageNow();
  }, THEME_SAVE_DEBOUNCE_MS);
}

export function clearThemeFromStorage(): void {
  if (themeSaveTimer !== null) {
    clearTimeout(themeSaveTimer);
    themeSaveTimer = null;
  }
  pendingThemeConfig = null;
  cachedThemeConfig = null;
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(THEME_STORAGE_KEY);
  } catch {}
}

export function encodeThemeCode(config: UserThemeConfig): string {
  const normalized = normalizeThemeConfig(config);
  const json = JSON.stringify(normalized);
  if (typeof window !== 'undefined' && typeof window.btoa === 'function') {
    const bytes = new TextEncoder().encode(json);
    let binary = '';
    bytes.forEach((byte) => {
      binary += String.fromCharCode(byte);
    });
    const b64 = window
      .btoa(binary)
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');
    return `ECHOLITH:${b64}`;
  }
  return json;
}

export function decodeThemeCode(input: string): UserThemeConfig | null {
  const trimmed = (input || '').trim();
  if (!trimmed) return null;

  try {
    let rawJson = trimmed;
    const upper = trimmed.toUpperCase();
    if (upper.startsWith('ECHOLITH:') || upper.startsWith('MNLTH:')) {
      const prefixLen = upper.startsWith('ECHOLITH:') ? 9 : 6;
      const token = trimmed.slice(prefixLen).trim().replace(/-/g, '+').replace(/_/g, '/');
      const padded = token + '='.repeat((4 - (token.length % 4)) % 4);
      const binary = window.atob(padded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      rawJson = new TextDecoder().decode(bytes);
    }

    const parsed = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }

    const obj = parsed as Record<string, unknown>;
    const hasThemeField =
      'accent' in obj || 'presetId' in obj || 'bgBase' in obj || 'bgSurface' in obj;
    if (!hasThemeField) return null;

    return normalizeThemeConfig({ ...parsed, presetId: obj.presetId || 'custom' });
  } catch {
    return null;
  }
}

/* ========================================================================= */
/*               Adaptive Cover Sync — Dominant Color Extractor              */
/* ========================================================================= */

const coverColorCache = new Map<string, DynamicColorOverride | null>();

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h /= 6;
  }

  return { h: h * 360, s, l };
}

function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;

  if (h < 60) {
    r = c;
    g = x;
  } else if (h < 120) {
    r = x;
    g = c;
  } else if (h < 180) {
    g = c;
    b = x;
  } else if (h < 240) {
    g = x;
    b = c;
  } else if (h < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }

  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

/**
 * Extract vivid primary & secondary accent colors from an album cover URL.
 * Gracefully caches results and returns null if CORS prevents canvas pixel read.
 */
export async function extractDominantCoverColors(
  coverUrl?: string | null
): Promise<DynamicColorOverride | null> {
  if (typeof window === 'undefined' || !coverUrl || !coverUrl.startsWith('http')) {
    return null;
  }

  if (coverColorCache.has(coverUrl)) {
    return coverColorCache.get(coverUrl) ?? null;
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';

    let settled = false;
    const finish = (result: DynamicColorOverride | null) => {
      if (settled) return;
      settled = true;
      if (coverColorCache.size >= 100) {
        const oldest = coverColorCache.keys().next().value;
        if (oldest) coverColorCache.delete(oldest);
      }
      coverColorCache.set(coverUrl, result);
      resolve(result);
    };

    const timer = setTimeout(() => finish(null), 4000);

    img.onload = () => {
      clearTimeout(timer);
      try {
        const size = 24;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          finish(null);
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);

        // Quantize hue into 18 buckets (20 deg each) weighted by vividness
        const buckets = Array.from({ length: 18 }, () => ({
          score: 0,
          hSum: 0,
          sSum: 0,
          lSum: 0,
          weightSum: 0,
        }));

        for (let i = 0; i < data.length; i += 4) {
          const alpha = data[i + 3];
          if (alpha < 128) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const { h, s, l } = rgbToHsl(r, g, b);

          // Skip muddy grays, near-blacks, and blown-out whites
          if (l < 0.16 || l > 0.88 || s < 0.24) continue;

          const vibrancy = s * (1 - Math.abs(l - 0.52) * 0.9);
          const idx = Math.floor(h / 20) % 18;
          const bucket = buckets[idx];
          bucket.score += vibrancy;
          bucket.hSum += h * vibrancy;
          bucket.sSum += s * vibrancy;
          bucket.lSum += l * vibrancy;
          bucket.weightSum += vibrancy;
        }

        const ranked = buckets
          .filter((b) => b.weightSum > 0)
          .sort((a, b) => b.score - a.score);

        if (ranked.length === 0) {
          finish(null);
          return;
        }

        const primary = ranked[0];
        const pH = primary.hSum / primary.weightSum;
        const pS = Math.min(0.95, Math.max(0.55, primary.sSum / primary.weightSum));
        const pL = Math.min(0.72, Math.max(0.52, primary.lSum / primary.weightSum));
        const accent = hslToHex(pH, pS, pL);

        const secondaryBucket = ranked[1];
        const accentSecondary = secondaryBucket
          ? hslToHex(
              secondaryBucket.hSum / secondaryBucket.weightSum,
              Math.min(0.9, Math.max(0.45, secondaryBucket.sSum / secondaryBucket.weightSum)),
              Math.min(0.74, Math.max(0.5, secondaryBucket.lSum / secondaryBucket.weightSum))
            )
          : hslToHex((pH + 38) % 360, Math.max(0.45, pS * 0.85), Math.min(0.72, pL + 0.06));

        finish({ accent, accentSecondary });
      } catch {
        // SecurityError when image host lacks CORS Allow-Origin
        finish(null);
      }
    };

    img.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };

    img.src = coverUrl;
  });
}

/**
 * Synchronous Zero-FOUC script injected into <head> in layout.tsx before hydration.
 */
export const THEME_ZERO_FOUC_SCRIPT = `(function(){try{var raw=localStorage.getItem('${THEME_STORAGE_KEY}');if(!raw)return;var c=JSON.parse(raw);if(!c||typeof c!=='object')return;function nh(h,f){if(typeof h!=='string')return f;var s=h.trim().toLowerCase();if(/^#[0-9a-f]{6}$/.test(s))return s;if(/^#[0-9a-f]{3}$/.test(s))return '#'+s[1]+s[1]+s[2]+s[2]+s[3]+s[3];return f;}function rgb(h){h=nh(h,'#ffffff').slice(1);return[parseInt(h.slice(0,2),16),parseInt(h.slice(2,4),16),parseInt(h.slice(4,6),16)];}var ac=nh(c.accent,'#ffffff'),sc=nh(c.accentSecondary,'#a1a1aa'),bg=nh(c.bgBase,'#000000'),sf=nh(c.bgSurface,'#080808');var gl=Math.max(0,Math.min(100,Number(c.borderGlow)||20))/100;var bl=Math.max(0,Math.min(24,Number(c.glassBlur)||24));var op=Math.max(40,Math.min(98,Number(c.glassOpacity)||82))/100;var ar=rgb(ac),sr=rgb(sc),sfr=rgb(sf),bgr=rgb(bg);var aRgb=ar.join(', '),sRgb=sr.join(', ');var lin=function(v){v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4);};var lum=0.2126*lin(ar[0])+0.7152*lin(ar[1])+0.0722*lin(ar[2]);var fg=((lum+0.05)/0.05)>=(1.05/(lum+0.05))?'#000000':'#ffffff';var rad=c.radius==='sharp'?{s:'2px',m:'4px',l:'6px',p:'4px'}:c.radius==='soft'?{s:'12px',m:'18px',l:'28px',p:'9999px'}:{s:'6px',m:'12px',l:'16px',p:'9999px'};var iw=ac==='#ffffff';var bs=iw?'rgba(255,255,255,'+(0.08+gl*0.1).toFixed(3)+')':'rgba('+aRgb+','+(0.1+gl*0.24).toFixed(3)+')';var ba='rgba('+aRgb+','+(0.28+gl*0.52).toFixed(3)+')';var gs=gl<=0?'none':'0 0 '+Math.round(6+gl*22)+'px rgba('+aRgb+','+(0.08+gl*0.42).toFixed(3)+')';var ag='none';if(c.ambientBg==='radial-glow')ag='radial-gradient(ellipse 80% 55% at 50% -5%, rgba('+aRgb+', 0.22), transparent 70%), radial-gradient(ellipse 60% 45% at 88% 92%, rgba('+sRgb+', 0.14), transparent 72%)';else if(c.ambientBg==='mesh')ag='radial-gradient(at 14% 18%, rgba('+aRgb+', 0.24) 0px, transparent 55%), radial-gradient(at 86% 14%, rgba('+sRgb+', 0.19) 0px, transparent 52%), radial-gradient(at 52% 90%, rgba('+aRgb+', 0.14) 0px, transparent 58%)';var st=document.documentElement.style;var vars={'--background':bg,'--bg-base':bg,'--bg-surface':sf,'--surface-1':sf,'--surface-glass':'rgba('+sfr.join(', ')+','+op.toFixed(2)+')','--surface-header':'rgba('+bgr.join(', ')+','+Math.min(0.96,Math.max(0.5,op+0.06)).toFixed(2)+')','--glass-blur':bl+'px','--glass-opacity':op.toFixed(2),'--accent':ac,'--accent-rgb':aRgb,'--accent-foreground':fg,'--accent-secondary':sc,'--accent-secondary-rgb':sRgb,'--border-glow':gl.toFixed(2),'--border-subtle':bs,'--border-active':ba,'--border-hover':ba,'--glow-shadow':gs,'--radius-sm':rad.s,'--radius-md':rad.m,'--radius-lg':rad.l,'--radius-pill':rad.p,'--ambient-gradient':ag};for(var k in vars)st.setProperty(k,vars[k]);document.documentElement.dataset.themePreset=c.presetId||'custom';document.documentElement.dataset.themeCompact=c.compactMode?'1':'0';var tm=document.querySelector('meta[name="theme-color"]');if(tm)tm.setAttribute('content',bg);}catch(e){}})();`;
