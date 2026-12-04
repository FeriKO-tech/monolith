'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  X,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Heart,
  ThumbsDown,
  Sparkles,
  WifiOff,
  Radio,
  Car,
  Sun,
} from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import audioEngine from '@/lib/audioEngine';
import { CoverArt } from '@/components/ui/CoverArt';
import { formatTime } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';

interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', listener: () => void) => void;
  removeEventListener?: (type: 'release', listener: () => void) => void;
}

interface CarModeScrubberProps {
  trackId: string | null;
  trackBuffer?: AudioBuffer;
  duration: number;
  seekAriaLabel: string;
}

const CarModeScrubber: React.FC<CarModeScrubberProps> = React.memo(
  ({ trackId, trackBuffer, duration, seekAriaLabel }) => {
    const wholeSec = useMonolithStore((s) => Math.floor(s.currentTime || 0));
    const setCurrentTime = useMonolithStore((s) => s.setCurrentTime);

    const safeTime = Math.min(duration || wholeSec, Math.max(0, wholeSec));

    const handleSeek = (nextSec: number) => {
      if (!trackId) return;
      audioEngine.seek(nextSec, trackBuffer);
      setCurrentTime(nextSec);
    };

    return (
      <div className="w-full space-y-2 pt-1">
        <input
          type="range"
          min={0}
          max={Math.max(1, Math.round(duration))}
          step={1}
          value={Math.round(safeTime)}
          disabled={!trackId || duration <= 0}
          onChange={(e) => handleSeek(Number(e.target.value))}
          aria-label={seekAriaLabel}
          className="w-full h-4 accent-[var(--accent)] cursor-pointer disabled:opacity-35"
        />
        <div className="flex items-center justify-between font-mono text-base font-bold text-white/75 tabular-nums">
          <span>{formatTime(safeTime)}</span>
          <span>{formatTime(duration)}</span>
        </div>
      </div>
    );
  }
);
CarModeScrubber.displayName = 'CarModeScrubber';

