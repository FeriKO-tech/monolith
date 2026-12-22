'use client';

import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  X,
  Palette,
  Sliders,
  Sparkles,
  Check,
  Copy,
  Upload,
  RotateCcw,
  Layers,
  Image as ImageIcon,
  Crown,
  Lock,
} from 'lucide-react';
import { useMonolithStore, hasSupporterPerks } from '@/lib/store';
import {
  THEME_PRESETS,
  ThemeAmbientBg,
  ThemeRadiusPreset,
  encodeThemeCode,
  getContrastForeground,
  normalizeHex,
} from '@/lib/themeEngine';
import { useTranslation } from '@/lib/i18n';
import { MonolitikHelpButton } from '@/components/onboarding/MonolitikHelpButton';

type StudioTab = 'presets' | 'colors' | 'surfaces';

const ACCENT_SWATCHES = [
  '#ffffff',
  '#a855f7',
  '#38bdf8',
  '#f43f5e',
  '#10b981',
  '#f59e0b',
  '#ec4899',
  '#818cf8',
];

const BG_SWATCHES = ['#000000', '#05030a', '#02060d', '#080204', '#020704', '#09090b'];
const SURFACE_SWATCHES = ['#080808', '#0d0816', '#07101c', '#12060a', '#06120b', '#120d06'];

interface ColorFieldProps {
  label: string;
  value: string;
  swatches: string[];
  onChange: (hex: string) => void;
  colorPickerAria: string;
  hexValueAria: string;
}

const ColorField: React.FC<ColorFieldProps> = ({
  label,
  value,
  swatches,
  onChange,
  colorPickerAria,
  hexValueAria,
}) => {
  const [editing, setEditing] = useState<{ base: string; text: string } | null>(null);
  const draft = editing && editing.base === value ? editing.text : value;

  const handleTextChange = (raw: string) => {
    const trimmed = raw.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
      const normalized = trimmed.toLowerCase();
      setEditing({ base: normalized, text: raw });
      onChange(normalized);
      return;
    }
    setEditing({ base: value, text: raw });
  };

  const handleBlur = () => {
    const normalized = normalizeHex(draft, value);
    setEditing(null);
    if (normalized !== value) {
      onChange(normalized);
    }
  };

  return (
    <div className="p-3 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-mono uppercase tracking-wider text-white/75">
          {label}
        </span>
        <div className="flex items-center gap-2">
          <input
            type="color"
            value={value}
            onChange={(e) => onChange(e.target.value.toLowerCase())}
            aria-label={colorPickerAria}
            className="w-7 h-7 rounded-[var(--radius-sm)] bg-transparent border border-white/20 cursor-pointer p-0 overflow-hidden"
          />
          <input
            type="text"
            value={draft}
            onChange={(e) => handleTextChange(e.target.value)}
            onBlur={handleBlur}
            maxLength={7}
            spellCheck={false}
            aria-label={hexValueAria}
            className="w-20 px-2 py-1 rounded-[var(--radius-sm)] bg-black/60 border border-[var(--border-subtle)] text-xs font-mono text-white focus:outline-none focus:border-[var(--border-active)] uppercase"
          />
        </div>
      </div>

      <div className="flex items-center gap-1.5 flex-wrap">
        {swatches.map((hex) => {
          const selected = value.toLowerCase() === hex.toLowerCase();
          return (
            <button
              key={hex}
              type="button"
              onClick={() => onChange(hex)}
              title={hex}
              className={`w-5 h-5 rounded-full border transition-transform hover:scale-110 ${
                selected ? 'border-white scale-110 ring-1 ring-white/50' : 'border-white/20'
              }`}
              style={{ backgroundColor: hex }}
            />
          );
        })}
      </div>
    </div>
  );
};

