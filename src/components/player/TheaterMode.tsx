'use client';

import React, { useEffect, useState, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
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
  Video,
  Image as ImageIcon,
  Maximize2,
  AlertTriangle,
  VolumeX,
  Volume1,
  Volume2,
  Car,
  ScanLine,
  Waves,
  BarChart2,
  Orbit,
  Box,
  X,
} from 'lucide-react';
import { useMonolithStore, buildArtistNavTargetForTrack } from '@/lib/store';
import audioEngine from '@/lib/audioEngine';
import { DISMISS_MOBILE_OVERLAY_EVENT, isMobileEdgeSupported } from '@/lib/platform';
import { triggerHaptic } from '@/lib/haptics';
import { extractYtVideoId } from '@/lib/tasteEngine';
import {
  fetchOfficialVideoClip,
  getCachedOfficialVideoClip,
} from '@/lib/streamNode';
import { CoverArt } from '@/components/ui/CoverArt';
import { ErrorBoundary } from '@/components/common/ErrorBoundary';
import { ArtistLinks } from '@/components/ui/ArtistLinks';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { AudioVisualizer } from '@/components/visualizer/AudioVisualizer';
import { WaveformScrubber } from './WaveformScrubber';
import { SyncedYouTubeVideo } from './SyncedYouTubeVideo';
import { LiveLyrics } from '@/components/lyrics/LiveLyrics';
import { QueuePanel } from '@/components/queue/QueuePanel';
import { DSPPanel } from '@/components/dsp/DSPPanel';
import { formatTime, formatDuration } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';

type TheaterSidePanel = 'lyrics' | 'queue' | 'dsp' | null;

const YT_ID_FALLBACK_RE = /^[a-zA-Z0-9_-]{11}$/;

function resolveTheaterYoutubeId(
  track: { id: string; source?: string; streamUrl?: string } | null
): string | null {
  if (!track) return null;
  const direct = extractYtVideoId(track.id, track.source);
  if (direct) return direct;
  if (track.source === 'youtube' && track.streamUrl) {
    try {
      const parsed = new URL(track.streamUrl, 'http://localhost');
      const v = parsed.searchParams.get('v')?.trim();
      if (v && YT_ID_FALLBACK_RE.test(v)) return v;
    } catch {}
  }
  return null;
}

const TheaterCurrentTime: React.FC = React.memo(() => {
  const wholeSec = useMonolithStore((s) =>
    s.isTheaterMode ? Math.floor(s.currentTime || 0) : 0
  );
  return (
    <span className="font-mono text-[11px] sm:text-xs text-white/55 w-9 sm:w-10 text-right tabular-nums">
      {formatTime(wholeSec)}
    </span>
  );
});
TheaterCurrentTime.displayName = 'TheaterCurrentTime';

