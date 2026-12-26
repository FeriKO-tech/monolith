'use client';

import React from 'react';
import {
  Waves,
  BarChart2,
  Orbit,
  Box,
  Radio,
  Globe,
  X,
  ChevronLeft,
  ChevronRight,
  Smartphone,
  RefreshCw,
  Shield,
} from 'lucide-react';
import type { VisualizerMode } from '@/lib/store';
import { LOCALE_BUTTON_LABELS, SUPPORTED_LOCALES, type Locale, type useTranslation } from '@/lib/i18n';
import { triggerManualUpdateCheck } from '@/lib/appUpdater';

export interface MobileMenuSettingsViewProps {
  t: ReturnType<typeof useTranslation>['t'];
  locale: Locale;
  setLocale: (loc: Locale) => void;
  visualizerMode: VisualizerMode;
  setVisualizerMode: (mode: VisualizerMode) => void;
  nodeDotClass: string;
  nodeStatusText: string;
  isCheckingUpdates: boolean;
  appVersionLabel: string;
  isAuthenticated: boolean;
  isNative: boolean;
  onBack: () => void;
  onClose: () => void;
  onOpenScrobble: () => void;
  onOpenNode: () => void;
  onOpenGuide: () => void;
  onOpenAuth: () => void;
  onOpenInstall: () => void;
}