export const ThemeStudioModal: React.FC = () => {
  const { t } = useTranslation();
  const {
    isThemeStudioOpen,
    setThemeStudioOpen,
    themeConfig,
    dynamicCoverColors,
    setThemeConfig,
    applyThemePreset,
    resetThemeToDefault,
    importThemeFromCode,
    isMonochromeCover,
    setMonochromeCover,
    supporterTier,
  } = useMonolithStore(
    useShallow((s) => ({
      isThemeStudioOpen: s.isThemeStudioOpen,
      setThemeStudioOpen: s.setThemeStudioOpen,
      themeConfig: s.themeConfig,
      dynamicCoverColors: s.dynamicCoverColors,
      setThemeConfig: s.setThemeConfig,
      applyThemePreset: s.applyThemePreset,
      resetThemeToDefault: s.resetThemeToDefault,
      importThemeFromCode: s.importThemeFromCode,
      isMonochromeCover: s.isMonochromeCover,
      setMonochromeCover: s.setMonochromeCover,
      supporterTier: s.supporterTier,
    }))
  );

  const [activeTab, setActiveTab] = useState<StudioTab>('presets');
  const [copiedCode, setCopiedCode] = useState(false);
  const [showImportBox, setShowImportBox] = useState(false);
  const [importInput, setImportInput] = useState('');
  const [importStatus, setImportStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  useEffect(() => {
    if (!isThemeStudioOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setThemeStudioOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isThemeStudioOpen, setThemeStudioOpen]);

  const handleCopyCode = async () => {
    const code = encodeThemeCode(themeConfig);
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      setShowImportBox(true);
      setImportInput(code);
      setImportStatus({ ok: true, msg: t('theme.codeReadyMsg') });
    }
  };

  const handleImportSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const ok = importThemeFromCode(importInput);
    if (ok) {
      setImportInput('');
      setImportStatus({ ok: true, msg: t('theme.themeAppliedMsg') });
      setTimeout(() => {
        setImportStatus(null);
        setShowImportBox(false);
      }, 1400);
    } else {
      setImportStatus({ ok: false, msg: t('theme.invalidThemeCodeMsg') });
    }
  };

  const isMobileViewport = typeof window !== 'undefined' && window.innerWidth < 768;

  return (
    <AnimatePresence>
      {isThemeStudioOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => setThemeStudioOpen(false)}
          className="fixed inset-0 z-[75] bg-black/65 md:bg-black/30 flex items-end md:items-stretch justify-center md:justify-end select-none"
        >
          <motion.aside
            data-mobile-sheet="true"
            initial={isMobileViewport ? { y: '100%' } : { x: '100%' }}
            animate={isMobileViewport ? { y: 0 } : { x: 0 }}
            exit={isMobileViewport ? { y: '100%' } : { x: '100%' }}
            transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full md:max-w-[400px] max-h-[90dvh] md:max-h-none md:h-full rounded-t-[24px] md:rounded-none glass-panel border-0 border-t md:border-t-0 md:border-l border-[var(--border-active)] md:border-[var(--border-subtle)] hover:border-[var(--border-subtle)] shadow-2xl flex flex-col overflow-hidden"
          >
            {/* Mobile Sheet Handle */}
            <div className="md:hidden flex justify-center pt-2.5 pb-0.5 shrink-0" aria-hidden="true">
              <div className="w-10 h-1 rounded-full bg-white/20" />
            </div>

            {/* Header */}
            <div className="px-5 py-3.5 md:py-4 border-b border-[var(--border-subtle)] flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-7 h-7 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shadow-[var(--glow-shadow)] shrink-0">
                  <Palette className="w-3.5 h-3.5" />
                </div>
                <div className="min-w-0">
                  <h2 className="font-display font-black text-sm tracking-tight text-white truncate">
                    {t('theme.title')}
                  </h2>
                  <p className="text-xs font-mono uppercase tracking-wider text-white/65 truncate">
                    {t('theme.subtitlePrefix')} {'//'} {themeConfig.presetId.replace('-', ' ')}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <MonolitikHelpButton topicId="theme-studio" />
                <button
                  type="button"
                  onClick={() => setThemeStudioOpen(false)}
                  className="p-1.5 rounded-[var(--radius-sm)] text-white/70 hover:text-white hover:bg-white/[0.08] transition-colors"
                  aria-label={t('theme.closeAria')}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Studio Tabs */}
            <div className="px-5 pt-3 pb-2 border-b border-[var(--border-subtle)] flex items-center gap-1.5 shrink-0">
              {(
                [
                  { id: 'presets' as const, label: t('theme.tabPresets'), icon: Sparkles },
                  { id: 'colors' as const, label: t('theme.tabColors'), icon: Palette },
                  { id: 'surfaces' as const, label: t('theme.tabSurfaces'), icon: Layers },
                ]
              ).map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`flex-1 flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-[var(--radius-md)] text-xs font-mono uppercase tracking-wider transition-all border ${
                      isActive
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] font-bold shadow-[var(--glow-shadow)]'
                        : 'bg-white/[0.03] text-white/60 border-[var(--border-subtle)] hover:text-white hover:bg-white/[0.07]'
                    }`}
                  >
                    <Icon className="w-3 h-3 shrink-0" />
                    <span className="truncate">{tab.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-4 space-y-4">
              {activeTab === 'presets' && (() => {
                const unlocked = hasSupporterPerks(supporterTier);
                const freePresets = THEME_PRESETS.filter((p) => !p.supporterOnly);
                const supporterPresets = THEME_PRESETS.filter((p) => p.supporterOnly);

                const renderPresetCard = (preset: (typeof THEME_PRESETS)[number]) => {
                  const isSelected = themeConfig.presetId === preset.id;
                  const isLocked = Boolean(preset.supporterOnly && !unlocked);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        if (isLocked) {
                          setThemeStudioOpen(false);
                          useMonolithStore.getState().setSupportModalOpen(true);
                          return;
                        }
                        applyThemePreset(preset.id);
                      }}
                      className={`text-left p-3 rounded-[var(--radius-md)] border transition-all relative overflow-hidden group ${
                        isSelected
                          ? 'border-[var(--accent)] shadow-[var(--glow-shadow)]'
                          : isLocked
                          ? 'border-amber-400/25 hover:border-amber-400/55 opacity-90'
                          : 'border-[var(--border-subtle)] hover:border-[var(--border-active)]'
                      }`}
                      style={{ backgroundColor: preset.config.bgBase }}
                    >
                      {/* Mini Preview Surface Bar */}
                      <div
                        className="p-2 rounded-[var(--radius-sm)] border border-white/10 mb-2.5 flex items-center justify-between"
                        style={{ backgroundColor: preset.config.bgSurface }}
                      >
                        <div className="flex items-center gap-1.5">
                          <span
                            className="w-3.5 h-3.5 rounded-full border border-white/20"
                            style={{
                              backgroundColor: preset.config.accent,
                              boxShadow: `0 0 8px ${preset.config.accent}`,
                            }}
                          />
                          <span
                            className="w-2.5 h-2.5 rounded-full opacity-90"
                            style={{ backgroundColor: preset.config.accentSecondary }}
                          />
                        </div>
                        {isLocked ? (
                          <Lock className="w-3 h-3 text-amber-300/90" />
                        ) : (
                          <span
                            className="h-1.5 w-8 rounded-full"
                            style={{ backgroundColor: preset.config.accent }}
                          />
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-1">
                        <span className="font-display font-bold text-xs text-white truncate">
                          {preset.name}
                        </span>
                        {isSelected ? (
                          <span
                            className="w-4 h-4 rounded-full flex items-center justify-center shrink-0"
                            style={{
                              backgroundColor: preset.config.accent,
                              color: getContrastForeground(preset.config.accent),
                            }}
                          >
                            <Check className="w-2.5 h-2.5" />
                          </span>
                        ) : preset.supporterOnly ? (
                          <Crown className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        ) : null}
                      </div>
                      <p className="text-xs font-mono text-white/65 truncate mt-0.5">
                        {preset.tagline}
                      </p>
                    </button>
                  );
                };

                return (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 gap-2.5">
                      {freePresets.map(renderPresetCard)}
                    </div>

                    {supporterPresets.length > 0 && (
                      <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 text-xs font-mono uppercase tracking-widest text-amber-300/90 font-bold">
                            <Crown className="w-3 h-3" />
                            <span>{t('support.supporterThemesHeading')}</span>
                          </span>
                          {!unlocked && (
                            <button
                              type="button"
                              onClick={() => {
                                setThemeStudioOpen(false);
                                useMonolithStore.getState().setSupportModalOpen(true);
                              }}
                              className="text-xs font-mono text-[var(--accent)] hover:underline"
                            >
                              {t('support.unlockPerksLink')}
                            </button>
                          )}
                        </div>
                        <div className="grid grid-cols-2 gap-2.5">
                          {supporterPresets.map(renderPresetCard)}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {activeTab === 'colors' && (
                <div className="space-y-3">
                  {/* Adaptive Cover Sync Toggle */}
                  <div className="p-3.5 rounded-[var(--radius-md)] bg-white/[0.04] border border-[var(--border-subtle)] space-y-2">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 min-w-0">
                        <ImageIcon className="w-4 h-4 text-[var(--accent)] shrink-0" />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-white">
                            {t('theme.adaptiveCoverTitle')}
                          </div>
                          <div className="text-xs font-mono text-white/65">
                            {t('theme.adaptiveCoverDesc')}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={themeConfig.adaptiveCover}
                        onClick={() =>
                          setThemeConfig({ adaptiveCover: !themeConfig.adaptiveCover })
                        }
                        className={`w-10 h-5 rounded-full transition-colors p-0.5 shrink-0 ${
                          themeConfig.adaptiveCover ? 'bg-[var(--accent)]' : 'bg-white/15'
                        }`}
                      >
                        <div
                          className={`w-4 h-4 rounded-full transition-transform ${
                            themeConfig.adaptiveCover
                              ? 'translate-x-5 bg-[var(--accent-foreground)]'
                              : 'translate-x-0 bg-white'
                          }`}
                        />
                      </button>
                    </div>

                    {themeConfig.adaptiveCover && (
                      <div className="pt-2 border-t border-white/[0.06] flex items-center justify-between text-xs font-mono text-white/70">
                        <span>
                          {dynamicCoverColors
                            ? t('theme.livePaletteActive')
                            : t('theme.awaitingPalette')}
                        </span>
                        {dynamicCoverColors && (
                          <div className="flex items-center gap-1">
                            <span
                              className="w-3 h-3 rounded-full border border-white/25"
                              style={{ backgroundColor: dynamicCoverColors.accent }}
                            />
                            <span
                              className="w-3 h-3 rounded-full border border-white/25"
                              style={{ backgroundColor: dynamicCoverColors.accentSecondary }}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Classic Monochrome Cover Filter Toggle */}
                  <div className="px-3.5 py-2.5 rounded-[var(--radius-md)] bg-white/[0.025] border border-[var(--border-subtle)] flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-medium text-white">
                        {t('theme.monochromeFilterTitle')}
                      </div>
                      <div className="text-xs font-mono text-white/65">
                        {isMonochromeCover ? t('theme.monochromeNoirDesc') : t('theme.monochromeRgbDesc')}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setMonochromeCover(!isMonochromeCover)}
                      className="px-2.5 py-1 rounded-[var(--radius-sm)] text-xs font-mono uppercase bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] text-white"
                    >
                      {isMonochromeCover ? t('theme.bwBadge') : t('theme.rgbBadge')}
                    </button>
                  </div>

                  <ColorField
                    label={t('theme.colorAccent')}
                    value={themeConfig.accent}
                    swatches={ACCENT_SWATCHES}
                    onChange={(hex) => setThemeConfig({ accent: hex })}
                    colorPickerAria={t('theme.colorPickerAria', { label: t('theme.colorAccent') })}
                    hexValueAria={t('theme.hexValueAria', { label: t('theme.colorAccent') })}
                  />
                  <ColorField
                    label={t('theme.colorSecondaryGlow')}
                    value={themeConfig.accentSecondary}
                    swatches={ACCENT_SWATCHES}
                    onChange={(hex) => setThemeConfig({ accentSecondary: hex })}
                    colorPickerAria={t('theme.colorPickerAria', { label: t('theme.colorSecondaryGlow') })}
                    hexValueAria={t('theme.hexValueAria', { label: t('theme.colorSecondaryGlow') })}
                  />
                  <ColorField
                    label={t('theme.colorBaseBg')}
                    value={themeConfig.bgBase}
                    swatches={BG_SWATCHES}
                    onChange={(hex) => setThemeConfig({ bgBase: hex })}
                    colorPickerAria={t('theme.colorPickerAria', { label: t('theme.colorBaseBg') })}
                    hexValueAria={t('theme.hexValueAria', { label: t('theme.colorBaseBg') })}
                  />
                  <ColorField
                    label={t('theme.colorSurface')}
                    value={themeConfig.bgSurface}
                    swatches={SURFACE_SWATCHES}
                    onChange={(hex) => setThemeConfig({ bgSurface: hex })}
                    colorPickerAria={t('theme.colorPickerAria', { label: t('theme.colorSurface') })}
                    hexValueAria={t('theme.hexValueAria', { label: t('theme.colorSurface') })}
                  />
                </div>
              )}

              {activeTab === 'surfaces' && (
                <div className="space-y-4">
                  {/* Corner Radius */}
                  <div className="p-3.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-mono uppercase tracking-wider text-white/75">
                        {t('theme.cornerGeometry')}
                      </span>
                      <span className="text-xs font-mono text-white/65 uppercase">
                        {themeConfig.radius === 'sharp'
                          ? t('theme.radiusSharp')
                          : themeConfig.radius === 'balanced'
                          ? t('theme.radiusBalanced')
                          : t('theme.radiusSoft')}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          { id: 'sharp' as ThemeRadiusPreset, label: t('theme.radiusSharp') },
                          { id: 'balanced' as ThemeRadiusPreset, label: t('theme.radiusBalanced') },
                          { id: 'soft' as ThemeRadiusPreset, label: t('theme.radiusSoft') },
                        ]
                      ).map((r) => {
                        const active = themeConfig.radius === r.id;
                        return (
                          <button
                            key={r.id}
                            type="button"
                            onClick={() => setThemeConfig({ radius: r.id })}
                            className={`py-2 px-2.5 rounded-[var(--radius-sm)] text-xs font-mono uppercase border transition-all ${
                              active
                                ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] font-bold shadow-[var(--glow-shadow)]'
                                : 'bg-white/[0.03] text-white/60 border-[var(--border-subtle)] hover:text-white'
                            }`}
                          >
                            {r.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Sliders */}
                  <div className="p-3.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] space-y-4">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs font-mono">
                        <span className="text-white/75 uppercase">{t('theme.glassBlur')}</span>
                        <span className="text-white">{themeConfig.glassBlur} px</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={24}
                        step={1}
                        value={themeConfig.glassBlur}
                        onChange={(e) =>
                          setThemeConfig({ glassBlur: Number(e.target.value) })
                        }
                        className="w-full"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs font-mono">
                        <span className="text-white/75 uppercase">{t('theme.surfaceOpacity')}</span>
                        <span className="text-white">{themeConfig.glassOpacity}%</span>
                      </div>
                      <input
                        type="range"
                        min={40}
                        max={98}
                        step={1}
                        value={themeConfig.glassOpacity}
                        onChange={(e) =>
                          setThemeConfig({ glassOpacity: Number(e.target.value) })
                        }
                        className="w-full"
                      />
                      {themeConfig.glassBlur > 0 && themeConfig.glassOpacity > 88 && (
                        <div className="flex items-center justify-between gap-2 pt-1 text-xs font-mono text-amber-300/90">
                          <span>{t('theme.highOpacityHint')}</span>
                          <button
                            type="button"
                            onClick={() => setThemeConfig({ glassOpacity: 76 })}
                            className="px-2 py-0.5 rounded bg-amber-400/15 hover:bg-amber-400/25 border border-amber-400/35 text-amber-200 shrink-0 transition-colors"
                          >
                            {t('theme.set76Btn')}
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs font-mono">
                        <span className="text-white/75 uppercase">{t('theme.borderGlow')}</span>
                        <span className="text-white">{themeConfig.borderGlow}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={1}
                        value={themeConfig.borderGlow}
                        onChange={(e) =>
                          setThemeConfig({ borderGlow: Number(e.target.value) })
                        }
                        className="w-full"
                      />
                    </div>
                  </div>

                  {/* Ambient Background */}
                  <div className="p-3.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-mono uppercase tracking-wider text-white/75">
                        {t('theme.ambientBackground')}
                      </span>
                      <span className="text-xs font-mono text-white/65 uppercase">
                        {themeConfig.ambientBg === 'none'
                          ? t('theme.ambientNone')
                          : themeConfig.ambientBg === 'radial-glow'
                          ? t('theme.ambientRadial')
                          : t('theme.ambientMesh')}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          { id: 'none', label: t('theme.ambientNone') },
                          { id: 'radial-glow', label: t('theme.ambientRadial') },
                          { id: 'mesh', label: t('theme.ambientMesh') },
                        ] as { id: ThemeAmbientBg; label: string }[]
                      ).map((opt) => {
                        const active = themeConfig.ambientBg === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setThemeConfig({ ambientBg: opt.id })}
                            className={`py-2 px-2 rounded-[var(--radius-sm)] text-xs font-mono uppercase border transition-all ${
                              active
                                ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] font-bold shadow-[var(--glow-shadow)]'
                                : 'bg-white/[0.03] text-white/60 border-[var(--border-subtle)] hover:text-white'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Compact Table Toggle */}
                  <div className="p-3.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Sliders className="w-4 h-4 text-[var(--accent)] shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white">
                          {t('theme.compactTableTitle')}
                        </div>
                        <div className="text-xs font-mono text-white/65">
                          {t('theme.compactTableDesc')}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={themeConfig.compactMode}
                      onClick={() =>
                        setThemeConfig({ compactMode: !themeConfig.compactMode })
                      }
                      className={`w-10 h-5 rounded-full transition-colors p-0.5 shrink-0 ${
                        themeConfig.compactMode ? 'bg-[var(--accent)]' : 'bg-white/15'
                      }`}
                    >
                      <div
                        className={`w-4 h-4 rounded-full transition-transform ${
                          themeConfig.compactMode
                            ? 'translate-x-5 bg-[var(--accent-foreground)]'
                            : 'translate-x-0 bg-white'
                        }`}
                      />
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Footer Actions */}
            <div className="px-5 py-3.5 pb-[calc(1rem+env(safe-area-inset-bottom))] md:pb-3.5 border-t border-[var(--border-subtle)] bg-black/35 space-y-2.5 shrink-0">
              {showImportBox && (
                <form onSubmit={handleImportSubmit} className="space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={importInput}
                      onChange={(e) => {
                        setImportInput(e.target.value);
                        setImportStatus(null);
                      }}
                      placeholder={t('theme.pastePlaceholder')}
                      className="flex-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-black/60 border border-[var(--border-subtle)] text-xs font-mono text-white placeholder-white/65 focus:outline-none focus:border-[var(--border-active)]"
                    />
                    <button
                      type="submit"
                      className="px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold"
                    >
                      {t('theme.applyBtn')}
                    </button>
                  </div>
                  {importStatus && (
                    <div
                      className={`text-xs font-mono ${
                        importStatus.ok ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {importStatus.msg}
                    </div>
                  )}
                </form>
              )}

              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={handleCopyCode}
                  className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-[var(--radius-sm)] bg-white/[0.05] hover:bg-white/[0.1] border border-[var(--border-subtle)] text-xs font-mono text-white/85 transition-colors"
                >
                  {copiedCode ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-400" />
                      <span>{t('theme.copiedBtn')}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>{t('theme.copyCodeBtn')}</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowImportBox((prev) => !prev);
                    setImportStatus(null);
                  }}
                  className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-[var(--radius-sm)] bg-white/[0.05] hover:bg-white/[0.1] border border-[var(--border-subtle)] text-xs font-mono text-white/85 transition-colors"
                >
                  <Upload className="w-3 h-3" />
                  <span>{t('theme.importCodeBtn')}</span>
                </button>

                <button
                  type="button"
                  onClick={resetThemeToDefault}
                  className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-[var(--radius-sm)] bg-white/[0.04] hover:bg-white/[0.1] border border-[var(--border-subtle)] text-xs font-mono text-white/65 hover:text-white transition-colors"
                  title={t('theme.resetTooltip')}
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>{t('theme.resetBtn')}</span>
                </button>
              </div>
            </div>
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default ThemeStudioModal;
