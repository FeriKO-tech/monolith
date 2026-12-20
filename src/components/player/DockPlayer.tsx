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
  Sliders,
  AlertCircle,
  Radio,
  ThumbsDown,
  Download,
  CheckCircle2,
  Loader2,
  Share2,
  Check,
  Moon,
  ImageDown,
  PictureInPicture2,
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
import { ConnectDevicesButton } from './ConnectDevicesPopover';
import { formatTime, formatDuration, MAX_DISPLAY_DURATION_SEC } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';

const DockCurrentTime: React.FC = React.memo(() => {
  const wholeSec = useMonolithStore((s) => Math.floor(s.currentTime || 0));
  return (
    <span className="font-mono text-[10px] text-white/40 w-8 text-right tabular-nums">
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
      };
    })
  );

  const [shareCopied, setShareCopied] = useState(false);
  const [swipeOffsetX, setSwipeOffsetX] = useState(0);
  const [isDesktopTauri, setIsDesktopTauri] = useState(false);
  const [dockReaction, setDockReaction] = useState<{
    id: string;
    emoji: string;
    name: string;
  } | null>(null);
  const lastDockReactionIdRef = useRef<string | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressMiniClickRef = useRef(false);

  useEffect(() => {
    setIsDesktopTauri(isDesktopApp());
  }, []);

  // Brief floating emoji pop above DockPlayer when a Jam reaction fires
  useEffect(() => {
    const rx = jamRoom?.lastReaction;
    if (!rx?.id || rx.id === lastDockReactionIdRef.current) return;
    lastDockReactionIdRef.current = rx.id;
    if (Date.now() - rx.ts > 6000) return;

    setDockReaction({ id: rx.id, emoji: rx.emoji, name: rx.name });
    const timer = setTimeout(() => {
      setDockReaction((prev) => (prev?.id === rx.id ? null : prev));
    }, 2200);
    return () => clearTimeout(timer);
  }, [jamRoom?.lastReaction]);

  useEffect(() => {
    if (!jamRoom?.roomId) {
      lastDockReactionIdRef.current = null;
      setDockReaction(null);
    }
  }, [jamRoom?.roomId]);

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
          className="fixed md:absolute bottom-[calc(8.25rem+env(safe-area-inset-bottom))] md:bottom-24 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-4 py-2 rounded-full glass-panel border-white/20 text-white text-[11px] font-mono shadow-2xl pointer-events-auto max-w-[90vw] truncate"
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
            {/* =================================================================== */}
            <motion.div
              key="desktop-dock-player"
              initial={{ opacity: 0, y: 36 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 36 }}
              transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
              className={`hidden md:flex absolute bottom-3 left-1/2 -translate-x-1/2 z-30 w-[96%] max-w-6xl h-20 rounded-[var(--radius-lg)] glass-panel px-3 lg:px-5 items-center justify-between gap-2 lg:gap-4 shadow-2xl transition-colors duration-150 ${
                isTheaterMode ? 'pointer-events-none opacity-0 invisible' : 'opacity-100'
              }`}
              style={{
                contain: 'layout style',
                willChange: 'transform',
                backfaceVisibility: 'hidden',
              }}
            >
        {/* LEFT: Track Info & Separated Quick Actions */}
        <div className="flex items-center gap-2 lg:gap-3 flex-[1.15] lg:flex-[1.35] min-w-[165px] lg:min-w-[230px] max-w-[400px]">
          <div
            onClick={() => setTheaterMode(true)}
            className="cursor-pointer group relative shrink-0"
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
          </div>

          {/* Primary Metadata Column (Cleanly isolated so artist name reads in full) */}
          <div className="flex flex-col min-w-0 flex-1">
            <div
              className="font-display font-semibold text-sm text-white truncate cursor-pointer hover:underline"
              onClick={() => setTheaterMode(true)}
            >
              {currentTrack.title}
            </div>
            <div className="flex items-center gap-1.5 min-w-0 mt-0.5">
              <ArtistLinks
                artist={currentTrack.artist}
                onOpenArtist={(name) =>
                  openArtistPage(buildArtistNavTargetForTrack(currentTrack, name))
                }
                titlePrefix={t('nav.artistProfile')}
                className="min-w-0 text-xs text-white/60 truncate text-left"
                buttonClassName="hover:text-white hover:underline transition-colors"
              />
              {currentTrack.source && (
                <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-white/[0.08] text-white/70 border border-white/[0.1] shrink-0">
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
                <span className="hidden lg:inline-block text-[9px] font-mono uppercase px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shrink-0">
                  {t('common.offline')}
                </span>
              )}
              <div className="shrink-0">
                <MiniEqualizer isPlaying={isPlaying} />
              </div>
            </div>
          </div>

          {/* Dedicated Shrink-0 Quick Actions Block (never crowds artist text) */}
          <div className="flex items-center gap-0.5 lg:gap-1 shrink-0 pl-1 border-l border-white/[0.08]">
            {canDownloadOffline && (
              <button
                type="button"
                onClick={handleOfflineToggle}
                className={`p-1 rounded transition-colors flex items-center gap-0.5 ${
                  isOffline ? 'text-[var(--accent)]' : 'text-white/45 hover:text-white'
                }`}
                title={
                  isDownloading
                    ? t('table.downloadingPct', { pct: dlPct ?? 0 })
                    : isOffline
                    ? t('table.cachedOfflineTooltip')
                    : t('table.downloadOfflineTooltip')
                }
              >
                {isDownloading ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                    {typeof dlPct === 'number' && dlPct > 0 && (
                      <span className="font-mono text-[8px] text-white/75">{dlPct}%</span>
                    )}
                  </>
                ) : isOffline ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => startRadioForTrack(currentTrack)}
              className="p-1 rounded text-white/45 hover:text-white transition-colors"
              title={t('player.startRadioTooltip')}
            >
              <Radio className="w-3.5 h-3.5" />
            </button>
            {!currentTrack.isLocal && (
              <button
                type="button"
                onClick={handleShareTrack}
                className="hidden lg:inline-flex p-1 rounded text-white/45 hover:text-[var(--accent)] transition-colors"
                title={shareCopied ? t('player.shareLinkCopied') : t('player.copyShareLink')}
              >
                {shareCopied ? (
                  <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                ) : (
                  <Share2 className="w-3.5 h-3.5" />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setShareCardModalOpen(true);
              }}
              className="hidden xl:inline-flex p-1 rounded text-white/45 hover:text-[var(--accent)] transition-colors"
              title={t('player.shareQuoteCard')}
              aria-label={t('player.shareQuoteCard')}
            >
              <ImageDown className="w-3.5 h-3.5" />
            </button>
            {(isYoutubeTrack || !currentTrack.isLocal) && (
              <button
                type="button"
                onClick={() => dislikeTrack(currentTrack)}
                className="p-1 rounded text-white/45 hover:text-rose-400 transition-colors"
                title={t('player.dislikeTooltip')}
                aria-label={t('player.dislikeTooltip')}
              >
                <ThumbsDown className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* CENTER: Scrubber & Transport Controls */}
        <div className="flex flex-col items-center justify-center flex-1 min-w-[180px] lg:min-w-[230px] max-w-md px-1 lg:px-2">
          {/* Buttons Row */}
          <div className="flex items-center gap-2.5 lg:gap-4 mb-1">
            <button
              onClick={toggleShuffle}
              className={`p-1.5 rounded-full transition-colors ${
                isShuffled ? 'text-[var(--accent)]' : 'text-white/35 hover:text-white/70'
              }`}
              title={t('player.shuffle')}
            >
              <Shuffle className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={playPrevious}
              className="p-1.5 text-white/70 hover:text-white transition-transform active:scale-90"
              title={t('player.previous')}
            >
              <SkipBack className="w-4 h-4" />
            </button>

            <motion.button
              whileTap={{ scale: 0.92 }}
              onClick={() => handleTogglePlay()}
              disabled={isBuffering}
              className="w-10 h-10 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shadow-[var(--glow-shadow)] hover:scale-105 transition-transform disabled:opacity-80"
              title={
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
              onClick={() => playNext(false)}
              className="p-1.5 text-white/70 hover:text-white transition-transform active:scale-90"
              title={t('player.next')}
            >
              <SkipForward className="w-4 h-4" />
            </button>

            <button
              onClick={cycleRepeat}
              className={`p-1.5 rounded-full transition-colors ${
                repeatMode !== 'off' ? 'text-[var(--accent)]' : 'text-white/35 hover:text-white/70'
              }`}
              title={t('player.repeatTooltip', { mode: repeatMode })}
            >
              {repeatMode === 'one' ? (
                <Repeat1 className="w-3.5 h-3.5" />
              ) : (
                <Repeat className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          {/* Waveform Scrubber with Timecodes */}
          <div className="w-full flex items-center gap-2 lg:gap-3">
            <DockCurrentTime />
            <div className="flex-1">
              <WaveformScrubber height={22} paused={isTheaterMode} />
            </div>
            <span className="font-mono text-[10px] text-white/40 w-8">
              {formatDuration(totalDuration)}
            </span>
          </div>
        </div>

        {/* RIGHT: Volume, Context Toggles & Theater Expansion */}
        <div className="flex items-center justify-end gap-1 lg:gap-2 shrink-0">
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
                    <span className="text-[9px] font-mono text-white/80 max-w-[72px] truncate">
                      {dockReaction.name}
                    </span>
                  </motion.div>
                )}
              </AnimatePresence>
              <button
                type="button"
                onClick={() => setJamModalOpen(true)}
                className="flex items-center gap-1 px-2 py-1 rounded-[var(--radius-pill)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-[var(--accent)] font-mono text-[10px] font-bold hover:bg-[var(--accent)]/25 transition-colors shrink-0"
                title={`ECHOLITH Jam (${jamRoom.roomId})`}
              >
                <Radio className="w-3 h-3 animate-pulse" />
                <span>JAM · {Object.keys(jamRoom.participants || {}).length}</span>
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => toggleRightPanel('dsp')}
            className={`${
              sleepTimerMode !== 'off' ? 'hidden md:flex' : 'hidden lg:flex'
            } items-center gap-1 px-2 py-1 rounded-[var(--radius-pill)] font-mono text-[10px] transition-colors shrink-0 border ${
              sleepTimerMode !== 'off'
                ? 'bg-[var(--accent)]/15 border-[var(--border-active)] text-[var(--accent)] font-semibold hover:bg-[var(--accent)]/25'
                : 'bg-white/[0.04] border-[var(--border-subtle)] text-white/55 hover:text-white hover:border-[var(--border-active)]'
            }`}
            title={t('player.sleepTimerTooltip')}
          >
            <Moon className="w-3 h-3 shrink-0" />
            <span className={sleepTimerMode !== 'off' ? '' : 'hidden xl:inline'}>
              {sleepTimerMode !== 'off'
                ? formatTimerShort(sleepTimerRemainingSec)
                : t('player.sleepTimerShortBtn')}
            </span>
          </button>
          <ConnectDevicesButton variant="dock" />
          <div className="flex items-center gap-1.5 lg:gap-2 group">
            <button
              onClick={handleToggleMute}
              className="text-white/50 hover:text-white transition-colors"
            >
              {isMuted || volume === 0 ? (
                <VolumeX className="w-4 h-4 text-white/60" />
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
              className="w-12 lg:w-20 accent-[var(--accent)]"
              title={t('player.volumeTooltip', { pct: Math.round((isMuted ? 0 : volume) * 100) })}
            />
          </div>

          <div className="w-[1px] h-4 bg-white/[0.1] hidden lg:block" />

          <button
            onClick={() => toggleRightPanel('queue')}
            className={`p-1.5 lg:p-2 rounded-[var(--radius-sm)] transition-colors ${
              rightPanel === 'queue'
                ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
            }`}
            title={t('player.queueTooltip')}
          >
            <ListMusic className="w-4 h-4" />
          </button>

          <button
            onClick={() => toggleRightPanel('lyrics')}
            className={`p-1.5 lg:p-2 rounded-[var(--radius-sm)] transition-colors ${
              rightPanel === 'lyrics'
                ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
            }`}
            title={t('player.lyricsTooltip')}
          >
            <AlignLeft className="w-4 h-4" />
          </button>

          <button
            onClick={() => toggleRightPanel('dsp')}
            className={`p-1.5 lg:p-2 rounded-[var(--radius-sm)] transition-colors ${
              rightPanel === 'dsp'
                ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
            }`}
            title={t('player.dspTooltip')}
          >
            <Sliders className="w-4 h-4" />
          </button>

          {isDesktopTauri && (
            <button
              type="button"
              onClick={() => void toggleMiniPlayer()}
              className="p-1.5 lg:p-2 rounded-[var(--radius-sm)] text-white/50 hover:text-[var(--accent)] hover:bg-white/[0.06] transition-colors"
              title={t('miniPlayer.openTooltip')}
              aria-label={t('miniPlayer.openTooltip')}
            >
              <PictureInPicture2 className="w-4 h-4" />
            </button>
          )}

          <button
            onClick={() => setTheaterMode(true)}
            className="p-1.5 lg:p-2 rounded-lg text-white/50 hover:text-white hover:bg-white/[0.06] transition-colors"
            title={t('player.expandTheater')}
          >
            <Maximize2 className="w-4 h-4" />
          </button>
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
          transform: swipeOffsetX ? `translate3d(${swipeOffsetX}px, 0, 0)` : 'translate3d(0, 0, 0)',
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
            <div className="font-display font-semibold text-xs text-white truncate">
              {currentTrack.title}
            </div>
            <div className="flex items-center gap-1.5 text-[11px] text-white/55 min-w-0">
              <ArtistLinks
                artist={currentTrack.artist}
                onOpenArtist={(name) =>
                  openArtistPage(buildArtistNavTargetForTrack(currentTrack, name))
                }
                stopPropagation
                titlePrefix={t('nav.artistProfile')}
                className="truncate text-left min-w-0"
                buttonClassName="hover:text-white hover:underline"
              />
              {isOffline && (
                <span className="text-[8px] font-mono uppercase px-1 py-0.2 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shrink-0">
                  {t('common.offline')}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Right: Dislike (YT), Play/Pause & Next (comfortable >= 40px mobile tap targets) */}
        <div className="flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
          {(isYoutubeTrack || !currentTrack.isLocal) && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                triggerHaptic('light');
                dislikeTrack(currentTrack);
              }}
              className="w-10 h-10 rounded-full flex items-center justify-center text-white/55 hover:text-rose-400 active:scale-90 transition-transform shrink-0"
              aria-label={t('player.dislikeTooltip')}
            >
              <ThumbsDown className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={handleTogglePlay}
            disabled={isBuffering}
            className="w-10 h-10 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shadow-[var(--glow-shadow)] active:scale-90 transition-transform shrink-0"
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
            className="w-10 h-10 rounded-full flex items-center justify-center text-white/80 hover:text-white active:scale-90 transition-transform shrink-0"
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
