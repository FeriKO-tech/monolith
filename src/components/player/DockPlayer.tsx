'use client';

import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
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
} from 'lucide-react';
import audioEngine from '@/lib/audioEngine';
import { useMonolithStore } from '@/lib/store';
import { buildTrackShareUrl } from '@/lib/shareUtils';
import { CoverArt } from '@/components/ui/CoverArt';
import { MiniEqualizer } from '@/components/ui/MiniEqualizer';
import { WaveformScrubber } from './WaveformScrubber';
import { formatTime } from '@/lib/utils';

export const DockPlayer: React.FC = () => {
  const {
    currentTrack,
    isPlaying,
    isBuffering,
    playbackError,
    setIsPlaying,
    currentTime,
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
    offlineTrackIds,
    downloadingTrackIds,
    downloadProgress,
    downloadTrackOffline,
    removeOfflineTrack,
    sleepTimerMode,
    sleepTimerRemainingSec,
    setShareCardModalOpen,
    jamRoom,
    setJamModalOpen,
  } = useMonolithStore();

  const [shareCopied, setShareCopied] = useState(false);
  const [swipeOffsetX, setSwipeOffsetX] = useState(0);
  const animFrameRef = useRef<number | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressMiniClickRef = useRef(false);

  // Sync Audio Engine Playback Loop
  useEffect(() => {
    const updateLoop = () => {
      if (audioEngine.isPlaying) {
        const time = audioEngine.getCurrentTime();
        setCurrentTime(time);
      }
      animFrameRef.current = requestAnimationFrame(updateLoop);
    };

    animFrameRef.current = requestAnimationFrame(updateLoop);

    return () => {
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    };
  }, [setCurrentTime]);

  // Hook audioEngine onEnded
  useEffect(() => {
    audioEngine.onEnded(() => {
      playNext(true);
    });
  }, [playNext]);

  // Handle Play / Pause Toggle
  const handleTogglePlay = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!currentTrack) return;

    if (isPlaying) {
      audioEngine.pause();
      setIsPlaying(false);
    } else {
      if (!audioEngine.isInitialized) await audioEngine.init();
      await audioEngine.resume(currentTrack.buffer, currentTime);
      setIsPlaying(true);
    }
  };

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseFloat(e.target.value);
    setVolume(val);
    audioEngine.setVolume(val);
  };

  const handleToggleMute = () => {
    toggleMute();
    audioEngine.toggleMute();
  };

  const errorToast = (
    <AnimatePresence>
      {playbackError && (
        <motion.div
          initial={{ opacity: 0, y: 12, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 8, scale: 0.94 }}
          transition={{ duration: 0.2 }}
          className="fixed md:absolute bottom-36 md:bottom-24 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-4 py-2 rounded-full bg-[#111111]/95 border border-white/20 text-white text-[11px] font-mono shadow-2xl backdrop-blur-xl pointer-events-auto max-w-[90vw] truncate"
        >
          <AlertCircle className="w-3.5 h-3.5 text-white/90 shrink-0 animate-pulse" />
          <span className="tracking-wide truncate">{playbackError}</span>
        </motion.div>
      )}
    </AnimatePresence>
  );

  if (!currentTrack) {
    return (
      <>
        {errorToast}
        <div className="hidden md:flex absolute bottom-4 left-1/2 -translate-x-1/2 z-30 w-[95%] max-w-5xl h-18 rounded-2xl glass-panel px-6 items-center justify-between pointer-events-none opacity-40">
          <span className="font-mono text-xs text-white/50">
            SELECT A TRACK TO INITIATE STREAM
          </span>
        </div>
      </>
    );
  }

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
    if (sec === null || sec < 0) return 'END';
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const duration = currentTrack.duration || 1;
  const progressPercent = Math.max(0, Math.min(100, (currentTime / duration) * 100));
  const isOffline = offlineTrackIds.includes(currentTrack.id);
  const isDownloading = downloadingTrackIds.includes(currentTrack.id);
  const dlPct = downloadProgress[currentTrack.id];
  const canDownloadOffline = Boolean(currentTrack.streamUrl);
  const isYoutubeTrack = currentTrack.source === 'youtube' || currentTrack.id.startsWith('yt-');

  const handleOfflineToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!canDownloadOffline) return;
    if (isOffline) {
      removeOfflineTrack(currentTrack.id);
    } else {
      downloadTrackOffline(currentTrack);
    }
  };

  return (
    <>
      {errorToast}

      {/* =================================================================== */}
      {/* DESKTOP DOCK PLAYER (md and up)                                     */}
      {/* =================================================================== */}
      <motion.div
        layoutId={!isTheaterMode ? 'dock-player-container' : undefined}
        className={`hidden md:flex absolute bottom-3 left-1/2 -translate-x-1/2 z-30 w-[96%] max-w-5xl h-20 rounded-[var(--radius-lg)] glass-panel px-4 sm:px-6 items-center justify-between shadow-2xl transition-colors ${
          isTheaterMode ? 'pointer-events-none opacity-0' : 'opacity-100'
        }`}
      >
        {/* LEFT: Track Info & Quick Actions */}
        <div className="flex items-center gap-3.5 w-1/4 min-w-[200px]">
          <motion.div
            layoutId={!isTheaterMode ? 'player-cover' : undefined}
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
          </motion.div>

          <div className="flex flex-col min-w-0 pr-2">
            <motion.div
              layoutId={!isTheaterMode ? 'player-title' : undefined}
              className="font-display font-semibold text-sm text-white truncate cursor-pointer hover:underline"
              onClick={() => setTheaterMode(true)}
            >
              {currentTrack.title}
            </motion.div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => openArtistPage({ name: currentTrack.artist })}
                className="text-xs text-white/55 hover:text-white hover:underline truncate text-left transition-colors"
                title={`Open artist profile: ${currentTrack.artist}`}
              >
                {currentTrack.artist}
              </button>
              {currentTrack.source && (
                <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-white/[0.08] text-white/70 border border-white/[0.1] shrink-0">
                  {currentTrack.source === 'youtube' ? 'YT' : currentTrack.source}
                </span>
              )}
              {isOffline && (
                <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shrink-0">
                  OFFLINE
                </span>
              )}
              <MiniEqualizer isPlaying={isPlaying} />

              {/* Quick Radio, Dislike, Share & Offline Cache Actions */}
              <div className="flex items-center gap-0.5 ml-0.5">
                {canDownloadOffline && (
                  <button
                    type="button"
                    onClick={handleOfflineToggle}
                    className={`p-1 rounded transition-colors flex items-center gap-0.5 ${
                      isOffline ? 'text-[var(--accent)]' : 'text-white/40 hover:text-white'
                    }`}
                    title={
                      isDownloading
                        ? `Caching offline (${dlPct ?? 0}%)...`
                        : isOffline
                        ? 'Cached Offline (Click to remove)'
                        : 'Save Offline to Device'
                    }
                  >
                    {isDownloading ? (
                      <>
                        <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)]" />
                        {typeof dlPct === 'number' && dlPct > 0 && (
                          <span className="font-mono text-[8px] text-white/75">{dlPct}%</span>
                        )}
                      </>
                    ) : isOffline ? (
                      <CheckCircle2 className="w-3 h-3 text-[var(--accent)]" />
                    ) : (
                      <Download className="w-3 h-3" />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => startRadioForTrack(currentTrack)}
                  className="p-1 rounded text-white/40 hover:text-white transition-colors"
                  title="Start Infinite Radio from current track"
                >
                  <Radio className="w-3 h-3" />
                </button>
                {!currentTrack.isLocal && (
                  <button
                    type="button"
                    onClick={handleShareTrack}
                    className="p-1 rounded text-white/40 hover:text-[var(--accent)] transition-colors"
                    title={shareCopied ? 'Link copied!' : 'Copy Share Link'}
                  >
                    {shareCopied ? (
                      <Check className="w-3 h-3 text-[var(--accent)]" />
                    ) : (
                      <Share2 className="w-3 h-3" />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShareCardModalOpen(true);
                  }}
                  className="p-1 rounded text-white/40 hover:text-[var(--accent)] transition-colors"
                  title="Generate Share Quote Card (PNG)"
                  aria-label="Generate Share Quote Card"
                >
                  <ImageDown className="w-3 h-3" />
                </button>
                {(isYoutubeTrack || !currentTrack.isLocal) && (
                  <button
                    type="button"
                    onClick={() => dislikeTrack(currentTrack)}
                    className="p-1 rounded text-white/45 hover:text-rose-400 transition-colors"
                    title="Dislike — Exclude & advance to next track"
                    aria-label="Dislike track"
                  >
                    <ThumbsDown className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* CENTER: Scrubber & Transport Controls */}
        <div className="flex flex-col items-center justify-center flex-1 max-w-xl px-2 sm:px-6">
          {/* Buttons Row */}
          <div className="flex items-center gap-4 mb-1">
            <button
              onClick={toggleShuffle}
              className={`p-1.5 rounded-full transition-colors ${
                isShuffled ? 'text-[var(--accent)]' : 'text-white/35 hover:text-white/70'
              }`}
              title="Shuffle"
            >
              <Shuffle className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={playPrevious}
              className="p-1.5 text-white/70 hover:text-white transition-transform active:scale-90"
              title="Previous (or restart)"
            >
              <SkipBack className="w-4 h-4" />
            </button>

            <motion.button
              whileTap={{ scale: 0.92 }}
              onClick={() => handleTogglePlay()}
              disabled={isBuffering}
              className="w-9 h-9 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shadow-[var(--glow-shadow)] hover:scale-105 transition-transform disabled:opacity-80"
              title={isBuffering ? 'Buffering Stream...' : isPlaying ? 'Pause' : 'Play'}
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
              title="Next"
            >
              <SkipForward className="w-4 h-4" />
            </button>

            <button
              onClick={cycleRepeat}
              className={`p-1.5 rounded-full transition-colors ${
                repeatMode !== 'off' ? 'text-[var(--accent)]' : 'text-white/35 hover:text-white/70'
              }`}
              title={`Repeat: ${repeatMode}`}
            >
              {repeatMode === 'one' ? (
                <Repeat1 className="w-3.5 h-3.5" />
              ) : (
                <Repeat className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          {/* Waveform Scrubber with Timecodes */}
          <div className="w-full flex items-center gap-3">
            <span className="font-mono text-[10px] text-white/40 w-8 text-right">
              {formatTime(currentTime)}
            </span>
            <div className="flex-1">
              <WaveformScrubber height={22} />
            </div>
            <span className="font-mono text-[10px] text-white/40 w-8">
              {formatTime(duration)}
            </span>
          </div>
        </div>

        {/* RIGHT: Volume, Context Toggles & Theater Expansion */}
        <div className="flex items-center justify-end gap-2.5 w-1/4 min-w-[200px]">
          {jamRoom && (
            <button
              type="button"
              onClick={() => setJamModalOpen(true)}
              className="hidden lg:flex items-center gap-1 px-2 py-1 rounded-[var(--radius-pill)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-[var(--accent)] font-mono text-[10px] font-bold hover:bg-[var(--accent)]/25 transition-colors shrink-0"
              title={`MONOLITH Jam (${jamRoom.roomId})`}
            >
              <Radio className="w-3 h-3 animate-pulse" />
              <span>JAM · {Object.keys(jamRoom.participants || {}).length}</span>
            </button>
          )}
          {sleepTimerMode !== 'off' && (
            <button
              type="button"
              onClick={() => toggleRightPanel('dsp')}
              className="hidden lg:flex items-center gap-1 px-2 py-1 rounded-[var(--radius-pill)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-[var(--accent)] font-mono text-[10px] hover:bg-[var(--accent)]/25 transition-colors shrink-0"
              title="Sleep Timer Active (Click to configure)"
            >
              <Moon className="w-3 h-3" />
              <span>{formatTimerShort(sleepTimerRemainingSec)}</span>
            </button>
          )}
          <div className="flex items-center gap-2 group">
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
              className="w-16 sm:w-20 accent-[var(--accent)]"
              title={`Volume: ${Math.round(volume * 100)}%`}
            />
          </div>

          <div className="w-[1px] h-4 bg-white/[0.1] hidden sm:block" />

          <button
            onClick={() => toggleRightPanel('queue')}
            className={`p-2 rounded-[var(--radius-sm)] transition-colors ${
              rightPanel === 'queue'
                ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
            }`}
            title="Queue"
          >
            <ListMusic className="w-4 h-4" />
          </button>

          <button
            onClick={() => toggleRightPanel('lyrics')}
            className={`p-2 rounded-[var(--radius-sm)] transition-colors ${
              rightPanel === 'lyrics'
                ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
            }`}
            title="Live Lyrics"
          >
            <AlignLeft className="w-4 h-4" />
          </button>

          <button
            onClick={() => toggleRightPanel('dsp')}
            className={`p-2 rounded-[var(--radius-sm)] transition-colors ${
              rightPanel === 'dsp'
                ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
            }`}
            title="DSP FX Studio"
          >
            <Sliders className="w-4 h-4" />
          </button>

          <button
            onClick={() => setTheaterMode(true)}
            className="p-2 rounded-lg text-white/50 hover:text-white hover:bg-white/[0.06] transition-colors"
            title="Expand Theater / Zen Mode"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
        </div>
      </motion.div>

      {/* =================================================================== */}
      {/* MOBILE MINI-PLAYER (< md, anchored right above Bottom Nav)          */}
      {/* Supports swipe left/right (Next/Prev) and swipe up (Theater Mode)   */}
      {/* =================================================================== */}
      <div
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
          if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) {
            setSwipeOffsetX(Math.max(-68, Math.min(68, dx * 0.55)));
          }
        }}
        onTouchEnd={(e) => {
          const start = touchStartRef.current;
          touchStartRef.current = null;
          setSwipeOffsetX(0);
          if (!start || e.changedTouches.length === 0) return;

          const dx = e.changedTouches[0].clientX - start.x;
          const dy = e.changedTouches[0].clientY - start.y;

          if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.15) {
            suppressMiniClickRef.current = true;
            if (dx < 0) {
              playNext(false);
            } else {
              playPrevious();
            }
            return;
          }

          if (dy < -45 && Math.abs(dy) > Math.abs(dx)) {
            suppressMiniClickRef.current = true;
            setTheaterMode(true);
          }
        }}
        onClick={() => {
          if (suppressMiniClickRef.current) {
            suppressMiniClickRef.current = false;
            return;
          }
          setTheaterMode(true);
        }}
        style={{
          transform: swipeOffsetX ? `translateX(${swipeOffsetX}px)` : undefined,
        }}
        className={`md:hidden fixed bottom-[calc(3.5rem+env(safe-area-inset-bottom)+6px)] inset-x-2.5 z-35 h-14 rounded-[var(--radius-md)] glass-panel px-3 flex items-center justify-between gap-2.5 shadow-2xl overflow-hidden cursor-pointer select-none touch-none transition-all duration-150 ${
          isTheaterMode ? 'pointer-events-none opacity-0' : 'opacity-100'
        }`}
      >
        {/* Top Thin Progress Strip */}
        <div className="absolute top-0 left-0 right-0 h-[2px] bg-white/10 pointer-events-none">
          <div
            className="h-full bg-[var(--accent)] transition-all duration-150"
            style={{ width: `${progressPercent}%` }}
          />
        </div>

        {/* Left: Mini Cover & Metadata */}
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <CoverArt
            seed={currentTrack.coverSeed}
            coverUrl={currentTrack.coverUrl}
            coverFallbacks={currentTrack.coverFallbacks}
            size={38}
            className="rounded-lg shrink-0"
          />
          <div className="min-w-0 flex-1">
            <div className="font-display font-semibold text-xs text-white truncate">
              {currentTrack.title}
            </div>
            <div className="flex items-center gap-1.5 text-[11px] text-white/50 truncate">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  openArtistPage({ name: currentTrack.artist });
                }}
                className="truncate text-left hover:text-white hover:underline"
              >
                {currentTrack.artist}
              </button>
              {isOffline && (
                <span className="text-[8px] font-mono uppercase px-1 py-0.2 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shrink-0">
                  OFFLINE
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Right: Dislike (YT), Play/Pause & Next */}
        <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
          {(isYoutubeTrack || !currentTrack.isLocal) && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                dislikeTrack(currentTrack);
              }}
              className="p-2 text-white/55 hover:text-rose-400 active:scale-90 transition-transform"
              aria-label="Dislike track"
            >
              <ThumbsDown className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={handleTogglePlay}
            disabled={isBuffering}
            className="w-8 h-8 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shadow-[var(--glow-shadow)] active:scale-90 transition-transform"
            aria-label={isPlaying ? 'Pause' : 'Play'}
          >
            {isBuffering ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-foreground)]" />
            ) : isPlaying ? (
              <Pause className="w-3.5 h-3.5 fill-current" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
            )}
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              playNext(false);
            }}
            className="p-2 text-white/75 hover:text-white active:scale-90 transition-transform"
            aria-label="Next Track"
          >
            <SkipForward className="w-4 h-4" />
          </button>
        </div>
      </div>
    </>
  );
};

export default DockPlayer;
