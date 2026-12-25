// ECHOLITH - UI Navigation, Modals, Edge Visualizer, Theme Studio & Locale Slice
import { applyLocaleToDocument, ensureLocaleLoaded, normalizeLocale } from '../../i18n/core';
import { saveSettingsToStorage } from '../../storage';
import { scheduleCloudSyncLazy as scheduleCloudSync } from '../cloudBridge';
import {
  applyThemeToDocument,
  decodeThemeCode,
  DEFAULT_THEME_CONFIG,
  getPresetById,
  normalizeThemeConfig,
  saveThemeToStorage,
} from '../../themeEngine';
import type {
  EdgeVisualizerStyle,
  MonolithSliceCreator,
  UiSlice,
  UserThemeConfig,
} from '../types';

export const createUiSlice: MonolithSliceCreator<UiSlice> = (set, get) => ({
  activePage: 'discover',
  artistTarget: null,
  albumTargetId: null,
  entityHistory: [],
  libraryFilterTab: 'all',
  rightPanel: null,
  sidebarCollapsed: false,
  commandPaletteOpen: false,
  isMonochromeCover: true,
  tracksLoaded: false,
  isPulseModalOpen: false,
  isShortcutsModalOpen: false,
  isGuideModalOpen: false,
  isTasteMigrationOpen: false,
  guideTopicId: null,
  isAdminModalOpen: false,
  isShareCardModalOpen: false,
  isCarModeOpen: false,
  edgeModeOpen: false,
  edgeColorMode: 'accent',
  edgeCustomColor: '#a855f7',
  edgeStyle: 'aurora',
  edgeThickness: 2,
  edgeAndroidLockscreen: false,
  shareCardLinesSnapshot: null,
  locale: 'en',
  themeConfig: { ...DEFAULT_THEME_CONFIG },
  dynamicCoverColors: null,
  isThemeStudioOpen: false,

  setLocale: (locale) => {
    const safeLocale = normalizeLocale(locale);
    if (safeLocale !== 'en') {
      void ensureLocaleLoaded(safeLocale);
    }
    set({ locale: safeLocale });
    applyLocaleToDocument(safeLocale);
    saveSettingsToStorage({ locale: safeLocale });
    scheduleCloudSync();
  },

  setThemeStudioOpen: (open) => set({ isThemeStudioOpen: open }),

  setThemeConfig: (patch) => {
    const prev = get().themeConfig;
    const visualKeys: (keyof UserThemeConfig)[] = [
      'accent',
      'accentSecondary',
      'bgBase',
      'bgSurface',
      'borderGlow',
      'glassBlur',
      'glassOpacity',
      'radius',
      'ambientBg',
    ];
    const hasVisualPatch = visualKeys.some((k) => k in patch);
    const next = normalizeThemeConfig({
      ...prev,
      ...patch,
      presetId: patch.presetId ?? (hasVisualPatch ? 'custom' : prev.presetId),
    });
    const nextDynamic = next.adaptiveCover ? get().dynamicCoverColors : null;
    set({
      themeConfig: next,
      ...(next.adaptiveCover ? {} : { dynamicCoverColors: null }),
    });
    saveThemeToStorage(next);
    applyThemeToDocument(next, nextDynamic);
    scheduleCloudSync();
  },

  applyThemePreset: (presetId) => {
    const preset = getPresetById(presetId);
    if (!preset) return;
    const prev = get().themeConfig;
    const next = normalizeThemeConfig({
      ...preset.config,
      compactMode: prev.compactMode,
      adaptiveCover: false,
    });
    set({ themeConfig: next, dynamicCoverColors: null });
    saveThemeToStorage(next);
    applyThemeToDocument(next, null);
    scheduleCloudSync();
  },

  resetThemeToDefault: () => {
    const next = { ...DEFAULT_THEME_CONFIG };
    set({ themeConfig: next, dynamicCoverColors: null });
    saveThemeToStorage(next);
    applyThemeToDocument(next, null);
    scheduleCloudSync();
  },

  importThemeFromCode: (code) => {
    const decoded = decodeThemeCode(code);
    if (!decoded) return false;
    set({ themeConfig: decoded, dynamicCoverColors: null });
    saveThemeToStorage(decoded);
    applyThemeToDocument(decoded, null);
    scheduleCloudSync();
    return true;
  },

  setDynamicCoverColors: (colors) => {
    const prev = get().dynamicCoverColors;
    if (prev === null && colors === null) return;
    if (
      prev &&
      colors &&
      prev.accent === colors.accent &&
      prev.accentSecondary === colors.accentSecondary
    ) {
      return;
    }
    set({ dynamicCoverColors: colors });
    const cfg = get().themeConfig;
    applyThemeToDocument(cfg, cfg.adaptiveCover ? colors : null);
  },

  setLibraryFilterTab: (tab) => set({ libraryFilterTab: tab }),

  setTasteMigrationOpen: (open) => set({ isTasteMigrationOpen: open }),

  setActivePage: (page) =>
    set({
      activePage: page,
      ...(page !== 'artist' && page !== 'album' ? { entityHistory: [] } : {}),
    }),

  openArtistPage: (target) => {
    const cleanName = target.name?.trim();
    const cleanId = target.id?.trim();
    const cleanUrl = target.artistUrl?.trim();
    if (!cleanName && !cleanId && !cleanUrl) return;
    set((s) => ({
      entityHistory: [
        ...s.entityHistory.slice(-19),
        {
          page: s.activePage,
          artistTarget: s.artistTarget,
          albumTargetId: s.albumTargetId,
        },
      ],
      activePage: 'artist',
      artistTarget: {
        id: cleanId || undefined,
        name: cleanName || undefined,
        source: target.source || undefined,
        artistUrl: cleanUrl || undefined,
      },
    }));
  },

  openAlbumPage: (albumId) => {
    const cleanId = albumId?.trim();
    if (!cleanId) return;
    set((s) => ({
      entityHistory: [
        ...s.entityHistory.slice(-19),
        {
          page: s.activePage,
          artistTarget: s.artistTarget,
          albumTargetId: s.albumTargetId,
        },
      ],
      activePage: 'album',
      albumTargetId: cleanId,
    }));
  },

  goBackFromEntityPage: () =>
    set((s) => {
      if (s.entityHistory.length === 0) {
        return { activePage: 'discover', artistTarget: null, albumTargetId: null };
      }
      const nextHistory = [...s.entityHistory];
      const prev = nextHistory.pop()!;
      return {
        entityHistory: nextHistory,
        activePage: prev.page,
        artistTarget: prev.artistTarget,
        albumTargetId: prev.albumTargetId,
      };
    }),

  setAdminModalOpen: (open) => set({ isAdminModalOpen: open }),
  setRightPanel: (panel) => set({ rightPanel: panel }),
  toggleRightPanel: (panel) =>
    set((s) => ({ rightPanel: s.rightPanel === panel ? null : panel })),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),

  setMonochromeCover: (mono) => {
    set({ isMonochromeCover: mono });
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('monochrome-covers', mono);
    }
    saveSettingsToStorage({ isMonochromeCover: mono });
  },

  setTracksLoaded: (loaded) => set({ tracksLoaded: loaded }),
  setPulseModalOpen: (open) => set({ isPulseModalOpen: open }),
  setShortcutsModalOpen: (open) => set({ isShortcutsModalOpen: open }),
  setGuideModalOpen: (open) =>
    set((s) => ({
      isGuideModalOpen: open,
      guideTopicId: open ? s.guideTopicId : null,
    })),
  openGuideTopic: (topicId) =>
    set({
      guideTopicId: topicId,
      isGuideModalOpen: true,
    }),
  setShareCardModalOpen: (open, presetLines) =>
    set({
      isShareCardModalOpen: open,
      shareCardLinesSnapshot: open ? presetLines ?? null : null,
    }),
  setCarModeOpen: (open) => set({ isCarModeOpen: open }),
  setEdgeModeOpen: (open) => set({ edgeModeOpen: open }),

  setEdgeColorMode: (mode) => {
    if (mode !== 'accent' && mode !== 'cover' && mode !== 'custom') return;
    set({ edgeColorMode: mode });
    saveSettingsToStorage({ edgeColorMode: mode });
  },

  setEdgeCustomColor: (color) => {
    const trimmed = typeof color === 'string' ? color.trim().toLowerCase() : '';
    if (!/^#[0-9a-f]{6}$/.test(trimmed)) return;
    set({ edgeCustomColor: trimmed });
    saveSettingsToStorage({ edgeCustomColor: trimmed });
  },

  setEdgeStyle: (style) => {
    const normalized: EdgeVisualizerStyle | null =
      style === 'aurora' || style === 'bars' || style === 'wave'
        ? style
        : (style as string) === 'pulse'
        ? 'aurora'
        : null;
    if (!normalized) return;
    set({ edgeStyle: normalized });
    saveSettingsToStorage({ edgeStyle: normalized });
  },

  setEdgeThickness: (thickness) => {
    if (typeof thickness !== 'number' || !Number.isFinite(thickness)) return;
    const clamped = Math.round(Math.max(1, Math.min(3, thickness)) * 10) / 10;
    set({ edgeThickness: clamped });
    saveSettingsToStorage({ edgeThickness: clamped });
  },

  setEdgeAndroidLockscreen: (enabled) => {
    const next = Boolean(enabled);
    set({ edgeAndroidLockscreen: next });
    saveSettingsToStorage({ edgeAndroidLockscreen: next });
  },
});
