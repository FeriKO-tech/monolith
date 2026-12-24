'use client';

import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  Compass,
  Search,
  Sparkles,
  ListMusic,
  Library,
  Loader2,
} from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import { MiniEqualizer } from '@/components/ui/MiniEqualizer';
import { triggerHaptic } from '@/lib/haptics';
import { useTranslation } from '@/lib/i18n';

export const MobileNav: React.FC = () => {
  const {
    activePage,
    setActivePage,
    isPlaying,
    currentTrack,
    radioContext,
    forYouTracks,
    isLaunchingMyWave,
    toggleMyWave,
  } = useMonolithStore(
    useShallow((s) => ({
      activePage: s.activePage,
      setActivePage: s.setActivePage,
      isPlaying: s.isPlaying,
      currentTrack: s.currentTrack,
      radioContext: s.radioContext,
      forYouTracks: s.forYouTracks,
      isLaunchingMyWave: s.isLaunchingMyWave,
      toggleMyWave: s.toggleMyWave,
    }))
  );
  const { t } = useTranslation();

  const isWavePlaying = Boolean(
    isPlaying &&
      currentTrack &&
      (radioContext?.isActive || forYouTracks.some((tr) => tr.id === currentTrack.id))
  );

  const handleGoHome = () => {
    triggerHaptic('light');
    setActivePage('discover');
    if (typeof document !== 'undefined') {
      const mainEl = document.querySelector('main');
      mainEl?.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleGoSearch = () => {
    triggerHaptic('light');
    if (typeof window !== 'undefined') {
      try {
        sessionStorage.setItem('monolith_focus_search_pending', '1');
      } catch {}
    }
    if (activePage !== 'discover') {
      setActivePage('discover');
    }
    requestAnimationFrame(() => {
      window.dispatchEvent(new CustomEvent('monolith-focus-search'));
    });
  };

  const handleToggleWave = () => {
    triggerHaptic('medium');
    void toggleMyWave();
  };

  return (
    <nav
      aria-label="Mobile Navigation"
      style={{ transform: 'translateZ(0)', willChange: 'transform' }}
      className="md:hidden fixed bottom-0 inset-x-0 z-40 glass-panel border-0 border-t border-[var(--border-subtle)] hover:border-[var(--border-subtle)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] select-none overflow-visible"
    >
      <div className="grid grid-cols-5 items-end h-14 px-1 overflow-visible">
        {/* 1. Home */}
        <button
          type="button"
          onClick={handleGoHome}
          className={`flex flex-col items-center justify-center h-full gap-1 transition-colors relative rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
            activePage === 'discover' ? 'text-[var(--accent)]' : 'text-white/70 hover:text-white'
          }`}
        >
          {activePage === 'discover' && (
            <span
              className="absolute top-0 w-7 h-0.5 bg-[var(--accent)] rounded-full"
              style={{ boxShadow: '0 0 8px var(--accent)' }}
            />
          )}
          <Compass className="w-4 h-4" strokeWidth={activePage === 'discover' ? 2.1 : 1.6} />
          <span className="text-xs font-sans font-medium leading-none tracking-tight max-w-full">
            {t('nav.homeShort')}
          </span>
        </button>

        {/* 2. Search */}
        <button
          type="button"
          onClick={handleGoSearch}
          className="flex flex-col items-center justify-center h-full min-h-[44px] min-w-[44px] gap-1 transition-colors relative text-white/70 hover:text-white active:text-[var(--accent)] rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <Search className="w-4 h-4" strokeWidth={1.7} />
          <span className="text-xs font-sans font-medium leading-none tracking-tight max-w-full">
            {t('nav.searchShort')}
          </span>
        </button>

        {/* 3. Center Raised Glowing "My Wave" Button */}
        <button
          type="button"
          onClick={handleToggleWave}
          disabled={isLaunchingMyWave}
          aria-label={t('discover.mobileWaveTitle')}
          className="relative flex flex-col items-center justify-end h-full min-h-[44px] min-w-[44px] pb-1.5 group rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <span
            className={`absolute -top-5 w-[52px] h-[52px] rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] ring-[3px] ring-[var(--bg-base)] flex items-center justify-center transition-transform duration-150 group-active:scale-90 ${
              isWavePlaying
                ? 'shadow-[0_0_28px_rgba(var(--accent-rgb),0.78)]'
                : 'shadow-[0_0_20px_rgba(var(--accent-rgb),0.5)]'
            }`}
          >
            {isLaunchingMyWave ? (
              <Loader2 className="w-5 h-5 animate-spin" />
            ) : isWavePlaying ? (
              <MiniEqualizer isPlaying />
            ) : (
              <Sparkles className="w-5 h-5" strokeWidth={2.2} />
            )}
          </span>
          <span className="text-xs font-sans font-bold leading-none tracking-tight text-[var(--accent)] max-w-full">
            {t('nav.waveShort')}
          </span>
        </button>

        {/* 4. Playlists */}
        <button
          type="button"
          onClick={() => {
            if (activePage !== 'playlists') triggerHaptic('light');
            setActivePage('playlists');
          }}
          className={`flex flex-col items-center justify-center h-full min-h-[44px] min-w-[44px] gap-1 transition-colors relative rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
            activePage === 'playlists' ? 'text-[var(--accent)]' : 'text-white/70 hover:text-white'
          }`}
        >
          {activePage === 'playlists' && (
            <span
              className="absolute top-0 w-7 h-0.5 bg-[var(--accent)] rounded-full"
              style={{ boxShadow: '0 0 8px var(--accent)' }}
            />
          )}
          <ListMusic className="w-4 h-4" strokeWidth={activePage === 'playlists' ? 2.1 : 1.6} />
          <span className="text-xs font-sans font-medium leading-none tracking-tight max-w-full">
            {t('nav.playlists')}
          </span>
        </button>

        {/* 5. Library */}
        <button
          type="button"
          onClick={() => {
            if (activePage !== 'library') triggerHaptic('light');
            setActivePage('library');
          }}
          className={`flex flex-col items-center justify-center h-full min-h-[44px] min-w-[44px] gap-1 transition-colors relative rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
            activePage === 'library' ? 'text-[var(--accent)]' : 'text-white/70 hover:text-white'
          }`}
        >
          {activePage === 'library' && (
            <span
              className="absolute top-0 w-7 h-0.5 bg-[var(--accent)] rounded-full"
              style={{ boxShadow: '0 0 8px var(--accent)' }}
            />
          )}
          <Library className="w-4 h-4" strokeWidth={activePage === 'library' ? 2.1 : 1.6} />
          <span className="text-xs font-sans font-medium leading-none tracking-tight max-w-full">
            {t('nav.library')}
          </span>
        </button>
      </div>
    </nav>
  );
};

export default MobileNav;