export const TheaterMode: React.FC = () => {
  const { t } = useTranslation();
  const {
    isTheaterMode,
    setTheaterMode,
    currentTrack,
    isPlaying,
    isShuffled,
    toggleShuffle,
    repeatMode,
    cycleRepeat,
    playNext,
    playPrevious,
    visualizerMode,
    setVisualizerMode,
    isLiked,
    toggleLike,
    startRadioForTrack,
    dislikeTrack,
    isOffline,
    isDownloading,
    dlPct,
    downloadTrackOffline,
    removeOfflineTrack,
    openArtistPage,
    setShareCardModalOpen,
    setCarModeOpen,
    setEdgeModeOpen,
    volume,
    setVolume,
    isMuted,
    toggleMute,
  } = useMonolithStore(
    useShallow((s) => {
      const ctId = s.currentTrack?.id;
      return {
        isTheaterMode: s.isTheaterMode,
        setTheaterMode: s.setTheaterMode,
        currentTrack: s.currentTrack,
        isPlaying: s.isPlaying,
        isShuffled: s.isShuffled,
        toggleShuffle: s.toggleShuffle,
        repeatMode: s.repeatMode,
        cycleRepeat: s.cycleRepeat,
        playNext: s.playNext,
        playPrevious: s.playPrevious,
        visualizerMode: s.visualizerMode,
        setVisualizerMode: s.setVisualizerMode,
        isLiked: Boolean(ctId && s.likedIds[ctId]),
        toggleLike: s.toggleLike,
        startRadioForTrack: s.startRadioForTrack,
        dislikeTrack: s.dislikeTrack,
        isOffline: Boolean(ctId && s.offlineTrackIds.includes(ctId)),
        isDownloading: Boolean(ctId && s.downloadingTrackIds.includes(ctId)),
        dlPct: ctId ? s.downloadProgress[ctId] : undefined,
        downloadTrackOffline: s.downloadTrackOffline,
        removeOfflineTrack: s.removeOfflineTrack,
        openArtistPage: s.openArtistPage,
        setShareCardModalOpen: s.setShareCardModalOpen,
        setCarModeOpen: s.setCarModeOpen,
        setEdgeModeOpen: s.setEdgeModeOpen,
        volume: s.volume,
        setVolume: s.setVolume,
        isMuted: s.isMuted,
        toggleMute: s.toggleMute,
      };
    })
  );

  const [theaterPanel, setTheaterPanel] = useState<TheaterSidePanel>(null);
  const [isLgViewport, setIsLgViewport] = useState(false);
  const [stageMode, setStageMode] = useState<'cover' | 'video'>('cover');
  const [isCinemaBackdrop, setIsCinemaBackdrop] = useState(false);
  const [blockedVideoIds, setBlockedVideoIds] = useState<Record<string, boolean>>({});
  const [resolvedClipByTrack, setResolvedClipByTrack] = useState<Record<string, string | null>>({});
  const [resolvingClipForId, setResolvingClipForId] = useState<string | null>(null);
  const [videoToast, setVideoToast] = useState<string | null>(null);
  const [isIdleHidden, setIsIdleHidden] = useState(false);
  const [isAdjustingVolume, setIsAdjustingVolume] = useState(false);
  const [bgReady, setBgReady] = useState(false);
  const [bgVisible, setBgVisible] = useState(false);
  const [canUseEdgeMode, setCanUseEdgeMode] = useState(false);

  useEffect(() => {
    const sync = () => setCanUseEdgeMode(isMobileEdgeSupported());
    sync();
    window.addEventListener('resize', sync, { passive: true });
    return () => window.removeEventListener('resize', sync);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => setIsLgViewport(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  // Defer heavy WebGL/Visualizer initialization by 200ms so the GPU open transition never stutters on shader compilation,
  // then fade the visualizer layer in smoothly (0 -> 1 over 300ms) on the next animation frame
  useEffect(() => {
    if (!isTheaterMode) {
      setBgReady(false);
      setBgVisible(false);
      return;
    }
    let rafId = 0;
    const timer = setTimeout(() => {
      setBgReady(true);
      rafId = requestAnimationFrame(() => {
        setBgVisible(true);
      });
    }, 200);
    return () => {
      clearTimeout(timer);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [isTheaterMode]);

  const coverAuraRef = useRef<HTMLDivElement | null>(null);
  const coverAuraGlowRef = useRef<HTMLDivElement | null>(null);
  const theaterSwipeOverlayRef = useRef<HTMLDivElement | null>(null);
  const coverSwipeRef = useRef<HTMLDivElement | null>(null);
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const theaterGestureRef = useRef<{
    startX: number;
    startY: number;
    startTime: number;
    axis: 'x' | 'y' | null;
    onCover: boolean;
    lastDx: number;
    lastDy: number;
  } | null>(null);
  const coverSwipeResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const videoToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const ytVideoId = resolveTheaterYoutubeId(currentTrack);
  const isYouTubeTrack = Boolean(ytVideoId);
  const currentTrackRef = useRef(currentTrack);
  currentTrackRef.current = currentTrack;
  const resolvedClipByTrackRef = useRef(resolvedClipByTrack);
  resolvedClipByTrackRef.current = resolvedClipByTrack;

  // Lazily resolve an official music video clip for studio Art Tracks when Video mode is active
  useEffect(() => {
    const track = currentTrackRef.current;
    if (!isTheaterMode || stageMode !== 'video' || !ytVideoId || !track) {
      setResolvingClipForId(null);
      return;
    }

    if (Object.prototype.hasOwnProperty.call(resolvedClipByTrackRef.current, ytVideoId)) {
      setResolvingClipForId(null);
      return;
    }

    const sessionCached = getCachedOfficialVideoClip(ytVideoId);
    if (sessionCached !== undefined) {
      setResolvedClipByTrack((prev) => ({ ...prev, [ytVideoId]: sessionCached }));
      setResolvingClipForId(null);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setResolvingClipForId(ytVideoId);

    void fetchOfficialVideoClip(
      {
        videoId: ytVideoId,
        artist: track.artist,
        title: track.title,
        duration: track.duration,
      },
      controller.signal
    )
      .then((res) => {
        if (cancelled || controller.signal.aborted) return;
        const matchedId = res.matched && res.videoId ? res.videoId : null;
        setResolvedClipByTrack((prev) => ({ ...prev, [ytVideoId]: matchedId }));
      })
      .finally(() => {
        if (!cancelled) {
          setResolvingClipForId((curr) => (curr === ytVideoId ? null : curr));
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [isTheaterMode, stageMode, ytVideoId]);

  const hasClipLookupSettled = Boolean(
    ytVideoId &&
      (Object.prototype.hasOwnProperty.call(resolvedClipByTrack, ytVideoId) ||
        getCachedOfficialVideoClip(ytVideoId) !== undefined)
  );
  const matchedClipVideoId = ytVideoId
    ? resolvedClipByTrack[ytVideoId] ?? getCachedOfficialVideoClip(ytVideoId) ?? null
    : null;
  const isResolvingClip = Boolean(
    isTheaterMode &&
      stageMode === 'video' &&
      ytVideoId &&
      resolvingClipForId === ytVideoId &&
      !hasClipLookupSettled
  );
  const effectiveVideoId =
    matchedClipVideoId && !blockedVideoIds[matchedClipVideoId] ? matchedClipVideoId : ytVideoId;
  const isCurrentEmbedBlocked = Boolean(
    ytVideoId &&
      blockedVideoIds[ytVideoId] &&
      (!matchedClipVideoId || blockedVideoIds[matchedClipVideoId])
  );
  const isVideoActive = Boolean(
    isTheaterMode && stageMode === 'video' && ytVideoId && !isCurrentEmbedBlocked
  );
  const isCinemaActive = isVideoActive && isCinemaBackdrop;

  const showToastNotice = useCallback((message: string) => {
    setVideoToast(message);
    if (videoToastTimerRef.current) clearTimeout(videoToastTimerRef.current);
    videoToastTimerRef.current = setTimeout(() => {
      setVideoToast(null);
      videoToastTimerRef.current = null;
    }, 4500);
  }, []);

  const handleEmbedRestricted = useCallback(() => {
    const failedId = effectiveVideoId || ytVideoId;
    if (failedId) {
      setBlockedVideoIds((prev) => ({ ...prev, [failedId]: true }));
    }
    // If an upgraded official clip is embed-restricted, fall back seamlessly to the track's own videoId first
    if (failedId && ytVideoId && failedId !== ytVideoId && !blockedVideoIds[ytVideoId]) {
      return;
    }
    setStageMode('cover');
    setIsCinemaBackdrop(false);
    setIsIdleHidden(false);
    showToastNotice(t('theater.videoEmbedRestrictedToast'));
  }, [effectiveVideoId, ytVideoId, blockedVideoIds, showToastNotice, t]);

  // Fall back to Cover automatically when switching to Audius/Local or restricted video
  useEffect(() => {
    if (stageMode === 'video' && (!isYouTubeTrack || isCurrentEmbedBlocked)) {
      if (isCurrentEmbedBlocked) {
        showToastNotice(t('theater.videoEmbedRestrictedToast'));
      }
      setStageMode('cover');
      setIsCinemaBackdrop(false);
      setIsIdleHidden(false);
    }
  }, [stageMode, isYouTubeTrack, isCurrentEmbedBlocked, showToastNotice, t]);

  // Clean timer cleanup on unmount
  useEffect(() => {
    return () => {
      if (videoToastTimerRef.current) clearTimeout(videoToastTimerRef.current);
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      if (coverSwipeResetTimerRef.current) clearTimeout(coverSwipeResetTimerRef.current);
    };
  }, []);

  // Reset GPU swipe transforms cleanly when track switches or TheaterMode closes
  useEffect(() => {
    theaterGestureRef.current = null;
    if (coverSwipeResetTimerRef.current) {
      clearTimeout(coverSwipeResetTimerRef.current);
      coverSwipeResetTimerRef.current = null;
    }
    if (coverSwipeRef.current) {
      coverSwipeRef.current.style.transition = '';
      coverSwipeRef.current.style.transform = 'translate3d(0, 0, 0)';
      coverSwipeRef.current.style.opacity = '1';
    }
    if (theaterSwipeOverlayRef.current) {
      theaterSwipeOverlayRef.current.style.transition = '';
      theaterSwipeOverlayRef.current.style.transform = 'translate3d(0, 0, 0)';
      theaterSwipeOverlayRef.current.style.opacity = '1';
    }
  }, [currentTrack?.id, isTheaterMode]);

  // Auto-hide header & secondary chrome in Video / Cinema mode after 4.5s of mouse inactivity during playback,
  // but keep controls visible whenever Lyrics, DSP / FX, or Queue is active inside Zen Theater.
  const shouldHoldControlsVisible = theaterPanel !== null;
  const isMobileInlineLyrics = theaterPanel === 'lyrics' && !isLgViewport;
  const isMobileBottomSheet =
    (theaterPanel === 'queue' || theaterPanel === 'dsp') && !isLgViewport;

  // Let Android hardware/gesture Back close inline mobile Lyrics or Queue/DSP sheet before exiting TheaterMode
  useEffect(() => {
    if (!isTheaterMode || !theaterPanel) return;
    const onDismissOverlay = (e: Event) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      setTheaterPanel(null);
    };
    window.addEventListener(DISMISS_MOBILE_OVERLAY_EVENT, onDismissOverlay);
    return () => {
      window.removeEventListener(DISMISS_MOBILE_OVERLAY_EVENT, onDismissOverlay);
    };
  }, [isTheaterMode, theaterPanel]);

  const resetIdleActivity = useCallback(() => {
    setIsIdleHidden(false);
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    if (
      isTheaterMode &&
      stageMode === 'video' &&
      isYouTubeTrack &&
      isPlaying &&
      !shouldHoldControlsVisible
    ) {
      idleTimerRef.current = setTimeout(() => {
        setIsIdleHidden(true);
      }, 4500);
    }
  }, [isTheaterMode, stageMode, isYouTubeTrack, isPlaying, shouldHoldControlsVisible]);

  useEffect(() => {
    if (
      !(
        isTheaterMode &&
        stageMode === 'video' &&
        isYouTubeTrack &&
        isPlaying &&
        !shouldHoldControlsVisible
      )
    ) {
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      setIsIdleHidden(false);
      return;
    }

    resetIdleActivity();

    const onActivity = () => resetIdleActivity();
    window.addEventListener('mousemove', onActivity, { passive: true });
    window.addEventListener('pointermove', onActivity, { passive: true });
    window.addEventListener('mousedown', onActivity, { passive: true });
    window.addEventListener('touchstart', onActivity, { passive: true });
    window.addEventListener('keydown', onActivity);

    return () => {
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      window.removeEventListener('mousemove', onActivity);
      window.removeEventListener('pointermove', onActivity);
      window.removeEventListener('mousedown', onActivity);
      window.removeEventListener('touchstart', onActivity);
      window.removeEventListener('keydown', onActivity);
    };
  }, [isTheaterMode, stageMode, isYouTubeTrack, isPlaying, shouldHoldControlsVisible, resetIdleActivity]);

  // GPU-composited Audio-Reactive Bass Aura (opacity + scale3d only, disabled in 3D mode to keep fullscreen WebGL at 144Hz)
  const is3dMode = visualizerMode === 'monolith3d';
  useEffect(() => {
    const resetAura = () => {
      if (coverAuraRef.current) {
        coverAuraRef.current.style.transform = 'scale3d(1, 1, 1)';
      }
      if (coverAuraGlowRef.current) {
        coverAuraGlowRef.current.style.opacity = is3dMode ? '0.28' : '0.12';
        coverAuraGlowRef.current.style.transform = 'scale3d(1, 1, 1)';
      }
    };

    if (!isTheaterMode || isVideoActive || !isPlaying || is3dMode) {
      resetAura();
      return;
    }

    let animId = 0;
    let isDisposed = false;
    let bassAura = 0;
    let lastTime = performance.now();
    let lastWrittenAlpha = -1;
    let lastWrittenScale = -1;
    let lastWrittenGlowScale = -1;

    const updateAura = (now: number) => {
      animId = 0;
      if (isDisposed || document.hidden || !isPlayingRef.current) return;

      const dt = Math.min(0.05, Math.max(0, (now - lastTime) * 0.001));
      lastTime = now;

      const bands = audioEngine.getFrequencyBands();
      const targetBass = bands.bass || 0;

      // Frame-rate-independent smoothing (consistent across 60Hz & 144Hz)
      const smooth = 1 - Math.exp(-12 * dt);
      bassAura += (targetBass - bassAura) * smooth;

      const kick = Math.max(0, bassAura - 0.12) * 1.4;
      const alphaNum = Math.min(0.85, Math.max(0.12, kick * 0.72));
      const scaleNum = 1 + kick * 0.035;
      const glowScaleNum = 1 + kick * 0.08;

      if (coverAuraRef.current && Math.abs(scaleNum - lastWrittenScale) >= 0.001) {
        lastWrittenScale = scaleNum;
        const scale = scaleNum.toFixed(3);
        coverAuraRef.current.style.transform = `scale3d(${scale}, ${scale}, 1)`;
      }
      if (coverAuraGlowRef.current) {
        if (Math.abs(alphaNum - lastWrittenAlpha) >= 0.001) {
          lastWrittenAlpha = alphaNum;
          coverAuraGlowRef.current.style.opacity = alphaNum.toFixed(3);
        }
        if (Math.abs(glowScaleNum - lastWrittenGlowScale) >= 0.001) {
          lastWrittenGlowScale = glowScaleNum;
          const glowScale = glowScaleNum.toFixed(3);
          coverAuraGlowRef.current.style.transform = `scale3d(${glowScale}, ${glowScale}, 1)`;
        }
      }

      animId = requestAnimationFrame(updateAura);
    };

    const handleVisibility = () => {
      if (document.hidden) {
        if (animId) {
          cancelAnimationFrame(animId);
          animId = 0;
        }
      } else if (!animId && !isDisposed && isPlayingRef.current) {
        lastTime = performance.now();
        animId = requestAnimationFrame(updateAura);
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    if (!document.hidden) {
      lastTime = performance.now();
      animId = requestAnimationFrame(updateAura);
    }

    return () => {
      isDisposed = true;
      document.removeEventListener('visibilitychange', handleVisibility);
      if (animId) cancelAnimationFrame(animId);
    };
  }, [isTheaterMode, isVideoActive, isPlaying, is3dMode]);

  // Keyboard shortcut Esc to exit (attached only while Theater Mode is open)
  useEffect(() => {
    if (!isTheaterMode) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        setTheaterMode(false);
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const state = useMonolithStore.getState();

      if (e.code === 'KeyM' || e.key.toLowerCase() === 'm') {
        e.preventDefault();
        state.toggleMute();
        audioEngine.toggleMute();
        return;
      }

      if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
        e.preventDefault();
        const delta = e.code === 'ArrowUp' ? 0.05 : -0.05;
        const base = state.isMuted ? 0 : state.volume;
        const nextVol = Math.max(0, Math.min(1, Number((base + delta).toFixed(2))));
        if (state.isMuted && nextVol > 0) {
          state.toggleMute();
          audioEngine.toggleMute();
        }
        state.setVolume(nextVol);
        audioEngine.setVolume(nextVol);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isTheaterMode, setTheaterMode]);

  const applyVolumeValue = (rawVal: number) => {
    const clamped = Math.max(0, Math.min(1, Number(rawVal.toFixed(2))));
    if (isMuted && clamped > 0) {
      toggleMute();
      audioEngine.toggleMute();
    }
    setVolume(clamped);
    audioEngine.setVolume(clamped);
  };

  const handleToggleMute = () => {
    toggleMute();
    audioEngine.toggleMute();
  };

  const handleVolumeWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    resetIdleActivity();
    const base = isMuted ? 0 : volume;
    const step = e.deltaY < 0 ? 0.05 : -0.05;
    applyVolumeValue(base + step);
  };

  const handleTogglePlay = async () => {
    if (!currentTrack) return;
    triggerHaptic('light');
    await useMonolithStore.getState().togglePlay();
  };

  const toggleTheaterPanel = useCallback(
    (panel: Exclude<TheaterSidePanel, null>) => {
      setIsIdleHidden(false);
      setTheaterPanel((prev) => (prev === panel ? null : panel));
    },
    []
  );

  const duration = currentTrack?.duration || 0;
  const canDownloadOffline = Boolean(currentTrack?.streamUrl);
  const visualizerOpacityClass =
    visualizerMode === 'monolith3d'
      ? 'opacity-100'
      : visualizerMode === 'mesh' || visualizerMode === 'particles'
      ? 'opacity-85'
      : 'opacity-60';

  const resetSwipeTransformsWithSpring = useCallback((axis: 'x' | 'y' | 'both') => {
    if ((axis === 'x' || axis === 'both') && coverSwipeRef.current) {
      coverSwipeRef.current.style.transition =
        'transform 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease-out';
      coverSwipeRef.current.style.transform = 'translate3d(0, 0, 0)';
      coverSwipeRef.current.style.opacity = '1';
    }
    if ((axis === 'y' || axis === 'both') && theaterSwipeOverlayRef.current) {
      theaterSwipeOverlayRef.current.style.transition =
        'transform 280ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease-out';
      theaterSwipeOverlayRef.current.style.transform = 'translate3d(0, 0, 0)';
      theaterSwipeOverlayRef.current.style.opacity = '1';
    }
  }, []);

  const handleTheaterTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (isLgViewport || e.touches.length !== 1) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      // Exclude interactive controls, scrubber, scrollable panels, and 3D/video canvases
      if (
        target.closest(
          'button, a, input, select, textarea, [role="slider"], [data-waveform-scrubber], [data-lyrics-stage], [data-theater-panel], [data-no-theater-swipe], canvas, iframe'
        )
      ) {
        theaterGestureRef.current = null;
        return;
      }

      const touch = e.touches[0];
      const onCover = Boolean(target.closest('[data-theater-cover-stage]'));
      theaterGestureRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: performance.now(),
        axis: null,
        onCover,
        lastDx: 0,
        lastDy: 0,
      };
    },
    [isLgViewport]
  );

  const handleTheaterTouchMove = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      const g = theaterGestureRef.current;
      if (!g || e.touches.length !== 1) return;
      const touch = e.touches[0];
      const dx = touch.clientX - g.startX;
      const dy = touch.clientY - g.startY;
      g.lastDx = dx;
      g.lastDy = dy;

      if (!g.axis) {
        const absX = Math.abs(dx);
        const absY = Math.abs(dy);
        if (absX < 8 && absY < 8) return;

        if (
          g.onCover &&
          !isVideoActive &&
          !isCinemaActive &&
          !theaterPanel &&
          absX > absY * 1.3
        ) {
          g.axis = 'x';
          if (coverSwipeRef.current) {
            coverSwipeRef.current.style.transition = 'none';
          }
        } else if (dy > 0 && dy > absX * 1.3) {
          g.axis = 'y';
          if (theaterSwipeOverlayRef.current) {
            theaterSwipeOverlayRef.current.style.transition = 'none';
          }
        } else {
          // Upward scroll or ambiguous diagonal movement: yield cleanly to native scroll
          theaterGestureRef.current = null;
          return;
        }
      }

      if (g.axis === 'x' && coverSwipeRef.current) {
        const sign = dx < 0 ? -1 : 1;
        const absX = Math.abs(dx);
        const visualDx = sign * (absX <= 160 ? absX : 160 + (absX - 160) * 0.35);
        const opacity = Math.max(0.45, 1 - absX / 280);
        coverSwipeRef.current.style.transform = `translate3d(${visualDx.toFixed(1)}px, 0, 0)`;
        coverSwipeRef.current.style.opacity = opacity.toFixed(3);
      } else if (g.axis === 'y' && theaterSwipeOverlayRef.current) {
        const visualDy = Math.max(0, dy);
        const opacity = Math.max(0.55, 1 - visualDy / 520);
        theaterSwipeOverlayRef.current.style.transform = `translate3d(0, ${visualDy.toFixed(1)}px, 0)`;
        theaterSwipeOverlayRef.current.style.opacity = opacity.toFixed(3);
      }
    },
    [isCinemaActive, isVideoActive, theaterPanel]
  );

  const handleTheaterTouchEnd = useCallback(() => {
    const g = theaterGestureRef.current;
    theaterGestureRef.current = null;
    if (!g || !g.axis) return;

    const dt = Math.max(16, performance.now() - g.startTime);

    if (g.axis === 'x') {
      const absX = Math.abs(g.lastDx);
      const vx = absX / dt;
      if (absX >= 72 || (absX >= 36 && vx >= 0.45)) {
        triggerHaptic('light');
        const dir = g.lastDx < 0 ? -1 : 1;
        if (coverSwipeRef.current) {
          coverSwipeRef.current.style.transition = 'transform 160ms ease-out, opacity 160ms ease-out';
          coverSwipeRef.current.style.transform = `translate3d(${dir * 120}px, 0, 0)`;
          coverSwipeRef.current.style.opacity = '0';
        }
        if (dir < 0) {
          playNext(false);
        } else {
          playPrevious();
        }
        if (coverSwipeResetTimerRef.current) clearTimeout(coverSwipeResetTimerRef.current);
        coverSwipeResetTimerRef.current = setTimeout(() => {
          coverSwipeResetTimerRef.current = null;
          resetSwipeTransformsWithSpring('x');
        }, 180);
      } else {
        resetSwipeTransformsWithSpring('x');
      }
      return;
    }

    if (g.axis === 'y') {
      const dy = Math.max(0, g.lastDy);
      const vy = dy / dt;
      if (dy >= 110 || (dy >= 55 && vy >= 0.5)) {
        triggerHaptic('light');
        setTheaterMode(false);
      } else {
        resetSwipeTransformsWithSpring('y');
      }
    }
  }, [playNext, playPrevious, resetSwipeTransformsWithSpring, setTheaterMode]);

  const handleTheaterTouchCancel = useCallback(() => {
    const g = theaterGestureRef.current;
    theaterGestureRef.current = null;
    if (g?.axis) {
      resetSwipeTransformsWithSpring(g.axis);
    }
  }, [resetSwipeTransformsWithSpring]);

  return (
    <AnimatePresence>
      {isTheaterMode && currentTrack && (
        <motion.div
          key="monolith-zen-theater"
          initial={{ opacity: 0, y: 24, scale: 0.975 }}
          animate={{
            opacity: 1,
            y: 0,
            scale: 1,
            transition: { duration: 0.28, ease: [0.22, 1, 0.36, 1] },
          }}
          exit={{
            opacity: 0,
            y: 18,
            scale: 0.985,
            transition: { duration: 0.2, ease: [0.4, 0, 1, 1] },
          }}
          className="fixed inset-0 z-50 bg-[#06060a] text-white overflow-hidden select-none"
          style={{ contain: 'layout style paint', willChange: 'transform, opacity' }}
        >
          <div
            ref={theaterSwipeOverlayRef}
            onTouchStart={handleTheaterTouchStart}
            onTouchMove={handleTheaterTouchMove}
            onTouchEnd={handleTheaterTouchEnd}
            onTouchCancel={handleTheaterTouchCancel}
            className="relative w-full h-full will-change-transform"
          >
          {/* Instant Accent Radial Gradient Backdrop (visible immediately during the 200ms transition before WebGL mounts) */}
          <div
            aria-hidden="true"
            className="absolute inset-0 z-0 pointer-events-none"
            style={{
              background:
                'radial-gradient(circle at 50% 44%, rgba(var(--accent-rgb, 255, 255, 255), 0.16) 0%, rgba(var(--accent-secondary-rgb, 161, 161, 170), 0.06) 36%, #06060a 76%)',
            }}
          />

          {/* BACKGROUND LAYER: Full-Bleed Cinema YouTube Backdrop OR Deferred Fullscreen Audio Visualizer */}
          {isCinemaActive && effectiveVideoId && !isResolvingClip ? (
            <div className="absolute inset-0 z-0 overflow-hidden bg-black pointer-events-none">
              <SyncedYouTubeVideo
                key={`cinema-${effectiveVideoId}`}
                videoId={effectiveVideoId}
                cinema
                coverSeed={currentTrack.coverSeed}
                coverUrl={currentTrack.coverUrl}
                coverFallbacks={currentTrack.coverFallbacks}
                onEmbedRestricted={handleEmbedRestricted}
              />
            </div>
          ) : (
            <div
              className={`absolute inset-0 z-0 pointer-events-none transition-opacity duration-300 ${
                bgVisible ? visualizerOpacityClass : 'opacity-0'
              }`}
              style={{ contain: 'strict' }}
            >
              {bgReady && (
                <ErrorBoundary
                  variant="inline"
                  moduleName="Visualizer"
                  resetKey={visualizerMode}
                  title={t('errorBoundary.visualizerTitle')}
                  description={t('errorBoundary.visualizerDesc')}
                  onReset={() => setVisualizerMode('bars')}
                  className="absolute bottom-28 left-1/2 -translate-x-1/2 z-20 max-w-sm w-[calc(100%-2rem)]"
                >
                  <AudioVisualizer fullscreen paused={isCinemaActive} />
                </ErrorBoundary>
              )}
            </div>
          )}

          {/* Ambient Vignette Overlays */}
          <div
            className={`absolute inset-0 pointer-events-none z-[1] transition-opacity duration-300 ${
              isCinemaActive
                ? 'bg-[radial-gradient(circle_at_center,rgba(0,0,0,0.22)_0%,rgba(0,0,0,0.72)_72%,rgba(0,0,0,0.92)_100%)]'
                : 'bg-gradient-to-b from-black/65 via-black/15 to-black/80'
            }`}
          />
          {isCinemaActive && (
            <div className="absolute inset-0 pointer-events-none z-[1] bg-gradient-to-b from-black/75 via-transparent to-black/90" />
          )}

          {/* Embed Restriction / Video Mode Toast */}
          <AnimatePresence>
            {videoToast && (
              <motion.div
                initial={{ opacity: 0, y: -12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
                className="absolute top-16 sm:top-20 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-4 py-2 rounded-full bg-black/85 border border-[var(--border-active)] text-xs font-mono text-white shadow-[var(--glow-shadow)] max-w-[92vw]"
              >
                <AlertTriangle className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span className="truncate">{videoToast}</span>
              </motion.div>
            )}
          </AnimatePresence>

          {/* FOREGROUND CONTENT SHELL (TOP BAR + CENTER STAGE + BOTTOM CONTROLS) */}
          <div className="relative z-10 w-full h-full overflow-hidden flex flex-col justify-between px-4 sm:px-6 lg:px-10 pt-0 md:pt-6 lg:pt-8 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">

          {/* TOP BAR: Clean mobile bar (Cover/Video left, Minimize right); full bar on md+ */}
          <div
            className={`relative z-20 shrink-0 flex items-center justify-between gap-2.5 lg:gap-3 min-w-0 w-full pt-[max(0.75rem,env(safe-area-inset-top))] md:pt-0 transition-[opacity,transform] duration-300 ${
              isIdleHidden
                ? 'opacity-0 -translate-y-2 pointer-events-none'
                : 'opacity-100 translate-y-0'
            }`}
          >
            <div className="hidden md:flex items-center gap-2 min-w-0 shrink overflow-hidden">
              <BrandLogo className="w-4 h-4 text-white/75 shrink-0" />
              <span className="font-display font-black tracking-widest text-xs sm:text-sm text-white/60 whitespace-nowrap shrink-0">
                ECHOLITH
              </span>
              <span className="hidden lg:inline-block h-1.5 w-1.5 rounded-full bg-white/30 shrink-0" />
              <span className="hidden lg:inline font-mono text-[10px] sm:text-xs text-white/45 uppercase tracking-widest truncate min-w-0">
                {isOffline
                  ? t('theater.offlineStream')
                  : isCinemaActive
                  ? t('theater.cinemaBackdrop')
                  : isVideoActive
                  ? t('theater.videoClip')
                  : t('theater.zenTheater')}
              </span>
            </div>

            <div
              data-theater-topbar="true"
              className="flex-1 md:flex-initial flex items-center justify-between md:justify-end gap-2 md:gap-2.5 lg:gap-3 min-w-0 shrink max-w-full md:overflow-x-auto scrollbar-none py-1 -my-1"
            >
              {/* Mobile Compact Visualizer Mode Pill (< md, shown in Cover mode) */}
              {!isCinemaActive && !isVideoActive && (
                <div
                  data-theater-topbar-group="visualizer"
                  className="flex md:hidden items-center bg-black/60 p-0.5 rounded-full border border-white/15 gap-0.5 shrink-0"
                >
                  {(
                    [
                      { id: 'wave' as const, label: t('theater.waveMode'), icon: Waves },
                      { id: 'bars' as const, label: t('theater.barsMode'), icon: BarChart2 },
                      { id: 'mesh' as const, label: t('theater.meshMode'), icon: Orbit },
                      { id: 'monolith3d' as const, label: t('theater.mode3d'), icon: Box },
                    ]
                  ).map((modeItem) => {
                    const Icon = modeItem.icon;
                    const isActive =
                      visualizerMode === modeItem.id ||
                      (modeItem.id === 'mesh' && visualizerMode === 'particles');
                    return (
                      <button
                        key={modeItem.id}
                        type="button"
                        onClick={() => setVisualizerMode(modeItem.id)}
                        title={modeItem.label}
                        aria-label={modeItem.label}
                        className={`w-7 h-7 flex items-center justify-center rounded-full whitespace-nowrap shrink-0 transition-all ${
                          isActive
                            ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                            : 'text-white/55 hover:text-white'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5 shrink-0" />
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Visualizer Mode Switcher (desktop md+ & hidden while Cinema replaces BG) */}
              {!isCinemaActive && (
                <div className="hidden md:flex items-center bg-black/55 p-1 rounded-lg border border-white/10 gap-0.5 shrink-0">
                  {(
                    [
                      { id: 'wave' as const, label: t('theater.waveMode') },
                      { id: 'bars' as const, label: t('theater.barsMode') },
                      { id: 'mesh' as const, label: t('theater.meshMode') },
                      { id: 'monolith3d' as const, label: t('theater.mode3d') },
                    ]
                  ).map((modeItem) => {
                    const isActive =
                      visualizerMode === modeItem.id ||
                      (modeItem.id === 'mesh' && visualizerMode === 'particles');
                    return (
                      <button
                        key={modeItem.id}
                        type="button"
                        onClick={() => setVisualizerMode(modeItem.id)}
                        className={`px-2 lg:px-2.5 py-1 rounded-md text-[11px] font-mono uppercase tracking-wider whitespace-nowrap shrink-0 transition-colors duration-150 ${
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
              )}

              {/* Cover | Video Switcher (icon-only below 460px to guarantee clear spacing without overlap) */}
              <div
                data-theater-topbar-group="stage-mode"
                className="flex items-center gap-2 lg:gap-2.5 shrink-0"
              >
                {!isYouTubeTrack && (isCinemaActive || isVideoActive) && (
                  <div className="md:hidden w-8 h-8 shrink-0" aria-hidden="true" />
                )}

                <div
                  className={`${
                    isYouTubeTrack ? 'flex' : 'hidden md:flex'
                  } items-center bg-black/60 md:bg-black/55 p-0.5 sm:p-1 rounded-full sm:rounded-lg border border-white/15 md:border-white/10 gap-0.5 shrink-0`}
                  role="group"
                  aria-label={t('theater.zenTheater')}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setStageMode('cover');
                      setIsCinemaBackdrop(false);
                      setIsIdleHidden(false);
                    }}
                    className={`flex items-center justify-center gap-1 max-[460px]:w-7 max-[460px]:h-7 max-[460px]:p-0 px-2 sm:px-2.5 py-1 rounded-full sm:rounded-md text-[11px] font-mono whitespace-nowrap shrink-0 transition-colors duration-150 ${
                      stageMode === 'cover'
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                        : 'text-white/60 hover:text-white'
                    }`}
                    title={t('theater.staticCoverTooltip')}
                    aria-label={t('theater.coverBtn')}
                  >
                    <ImageIcon className="w-3.5 h-3.5 sm:w-3 sm:h-3 shrink-0" />
                    <span className="max-[460px]:hidden">{t('theater.coverBtn')}</span>
                  </button>
                  <span
                    className="inline-flex shrink-0"
                    title={
                      isYouTubeTrack
                        ? isCurrentEmbedBlocked
                          ? t('theater.videoEmbedRestrictedToast')
                          : t('theater.videoTooltip')
                        : t('theater.videoUnavailableTooltip')
                    }
                  >
                    <button
                      type="button"
                      disabled={!isYouTubeTrack}
                      onClick={() => {
                        if (!isYouTubeTrack || !ytVideoId) return;
                        if (isCurrentEmbedBlocked) {
                          showToastNotice(t('theater.videoEmbedRestrictedToast'));
                          return;
                        }
                        setStageMode('video');
                      }}
                      className={`flex items-center justify-center gap-1 max-[460px]:w-7 max-[460px]:h-7 max-[460px]:p-0 px-2 sm:px-2.5 py-1 rounded-full sm:rounded-md text-[11px] font-mono whitespace-nowrap shrink-0 transition-colors duration-150 ${
                        !isYouTubeTrack
                          ? 'text-white/30 opacity-45 cursor-not-allowed'
                          : stageMode === 'video' && !isCurrentEmbedBlocked
                          ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                          : 'text-white/60 hover:text-white'
                      }`}
                      title={
                        isYouTubeTrack
                          ? isCurrentEmbedBlocked
                            ? t('theater.videoEmbedRestrictedToast')
                            : t('theater.videoTooltip')
                          : t('theater.videoUnavailableTooltip')
                      }
                      aria-label={t('theater.videoBtn')}
                    >
                      <Video className="w-3.5 h-3.5 sm:w-3 sm:h-3 shrink-0" />
                      <span className="max-[460px]:hidden">{t('theater.videoBtn')}</span>
                    </button>
                  </span>
                </div>

                {/* Cinema Backdrop Toggle (available in Video mode) */}
                {isVideoActive && (
                  <button
                    type="button"
                    onClick={() => setIsCinemaBackdrop((v) => !v)}
                    className={`flex items-center gap-1.5 px-2.5 xl:px-3 py-1.5 rounded-[var(--radius-sm)] text-[11px] font-mono whitespace-nowrap shrink-0 transition-colors duration-150 border ${
                      isCinemaBackdrop
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold border-[var(--accent)] shadow-[var(--glow-shadow)]'
                        : 'bg-black/55 text-white/75 border-white/10 hover:text-white'
                    }`}
                    title={t('theater.cinemaTooltip')}
                  >
                    <Maximize2 className="w-3.5 h-3.5 shrink-0" />
                    <span className="hidden xl:inline">{t('theater.cinemaBtn')}</span>
                  </button>
                )}
              </div>

              <div
                data-theater-topbar-group="actions"
                className="flex items-center gap-1.5 md:gap-2.5 lg:gap-3 shrink-0"
              >
                {canUseEdgeMode && (
                  <button
                    type="button"
                    data-theater-edge-btn="true"
                    onClick={() => {
                      setTheaterMode(false);
                      setEdgeModeOpen(true);
                    }}
                    className="inline-flex md:hidden items-center justify-center w-8 h-8 rounded-full text-xs font-mono whitespace-nowrap shrink-0 bg-black/60 text-white/75 border border-white/15 hover:text-white hover:border-[var(--border-active)] transition-colors duration-150"
                    title={t('edgeMode.navLabel')}
                    aria-label={t('edgeMode.navLabel')}
                  >
                    <ScanLine className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setTheaterMode(false);
                    setCarModeOpen(true);
                  }}
                  className="inline-flex items-center justify-center gap-1.5 w-8 h-8 md:w-auto md:h-auto md:px-2.5 xl:px-3 md:py-1.5 rounded-full md:rounded-[var(--radius-sm)] text-xs font-mono whitespace-nowrap shrink-0 bg-black/60 md:bg-black/55 text-white/75 border border-white/15 md:border-white/10 hover:text-white hover:border-[var(--border-active)] transition-colors duration-150"
                  title={t('carMode.navLabel')}
                  aria-label={t('carMode.navLabel')}
                >
                  <Car className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                  <span className="hidden xl:inline">{t('carMode.shortBtn')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => toggleTheaterPanel('lyrics')}
                  className={`hidden md:inline-flex items-center gap-1.5 xl:gap-2 px-2.5 xl:px-3 py-1.5 rounded-[var(--radius-sm)] text-xs font-mono whitespace-nowrap shrink-0 transition-colors duration-150 border ${
                    theaterPanel === 'lyrics'
                      ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold border-[var(--accent)] shadow-[var(--glow-shadow)]'
                      : 'bg-black/55 text-white/75 border-white/10 hover:text-white'
                  }`}
                  title={t('theater.lyricsToggleTooltip')}
                >
                  <AlignLeft className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden xl:inline">
                    {theaterPanel === 'lyrics'
                      ? t('theater.standardViewBtn')
                      : t('theater.lyricsFocusBtn')}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setTheaterMode(false)}
                  className="w-8 h-8 md:w-auto md:h-auto md:p-2 rounded-full md:rounded-lg flex items-center justify-center whitespace-nowrap shrink-0 bg-black/60 md:bg-black/55 hover:bg-white/[0.15] border border-white/15 md:border-white/10 text-white/85 hover:text-white transition-colors"
                  title={t('theater.minimizeTooltip')}
                  aria-label={t('theater.minimizeTooltip')}
                >
                  <Minimize2 className="w-3.5 h-3.5 md:w-4 md:h-4 shrink-0" />
                </button>
              </div>
            </div>
          </div>

          {/* CENTER STAGE: Cover Art / Inline Video / Frameless Mobile Lyrics + Desktop Side Panel */}
          <div
            className={`relative z-10 min-h-0 flex-1 flex flex-col lg:flex-row items-center ${
              isMobileInlineLyrics
                ? 'justify-stretch overflow-hidden py-1.5 sm:py-3'
                : isCinemaActive
                ? theaterPanel && isLgViewport
                  ? 'justify-end lg:items-end lg:justify-between overflow-y-auto scrollbar-none py-3 sm:py-4 pb-2'
                  : 'justify-end lg:items-end lg:justify-center overflow-y-auto scrollbar-none py-3 sm:py-4 pb-2'
                : 'justify-center overflow-y-auto scrollbar-none py-3 sm:py-4'
            } gap-5 sm:gap-8 xl:gap-12`}
          >
            {isMobileInlineLyrics ? (
              <motion.div
                key="theater-mobile-inline-lyrics"
                data-lyrics-stage="true"
                data-theater-panel="lyrics"
                data-theater-inline-lyrics="true"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 10 }}
                transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                onPointerDown={resetIdleActivity}
                className="relative w-full max-w-xl mx-auto flex-1 min-h-0 flex flex-col overflow-hidden"
              >
                {/* Gentle radial contrast scrim so frameless lyrics stay crisp over live visualizer */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 -mx-4 rounded-3xl"
                  style={{
                    background:
                      'radial-gradient(ellipse at 50% 50%, rgba(6, 6, 10, 0.52) 0%, rgba(6, 6, 10, 0.24) 68%, transparent 100%)',
                  }}
                />
                <div className="relative z-10 flex-1 min-h-0 flex flex-col">
                  <LiveLyrics compact isActiveOverride variant="theater-mobile" />
                </div>
              </motion.div>
            ) : (
            <div
              className={`flex flex-col items-center text-center w-full min-w-0 ${
                isCinemaActive ? '' : 'my-auto'
              } ${
                isVideoActive && !isCinemaActive ? 'max-w-2xl' : 'max-w-md'
              } px-2 transition-opacity duration-300`}
            >
              {isVideoActive && effectiveVideoId && !isCinemaActive ? (
                <div className="relative w-full max-w-[min(88vw,600px,68vh)] [@media(max-height:700px)]:max-w-[min(88vw,440px,56vh)] aspect-video rounded-2xl overflow-hidden border border-[var(--border-active)] shadow-[0_30px_60px_-12px_rgba(0,0,0,0.9)] bg-black mb-4 sm:mb-6 [@media(max-height:740px)]:mb-3 shrink-0">
                  {isResolvingClip ? (
                    <div className="relative w-full h-full flex items-center justify-center bg-black">
                      <CoverArt
                        seed={currentTrack.coverSeed}
                        coverUrl={currentTrack.coverUrl}
                        coverFallbacks={currentTrack.coverFallbacks}
                        size={480}
                        quality="xl"
                        className="w-full h-full opacity-75"
                      />
                      <div className="absolute inset-0 flex items-center justify-center bg-black/35">
                        <Loader2 className="w-7 h-7 animate-spin text-[var(--accent)]" />
                      </div>
                    </div>
                  ) : (
                    <SyncedYouTubeVideo
                      key={`card-${effectiveVideoId}`}
                      videoId={effectiveVideoId}
                      coverSeed={currentTrack.coverSeed}
                      coverUrl={currentTrack.coverUrl}
                      coverFallbacks={currentTrack.coverFallbacks}
                      onEmbedRestricted={handleEmbedRestricted}
                    />
                  )}
                </div>
              ) : !isCinemaActive ? (
                <div
                  ref={coverSwipeRef}
                  data-theater-cover-stage="true"
                  className="relative mb-3 sm:mb-5 lg:mb-6 [@media(max-height:740px)]:mb-3 aspect-square h-[min(66vw,256px)] sm:h-[min(42vw,320px)] lg:h-[min(340px,40vh)] max-h-[42vh] sm:max-h-[46vh] lg:max-h-[50vh] [@media(max-height:700px)]:max-h-[32vh] w-auto max-w-full shrink-0 will-change-transform touch-none"
                >
                  <div
                    ref={coverAuraGlowRef}
                    aria-hidden="true"
                    className="pointer-events-none absolute -inset-10 rounded-full will-change-transform"
                    style={{
                      background:
                        'radial-gradient(circle, rgba(var(--accent-rgb, 255, 255, 255), 0.34) 0%, rgba(var(--accent-rgb, 255, 255, 255), 0.1) 42%, transparent 72%)',
                      opacity: is3dMode ? 0.28 : 0.12,
                      transform: 'scale3d(1, 1, 1)',
                    }}
                  />
                  <div
                    ref={coverAuraRef}
                    className="relative rounded-2xl overflow-hidden border border-white/[0.15] will-change-transform w-full h-full"
                    style={{ boxShadow: '0 24px 48px -12px rgba(0, 0, 0, 0.85)' }}
                  >
                    <CoverArt
                      seed={currentTrack.coverSeed}
                      coverUrl={currentTrack.coverUrl}
                      coverFallbacks={currentTrack.coverFallbacks}
                      size={340}
                      quality="xl"
                      className="w-full h-full"
                    />
                  </div>
                </div>
              ) : null}

              <h2
                className={`font-display text-xl sm:text-3xl font-extrabold tracking-tight text-white mb-1 sm:mb-2 line-clamp-2 drop-shadow-[0_2px_12px_rgba(0,0,0,0.8)] transition-opacity duration-500 ${
                  isCinemaActive && isIdleHidden ? 'opacity-45' : 'opacity-100'
                }`}
              >
                {currentTrack.title}
              </h2>

              <ArtistLinks
                artist={currentTrack.artist}
                onOpenArtist={(name) => {
                  openArtistPage(buildArtistNavTargetForTrack(currentTrack, name));
                  setTheaterMode(false);
                }}
                titlePrefix={t('nav.artistProfile')}
                className={`text-white/75 text-sm sm:text-base font-medium mb-3 truncate max-w-full transition-opacity duration-300 ${
                  isCinemaActive && isIdleHidden ? 'opacity-40 pointer-events-none' : 'opacity-100'
                }`}
                buttonClassName="hover:text-white hover:underline"
              />

              {/* Secondary Track Badges & Action Row (smooth auto-hide on idle in Video/Cinema) */}
              <div
                className={`flex flex-col items-center transition-[opacity,transform] duration-300 ${
                  isIdleHidden
                    ? 'opacity-0 translate-y-1 pointer-events-none'
                    : 'opacity-100 translate-y-0'
                }`}
              >
                <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2">
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono tracking-wider uppercase bg-black/55 text-white/75 border border-white/10">
                    {currentTrack.genre}
                  </span>
                  {typeof currentTrack.bpm === 'number' && currentTrack.bpm > 0 && (
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono tracking-wider uppercase bg-black/55 text-white/75 border border-white/10">
                      {Math.round(currentTrack.bpm)} BPM
                    </span>
                  )}
                  {isOffline && (
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono tracking-wider uppercase bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]">
                      {t('common.offline')}
                    </span>
                  )}
                </div>

                {/* Action Row: Like, Radio, Share, Dislike, Offline Download */}
                <div className="flex items-center justify-center gap-3 mt-4">
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic('medium');
                      toggleLike(currentTrack.id);
                    }}
                    className={`p-2 rounded-full border transition-colors duration-150 active:scale-90 ${
                      isLiked
                        ? 'bg-white text-black border-white'
                        : 'bg-black/55 text-white/75 border-white/10 hover:text-white'
                    }`}
                    title={isLiked ? t('table.unlikeTooltip') : t('table.likeTooltip')}
                  >
                    <Heart className={`w-4 h-4 ${isLiked ? 'fill-black' : ''}`} />
                  </button>

                  <button
                    type="button"
                    onClick={() => startRadioForTrack(currentTrack)}
                    className="p-2 rounded-full bg-black/55 text-white/75 border border-white/10 hover:text-white hover:bg-black/75 transition-colors duration-150"
                    title={t('table.startRadioTooltip')}
                  >
                    <Radio className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setShareCardModalOpen(true)}
                    className="p-2 rounded-full bg-black/55 text-white/75 border border-white/10 hover:text-[var(--accent)] hover:bg-black/75 transition-colors duration-150"
                    title={t('player.shareQuoteCard')}
                    aria-label={t('player.shareQuoteCard')}
                  >
                    <ImageDown className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() => dislikeTrack(currentTrack)}
                    className="p-2 rounded-full bg-black/55 text-white/75 border border-white/10 hover:text-rose-400 hover:bg-black/75 transition-colors duration-150"
                    title={t('table.dislikeTooltip')}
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
                      className={`p-2 rounded-full border transition-colors duration-150 ${
                        isOffline
                          ? 'bg-white text-black border-white'
                          : 'bg-black/55 text-white/75 border-white/10 hover:text-white'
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
            </div>
            )}

            {/* Embedded In-Theater Glass Side Panel (Desktop lg+: side-by-side card, never exits fullscreen) */}
            <AnimatePresence>
              {theaterPanel && isLgViewport && (
                <motion.div
                  key="theater-desktop-panel"
                  data-lyrics-stage="true"
                  data-theater-panel={theaterPanel}
                  initial={{ opacity: 0, x: 28 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 28 }}
                  transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                  onPointerDown={resetIdleActivity}
                  onWheel={resetIdleActivity}
                  className={`relative flex w-[400px] xl:w-[430px] h-[min(560px,calc(100vh-250px))] min-h-[240px] max-h-[calc(100vh-230px)] shrink-0 flex-col rounded-[var(--radius-lg)] bg-black/75 border border-white/[0.08] shadow-2xl overflow-hidden ${
                    isCinemaActive ? 'lg:ml-auto' : ''
                  }`}
                  style={{ contain: 'layout style paint' }}
                >
                  {/* Minimal Header: no duplicate Lyrics/Queue/DSP tabs (switching lives cleanly at the bottom) */}
                  {theaterPanel === 'lyrics' ? (
                    <button
                      type="button"
                      onClick={() => setTheaterPanel(null)}
                      className="absolute top-2 right-2.5 z-20 p-1.5 rounded-full text-white/45 hover:text-white hover:bg-white/[0.08] transition-colors"
                      title={t('common.close')}
                      aria-label={t('common.close')}
                    >
                      <X className="w-4 h-4" />
                    </button>
                  ) : (
                    <div className="shrink-0 flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-white/[0.06] bg-white/[0.02]">
                      <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-white/80 min-w-0">
                        {theaterPanel === 'queue' ? (
                          <ListMusic className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                        ) : (
                          <Sliders className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                        )}
                        <span className="truncate">
                          {theaterPanel === 'queue' ? t('theater.queueBtn') : t('theater.dspFxBtn')}
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => setTheaterPanel(null)}
                        className="p-1.5 rounded-full text-white/50 hover:text-white hover:bg-white/[0.08] transition-colors shrink-0"
                        title={t('common.close')}
                        aria-label={t('common.close')}
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  )}

                  {/* Active Panel Body (single mounted instance, instant tab switch via bottom controls) */}
                  <div className="flex-1 min-h-0 overflow-hidden">
                    {theaterPanel === 'lyrics' ? (
                      <LiveLyrics compact isActiveOverride hideTrackMeta />
                    ) : theaterPanel === 'queue' ? (
                      <QueuePanel compact />
                    ) : (
                      <DSPPanel compact />
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* BOTTOM STAGE: Scrubber, Transport Controls, Volume Studio & Quick Context Tabs */}
          <div
            onPointerEnter={resetIdleActivity}
            className={`relative z-20 shrink-0 max-w-3xl w-full mx-auto flex flex-col items-center ${
              isMobileInlineLyrics ? 'space-y-2.5' : 'space-y-4'
            }`}
            style={{ contain: 'layout style' }}
          >
            {/* Waveform Scrubber (softly dims during idle Cinema playback) */}
            <div
              className={`w-full flex items-center gap-3 sm:gap-4 transition-opacity duration-500 ${
                isIdleHidden ? 'opacity-30' : 'opacity-100'
              }`}
            >
              <TheaterCurrentTime />
              <div className="flex-1" data-waveform-scrubber="true">
                <WaveformScrubber height={30} />
              </div>
              <span className="font-mono text-[11px] sm:text-xs text-white/55 w-9 sm:w-10">
                {formatDuration(duration)}
              </span>
            </div>

            {/* Centered Tactile Transport Buttons + Balanced Right Volume Studio */}
            {(() => {
              const effectiveVolume = isMuted ? 0 : volume;
              const effectiveVolumePct = Math.round(effectiveVolume * 100);
              const VolumeIcon =
                isMuted || effectiveVolume === 0
                  ? VolumeX
                  : effectiveVolume < 0.5
                  ? Volume1
                  : Volume2;

              return (
                <div
                  className={`w-full grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] items-center gap-y-3 md:gap-x-4 transition-opacity duration-500 ${
                    isIdleHidden ? 'opacity-25 pointer-events-none' : 'opacity-100'
                  }`}
                >
                  <div className="hidden md:block" aria-hidden="true" />

                  <div className="flex items-center justify-center gap-6 sm:gap-8 justify-self-center">
                    <button
                      type="button"
                      onClick={toggleShuffle}
                      className={`p-2 transition-colors ${
                        isShuffled ? 'text-white' : 'text-white/30 hover:text-white/70'
                      }`}
                      title={t('player.shuffle')}
                    >
                      <Shuffle className="w-5 h-5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        playPrevious();
                      }}
                      className="p-2 text-white/70 hover:text-white transition-transform active:scale-90"
                      title={t('player.previous')}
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
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        playNext(false);
                      }}
                      className="p-2 text-white/70 hover:text-white transition-transform active:scale-90"
                      title={t('player.next')}
                    >
                      <SkipForward className="w-6 h-6" />
                    </button>

                    <button
                      type="button"
                      onClick={cycleRepeat}
                      className={`p-2 transition-colors ${
                        repeatMode !== 'off'
                          ? 'text-[var(--accent)]'
                          : 'text-white/30 hover:text-white/70'
                      }`}
                      title={t('player.repeatTooltip', { mode: repeatMode })}
                    >
                      {repeatMode === 'one' ? (
                        <Repeat1 className="w-5 h-5" />
                      ) : (
                        <Repeat className="w-5 h-5" />
                      )}
                    </button>
                  </div>

                  {/* Zen Theater Volume Capsule (hidden on < md while inline lyrics are active to maximize lyric height) */}
                  <div
                    onWheel={handleVolumeWheel}
                    onPointerEnter={() => setIsAdjustingVolume(true)}
                    onPointerLeave={() => setIsAdjustingVolume(false)}
                    className={`group relative justify-self-center md:justify-self-end ${
                      isMobileInlineLyrics ? 'hidden md:flex' : 'flex'
                    } items-center gap-2 px-3 py-1.5 rounded-full bg-black/55 hover:bg-black/70 border border-white/10 hover:border-white/20 transition-colors duration-150`}
                  >
                    <button
                      type="button"
                      onClick={handleToggleMute}
                      className="p-1 rounded-full text-white/70 hover:text-white transition-colors shrink-0"
                      title={
                        isMuted || volume === 0
                          ? t('theater.unmuteTooltip')
                          : t('theater.muteTooltip')
                      }
                      aria-label={
                        isMuted || volume === 0
                          ? t('theater.unmuteTooltip')
                          : t('theater.muteTooltip')
                      }
                    >
                      <VolumeIcon className="w-4 h-4" />
                    </button>

                    <div className="relative flex items-center w-24 sm:w-28 h-5">
                      <div className="w-full h-1 rounded-full bg-white/15 overflow-hidden pointer-events-none">
                        <div
                          className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-75"
                          style={{ width: `${effectiveVolumePct}%` }}
                        />
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.01}
                        value={effectiveVolume}
                        onPointerDown={() => setIsAdjustingVolume(true)}
                        onPointerUp={() => setIsAdjustingVolume(false)}
                        onBlur={() => setIsAdjustingVolume(false)}
                        onChange={(e) => applyVolumeValue(parseFloat(e.target.value))}
                        aria-label={t('theater.volumeLabel')}
                        title={t('player.volumeTooltip', { pct: effectiveVolumePct })}
                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                      />
                      <div
                        className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-white shadow-[0_0_8px_var(--accent)] ring-2 ring-[var(--accent)]/70 transition-transform duration-100 group-hover:scale-125"
                        style={{ left: `${effectiveVolumePct}%` }}
                      />
                    </div>

                    <span
                      className={`w-8 text-right font-mono text-[10px] tabular-nums transition-opacity duration-200 ${
                        isAdjustingVolume
                          ? 'opacity-100 text-[var(--accent)] font-bold'
                          : 'opacity-45 group-hover:opacity-100 text-white/75'
                      }`}
                    >
                      {effectiveVolumePct}%
                    </span>
                  </div>
                </div>
              );
            })()}

            {/* Secondary Quick Context Drawer Triggers (never exit Theater Mode; active tab highlighted) */}
            <div
              className={`flex items-center justify-center gap-2 pt-1 transition-[opacity,transform] duration-300 ${
                isIdleHidden
                  ? 'opacity-0 translate-y-1 pointer-events-none'
                  : 'opacity-100 translate-y-0'
              }`}
            >
              {(
                [
                  { id: 'lyrics', label: t('theater.lyricsBtn'), Icon: AlignLeft },
                  { id: 'queue', label: t('theater.queueBtn'), Icon: ListMusic },
                  { id: 'dsp', label: t('theater.dspFxBtn'), Icon: Sliders },
                ] as const
              ).map(({ id, label, Icon }) => {
                const active = theaterPanel === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => toggleTheaterPanel(id)}
                    aria-pressed={active}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-[11px] font-mono transition-colors ${
                      active
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold border-[var(--accent)] shadow-[var(--glow-shadow)]'
                        : 'bg-black/55 hover:bg-black/75 border-white/10 text-white/75 hover:text-white'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

          {/* Mobile / Narrow-Screen (< lg) Native Bottom Sheet for Queue & DSP / FX (Lyrics renders frameless inline above) */}
          <AnimatePresence>
            {isMobileBottomSheet && (
              <motion.div
                key="theater-mobile-sheet"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18 }}
                className="absolute inset-0 z-30 flex flex-col justify-end"
              >
                <div
                  aria-hidden="true"
                  onClick={() => setTheaterPanel(null)}
                  className="absolute inset-0 bg-black/60"
                />

                <motion.div
                  data-lyrics-stage="true"
                  data-mobile-sheet="true"
                  data-theater-panel={theaterPanel}
                  initial={{ y: '100%' }}
                  animate={{ y: 0 }}
                  exit={{ y: '100%' }}
                  transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                  onPointerDown={resetIdleActivity}
                  className="relative z-10 w-full max-w-xl mx-auto h-[min(72dvh,580px)] flex flex-col rounded-t-[24px] bg-[#0a0a0e]/[0.96] border-t border-white/[0.12] shadow-[0_-18px_48px_rgba(0,0,0,0.85)] overflow-hidden pb-[env(safe-area-inset-bottom)]"
                  style={{ contain: 'layout style paint' }}
                >
                  {/* Native Bottom Sheet Drag Handle */}
                  <div className="flex justify-center pt-2.5 pb-1 shrink-0" aria-hidden="true">
                    <div className="w-10 h-1 rounded-full bg-white/20" />
                  </div>

                  <div className="shrink-0 flex items-center justify-between gap-1.5 px-3 pb-2.5 border-b border-white/[0.08]">
                    <div className="flex items-center gap-1 min-w-0">
                      {(
                        [
                          { id: 'lyrics', label: t('theater.lyricsBtn'), Icon: AlignLeft },
                          { id: 'queue', label: t('theater.queueBtn'), Icon: ListMusic },
                          { id: 'dsp', label: t('theater.dspFxBtn'), Icon: Sliders },
                        ] as const
                      ).map(({ id, label, Icon }) => {
                        const active = theaterPanel === id;
                        return (
                          <button
                            key={id}
                            type="button"
                            onClick={() => setTheaterPanel(id)}
                            aria-pressed={active}
                            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-[11px] font-mono transition-colors ${
                              active
                                ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold shadow-[var(--glow-shadow)]'
                                : 'text-white/65 hover:text-white hover:bg-white/[0.07]'
                            }`}
                          >
                            <Icon className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">{label}</span>
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      onClick={() => setTheaterPanel(null)}
                      className="p-1.5 rounded-full text-white/60 hover:text-white hover:bg-white/[0.08] transition-colors shrink-0"
                      title={t('common.close')}
                      aria-label={t('common.close')}
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="flex-1 min-h-0 overflow-hidden">
                    {theaterPanel === 'queue' ? (
                      <QueuePanel compact />
                    ) : (
                      <DSPPanel compact />
                    )}
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default TheaterMode;
