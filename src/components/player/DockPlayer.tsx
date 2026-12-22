'use client';

import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Shuffle,
  Repeat,
  Repeat1,
  Volume2,
  VolumeX,
  Maximize2,
  ListMusic,
  AlignLeft,
  AlertCircle,
  Radio,
  ThumbsDown,
  Heart,
  Download,
  CheckCircle2,
  Loader2,
  Share2,
  Check,
  Moon,
  ImageDown,
  PictureInPicture2,
  MoreHorizontal,
  Laptop,
} from 'lucide-react';
import audioEngine from '@/lib/audioEngine';
import { useMonolithStore, buildArtistNavTargetForTrack } from '@/lib/store';
import { buildTrackShareUrl } from '@/lib/shareUtils';
import { isDesktopApp } from '@/lib/platform';
import { triggerHaptic } from '@/lib/haptics';
import { toggleMiniPlayer } from '@/lib/tauriBridge';
import { CoverArt } from '@/components/ui/CoverArt';
import { ArtistLinks } from '@/components/ui/ArtistLinks';
import { MiniEqualizer } from '@/components/ui/MiniEqualizer';
import { WaveformScrubber } from './WaveformScrubber';
import { formatTime, formatDuration, MAX_DISPLAY_DURATION_SEC } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';
import { useClientValue } from '@/hooks/useClientEnv';

const DockCurrentTime: React.FC = React.memo(() => {
  const wholeSec = useMonolithStore((s) => Math.floor(s.currentTime || 0));
  return (
    <span className="font-mono text-xs text-white/70 w-10 text-right tabular-nums shrink-0">
      {formatTime(wholeSec)}
    </span>
  );
});
DockCurrentTime.displayName = 'DockCurrentTime';

const MobileProgressStrip: React.FC<{ totalDuration: number }> = React.memo(({ totalDuration }) => {
  const barRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const updateBar = (timeSec: number) => {
      const el = barRef.current;
      if (!el) return;
      const ratio =
        totalDuration > 0 ? Math.max(0, Math.min(1, timeSec / totalDuration)) : 0;
      el.style.transform = `scaleX(${ratio})`;
    };

    updateBar(useMonolithStore.getState().currentTime || 0);
    return useMonolithStore.subscribe((state, prev) => {
      if (state.currentTime !== prev.currentTime) {
        updateBar(state.currentTime || 0);
      }
    });
  }, [totalDuration]);

  return (
    <div className="absolute top-0 left-0 right-0 h-[2px] bg-white/10 pointer-events-none">
      <div
        ref={barRef}
        className="h-full w-full bg-[var(--accent)] origin-left will-change-transform"
        style={{ transform: 'scaleX(0)' }}
      />
    </div>
  );
});
MobileProgressStrip.displayName = 'MobileProgressStrip';

