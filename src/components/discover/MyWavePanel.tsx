'use client';

import React from 'react';
import { Compass, Loader2, Moon, Play, RefreshCw, Repeat, Sparkles, Zap } from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import { useIsDesktopViewport } from '@/hooks/useClientEnv';
import type { GreetingKey, MixMode, ProviderTab } from './discoverHelpers';

interface MyWaveDesktopBarProps {
  greetingKey: GreetingKey;
  isOnline: boolean;
  activeTab: ProviderTab;
  searchQuery: string;
  lyricSearchMode: boolean;
  forYouStatusLabel: string;
  activeMixMode: MixMode;
  isLaunchingWave: boolean;
  isLoading: boolean;
  isForYouRefreshing: boolean;
  isMixLoading: boolean;
  forYouStale: boolean;
  onSelectMixMode: (mode: MixMode) => void;
  onPlayMyWaveOrMix: () => void;
  onOpenTasteMigration: () => void;
  onRefresh: () => void;
}

export const MyWaveDesktopBar: React.FC<MyWaveDesktopBarProps> = ({
  greetingKey,
  isOnline,
  activeTab,
  searchQuery,
  lyricSearchMode,
  forYouStatusLabel,
  activeMixMode,
  isLaunchingWave,
  isLoading,
  isForYouRefreshing,
  isMixLoading,
  forYouStale,
  onSelectMixMode,
  onPlayMyWaveOrMix,
  onOpenTasteMigration,
  onRefresh,
}) => {
  const { t } = useTranslation();
  const isDesktop = useIsDesktopViewport();
  if (!isDesktop) return null;

  return (
    <div
      data-desktop-greeting-bar="true"
      className="hidden md:flex items-center justify-between gap-3 pb-2 border-b border-white/[0.07]"
    >
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-9 h-9 rounded-xl bg-[var(--accent)]/15 border border-[var(--accent)]/35 flex items-center justify-center text-[var(--accent)] shrink-0">
          <Sparkles className="w-4 h-4" />
        </div>
        <div className="min-w-0">
          <h2 className="font-display font-extrabold text-lg text-white tracking-tight leading-tight truncate">
            {t(greetingKey)}
          </h2>
          <p className="text-xs font-mono text-white/70 truncate">
            {!isOnline
              ? t('header.offlineMode')
              : activeTab === 'foryou' && !searchQuery
              ? forYouStatusLabel
              : t('discover.heroTag')}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {activeMixMode !== 'wave' && activeTab === 'foryou' && !searchQuery && (
          <button
            type="button"
            onClick={() => onSelectMixMode('wave')}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-md)] text-xs font-mono bg-white/[0.06] hover:bg-white/[0.12] text-white/85 hover:text-white border border-[var(--border-subtle)] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span>{t('discover.backToMyWave')}</span>
          </button>
        )}

        <button
          type="button"
          data-desktop-my-wave-cta="true"
          onClick={onPlayMyWaveOrMix}
          disabled={isLaunchingWave || isMixLoading}
          className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-[var(--radius-md)] text-xs font-mono font-bold bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)] hover:opacity-90 active:scale-[0.98] transition-all whitespace-nowrap shrink-0 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-black"
          title={t('discover.playMyWaveTooltip')}
        >
          {isLaunchingWave ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Play className="w-3.5 h-3.5 fill-current" />
          )}
          <span>{t('discover.playMyWave')}</span>
        </button>

        <button
          type="button"
          onClick={onOpenTasteMigration}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-md)] text-xs font-mono bg-[var(--accent)]/14 hover:bg-[var(--accent)]/24 text-white border border-[var(--border-active)] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          <span>{t('discover.transferTasteBtn')}</span>
        </button>

        {activeTab === 'foryou' && !searchQuery && !lyricSearchMode && (
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading || isForYouRefreshing || isLaunchingWave || isMixLoading}
            className="relative flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-md)] text-xs font-mono bg-white/[0.05] hover:bg-white/[0.12] text-white/85 hover:text-white border border-white/[0.1] transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            title={t('discover.refreshMixTooltip')}
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${
                isLoading || isForYouRefreshing || isMixLoading ? 'animate-spin' : ''
              }`}
            />
            <span>{t('discover.refreshMix')}</span>
            {forYouStale && !isLoading && !isForYouRefreshing && activeMixMode === 'wave' && (
              <span
                className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shadow-[0_0_6px_var(--accent)] shrink-0"
                aria-hidden="true"
              />
            )}
          </button>
        )}
      </div>
    </div>
  );
};

interface AutoMixesStripProps {
  visible: boolean;
  activeMixMode: MixMode;
  onSelectMixMode: (mode: MixMode) => void;
}

export const AutoMixesStrip: React.FC<AutoMixesStripProps> = ({
  visible,
  activeMixMode,
  onSelectMixMode,
}) => {
  const { t } = useTranslation();
  if (!visible) return null;

  const mixes = [
    {
      id: 'discover' as const,
      title: t('discover.mixDiscoveryTitle'),
      desc: t('discover.mixDiscoveryDesc'),
      icon: Compass,
    },
    {
      id: 'repeat' as const,
      title: t('discover.mixRepeatTitle'),
      desc: t('discover.mixRepeatDesc'),
      icon: Repeat,
    },
    {
      id: 'night' as const,
      title: t('discover.mixNightTitle'),
      desc: t('discover.mixNightDesc'),
      icon: Moon,
    },
    {
      id: 'energy' as const,
      title: t('discover.mixEnergyTitle'),
      desc: t('discover.mixEnergyDesc'),
      icon: Zap,
    },
  ];

  return (
    <div className="pt-2 border-t border-white/[0.06] space-y-2">
      {activeMixMode !== 'wave' && (
        <div className="flex md:hidden items-center justify-end">
          <button
            type="button"
            onClick={() => onSelectMixMode('wave')}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-md)] text-xs font-mono bg-white/[0.06] hover:bg-white/[0.12] text-white/85 hover:text-white border border-[var(--border-subtle)] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span>{t('discover.backToMyWave')}</span>
          </button>
        </div>
      )}

      <div data-mobile-auto-mixes="true" className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {mixes.map((mix) => {
          const MixIcon = mix.icon;
          const isActive = activeMixMode === mix.id;
          return (
            <button
              key={mix.id}
              type="button"
              title={mix.desc}
              aria-label={`${mix.title}: ${mix.desc}`}
              onClick={() => onSelectMixMode(isActive ? 'wave' : mix.id)}
              className={`flex items-center gap-2 min-h-[44px] px-2.5 py-2 rounded-[var(--radius-md)] border text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                isActive
                  ? 'bg-[var(--accent)]/18 border-[var(--accent)] shadow-[var(--glow-shadow)]'
                  : 'bg-white/[0.03] border-[var(--border-subtle)] hover:bg-white/[0.07] hover:border-[var(--border-active)]'
              }`}
            >
              <div
                className={`p-1.5 rounded-[var(--radius-sm)] shrink-0 ${
                  isActive
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)]'
                    : 'bg-white/[0.06] text-[var(--accent)]'
                }`}
              >
                <MixIcon className="w-3.5 h-3.5" />
              </div>
              <span className="min-w-0 text-xs font-sans font-bold text-white leading-tight">
                {mix.title}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
