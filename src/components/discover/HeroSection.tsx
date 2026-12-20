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
  HardDriveDownload,
  Download,
  Sparkles,
  ArrowRight,
} from 'lucide-react';
import { useMonolithStore, TrackItem } from '@/lib/store';
import { hasCalibratedTasteProfile } from '@/lib/tasteEngine';
import { resolveApiUrl } from '@/lib/streamNode';
import { searchAudiusDirect } from '@/lib/directProviders';
import { AudioVisualizer } from '@/components/visualizer/AudioVisualizer';
import { MiniEqualizer } from '@/components/ui/MiniEqualizer';
import { triggerHaptic } from '@/lib/haptics';
import { isDesktopApp } from '@/lib/platform';
import { useTranslation } from '@/lib/i18n';

export const HeroSection: React.FC = () => {
  const {
    library,
    discoverFeedTracks,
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
    playTrack,
    toggleMyWave,
    setTasteMigrationOpen,
    setActivePage,
    setLibraryFilterTab,
    setCommandPaletteOpen,
    isTheaterMode,
    isOnline,
  } = useMonolithStore(
    useShallow((s) => ({
      library: s.library,
      discoverFeedTracks: s.discoverFeedTracks,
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
      playTrack: s.playTrack,
      toggleMyWave: s.toggleMyWave,
      setTasteMigrationOpen: s.setTasteMigrationOpen,
      setActivePage: s.setActivePage,
      setLibraryFilterTab: s.setLibraryFilterTab,
      setCommandPaletteOpen: s.setCommandPaletteOpen,
      isTheaterMode: s.isTheaterMode,
      isOnline: s.isOnline,
    }))
  );
  const { t } = useTranslation();
  const [isLaunching, setIsLaunching] = useState(false);
  const [isDesktopShell, setIsDesktopShell] = useState(false);
  const [tasteCalibrated, setTasteCalibrated] = useState(true);
  const [greetingKey, setGreetingKey] = useState<
    'discover.greetingMorning' | 'discover.greetingAfternoon' | 'discover.greetingEvening' | 'discover.greetingNight'
  >('discover.greetingEvening');

  const playlistsTrackCount = useMemo(
    () => playlists.reduce((sum, pl) => sum + (pl.tracks?.length || 0), 0),
    [playlists]
  );

  useEffect(() => {
    const syncCalibrated = () => {
      setTasteCalibrated(
        hasCalibratedTasteProfile({
          likedIds,
          followedArtistsCount: followedArtists.length,
          playlistsTrackCount,
        })
      );
    };
    syncCalibrated();
    window.addEventListener('monolith-taste-updated', syncCalibrated);
    return () => window.removeEventListener('monolith-taste-updated', syncCalibrated);
  }, [likedIds, followedArtists.length, playlistsTrackCount]);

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

  useEffect(() => {
    setIsDesktopShell(isDesktopApp());
    const hour = new Date().getHours();
    if (hour >= 5 && hour < 12) setGreetingKey('discover.greetingMorning');
    else if (hour >= 12 && hour < 18) setGreetingKey('discover.greetingAfternoon');
    else if (hour >= 18 && hour < 23) setGreetingKey('discover.greetingEvening');
    else setGreetingKey('discover.greetingNight');
  }, []);

  const handleStartRadio = async () => {
    if (isLaunching) return;

    const liveFeed = discoverFeedTracks.length > 0 ? discoverFeedTracks : forYouTracks;
    if (liveFeed.length > 0) {
      await playTrack(liveFeed[0], 0, liveFeed);
      return;
    }

    setIsLaunching(true);
    try {
      let tracks: TrackItem[] = [];
      if (isOnline) {
        try {
          const res = await fetch(resolveApiUrl('/api/music/search?provider=youtube'));
          if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data?.tracks)) {
              tracks = data.tracks;
            }
          }
        } catch {}
        if (tracks.length === 0) {
          tracks = await searchAudiusDirect(undefined, 12);
        }
      }

      if (tracks.length > 0) {
        await playTrack(tracks[0], 0, tracks);
      } else if (library.length > 0) {
        await playTrack(library[0], 0, library);
      } else {
        setActivePage('discover');
        setCommandPaletteOpen(true);
      }
    } catch (err) {
      console.warn('[HERO LAUNCH ERROR]', err);
      if (library.length > 0) {
        await playTrack(library[0], 0, library);
      } else {
        setActivePage('discover');
        setCommandPaletteOpen(true);
      }
    } finally {
      setIsLaunching(false);
    }
  };

  return (
    <>
      {/* MOBILE SIGNATURE "MY WAVE" HERO CARD (< md, compact ~155px obsidian glass with accent aura) */}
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
            <div className="inline-flex items-center gap-1.5 text-[9px] font-mono uppercase tracking-[0.2em] text-[var(--accent)] font-bold">
              <Sparkles className="w-3 h-3 shrink-0" />
              <span>ECHOLITH WAVE</span>
            </div>
            <h1 className="font-display font-black text-xl text-white tracking-tight leading-tight truncate">
              {t('discover.mobileWaveTitle')}
            </h1>
            <p className="text-[11px] font-mono text-white/65 truncate">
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
          className="relative z-10 w-full h-11 rounded-2xl bg-[var(--accent)] text-[var(--accent-foreground)] font-display font-extrabold text-sm tracking-tight shadow-[var(--glow-shadow)] flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-75"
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
            className="relative z-10 w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/[0.06] active:bg-white/[0.12] border border-[var(--border-active)]/60 text-[11px] font-mono text-white/90 transition-colors"
          >
            <span className="flex items-center gap-1.5 min-w-0 truncate">
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span className="truncate">{t('discover.mobileEmptyTasteNudge')}</span>
            </span>
            <ArrowRight className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          </button>
        )}

        {/* 3 Compact Glass Action Chips */}
        <div className="relative z-10 grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              setTasteMigrationOpen(true);
            }}
            className="flex items-center justify-center gap-1.5 h-9 px-2 rounded-xl bg-white/[0.05] active:bg-white/[0.12] border border-white/[0.09] text-[10px] font-mono font-semibold text-white/85 truncate transition-colors"
          >
            <Sparkles className="w-3 h-3 text-[var(--accent)] shrink-0" />
            <span className="truncate">{t('discover.mobileChipTransferTaste')}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              setActivePage('sonic-radar');
            }}
            className="flex items-center justify-center gap-1.5 h-9 px-2 rounded-xl bg-white/[0.05] active:bg-white/[0.12] border border-white/[0.09] text-[10px] font-mono font-semibold text-white/85 truncate transition-colors"
          >
            <Activity className="w-3 h-3 text-[var(--accent)] shrink-0" />
            <span className="truncate">{t('discover.mobileChipRadar')}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              setLibraryFilterTab('offline');
              setActivePage('library');
            }}
            className={`flex items-center justify-center gap-1.5 h-9 px-2 rounded-xl border text-[10px] font-mono font-semibold truncate transition-colors ${
              !isOnline
                ? 'bg-amber-500/15 border-amber-400/40 text-amber-200'
                : 'bg-white/[0.05] active:bg-white/[0.12] border-white/[0.09] text-white/85'
            }`}
          >
            {!isOnline ? (
              <WifiOff className="w-3 h-3 shrink-0" />
            ) : (
              <Download className="w-3 h-3 text-[var(--accent)] shrink-0" />
            )}
            <span className="truncate">{t('discover.mobileChipOffline')}</span>
          </button>
        </div>
      </div>

      {/* DESKTOP NATIVE DASHBOARD BAR (>= md inside .exe) OR WEB HERO (>= md in browser) */}
      {isDesktopShell ? (
        <div
          data-desktop-dashboard-hero="true"
          className="hidden md:flex relative w-full min-h-[86px] rounded-[var(--radius-lg)] border border-white/[0.08] px-6 py-4 items-center justify-between gap-4 select-none overflow-hidden"
          style={{
            background:
              'linear-gradient(120deg, rgba(var(--accent-rgb), 0.12) 0%, var(--surface-2) 48%, var(--bg-base) 100%)',
          }}
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-11 h-11 rounded-xl bg-[var(--accent)]/15 border border-[var(--accent)]/30 flex items-center justify-center text-[var(--accent)] shrink-0">
              <Radio className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h1 className="font-display font-black text-xl lg:text-2xl tracking-tight text-white leading-tight truncate">
                {t(greetingKey)}
              </h1>
              <p className="text-[11px] font-mono text-white/45 tracking-wider uppercase truncate mt-0.5">
                {isOnline ? t('discover.heroTag') : t('header.offlineMode')}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
            <button
              type="button"
              onClick={() => void handleStartRadio()}
              disabled={isLaunching}
              className="flex items-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 transition-all active:scale-[0.98] shadow-[var(--glow-shadow)] disabled:opacity-70 whitespace-nowrap"
            >
              {isLaunching ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-foreground)]" />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current" />
              )}
              <span>
                {isLaunching ? t('discover.connectingStream') : t('discover.mobileWaveTitle')}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActivePage('sonic-radar')}
              className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] hover:border-white/[0.18] text-white/85 hover:text-white text-xs font-medium transition-colors whitespace-nowrap"
            >
              <Activity className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>{t('nav.sonicRadar')}</span>
            </button>

            <button
              type="button"
              onClick={() => setActivePage('local-drop')}
              className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] hover:border-white/[0.18] text-white/85 hover:text-white text-xs font-medium transition-colors whitespace-nowrap"
            >
              <HardDriveDownload className="w-3.5 h-3.5 text-white/70" />
              <span>{t('nav.localDrop')}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setLibraryFilterTab('offline');
                setActivePage('library');
              }}
              className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] hover:border-white/[0.18] text-white/85 hover:text-white text-xs font-medium transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-white/70" />
              <span>{t('discover.desktopOfflineVault')}</span>
            </button>
          </div>
        </div>
      ) : (
      <div
        className="hidden md:flex relative w-full min-h-[240px] sm:h-80 rounded-[var(--radius-lg)] overflow-hidden border border-[var(--border-subtle)] shadow-2xl flex-col justify-between p-5 sm:p-10 select-none gap-4 transition-colors duration-500"
        style={{
          background: 'linear-gradient(to bottom, var(--surface-2), var(--bg-base))',
        }}
      >
      {/* Background Audio Visualizer (unmounted in TheaterMode so only 1 WebGL context exists) */}
      <div className="absolute inset-0 pointer-events-none opacity-25">
        {!isTheaterMode && <AudioVisualizer />}
      </div>

      {/* Subtle Noise / Radial Vignette */}
      <div className="absolute inset-0 bg-radial from-transparent via-black/40 to-black/80 pointer-events-none" />

      {/* Top Meta Tag */}
      <div className="relative z-10 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1 rounded-[var(--radius-pill)] text-[9px] sm:text-[10px] font-mono tracking-widest uppercase bg-[var(--bg-surface)]/90 text-white/90 border border-[var(--border-subtle)]">
            <Radio
              className={`w-3 h-3 ${isTheaterMode ? '' : 'animate-pulse'}`}
              style={{ color: 'var(--accent)' }}
            />
            <span>{t('discover.heroTag')}</span>
          </span>
        </div>

        <span className="font-mono text-xs text-white/40 hidden sm:inline-block">
          REV 2.5 // OLED PURE NOIR
        </span>
      </div>

      {/* Centerpiece Audio-Reactive Typography */}
      <div className="relative z-10 space-y-1.5 sm:space-y-2 min-w-0 max-w-full overflow-hidden">
        <h1 className="font-display text-[clamp(1.85rem,9vw,3.75rem)] md:text-7xl font-black tracking-[0.06em] md:tracking-tight text-white leading-none max-w-full overflow-hidden">
          ECHOLITH
        </h1>
        <p className="text-white/60 text-xs sm:text-base max-w-lg font-medium">
          {t('discover.heroDescription')}
        </p>
      </div>

      {/* Bottom Action Strip */}
      <div className="relative z-10 flex flex-wrap items-center gap-2 sm:gap-3 pt-1">
        <button
          onClick={handleStartRadio}
          disabled={isLaunching}
          className="flex items-center gap-2 px-4 sm:px-5 py-2 sm:py-2.5 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 transition-all hover:scale-105 shadow-[var(--glow-shadow)] disabled:opacity-70 shrink-0 whitespace-nowrap"
        >
          {isLaunching ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-foreground)]" />
          ) : (
            <Play className="w-3.5 h-3.5 fill-current" />
          )}
          <span>{isLaunching ? t('discover.connectingStream') : t('discover.quickLaunch')}</span>
        </button>

        <button
          onClick={() => setActivePage('sonic-radar')}
          className="flex items-center gap-2 px-3.5 sm:px-4 py-2 sm:py-2.5 rounded-[var(--radius-md)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-white text-xs font-medium transition-colors shrink-0 whitespace-nowrap"
        >
          <Activity className="w-3.5 h-3.5" />
          <span>{t('nav.sonicRadar')}</span>
        </button>
      </div>
      </div>
      )}
    </>
  );
};

export default HeroSection;