export const DockPlayer: React.FC = () => {
  const { t } = useTranslation();
  const {
    currentTrack,
    isPlaying,
    isBuffering,
    playbackError,
    sleepTimerNotice,
    playlistToast,
    togglePlay,
    setCurrentTime,
    volume,
    setVolume,
    isMuted,
    toggleMute,
    isShuffled,
    toggleShuffle,
    repeatMode,
    cycleRepeat,
    playNext,
    playPrevious,
    openArtistPage,
    rightPanel,
    toggleRightPanel,
    setTheaterMode,
    isTheaterMode,
    startRadioForTrack,
    dislikeTrack,
    isLiked,
    toggleLike,
    isOffline,
    isDownloading,
    dlPct,
    downloadTrackOffline,
    removeOfflineTrack,
    sleepTimerMode,
    sleepTimerRemainingSec,
    setShareCardModalOpen,
    jamRoom,
    setJamModalOpen,
    remoteTargetDeviceId,
  } = useMonolithStore(
    useShallow((s) => {
      const ctId = s.currentTrack?.id;
      return {
        currentTrack: s.currentTrack,
        isPlaying: s.isPlaying,
        isBuffering: s.isBuffering,
        playbackError: s.playbackError,
        sleepTimerNotice: s.sleepTimerNotice,
        playlistToast: s.playlistToast,
        togglePlay: s.togglePlay,
        setCurrentTime: s.setCurrentTime,
        volume: s.volume,
        setVolume: s.setVolume,
        isMuted: s.isMuted,
        toggleMute: s.toggleMute,
        isShuffled: s.isShuffled,
        toggleShuffle: s.toggleShuffle,
        repeatMode: s.repeatMode,
        cycleRepeat: s.cycleRepeat,
        playNext: s.playNext,
        playPrevious: s.playPrevious,
        openArtistPage: s.openArtistPage,
        rightPanel: s.rightPanel,
        toggleRightPanel: s.toggleRightPanel,
        setTheaterMode: s.setTheaterMode,
        isTheaterMode: s.isTheaterMode,
        startRadioForTrack: s.startRadioForTrack,
        dislikeTrack: s.dislikeTrack,
        isLiked: Boolean(ctId && s.likedIds[ctId]),
        toggleLike: s.toggleLike,
        isOffline: Boolean(ctId && s.offlineTrackIds.includes(ctId)),
        isDownloading: Boolean(ctId && s.downloadingTrackIds.includes(ctId)),
        dlPct: ctId ? s.downloadProgress[ctId] : undefined,
        downloadTrackOffline: s.downloadTrackOffline,
        removeOfflineTrack: s.removeOfflineTrack,
        sleepTimerMode: s.sleepTimerMode,
        sleepTimerRemainingSec: s.sleepTimerRemainingSec,
        setShareCardModalOpen: s.setShareCardModalOpen,
        jamRoom: s.jamRoom,
        setJamModalOpen: s.setJamModalOpen,
        remoteTargetDeviceId: s.remoteTargetDeviceId,
      };
    })
  );

  const [shareCopied, setShareCopied] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [swipeOffsetX, setSwipeOffsetX] = useState(0);
  const isDesktopTauri = useClientValue(isDesktopApp, false);
  const [dockReaction, setDockReaction] = useState<{
    id: string;
    emoji: string;
    name: string;
  } | null>(null);
  const lastDockReactionIdRef = useRef<string | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressMiniClickRef = useRef(false);
  const moreMenuContainerRef = useRef<HTMLDivElement | null>(null);
  const moreMenuTriggerRef = useRef<HTMLButtonElement | null>(null);

  const isMoreMenuVisible = moreMenuOpen && !isTheaterMode;

  // Close overflow menu on Escape or outside click
  useEffect(() => {
    if (!isMoreMenuVisible) return;
    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (moreMenuContainerRef.current && target && !moreMenuContainerRef.current.contains(target)) {
        setMoreMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMoreMenuOpen(false);
        moreMenuTriggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isMoreMenuVisible]);

  // Brief floating emoji pop above DockPlayer when a Jam reaction fires (store subscription callback)
  useEffect(() => {
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    const unsub = useMonolithStore.subscribe((state) => {
      const room = state.jamRoom;
      if (!room?.roomId) {
        lastDockReactionIdRef.current = null;
        if (hideTimer) {
          clearTimeout(hideTimer);
          hideTimer = null;
        }
        setDockReaction(null);
        return;
      }
      const rx = room.lastReaction;
      if (!rx?.id || rx.id === lastDockReactionIdRef.current) return;
      lastDockReactionIdRef.current = rx.id;
      if (Date.now() - rx.ts > 6000) return;

      setDockReaction({ id: rx.id, emoji: rx.emoji, name: rx.name });
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        hideTimer = null;
        setDockReaction((prev) => (prev?.id === rx.id ? null : prev));
      }, 2200);
    });
    return () => {
      unsub();
      if (hideTimer) clearTimeout(hideTimer);
    };
  }, []);

  // Sync Audio Engine Playback Clock (~4 Hz only while playing & tab is visible)
  useEffect(() => {
    if (!isPlaying) return;

    let intervalId: ReturnType<typeof setInterval> | null = null;

    const syncClock = () => {
      if (document.hidden || !audioEngine.isPlaying) return;
      setCurrentTime(audioEngine.getCurrentTime());
    };

    const startClock = () => {
      if (intervalId !== null || document.hidden) return;
      syncClock();
      intervalId = setInterval(syncClock, 200);
    };

    const stopClock = () => {
      if (intervalId !== null) {
        clearInterval(intervalId);
        intervalId = null;
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) stopClock();
      else startClock();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    startClock();

    return () => {
      stopClock();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [isPlaying, setCurrentTime]);

  // Hook audioEngine onEnded
  useEffect(() => {
    audioEngine.onEnded(() => {
      playNext(true);
    });
  }, [playNext]);

  // Handle Play / Pause Toggle
  const handleTogglePlay = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    triggerHaptic('light');
    await togglePlay();
  };

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseFloat(e.target.value);
    if (isMuted && val > 0) {
      toggleMute();
      audioEngine.toggleMute();
    }
    setVolume(val);
    audioEngine.setVolume(val);
  };

  const handleToggleMute = () => {
    toggleMute();
    audioEngine.toggleMute();
  };

  const activeToastMessage = playbackError || sleepTimerNotice || playlistToast;
  const activeToastKind = playbackError
    ? 'error'
    : sleepTimerNotice
    ? 'sleep'
    : 'playlist';

  const errorToast = (
    <AnimatePresence>
      {activeToastMessage && (
        <motion.div
          initial={{ opacity: 0, y: 12, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 8, scale: 0.94 }}
          transition={{ duration: 0.2 }}
          className="fixed md:absolute bottom-[calc(8.25rem+env(safe-area-inset-bottom))] md:bottom-24 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-4 py-2 rounded-full glass-panel border-white/20 text-white text-xs font-mono shadow-2xl pointer-events-auto max-w-[90vw] truncate"
        >
          {activeToastKind === 'sleep' ? (
            <Moon className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          ) : activeToastKind === 'playlist' ? (
            <AlertCircle className="w-3.5 h-3.5 text-amber-300 shrink-0" />
          ) : (
            <AlertCircle className="w-3.5 h-3.5 text-white/90 shrink-0 animate-pulse" />
          )}
          <span className="tracking-wide truncate">{activeToastMessage}</span>
        </motion.div>
      )}
    </AnimatePresence>
  );

  const handleShareTrack = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!currentTrack) return;
    const url = buildTrackShareUrl(currentTrack);
    try {
      await navigator.clipboard.writeText(url);
      setShareCopied(true);
      setTimeout(() => setShareCopied(false), 1800);
    } catch {}
  };

  const formatTimerShort = (sec: number | null): string => {
    if (sec === null || sec < 0) return t('player.sleepTimerEndShort');
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const rawDuration = currentTrack?.duration || 0;
  const totalDuration =
    Number.isFinite(rawDuration) && rawDuration > 0 && rawDuration <= MAX_DISPLAY_DURATION_SEC
      ? rawDuration
      : 0;
  const canDownloadOffline = Boolean(currentTrack?.streamUrl);
  const isYoutubeTrack = Boolean(
    currentTrack && (currentTrack.source === 'youtube' || currentTrack.id.startsWith('yt-'))
  );

  const repeatLabel =
    repeatMode === 'one'
      ? t('player.repeatOne')
      : repeatMode === 'all'
      ? t('player.repeatAll')
      : t('player.repeatOff');

  const hasSecondaryActiveState = Boolean(
    isShuffled ||
      repeatMode !== 'off' ||
      rightPanel === 'lyrics' ||
      sleepTimerMode !== 'off' ||
      remoteTargetDeviceId ||
      isDownloading
  );

  const handleOfflineToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!currentTrack || !canDownloadOffline) return;
    if (isOffline) {
      removeOfflineTrack(currentTrack.id);
    } else {
      downloadTrackOffline(currentTrack);
    }
  };

  return (
    <>
      {errorToast}

      <AnimatePresence>
        {currentTrack && (
          <>
            {/* =================================================================== */}
            {/* DESKTOP DOCK PLAYER (md and up)                                     */}
            {/* Clean primary actions visible; secondary tools in accessible "..."  */}
            {/* =================================================================== */}
            <motion.div
              key="desktop-dock-player"
              data-desktop-dock-player="true"
              initial={{ opacity: 0, y: 36 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 36 }}
              transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
              className={`hidden md:flex absolute bottom-3 left-1/2 -translate-x-1/2 z-30 w-[96%] max-w-6xl h-20 rounded-[var(--radius-lg)] glass-panel px-3.5 lg:px-5 items-center justify-between gap-3 lg:gap-5 shadow-2xl transition-colors duration-150 ${
                isTheaterMode ? 'pointer-events-none opacity-0 invisible' : 'opacity-100'
              }`}
              style={{
                willChange: 'transform',
                backfaceVisibility: 'hidden',
              }}
            >
              {/* LEFT: Track Info & Primary Rating Actions (Like / Dislike) */}
              <div className="flex items-center gap-2.5 lg:gap-3 flex-[1.15] lg:flex-[1.3] min-w-[190px] lg:min-w-[250px] max-w-[400px]">
                <button
                  type="button"
                  onClick={() => setTheaterMode(true)}
                  aria-label={t('player.expandTheater')}
                  className="cursor-pointer group relative shrink-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <CoverArt
                    seed={currentTrack.coverSeed}
                    coverUrl={currentTrack.coverUrl}
                    coverFallbacks={currentTrack.coverFallbacks}
                    size={48}
                    className="rounded-lg shadow-md group-hover:border-white/40 transition-colors"
                  />
                  <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity rounded-lg">
                    <Maximize2 className="w-3.5 h-3.5 text-white" />
                  </div>
                </button>

                {/* Primary Metadata Column */}
                <div className="flex flex-col min-w-0 flex-1">
                  <button
                    type="button"
                    className="font-display font-semibold text-sm text-white truncate text-left cursor-pointer hover:underline rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    onClick={() => setTheaterMode(true)}
                  >
                    {currentTrack.title}
                  </button>
                  <div className="flex items-center gap-1.5 min-w-0 mt-0.5">
                    <ArtistLinks
                      artist={currentTrack.artist}
                      onOpenArtist={(name) =>
                        openArtistPage(buildArtistNavTargetForTrack(currentTrack, name))
                      }
                      titlePrefix={t('nav.artistProfile')}
                      className="min-w-0 text-xs text-white/75 truncate text-left"
                      buttonClassName="hover:text-white hover:underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] rounded-sm"
                    />
                    {currentTrack.source && (
                      <span className="text-xs font-mono uppercase px-1.5 py-0.5 rounded bg-white/[0.08] text-white/80 border border-white/[0.12] shrink-0 leading-none">
                        {currentTrack.source === 'youtube'
                          ? 'YT'
                          : currentTrack.source === 'soundcloud'
                          ? 'SC'
                          : currentTrack.source === 'spotify'
                          ? 'CATALOG'
                          : currentTrack.source}
                      </span>
                    )}
                    {isOffline && (
                      <span className="hidden lg:inline-block text-xs font-mono uppercase px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shrink-0 leading-none">
                        {t('common.offline')}
                      </span>
                    )}
                    <div className="shrink-0">
                      <MiniEqualizer isPlaying={isPlaying} />
                    </div>
                  </div>
                </div>

                {/* Primary Rating Controls (Like + Dislike) */}
                <div className="flex items-center gap-1 shrink-0 pl-2 border-l border-white/[0.08]">
                  <button
                    type="button"
                    onClick={() => toggleLike(currentTrack.id, currentTrack)}
                    className={`p-1.5 rounded-[var(--radius-sm)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                      isLiked
                        ? 'text-[var(--accent)] bg-[var(--accent)]/12'
                        : 'text-white/70 hover:text-white hover:bg-white/[0.06]'
                    }`}
                    title={isLiked ? t('table.unlikeTooltip') : t('table.likeTooltip')}
                    aria-label={isLiked ? t('table.unlikeTooltip') : t('table.likeTooltip')}
                    aria-pressed={isLiked}
                  >
                    <Heart className={`w-4 h-4 ${isLiked ? 'fill-current' : ''}`} />
                  </button>

                  {(isYoutubeTrack || !currentTrack.isLocal) && (
                    <button
                      type="button"
                      onClick={() => dislikeTrack(currentTrack)}
                      className="p-1.5 rounded-[var(--radius-sm)] text-white/70 hover:text-rose-400 hover:bg-white/[0.06] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      title={t('player.dislikeTooltip')}
                      aria-label={t('player.dislikeTooltip')}
                    >
                      <ThumbsDown className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>

              {/* CENTER: Core Transport Controls (Prev / Play-Pause / Next) & Scrubber */}
              <div className="flex flex-col items-center justify-center flex-1 min-w-[200px] lg:min-w-[260px] max-w-md px-1 lg:px-2">
                <div className="flex items-center gap-3 lg:gap-4 mb-1">
                  <button
                    type="button"
                    onClick={playPrevious}
                    className="p-1.5 rounded-full text-white/80 hover:text-white hover:bg-white/[0.06] transition-all active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    title={t('player.previous')}
                    aria-label={t('player.previous')}
                  >
                    <SkipBack className="w-4 h-4" />
                  </button>

                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.92 }}
                    onClick={() => handleTogglePlay()}
                    disabled={isBuffering}
                    className="w-10 h-10 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shadow-[var(--glow-shadow)] hover:scale-105 transition-transform disabled:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-black"
                    title={
                      isBuffering
                        ? t('player.bufferingStream')
                        : isPlaying
                        ? t('player.pause')
                        : t('player.play')
                    }
                    aria-label={
                      isBuffering
                        ? t('player.bufferingStream')
                        : isPlaying
                        ? t('player.pause')
                        : t('player.play')
                    }
                  >
                    {isBuffering ? (
                      <div className="w-4 h-4 border-2 border-[var(--accent-foreground)] border-t-transparent rounded-full animate-spin" />
                    ) : isPlaying ? (
                      <Pause className="w-4 h-4 fill-current" />
                    ) : (
                      <Play className="w-4 h-4 fill-current ml-0.5" />
                    )}
                  </motion.button>

                  <button
                    type="button"
                    onClick={() => playNext(false)}
                    className="p-1.5 rounded-full text-white/80 hover:text-white hover:bg-white/[0.06] transition-all active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    title={t('player.next')}
                    aria-label={t('player.next')}
                  >
                    <SkipForward className="w-4 h-4" />
                  </button>
                </div>

                {/* Waveform Scrubber with Readable 12px Timecodes */}
                <div className="w-full flex items-center gap-2 lg:gap-2.5">
                  <DockCurrentTime />
                  <div className="flex-1">
                    <WaveformScrubber height={22} paused={isTheaterMode} />
                  </div>
                  <span className="font-mono text-xs text-white/70 w-10 tabular-nums shrink-0">
                    {formatDuration(totalDuration)}
                  </span>
                </div>
              </div>

              {/* RIGHT: Volume, Queue, Theater & Accessible "..." Overflow Menu */}
              <div className="flex items-center justify-end gap-1.5 lg:gap-2 shrink-0">
                {jamRoom && (
                  <div className="relative hidden lg:flex items-center shrink-0">
                    <AnimatePresence>
                      {dockReaction && (
                        <motion.div
                          key={dockReaction.id}
                          initial={{ opacity: 0, y: 6, scale: 0.75 }}
                          animate={{ opacity: 1, y: -28, scale: 1 }}
                          exit={{ opacity: 0, y: -44, scale: 0.85 }}
                          transition={{ duration: 0.35, ease: 'easeOut' }}
                          className="pointer-events-none absolute left-1/2 -translate-x-1/2 -top-2 flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--bg-base)]/95 border border-[var(--border-active)] shadow-[var(--glow-shadow)] whitespace-nowrap z-40"
                        >
                          <span className="text-sm leading-none">{dockReaction.emoji}</span>
                          <span className="text-xs font-mono text-white/90 max-w-[90px] truncate">
                            {dockReaction.name}
                          </span>
                        </motion.div>
                      )}
                    </AnimatePresence>
                    <button
                      type="button"
                      onClick={() => setJamModalOpen(true)}
                      className="flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-pill)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-[var(--accent)] font-mono text-xs font-bold hover:bg-[var(--accent)]/25 transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      title={`ECHOLITH Jam (${jamRoom.roomId})`}
                      aria-label={t('player.jamSession')}
                    >
                      <Radio className="w-3.5 h-3.5 animate-pulse" />
                      <span>JAM · {Object.keys(jamRoom.participants || {}).length}</span>
                    </button>
                  </div>
                )}

                {/* Volume Control */}
                <div className="flex items-center gap-1.5 lg:gap-2 group">
                  <button
                    type="button"
                    onClick={handleToggleMute}
                    aria-label={isMuted ? t('theater.unmuteTooltip') : t('theater.muteTooltip')}
                    title={isMuted ? t('theater.unmuteTooltip') : t('theater.muteTooltip')}
                    className="p-1.5 rounded-[var(--radius-sm)] text-white/75 hover:text-white hover:bg-white/[0.06] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  >
                    {isMuted || volume === 0 ? (
                      <VolumeX className="w-4 h-4 text-white/75" />
                    ) : (
                      <Volume2 className="w-4 h-4" />
                    )}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={isMuted ? 0 : volume}
                    onChange={handleVolumeChange}
                    aria-label={t('theater.volumeLabel')}
                    className="w-16 lg:w-22 accent-[var(--accent)] rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    title={t('player.volumeTooltip', {
                      pct: Math.round((isMuted ? 0 : volume) * 100),
                    })}
                  />
                </div>

                <div className="w-[1px] h-4 bg-white/[0.12] hidden lg:block" />

                {/* Queue Toggle */}
                <button
                  type="button"
                  onClick={() => toggleRightPanel('queue')}
                  aria-label={t('player.queueTooltip')}
                  aria-pressed={rightPanel === 'queue'}
                  className={`p-2 rounded-[var(--radius-sm)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                    rightPanel === 'queue'
                      ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                      : 'text-white/75 hover:text-white hover:bg-white/[0.08]'
                  }`}
                  title={t('player.queueTooltip')}
                >
                  <ListMusic className="w-4 h-4" />
                </button>

                {/* Zen Theater Toggle */}
                <button
                  type="button"
                  onClick={() => setTheaterMode(true)}
                  aria-label={t('player.expandTheater')}
                  className="p-2 rounded-[var(--radius-sm)] text-white/75 hover:text-white hover:bg-white/[0.08] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  title={t('player.expandTheater')}
                >
                  <Maximize2 className="w-4 h-4" />
                </button>

                {/* Secondary Actions Overflow Menu ("...") */}
                <div ref={moreMenuContainerRef} className="relative">
                  <button
                    ref={moreMenuTriggerRef}
                    type="button"
                    data-dock-more-menu-trigger="true"
                    onClick={() => setMoreMenuOpen((prev) => !prev)}
                    aria-label={t('player.moreActions')}
                    aria-haspopup="menu"
                    aria-expanded={isMoreMenuVisible}
                    title={t('player.moreActions')}
                    className={`relative p-2 rounded-[var(--radius-sm)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                      isMoreMenuVisible
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                        : 'text-white/75 hover:text-white hover:bg-white/[0.08]'
                    }`}
                  >
                    <MoreHorizontal className="w-4 h-4" />
                    {hasSecondaryActiveState && !isMoreMenuVisible && (
                      <span
                        aria-hidden="true"
                        className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[var(--accent)] shadow-[0_0_6px_var(--accent)]"
                      />
                    )}
                  </button>

                  <AnimatePresence>
                    {isMoreMenuVisible && (
                      <motion.div
                        role="menu"
                        aria-label={t('player.moreActions')}
                        data-dock-more-menu="true"
                        initial={{ opacity: 0, y: 8, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 6, scale: 0.96 }}
                        transition={{ duration: 0.14 }}
                        style={{
                          backgroundColor: 'color-mix(in srgb, var(--bg-surface) 97%, #050507)',
                        }}
                        className="absolute right-0 bottom-full mb-3 w-64 rounded-[var(--radius-lg)] border border-[var(--border-active)] shadow-2xl p-1.5 space-y-0.5 z-50"
                      >
                        {/* Shuffle */}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            toggleShuffle();
                          }}
                          className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] text-xs text-white/90 hover:bg-white/[0.08] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            <Shuffle
                              className={`w-4 h-4 shrink-0 ${
                                isShuffled ? 'text-[var(--accent)]' : 'text-white/75'
                              }`}
                            />
                            <span className="truncate font-medium">{t('player.shuffle')}</span>
                          </span>
                          <span
                            className={`font-mono text-xs shrink-0 ${
                              isShuffled ? 'text-[var(--accent)] font-bold' : 'text-white/65'
                            }`}
                          >
                            {isShuffled ? t('player.onLabel') : t('player.offLabel')}
                          </span>
                        </button>

                        {/* Repeat */}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            cycleRepeat();
                          }}
                          className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] text-xs text-white/90 hover:bg-white/[0.08] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            {repeatMode === 'one' ? (
                              <Repeat1 className="w-4 h-4 shrink-0 text-[var(--accent)]" />
                            ) : (
                              <Repeat
                                className={`w-4 h-4 shrink-0 ${
                                  repeatMode !== 'off' ? 'text-[var(--accent)]' : 'text-white/75'
                                }`}
                              />
                            )}
                            <span className="truncate font-medium">
                              {t('player.repeatTooltip', { mode: repeatLabel })}
                            </span>
                          </span>
                          <span
                            className={`font-mono text-xs shrink-0 ${
                              repeatMode !== 'off'
                                ? 'text-[var(--accent)] font-bold'
                                : 'text-white/65'
                            }`}
                          >
                            {repeatLabel}
                          </span>
                        </button>

                        <div className="my-1 border-t border-white/[0.08]" />

                        {/* Live Lyrics */}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            toggleRightPanel('lyrics');
                            setMoreMenuOpen(false);
                          }}
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                            rightPanel === 'lyrics'
                              ? 'bg-[var(--accent)]/15 text-[var(--accent)] font-semibold'
                              : 'text-white/90 hover:bg-white/[0.08]'
                          }`}
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            <AlignLeft className="w-4 h-4 shrink-0" />
                            <span className="truncate font-medium">{t('player.lyricsTooltip')}</span>
                          </span>
                        </button>

                        {/* Start Radio */}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            startRadioForTrack(currentTrack);
                            setMoreMenuOpen(false);
                          }}
                          className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[var(--radius-md)] text-xs text-white/90 hover:bg-white/[0.08] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        >
                          <Radio className="w-4 h-4 text-[var(--accent)] shrink-0" />
                          <span className="truncate font-medium">{t('player.startRadio')}</span>
                        </button>

                        {/* Offline Save / Remove */}
                        {canDownloadOffline && (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={(e) => {
                              handleOfflineToggle(e);
                              setMoreMenuOpen(false);
                            }}
                            className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] text-xs text-white/90 hover:bg-white/[0.08] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                          >
                            <span className="flex items-center gap-2.5 min-w-0">
                              {isDownloading ? (
                                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)] shrink-0" />
                              ) : isOffline ? (
                                <CheckCircle2 className="w-4 h-4 text-[var(--accent)] shrink-0" />
                              ) : (
                                <Download className="w-4 h-4 text-white/75 shrink-0" />
                              )}
                              <span className="truncate font-medium">
                                {isDownloading
                                  ? t('table.downloadingPct', { pct: dlPct ?? 0 })
                                  : isOffline
                                  ? t('player.removeOffline')
                                  : t('player.downloadOffline')}
                              </span>
                            </span>
                          </button>
                        )}

                        <div className="my-1 border-t border-white/[0.08]" />

                        {/* Copy Share Link */}
                        {!currentTrack.isLocal && (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={(e) => {
                              void handleShareTrack(e);
                              setMoreMenuOpen(false);
                            }}
                            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[var(--radius-md)] text-xs text-white/90 hover:bg-white/[0.08] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                          >
                            {shareCopied ? (
                              <Check className="w-4 h-4 text-[var(--accent)] shrink-0" />
                            ) : (
                              <Share2 className="w-4 h-4 text-white/75 shrink-0" />
                            )}
                            <span className="truncate font-medium">
                              {shareCopied
                                ? t('player.shareLinkCopied')
                                : t('player.copyShareLink')}
                            </span>
                          </button>
                        )}

                        {/* Share Quote Card */}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={(e) => {
                            e.stopPropagation();
                            setShareCardModalOpen(true);
                            setMoreMenuOpen(false);
                          }}
                          className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[var(--radius-md)] text-xs text-white/90 hover:bg-white/[0.08] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        >
                          <ImageDown className="w-4 h-4 text-white/75 shrink-0" />
                          <span className="truncate font-medium">{t('player.shareQuoteCard')}</span>
                        </button>

                        {/* Sleep Timer */}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            toggleRightPanel('dsp');
                            setMoreMenuOpen(false);
                          }}
                          className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] text-xs text-white/90 hover:bg-white/[0.08] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            <Moon
                              className={`w-4 h-4 shrink-0 ${
                                sleepTimerMode !== 'off'
                                  ? 'text-[var(--accent)]'
                                  : 'text-white/75'
                              }`}
                            />
                            <span className="truncate font-medium">{t('player.sleepTimer')}</span>
                          </span>
                          {sleepTimerMode !== 'off' && (
                            <span className="font-mono text-xs text-[var(--accent)] font-bold shrink-0">
                              {formatTimerShort(sleepTimerRemainingSec)}
                            </span>
                          )}
                        </button>

                        {/* Connect Devices */}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            window.dispatchEvent(new CustomEvent('monolith-open-connect-modal'));
                          }}
                          className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] text-xs text-white/90 hover:bg-white/[0.08] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            <Laptop
                              className={`w-4 h-4 shrink-0 ${
                                remoteTargetDeviceId ? 'text-[var(--accent)]' : 'text-white/75'
                              }`}
                            />
                            <span className="truncate font-medium">
                              {t('player.connectDevices')}
                            </span>
                          </span>
                          {remoteTargetDeviceId && (
                            <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
                          )}
                        </button>

                        {/* Mini Player (Desktop native shell only) */}
                        {isDesktopTauri && (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setMoreMenuOpen(false);
                              void toggleMiniPlayer();
                            }}
                            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[var(--radius-md)] text-xs text-white/90 hover:bg-white/[0.08] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                          >
                            <PictureInPicture2 className="w-4 h-4 text-white/75 shrink-0" />
                            <span className="truncate font-medium">{t('player.miniPlayer')}</span>
                          </button>
                        )}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>
            </motion.div>

            {/* =================================================================== */}
            {/* MOBILE MINI-PLAYER (< md, anchored right above Bottom Nav)          */}
            {/* Supports swipe left/right (Next/Prev) and swipe up (Theater Mode)   */}
            {/* =================================================================== */}
            <motion.div
              key="mobile-mini-player"
              initial={{ opacity: 0, y: 24 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 24 }}
              transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
              onTouchStart={(e) => {
                if (e.touches.length !== 1) return;
                touchStartRef.current = {
                  x: e.touches[0].clientX,
                  y: e.touches[0].clientY,
                };
                suppressMiniClickRef.current = false;
              }}
              onTouchMove={(e) => {
                const start = touchStartRef.current;
                if (!start || e.touches.length !== 1) return;
                const dx = e.touches[0].clientX - start.x;
                const dy = e.touches[0].clientY - start.y;
                if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.25) {
                  setSwipeOffsetX(Math.max(-64, Math.min(64, dx * 0.6)));
                }
              }}
              onTouchEnd={(e) => {
                const start = touchStartRef.current;
                touchStartRef.current = null;
                setSwipeOffsetX(0);
                if (!start || e.changedTouches.length === 0) return;

                const dx = e.changedTouches[0].clientX - start.x;
                const dy = e.changedTouches[0].clientY - start.y;

                if (Math.abs(dx) >= 55 && Math.abs(dx) > Math.abs(dy) * 1.25) {
                  suppressMiniClickRef.current = true;
                  triggerHaptic('medium');
                  if (dx <= -55) {
                    playNext(false);
                  } else if (dx >= 55) {
                    playPrevious();
                  }
                  return;
                }

                if (dy < -45 && Math.abs(dy) > Math.abs(dx)) {
                  suppressMiniClickRef.current = true;
                  setTheaterMode(true);
                }
              }}
              onTouchCancel={() => {
                touchStartRef.current = null;
                setSwipeOffsetX(0);
              }}
              onClick={() => {
                if (suppressMiniClickRef.current) {
                  suppressMiniClickRef.current = false;
                  return;
                }
                setTheaterMode(true);
              }}
              style={{
                transform: swipeOffsetX
                  ? `translate3d(${swipeOffsetX}px, 0, 0)`
                  : 'translate3d(0, 0, 0)',
                transition: swipeOffsetX ? 'none' : 'transform 180ms cubic-bezier(0.16, 1, 0.3, 1)',
                contain: 'layout style paint',
                backfaceVisibility: 'hidden',
              }}
              className={`md:hidden fixed bottom-[calc(3.5rem+env(safe-area-inset-bottom)+18px)] inset-x-2 sm:inset-x-2.5 z-[38] h-[60px] rounded-[var(--radius-md)] glass-panel border-t-[var(--border-active)] px-2.5 sm:px-3 flex items-center justify-between gap-2 shadow-[0_-10px_32px_rgba(0,0,0,0.85)] overflow-hidden cursor-pointer select-none touch-pan-y transition-opacity duration-150 ${
                isTheaterMode ? 'pointer-events-none opacity-0 invisible' : 'opacity-100'
              }`}
            >
              {/* Top Thin Progress Strip (compositor-only scaleX, 0 DockPlayer re-renders) */}
              <MobileProgressStrip totalDuration={totalDuration} />

              {/* Left: Mini Cover & Metadata */}
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <CoverArt
                  seed={currentTrack.coverSeed}
                  coverUrl={currentTrack.coverUrl}
                  coverFallbacks={currentTrack.coverFallbacks}
                  size={40}
                  className="rounded-lg shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <div className="font-display font-semibold text-sm text-white truncate">
                    {currentTrack.title}
                  </div>
                  <div className="flex items-center gap-1.5 text-xs text-white/70 min-w-0">
                    <ArtistLinks
                      artist={currentTrack.artist}
                      onOpenArtist={(name) =>
                        openArtistPage(buildArtistNavTargetForTrack(currentTrack, name))
                      }
                      stopPropagation
                      titlePrefix={t('nav.artistProfile')}
                      className="truncate text-left min-w-0"
                      buttonClassName="hover:text-white hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] rounded-sm"
                    />
                    {isOffline && (
                      <span className="text-xs font-mono uppercase px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shrink-0 leading-none">
                        {t('common.offline')}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Right: Dislike (YT), Play/Pause & Next (comfortable >= 40px mobile tap targets) */}
              <div
                className="flex items-center gap-0.5 shrink-0"
                onClick={(e) => e.stopPropagation()}
              >
                {(isYoutubeTrack || !currentTrack.isLocal) && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      triggerHaptic('light');
                      dislikeTrack(currentTrack);
                    }}
                    className="w-10 h-10 rounded-full flex items-center justify-center text-white/70 hover:text-rose-400 active:scale-90 transition-transform shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    aria-label={t('player.dislikeTooltip')}
                  >
                    <ThumbsDown className="w-4 h-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleTogglePlay}
                  disabled={isBuffering}
                  className="w-10 h-10 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shadow-[var(--glow-shadow)] active:scale-90 transition-transform shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  aria-label={isPlaying ? t('player.pause') : t('player.play')}
                >
                  {isBuffering ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-foreground)]" />
                  ) : isPlaying ? (
                    <Pause className="w-4 h-4 fill-current" />
                  ) : (
                    <Play className="w-4 h-4 fill-current ml-0.5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    triggerHaptic('light');
                    playNext(false);
                  }}
                  className="w-10 h-10 rounded-full flex items-center justify-center text-white/85 hover:text-white active:scale-90 transition-transform shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  aria-label={t('player.next')}
                >
                  <SkipForward className="w-4 h-4" />
                </button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </>
  );
};

export default DockPlayer;
