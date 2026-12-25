'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  Play,
  Pause,
  Activity,
  Radio,
  Loader2,
  WifiOff,
  Download,
  Sparkles,
  ArrowRight,
} from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import { hasCalibratedTasteProfile } from '@/lib/tasteEngine';
import { MiniEqualizer } from '@/components/ui/MiniEqualizer';
import { triggerHaptic } from '@/lib/haptics';
import { useTranslation } from '@/lib/i18n';
import { useIsDesktopViewport } from '@/hooks/useClientEnv';

/**
 * Mobile-only (< md) signature "My Wave" hero card.
 * Desktop (>= md) consolidates greeting, single My Wave CTA, and search into DiscoverSearch
 * so there are zero duplicate actions and the first music shelf fits inside 1366x768.
 */
export const HeroSection: React.FC = () => {
  const {
    forYouTracks,
    forYouBasedOn,
    forYouColdStart,
    currentTrack,
    isPlaying,
    radioContext,
    isLaunchingMyWave,
    likedIds,
    followedArtists,
    playlists,
    toggleMyWave,
    setTasteMigrationOpen,
    setActivePage,
    setLibraryFilterTab,
    isOnline,
  } = useMonolithStore(
    useShallow((s) => ({
      forYouTracks: s.forYouTracks,
      forYouBasedOn: s.forYouBasedOn,
      forYouColdStart: s.forYouColdStart,
      currentTrack: s.currentTrack,
      isPlaying: s.isPlaying,
      radioContext: s.radioContext,
      isLaunchingMyWave: s.isLaunchingMyWave,
      likedIds: s.likedIds,
      followedArtists: s.followedArtists,
      playlists: s.playlists,
      toggleMyWave: s.toggleMyWave,
      setTasteMigrationOpen: s.setTasteMigrationOpen,
      setActivePage: s.setActivePage,
      setLibraryFilterTab: s.setLibraryFilterTab,
      isOnline: s.isOnline,
    }))
  );
  const { t } = useTranslation();
  const isDesktop = useIsDesktopViewport();
  const [tasteRevision, setTasteRevision] = useState(0);

  const playlistsTrackCount = useMemo(
    () => playlists.reduce((sum, pl) => sum + (pl.tracks?.length || 0), 0),
    [playlists]
  );

  useEffect(() => {
    const onTasteUpdated = () => setTasteRevision((v) => v + 1);
    window.addEventListener('monolith-taste-updated', onTasteUpdated);
    return () => window.removeEventListener('monolith-taste-updated', onTasteUpdated);
  }, []);

  const tasteCalibrated = useMemo(() => {
    void tasteRevision;
    if (typeof window === 'undefined') return true;
    return hasCalibratedTasteProfile({
      likedIds,
      followedArtistsCount: followedArtists.length,
      playlistsTrackCount,
    });
  }, [likedIds, followedArtists.length, playlistsTrackCount, tasteRevision]);

  const isWavePlaying = Boolean(
    isPlaying &&
      currentTrack &&
      (radioContext?.isActive || forYouTracks.some((tr) => tr.id === currentTrack.id))
  );

  const mobileWaveSubtitle = !isOnline
    ? t('header.offlineMode')
    : !forYouColdStart && forYouBasedOn.length > 0
    ? t('discover.mobileWaveBasedOn', { artists: forYouBasedOn.slice(0, 3).join(', ') })
    : t('discover.mobileWaveAutoSub');

  const showEmptyTasteNudge = isOnline && !tasteCalibrated && forYouBasedOn.length === 0;

  if (isDesktop) return null;

  return (
    <div
      data-mobile-quick-hero="true"
      className="md:hidden relative w-full rounded-2xl border border-[var(--border-active)]/75 p-4 select-none overflow-hidden shadow-[0_14px_38px_rgba(0,0,0,0.65)] space-y-3"
      style={{
        background:
          'radial-gradient(circle at 18% 12%, rgba(var(--accent-rgb), 0.28) 0%, rgba(var(--accent-rgb), 0.08) 38%, rgba(10, 10, 16, 0.96) 78%)',
      }}
    >
      {/* Subtle animated aura glow while My Wave is playing */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute -top-12 -right-12 w-40 h-40 rounded-full blur-3xl transition-opacity duration-700 ${
          isWavePlaying ? 'opacity-45 animate-pulse' : 'opacity-20'
        }`}
        style={{ background: 'var(--accent)' }}
      />

      {/* Top Header: Wave Badge + Title + Subtitle */}
      <div className="relative z-10 flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="inline-flex items-center gap-1.5 text-xs font-mono uppercase tracking-[0.16em] text-[var(--accent)] font-bold">
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            <span>ECHOLITH WAVE</span>
          </div>
          <h1 className="font-display font-black text-xl text-white tracking-tight leading-tight">
            {t('discover.mobileWaveTitle')}
          </h1>
          <p className="text-sm font-mono text-white/75 leading-snug line-clamp-2">
            {mobileWaveSubtitle}
          </p>
        </div>

        <div className="shrink-0 w-10 h-10 rounded-full bg-[var(--accent)]/15 border border-[var(--accent)]/40 flex items-center justify-center text-[var(--accent)]">
          {isWavePlaying ? (
            <MiniEqualizer isPlaying />
          ) : (
            <Radio className="w-4 h-4" />
          )}
        </div>
      </div>

      {/* Primary Pill CTA: Play / Pause My Wave */}
      <button
        type="button"
        onClick={() => {
          triggerHaptic('medium');
          void toggleMyWave();
        }}
        disabled={isLaunchingMyWave}
        className="relative z-10 w-full min-h-[44px] rounded-2xl bg-[var(--accent)] text-[var(--accent-foreground)] font-display font-extrabold text-sm tracking-tight shadow-[var(--glow-shadow)] flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-black"
      >
        {isLaunchingMyWave ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>{t('discover.mobileWaveLaunching')}</span>
          </>
        ) : isWavePlaying ? (
          <>
            <Pause className="w-4 h-4 fill-current" />
            <span>{t('discover.mobileWavePlaying')}</span>
          </>
        ) : (
          <>
            <Play className="w-4 h-4 fill-current" />
            <span>{t('discover.mobileWaveTitle')}</span>
          </>
        )}
      </button>

      {/* Empty-Taste Newcomer Nudge (direct 1-tap Taste Migration) */}
      {showEmptyTasteNudge && (
        <button
          type="button"
          onClick={() => {
            triggerHaptic('light');
            setTasteMigrationOpen(true);
          }}
          className="relative z-10 w-full min-h-[44px] flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/[0.06] active:bg-white/[0.12] border border-[var(--border-active)]/60 text-xs font-mono text-white/90 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <span className="flex items-center gap-2 min-w-0 text-left">
            <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span className="leading-snug">{t('discover.mobileEmptyTasteNudge')}</span>
          </span>
          <ArrowRight className="w-4 h-4 text-[var(--accent)] shrink-0" />
        </button>
      )}

      {/* 2-Column Glass Action Chips (44px+ touch targets, 12px text, zero ellipsis at 360px in EN/RU/UK) */}
      <div data-mobile-hero-chips="true" className="relative z-10 grid grid-cols-2 gap-2">
        <button
          type="button"
          data-mobile-hero-chip="import-taste"
          onClick={() => {
            triggerHaptic('light');
            setTasteMigrationOpen(true);
          }}
          className="col-span-2 flex items-center justify-center gap-2 min-h-[44px] px-3 py-2 rounded-xl bg-white/[0.05] active:bg-white/[0.12] border border-white/[0.1] text-xs font-mono font-semibold text-white/90 whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          <span>{t('discover.mobileChipTransferTaste')}</span>
        </button>

        <button
          type="button"
          data-mobile-hero-chip="sonic-radar"
          onClick={() => {
            triggerHaptic('light');
            setActivePage('sonic-radar');
          }}
          className="flex items-center justify-center gap-1.5 min-h-[44px] px-2.5 py-2 rounded-xl bg-white/[0.05] active:bg-white/[0.12] border border-white/[0.1] text-xs font-mono font-semibold text-white/90 whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <Activity className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          <span>{t('discover.mobileChipRadar')}</span>
        </button>

        <button
          type="button"
          data-mobile-hero-chip="offline"
          onClick={() => {
            triggerHaptic('light');
            setLibraryFilterTab('offline');
            setActivePage('library');
          }}
          className={`flex items-center justify-center gap-1.5 min-h-[44px] px-2.5 py-2 rounded-xl border text-xs font-mono font-semibold whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
            !isOnline
              ? 'bg-amber-500/15 border-amber-400/40 text-amber-200'
              : 'bg-white/[0.05] active:bg-white/[0.12] border-white/[0.1] text-white/90'
          }`}
        >
          {!isOnline ? (
            <WifiOff className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <Download className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          )}
          <span>{t('discover.mobileChipOffline')}</span>
        </button>
      </div>
    </div>
  );
};

export default HeroSection;