export const CarModeOverlay: React.FC = () => {
  const { t } = useTranslation();
  const {
    isCarModeOpen,
    setCarModeOpen,
    currentTrack,
    isPlaying,
    isBuffering,
    togglePlay,
    playNext,
    playPrevious,
    likedIds,
    toggleLike,
    dislikeTrack,
    autoRadio,
    toggleAutoRadio,
    forYouTracks,
    library,
    offlineTrackIds,
    playTrack,
    setAutoRadio,
  } = useMonolithStore(
    useShallow((s) => ({
      isCarModeOpen: s.isCarModeOpen,
      setCarModeOpen: s.setCarModeOpen,
      currentTrack: s.currentTrack,
      isPlaying: s.isPlaying,
      isBuffering: s.isBuffering,
      togglePlay: s.togglePlay,
      playNext: s.playNext,
      playPrevious: s.playPrevious,
      likedIds: s.likedIds,
      toggleLike: s.toggleLike,
      dislikeTrack: s.dislikeTrack,
      autoRadio: s.autoRadio,
      toggleAutoRadio: s.toggleAutoRadio,
      forYouTracks: s.forYouTracks,
      library: s.library,
      offlineTrackIds: s.offlineTrackIds,
      playTrack: s.playTrack,
      setAutoRadio: s.setAutoRadio,
    }))
  );

  const [wakeLockActive, setWakeLockActive] = useState(false);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const [carToast, setCarToast] = useState<string | null>(null);
  const carToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showNotice = (msg: string) => {
    setCarToast(msg);
    if (carToastTimerRef.current) clearTimeout(carToastTimerRef.current);
    carToastTimerRef.current = setTimeout(() => {
      setCarToast(null);
      carToastTimerRef.current = null;
    }, 2400);
  };

  // Close on Escape
  useEffect(() => {
    if (!isCarModeOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCarModeOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isCarModeOpen, setCarModeOpen]);

  // Screen Wake Lock management with automatic visibilitychange re-acquire & strict cleanup
  useEffect(() => {
    if (!isCarModeOpen) return;

    let cancelled = false;
    let activeReleaseListener: (() => void) | null = null;

    const detachSentinelListener = (sentinel: WakeLockSentinelLike | null) => {
      if (sentinel && activeReleaseListener) {
        try {
          sentinel.removeEventListener?.('release', activeReleaseListener);
        } catch {}
      }
      activeReleaseListener = null;
    };

    const acquireWakeLock = async () => {
      if (wakeLockRef.current && !wakeLockRef.current.released) {
        setWakeLockActive(true);
        return;
      }
      try {
        const nav = navigator as Navigator & {
          wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
        };
        if (!nav.wakeLock?.request) return;
        const sentinel = await nav.wakeLock.request('screen');
        if (cancelled) {
          await sentinel.release().catch(() => {});
          return;
        }
        detachSentinelListener(wakeLockRef.current);
        const onRelease = () => {
          if (wakeLockRef.current === sentinel) {
            wakeLockRef.current = null;
          }
          if (!cancelled) {
            setWakeLockActive(false);
          }
        };
        activeReleaseListener = onRelease;
        sentinel.addEventListener?.('release', onRelease);
        wakeLockRef.current = sentinel;
        setWakeLockActive(true);
      } catch {
        setWakeLockActive(false);
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && !cancelled) {
        void acquireWakeLock();
      }
    };

    void acquireWakeLock();
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibility);
      setWakeLockActive(false);
      const sentinel = wakeLockRef.current;
      detachSentinelListener(sentinel);
      wakeLockRef.current = null;
      if (sentinel && !sentinel.released) {
        void sentinel.release().catch(() => {});
      }
      if (carToastTimerRef.current) {
        clearTimeout(carToastTimerRef.current);
        carToastTimerRef.current = null;
      }
    };
  }, [isCarModeOpen]);

  const duration = currentTrack?.duration || audioEngine.duration || 0;
  const isLiked = Boolean(currentTrack && likedIds[currentTrack.id]);

  const handleLaunchMyWave = () => {
    setAutoRadio(true);
    if (forYouTracks.length > 0) {
      void playTrack(forYouTracks[0], 0, forYouTracks);
      showNotice(t('carMode.waveStartedToast'));
    } else if (library.length > 0) {
      void playTrack(library[0], 0, library);
      showNotice(t('carMode.waveStartedToast'));
    } else {
      showNotice(t('carMode.noTracksToast'));
    }
  };

  const handleLaunchOffline = () => {
    const offlineSet = new Set(offlineTrackIds);
    const offlineTracks = library.filter(
      (tr) => offlineSet.has(tr.id) || tr.isLocal || tr.source === 'local'
    );
    if (offlineTracks.length > 0) {
      void playTrack(offlineTracks[0], 0, offlineTracks);
      showNotice(t('carMode.offlineStartedToast', { count: offlineTracks.length }));
    } else {
      showNotice(t('carMode.noOfflineToast'));
    }
  };

  return (
    <AnimatePresence>
      {isCarModeOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          className="fixed inset-0 z-[120] bg-[#050507] text-white flex flex-col justify-between p-5 sm:p-8 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] select-none overflow-y-auto"
        >
          {/* Top Bar */}
          <div className="flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-10 h-10 rounded-[var(--radius-md)] bg-[var(--accent)]/15 border border-[var(--border-active)] flex items-center justify-center text-[var(--accent)] shrink-0">
                <Car className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="font-display font-black text-base tracking-wide text-white truncate">
                  {t('carMode.title')}
                </div>
                {wakeLockActive && (
                  <div className="flex items-center gap-1 text-[11px] font-mono text-emerald-300">
                    <Sun className="w-3 h-3 shrink-0" />
                    <span className="truncate">{t('carMode.screenAwakeBadge')}</span>
                  </div>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setCarModeOpen(false)}
              className="h-12 px-5 rounded-[var(--radius-md)] bg-white/10 hover:bg-white/20 active:scale-95 border border-white/20 text-white font-bold text-sm flex items-center gap-2 shrink-0 transition-all"
              aria-label={t('common.close')}
            >
              <X className="w-5 h-5" />
              <span>{t('carMode.exitBtn')}</span>
            </button>
          </div>

          {/* Center Track Metadata & Cover */}
          <div className="flex-1 flex flex-col items-center justify-center text-center gap-5 py-4 max-w-2xl w-full mx-auto">
            {carToast && (
              <div className="px-4 py-2 rounded-full bg-[var(--accent)]/20 border border-[var(--border-active)] text-xs font-mono text-[var(--accent)] font-bold">
                {carToast}
              </div>
            )}

            {currentTrack ? (
              <>
                <CoverArt
                  seed={currentTrack.coverSeed}
                  coverUrl={currentTrack.coverUrl}
                  coverFallbacks={currentTrack.coverFallbacks}
                  size={176}
                  className="rounded-[var(--radius-lg)] shadow-[var(--glow-shadow)] border border-[var(--border-active)] shrink-0"
                />
                <div className="space-y-1.5 w-full px-2">
                  <h2 className="font-display text-2xl sm:text-3xl font-bold text-white leading-tight line-clamp-2">
                    {currentTrack.title}
                  </h2>
                  <p className="text-lg sm:text-xl font-medium text-white/70 truncate">
                    {currentTrack.artist}
                  </p>
                </div>
              </>
            ) : (
              <div className="space-y-2 py-8">
                <p className="font-display text-2xl font-bold text-white/80">
                  {t('carMode.noTrackTitle')}
                </p>
                <p className="text-sm font-mono text-white/50">
                  {t('carMode.noTrackDesc')}
                </p>
              </div>
            )}

            {/* Thick Scrubber (isolated 1Hz subscription) */}
            <CarModeScrubber
              trackId={currentTrack?.id ?? null}
              trackBuffer={currentTrack?.buffer}
              duration={duration}
              seekAriaLabel={t('carMode.seekAria')}
            />

            {/* Giant Transport Controls: Prev (72x72), Play/Pause (96x96), Next (72x72) */}
            <div className="flex items-center justify-center gap-6 sm:gap-10 pt-2">
              <button
                type="button"
                onClick={() => playPrevious()}
                className="w-[72px] h-[72px] rounded-full bg-white/10 hover:bg-white/20 active:scale-95 border border-white/20 flex items-center justify-center text-white transition-all"
                aria-label={t('player.previous')}
              >
                <SkipBack className="w-8 h-8 fill-current" />
              </button>

              <button
                type="button"
                onClick={() => void togglePlay()}
                disabled={isBuffering}
                className="w-[96px] h-[96px] rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)] active:scale-95 flex items-center justify-center transition-all disabled:opacity-75"
                aria-label={isPlaying ? t('player.pause') : t('player.play')}
              >
                {isPlaying ? (
                  <Pause className="w-11 h-11 fill-current" />
                ) : (
                  <Play className="w-11 h-11 fill-current ml-1" />
                )}
              </button>

              <button
                type="button"
                onClick={() => playNext(false)}
                className="w-[72px] h-[72px] rounded-full bg-white/10 hover:bg-white/20 active:scale-95 border border-white/20 flex items-center justify-center text-white transition-all"
                aria-label={t('player.next')}
              >
                <SkipForward className="w-8 h-8 fill-current" />
              </button>
            </div>
          </div>

          {/* Bottom High-Contrast Action Row: Like, Dislike + Quick Queue Presets */}
          <div className="w-full max-w-2xl mx-auto space-y-3 shrink-0 pt-2">
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                disabled={!currentTrack}
                onClick={() => currentTrack && toggleLike(currentTrack.id, currentTrack)}
                className={`h-14 rounded-[var(--radius-md)] border font-bold text-base flex items-center justify-center gap-2.5 active:scale-95 transition-all disabled:opacity-35 ${
                  isLiked
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] shadow-[var(--glow-shadow)]'
                    : 'bg-white/10 text-white border-white/20 hover:bg-white/15'
                }`}
              >
                <Heart className={`w-5 h-5 ${isLiked ? 'fill-current' : ''}`} />
                <span>{t('carMode.likeBtn')}</span>
              </button>

              <button
                type="button"
                disabled={!currentTrack}
                onClick={() => currentTrack && dislikeTrack(currentTrack)}
                className="h-14 rounded-[var(--radius-md)] bg-white/10 hover:bg-rose-500/25 border border-white/20 text-white font-bold text-base flex items-center justify-center gap-2.5 active:scale-95 transition-all disabled:opacity-35"
              >
                <ThumbsDown className="w-5 h-5" />
                <span>{t('carMode.dislikeBtn')}</span>
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <button
                type="button"
                onClick={handleLaunchMyWave}
                className="h-12 px-2 rounded-[var(--radius-md)] bg-white/[0.08] hover:bg-white/15 border border-white/15 text-white font-semibold text-xs sm:text-sm flex items-center justify-center gap-1.5 active:scale-95 transition-all"
              >
                <Sparkles className="w-4 h-4 text-[var(--accent)] shrink-0" />
                <span className="truncate">{t('carMode.myWavePreset')}</span>
              </button>

              <button
                type="button"
                onClick={handleLaunchOffline}
                className="h-12 px-2 rounded-[var(--radius-md)] bg-white/[0.08] hover:bg-white/15 border border-white/15 text-white font-semibold text-xs sm:text-sm flex items-center justify-center gap-1.5 active:scale-95 transition-all"
              >
                <WifiOff className="w-4 h-4 text-[var(--accent)] shrink-0" />
                <span className="truncate">{t('carMode.offlinePreset')}</span>
              </button>

              <button
                type="button"
                onClick={() => toggleAutoRadio()}
                className={`h-12 px-2 rounded-[var(--radius-md)] border font-semibold text-xs sm:text-sm flex items-center justify-center gap-1.5 active:scale-95 transition-all ${
                  autoRadio
                    ? 'bg-[var(--accent)]/20 border-[var(--border-active)] text-[var(--accent)]'
                    : 'bg-white/[0.08] border-white/15 text-white/80 hover:bg-white/15'
                }`}
              >
                <Radio className="w-4 h-4 shrink-0" />
                <span className="truncate">{t('carMode.autoRadioPreset')}</span>
              </button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