export const MobileMenuSettingsView: React.FC<MobileMenuSettingsViewProps> = ({
  t,
  locale,
  setLocale,
  visualizerMode,
  setVisualizerMode,
  nodeDotClass,
  nodeStatusText,
  isCheckingUpdates,
  appVersionLabel,
  isAuthenticated,
  isNative,
  onBack,
  onClose,
  onOpenScrobble,
  onOpenNode,
  onOpenGuide,
  onOpenAuth,
  onOpenInstall,
}) => {
  const visualizerModes: {
    id: VisualizerMode;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'wave', label: t('theater.waveMode'), icon: Waves },
    { id: 'bars', label: t('theater.barsMode'), icon: BarChart2 },
    { id: 'particles', label: t('theater.meshMode'), icon: Orbit },
    { id: 'monolith3d', label: t('theater.mode3d'), icon: Box },
  ];

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/[0.08]">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1 px-2 py-1 -ml-2 rounded-lg text-xs font-mono text-white/80 hover:text-white active:bg-white/[0.08] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <ChevronLeft className="w-4 h-4 shrink-0" />
          <span>{t('common.back')}</span>
        </button>

        <span className="font-display font-bold text-xs tracking-wide uppercase text-white">
          {t('header.settingsLabel')}
        </span>

        <button
          type="button"
          onClick={onClose}
          className="p-1.5 -mr-1 rounded-lg text-white/70 hover:text-white active:bg-white/[0.08] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          aria-label={t('common.close')}
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex items-center justify-between px-3 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08]">
        <span className="flex items-center gap-2.5 text-white/85">
          <Globe className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <span className="font-mono text-xs uppercase tracking-wider">
            {t('sidebar.language')}
          </span>
        </span>
        <div className="flex items-center p-0.5 rounded-lg bg-black/55 border border-white/[0.09] gap-0.5">
          {SUPPORTED_LOCALES.map((loc) => {
            const active = locale === loc;
            return (
              <button
                key={loc}
                type="button"
                onClick={() => setLocale(loc)}
                className={`px-2.5 py-1 rounded-md font-mono text-xs font-bold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                  active
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                    : 'text-white/75 hover:text-white'
                }`}
              >
                {LOCALE_BUTTON_LABELS[loc]}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08]">
        <span className="flex items-center gap-2.5 text-white/85 min-w-0">
          <Waves className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <span className="font-mono text-xs uppercase tracking-wider truncate">
            {t('guide.visualizerLabel')}
          </span>
        </span>
        <div className="flex items-center p-0.5 rounded-full bg-black/55 border border-[var(--border-subtle)] gap-0.5 shrink-0">
          {visualizerModes.map((mode) => {
            const Icon = mode.icon;
            const isSelected =
              visualizerMode === mode.id ||
              (mode.id === 'particles' && visualizerMode === 'mesh');
            return (
              <button
                key={mode.id}
                type="button"
                onClick={() => setVisualizerMode(mode.id)}
                title={mode.label}
                aria-label={mode.label}
                className={`w-8 h-8 flex items-center justify-center rounded-full transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                  isSelected
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                    : 'text-white/70 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4" />
              </button>
            );
          })}
        </div>
      </div>

      <button
        type="button"
        onClick={() => {
          onClose();
          onOpenScrobble();
        }}
        className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08] active:bg-white/[0.08] text-xs font-medium text-white/90 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <Radio className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <span className="truncate">{t('scrobble.navLabel')}</span>
        </span>
        <ChevronRight className="w-4 h-4 text-white/65 shrink-0" />
      </button>

      <button
        type="button"
        onClick={() => {
          onClose();
          onOpenNode();
        }}
        className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08] active:bg-white/[0.08] text-white/90 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${nodeDotClass}`} />
          <span className="font-mono text-xs uppercase tracking-wider truncate">
            {t('header.nodePrefix')}: {nodeStatusText}
          </span>
        </span>
        <ChevronRight className="w-4 h-4 text-white/65 shrink-0" />
      </button>

      <button
        type="button"
        disabled={isCheckingUpdates}
        onClick={() => {
          void triggerManualUpdateCheck().then((res) => {
            if (res.status === 'update-available' || res.status === 'web-update-available') {
              onClose();
            }
          });
        }}
        className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08] active:bg-white/[0.08] text-xs font-medium text-white/90 transition-colors disabled:opacity-65 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <RefreshCw
            className={`w-4 h-4 text-[var(--accent)] shrink-0 ${
              isCheckingUpdates ? 'animate-spin' : ''
            }`}
          />
          <span className="truncate">
            {isCheckingUpdates ? t('update.checkingStatus') : t('update.checkUpdatesBtn')}
          </span>
        </span>
        <span className="font-mono text-xs text-white/70 shrink-0">{appVersionLabel}</span>
      </button>

      <button
        type="button"
        onClick={() => {
          onClose();
          onOpenGuide();
        }}
        className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl bg-[var(--accent)]/10 border border-[var(--border-active)] active:bg-[var(--accent)]/18 text-xs font-medium text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <svg
            viewBox="0 0 24 24"
            className="w-4 h-4 text-[var(--accent)] shrink-0"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M7.5 4h9l2 2.5v11l-2 2.5h-9l-2-2.5v-11L7.5 4Z"
              stroke="currentColor"
              strokeWidth="1.8"
            />
            <path
              d="M9.5 10.5v2.5M14.5 10.5v2.5M9.5 15.5h5"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
          </svg>
          <span className="truncate font-semibold">{t('guide.navLabel')}</span>
        </span>
        <ChevronRight className="w-4 h-4 text-[var(--accent)] shrink-0" />
      </button>

      {isAuthenticated && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onOpenAuth();
          }}
          className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08] active:bg-white/[0.08] text-xs font-medium text-white/90 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <span className="flex items-center gap-2.5 min-w-0">
            <Shield className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <span className="truncate">{t('auth.accountMenuBtn')}</span>
          </span>
          <ChevronRight className="w-4 h-4 text-white/65 shrink-0" />
        </button>
      )}

      {!isNative && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onOpenInstall();
          }}
          title={t('install.appsTooltip')}
          className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08] active:bg-white/[0.08] text-xs font-medium text-white/90 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <span className="flex items-center gap-2.5 min-w-0">
            <Smartphone className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <span className="truncate">{t('install.appsBtn')}</span>
          </span>
          <ChevronRight className="w-4 h-4 text-white/65 shrink-0" />
        </button>
      )}
    </div>
  );
};
