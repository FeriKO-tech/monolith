'use client';

import React, { useEffect, useState, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Minimize2,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Shuffle,
  Repeat,
  Repeat1,
  AlignLeft,
  ListMusic,
  Sliders,
  Heart,
  Radio,
  ThumbsDown,
  Download,
  CheckCircle2,
  Loader2,
  ImageDown,
} from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import audioEngine from '@/lib/audioEngine';
import { CoverArt } from '@/components/ui/CoverArt';
import { AudioVisualizer } from '@/components/visualizer/AudioVisualizer';
import { WaveformScrubber } from './WaveformScrubber';
import { LiveLyrics } from '@/components/lyrics/LiveLyrics';
import { formatTime } from '@/lib/utils';

export const TheaterMode: React.FC = () => {
  const {
    isTheaterMode,
    setTheaterMode,
    currentTrack,
    isPlaying,
    setIsPlaying,
    currentTime,
    isShuffled,
    toggleShuffle,
    repeatMode,
    cycleRepeat,
    playNext,
    playPrevious,
    visualizerMode,
    setVisualizerMode,
    likedIds,
    toggleLike,
    startRadioForTrack,
    dislikeTrack,
    offlineTrackIds,
    downloadingTrackIds,
    downloadTrackOffline,
    removeOfflineTrack,
    openArtistPage,
    setShareCardModalOpen,
    setRightPanel,
  } = useMonolithStore();

  const [showLyrics, setShowLyrics] = useState(false);
  const coverAuraRef = useRef<HTMLDivElement | null>(null);
  const theaterTouchStartRef = useRef<{ x: number; y: number } | null>(null);

  // Audio-reactive Bass Aura (direct DOM updates in rAF, zero React re-renders)
  useEffect(() => {
    if (!isTheaterMode) return;

    let animId: number;
    let bassAura = 0;

    const updateAura = () => {
      animId = requestAnimationFrame(updateAura);
      if (!coverAuraRef.current) return;

      const currentlyPlaying = useMonolithStore.getState().isPlaying;
      const bands = currentlyPlaying ? audioEngine.getFrequencyBands() : { bass: 0, mid: 0, high: 0 };
      const targetBass = bands.bass || 0;

      // Smooth lerp for organic kick breathing
      bassAura += (targetBass - bassAura) * 0.18;

      const kick = Math.max(0, bassAura - 0.12) * 1.4;
      const spread = Math.round(kick * 45);
      const blur = Math.round(kick * 65 + 20);
      const alpha = (kick * 0.55).toFixed(3);
      const scale = (1 + kick * 0.035).toFixed(3);

      coverAuraRef.current.style.boxShadow = `0 0 ${blur}px ${spread}px rgba(255, 255, 255, ${alpha}), 0 30px 60px -12px rgba(0, 0, 0, 0.85)`;
      coverAuraRef.current.style.transform = `scale(${scale})`;
    };

    updateAura();

    return () => {
      cancelAnimationFrame(animId);
    };
  }, [isTheaterMode]);

  // Keyboard shortcut Esc to exit
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isTheaterMode) {
        setTheaterMode(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isTheaterMode, setTheaterMode]);

  const handleTogglePlay = async () => {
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

  const openPanelFromTheater = (panel: 'queue' | 'lyrics' | 'dsp') => {
    if (panel === 'lyrics') {
      setShowLyrics((v) => !v);
    } else if (typeof window !== 'undefined' && window.innerWidth >= 768) {
      setTheaterMode(false);
      setRightPanel(panel);
    } else {
      // On mobile, RightPanel slides over TheaterMode cleanly
      setRightPanel(panel);
    }
  };

  const duration = currentTrack?.duration || 1;
  const isLiked = currentTrack ? !!likedIds[currentTrack.id] : false;
  const isOffline = currentTrack ? offlineTrackIds.includes(currentTrack.id) : false;
  const isDownloading = currentTrack ? downloadingTrackIds.includes(currentTrack.id) : false;
  const canDownloadOffline = Boolean(currentTrack?.streamUrl);

  return (
    <AnimatePresence>
      {isTheaterMode && currentTrack && (
        <motion.div
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 24 }}
          transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
          onTouchStart={(e) => {
            if (e.touches.length !== 1) return;
            const target = e.target as HTMLElement;
            if (target.closest('[data-lyrics-stage]')) {
              theaterTouchStartRef.current = null;
              return;
            }
            theaterTouchStartRef.current = {
              x: e.touches[0].clientX,
              y: e.touches[0].clientY,
            };
          }}
          onTouchEnd={(e) => {
            const start = theaterTouchStartRef.current;
            theaterTouchStartRef.current = null;
            if (!start || e.changedTouches.length === 0) return;
            const dx = e.changedTouches[0].clientX - start.x;
            const dy = e.changedTouches[0].clientY - start.y;
            if (dy > 75 && Math.abs(dy) > Math.abs(dx) * 1.35) {
              setTheaterMode(false);
            }
          }}
          className="fixed inset-0 z-50 bg-[#000000] text-white flex flex-col justify-between p-5 sm:p-10 pb-[calc(1.25rem+env(safe-area-inset-bottom))] overflow-y-auto select-none"
        >
          {/* Living Reactive Visualizer Background */}
          <div className="absolute inset-0 z-0 opacity-25 pointer-events-none">
            <AudioVisualizer fullscreen />
          </div>

          {/* Ambient Top Shadow / Noise */}
          <div className="absolute inset-0 bg-gradient-to-b from-black/80 via-transparent to-black/90 pointer-events-none z-1" />

          {/* TOP BAR: Header & Controls */}
          <div className="relative z-10 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-display font-black tracking-widest text-xs sm:text-sm text-white/60">
                MONOLITH
              </span>
              <span className="h-1.5 w-1.5 rounded-full bg-white/30" />
              <span className="font-mono text-[10px] sm:text-xs text-white/40 uppercase tracking-widest truncate">
                {isOffline ? 'OFFLINE STREAM' : 'ZEN THEATER'}
              </span>
            </div>

            <div className="flex items-center gap-2 sm:gap-3 shrink-0">
              {/* Visualizer Mode Switcher (desktop / tablet) */}
              <div className="hidden sm:flex items-center bg-white/[0.04] p-1 rounded-lg border border-white/[0.08]">
                {(
                  [
                    { id: 'wave' as const, label: 'Wave' },
                    { id: 'bars' as const, label: 'Bars' },
                    { id: 'mesh' as const, label: 'Mesh' },
                    { id: 'monolith3d' as const, label: '3D' },
                  ]
                ).map((modeItem) => {
                  const isActive =
                    visualizerMode === modeItem.id ||
                    (modeItem.id === 'mesh' && visualizerMode === 'particles');
                  return (
                    <button
                      key={modeItem.id}
                      onClick={() => setVisualizerMode(modeItem.id)}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-mono uppercase tracking-wider transition-all ${
                        isActive
                          ? 'bg-white text-black font-bold shadow-sm'
                          : 'text-white/50 hover:text-white'
                      }`}
                    >
                      {modeItem.label}
                    </button>
                  );
                })}
              </div>

              <button
                onClick={() => openPanelFromTheater('lyrics')}
                className={`flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-1.5 rounded-[var(--radius-sm)] text-[11px] sm:text-xs font-mono transition-all border ${
                  showLyrics
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold border-[var(--accent)] shadow-[var(--glow-shadow)]'
                    : 'bg-white/[0.05] text-white/70 border-white/[0.1] hover:text-white'
                }`}
              >
                <AlignLeft className="w-3.5 h-3.5" />
                <span>{showLyrics ? 'Cover View' : 'Lyrics'}</span>
              </button>

              <button
                onClick={() => setTheaterMode(false)}
                className="p-2 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] text-white/80 hover:text-white transition-colors"
                title="Minimize Player (Esc)"
              >
                <Minimize2 className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* CENTER STAGE: Cover Art & Track Typography or Side-by-Side / Mobile Swappable Lyrics */}
          <div className="relative z-10 flex-1 flex flex-col lg:flex-row items-center justify-center gap-6 sm:gap-12 my-4 min-h-0">
            <div
              className={`${
                showLyrics ? 'hidden lg:flex' : 'flex'
              } flex-col items-center text-center w-full max-w-md px-2`}
            >
              <motion.div
                layoutId="player-cover"
                ref={coverAuraRef}
                className="relative rounded-2xl overflow-hidden border border-white/[0.15] mb-5 sm:mb-8 will-change-transform w-60 h-60 sm:w-[340px] sm:h-[340px]"
              >
                <CoverArt
                  seed={currentTrack.coverSeed}
                  coverUrl={currentTrack.coverUrl}
                  coverFallbacks={currentTrack.coverFallbacks}
                  size={340}
                  className="w-full h-full"
                />
              </motion.div>

              <motion.h2
                layoutId="player-title"
                className="font-display text-xl sm:text-3xl font-extrabold tracking-tight text-white mb-1 sm:mb-2 line-clamp-2"
              >
                {currentTrack.title}
              </motion.h2>

              <button
                type="button"
                onClick={() => {
                  openArtistPage({ name: currentTrack.artist });
                  setTheaterMode(false);
                }}
                className="text-white/65 hover:text-white hover:underline text-sm sm:text-base font-medium mb-3 truncate max-w-full transition-colors"
                title={`Open artist profile: ${currentTrack.artist}`}
              >
                {currentTrack.artist}
              </button>

              <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2">
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono tracking-wider uppercase bg-white/[0.08] text-white/70 border border-white/[0.08]">
                  {currentTrack.genre}
                </span>
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono tracking-wider uppercase bg-white/[0.08] text-white/70 border border-white/[0.08]">
                  {currentTrack.bpm} BPM
                </span>
                {isOffline && (
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono tracking-wider uppercase bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]">
                    OFFLINE
                  </span>
                )}
              </div>

              {/* Action Row: Like, Dislike, Radio, Offline Download */}
              <div className="flex items-center justify-center gap-3 mt-4">
                <button
                  type="button"
                  onClick={() => toggleLike(currentTrack.id)}
                  className={`p-2 rounded-full border transition-all active:scale-90 ${
                    isLiked
                      ? 'bg-white text-black border-white'
                      : 'bg-white/[0.05] text-white/60 border-white/[0.1] hover:text-white'
                  }`}
                  title={isLiked ? 'Unlike' : 'Like'}
                >
                  <Heart className={`w-4 h-4 ${isLiked ? 'fill-black' : ''}`} />
                </button>

                <button
                  type="button"
                  onClick={() => startRadioForTrack(currentTrack)}
                  className="p-2 rounded-full bg-white/[0.05] text-white/60 border border-white/[0.1] hover:text-white hover:bg-white/[0.1] transition-all"
                  title="Start Radio"
                >
                  <Radio className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={() => setShareCardModalOpen(true)}
                  className="p-2 rounded-full bg-white/[0.05] text-white/60 border border-white/[0.1] hover:text-[var(--accent)] hover:bg-white/[0.1] transition-all"
                  title="Share Quote Card (PNG)"
                  aria-label="Share Quote Card"
                >
                  <ImageDown className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={() => dislikeTrack(currentTrack)}
                  className="p-2 rounded-full bg-white/[0.05] text-white/60 border border-white/[0.1] hover:text-rose-400 hover:bg-white/[0.1] transition-all"
                  title="Not Interested / Skip"
                >
                  <ThumbsDown className="w-4 h-4" />
                </button>

                {canDownloadOffline && (
                  <button
                    type="button"
                    onClick={() =>
                      isOffline
                        ? removeOfflineTrack(currentTrack.id)
                        : downloadTrackOffline(currentTrack)
                    }
                    className={`p-2 rounded-full border transition-all ${
                      isOffline
                        ? 'bg-white text-black border-white'
                        : 'bg-white/[0.05] text-white/60 border-white/[0.1] hover:text-white'
                    }`}
                    title={
                      isDownloading
                        ? 'Caching Offline...'
                        : isOffline
                        ? 'Cached Offline (Tap to remove)'
                        : 'Download Offline'
                    }
                  >
                    {isDownloading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : isOffline ? (
                      <CheckCircle2 className="w-4 h-4" />
                    ) : (
                      <Download className="w-4 h-4" />
                    )}
                  </button>
                )}
              </div>
            </div>

            {/* Kinetic Lyrics Stage (Mobile swaps cover <-> lyrics; Desktop shows side-by-side) */}
            {showLyrics && (
              <motion.div
                data-lyrics-stage="true"
                initial={{ opacity: 0, x: 30 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 30 }}
                className="flex w-full max-w-md lg:w-96 h-[340px] sm:h-[420px] lg:h-[460px] flex-col rounded-[var(--radius-lg)] bg-black/65 backdrop-blur-xl border border-[var(--border-active)] p-4 sm:p-6 shadow-2xl overflow-hidden"
              >
                <LiveLyrics compact />
              </motion.div>
            )}
          </div>

          {/* BOTTOM STAGE: Scrubber, Transport Controls & Quick Context Tabs */}
          <div className="relative z-10 max-w-2xl w-full mx-auto flex flex-col items-center space-y-4">
            {/* Waveform Scrubber */}
            <div className="w-full flex items-center gap-3 sm:gap-4">
              <span className="font-mono text-[11px] sm:text-xs text-white/50 w-9 sm:w-10 text-right">
                {formatTime(currentTime)}
              </span>
              <div className="flex-1">
                <WaveformScrubber height={30} />
              </div>
              <span className="font-mono text-[11px] sm:text-xs text-white/50 w-9 sm:w-10">
                {formatTime(duration)}
              </span>
            </div>

            {/* Big Tactile Transport Buttons */}
            <div className="flex items-center gap-6 sm:gap-8">
              <button
                onClick={toggleShuffle}
                className={`p-2 transition-colors ${
                  isShuffled ? 'text-white' : 'text-white/30 hover:text-white/70'
                }`}
                title="Shuffle"
              >
                <Shuffle className="w-5 h-5" />
              </button>

              <button
                onClick={playPrevious}
                className="p-2 text-white/70 hover:text-white transition-transform active:scale-90"
                title="Previous"
              >
                <SkipBack className="w-6 h-6" />
              </button>

              <motion.button
                whileTap={{ scale: 0.92 }}
                onClick={handleTogglePlay}
                className="w-14 h-14 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shadow-[var(--glow-shadow)] hover:scale-105 transition-transform"
              >
                {isPlaying ? (
                  <Pause className="w-6 h-6 fill-current" />
                ) : (
                  <Play className="w-6 h-6 fill-current ml-1" />
                )}
              </motion.button>

              <button
                onClick={() => playNext(false)}
                className="p-2 text-white/70 hover:text-white transition-transform active:scale-90"
                title="Next"
              >
                <SkipForward className="w-6 h-6" />
              </button>

              <button
                onClick={cycleRepeat}
                className={`p-2 transition-colors ${
                  repeatMode !== 'off' ? 'text-[var(--accent)]' : 'text-white/30 hover:text-white/70'
                }`}
                title={`Repeat: ${repeatMode}`}
              >
                {repeatMode === 'one' ? (
                  <Repeat1 className="w-5 h-5" />
                ) : (
                  <Repeat className="w-5 h-5" />
                )}
              </button>
            </div>

            {/* Mobile & Quick Context Drawer Triggers (Lyrics / Queue / DSP / FX) */}
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => openPanelFromTheater('lyrics')}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-[11px] font-mono text-white/70 hover:text-white transition-colors"
              >
                <AlignLeft className="w-3.5 h-3.5" />
                <span>Lyrics</span>
              </button>
              <button
                type="button"
                onClick={() => openPanelFromTheater('queue')}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-[11px] font-mono text-white/70 hover:text-white transition-colors"
              >
                <ListMusic className="w-3.5 h-3.5" />
                <span>Queue</span>
              </button>
              <button
                type="button"
                onClick={() => openPanelFromTheater('dsp')}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-[11px] font-mono text-white/70 hover:text-white transition-colors"
              >
                <Sliders className="w-3.5 h-3.5" />
                <span>DSP / FX</span>
              </button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default TheaterMode;
