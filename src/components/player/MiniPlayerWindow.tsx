'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  Disc3,
  Heart,
  Maximize2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  X,
} from 'lucide-react';
import {
  getMiniPlayerState,
  listenMiniPlayerState,
  listenMiniPlayerVisibility,
  MiniPlayerAction,
  MiniPlayerStatePayload,
  sendMiniPlayerAction,
  startMiniWindowDrag,
} from '@/lib/tauriBridge';
import { formatDuration, formatTime } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';

const DRAG_REGION_STYLE = { WebkitAppRegion: 'drag' } as React.CSSProperties;
const NO_DRAG_REGION_STYLE = { WebkitAppRegion: 'no-drag' } as React.CSSProperties;

const INITIAL_MINI_STATE: MiniPlayerStatePayload = {
  title: '',
  artist: '',
  coverUrl: null,
  isPlaying: false,
  isLiked: false,
  currentTime: 0,
  duration: 0,
  lyricLine: null,
};

export const MiniPlayerWindow: React.FC = () => {
  const { t } = useTranslation();
  const [state, setState] = useState<MiniPlayerStatePayload>(INITIAL_MINI_STATE);
  const [failedCoverUrl, setFailedCoverUrl] = useState<string | null>(null);
  const coverFailed = Boolean(state.coverUrl && failedCoverUrl === state.coverUrl);

  const progressFillRef = useRef<HTMLDivElement | null>(null);
  const timeLabelRef = useRef<HTMLDivElement | null>(null);
  const hasReceivedTrackRef = useRef(false);
  const isMiniVisibleRef = useRef(true);
  const syncProgressLoopRef = useRef<(() => void) | null>(null);
  const clockRef = useRef<{
    baseTime: number;
    syncedAt: number;
    duration: number;
    isPlaying: boolean;
  }>({
    baseTime: 0,
    syncedAt: 0,
    duration: 0,
    isPlaying: false,
  });

  useEffect(() => {
    let cancelled = false;

    const applyState = (next: MiniPlayerStatePayload) => {
      if (cancelled) return;
      if (next.title.trim()) {
        hasReceivedTrackRef.current = true;
      }
      clockRef.current = {
        baseTime: Math.max(0, next.currentTime || 0),
        syncedAt: performance.now(),
        duration: Math.max(0, next.duration || 0),
        isPlaying: Boolean(next.isPlaying),
      };
      syncProgressLoopRef.current?.();
      setState(next);
    };

    // 1. Subscribe to live IPC / DOM broadcasts
    const unsub = listenMiniPlayerState(applyState);

    // 2. Instant 0ms hydration from Rust's cached last_mini_state
    void getMiniPlayerState().then((cached) => {
      if (!cancelled && cached) {
        applyState(cached);
      }
    });

    // 3. Request fresh live snapshot from main window (with one safety retry if still empty)
    void sendMiniPlayerAction('request_state');
    const retryTimer = setTimeout(() => {
      if (!cancelled && !hasReceivedTrackRef.current) {
        void sendMiniPlayerAction('request_state');
      }
    }, 400);

    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
      unsub();
    };
  }, []);

  // Smooth local progress-bar & timecode interpolation between 1s IPC ticks (0 React re-renders)
  useEffect(() => {
    let animId = 0;
    let isDisposed = false;
    let lastShownSec = -1;

    const paintProgress = (sec: number, dur: number) => {
      const ratio = dur > 0 ? Math.max(0, Math.min(1, sec / dur)) : 0;
      if (progressFillRef.current) {
        progressFillRef.current.style.transform = `scaleX(${ratio})`;
      }
      const wholeSec = Math.floor(Math.max(0, sec));
      if (timeLabelRef.current && wholeSec !== lastShownSec) {
        lastShownSec = wholeSec;
        timeLabelRef.current.textContent =
          dur > 0 ? `${formatTime(wholeSec)} / ${formatDuration(dur)}` : formatTime(wholeSec);
      }
    };

    const stopLoop = () => {
      if (animId) {
        cancelAnimationFrame(animId);
        animId = 0;
      }
    };

    const tick = () => {
      animId = 0;
      if (isDisposed || document.hidden || !isMiniVisibleRef.current) return;
      const clk = clockRef.current;
      if (!clk.isPlaying || clk.duration <= 0) {
        paintProgress(clk.baseTime, clk.duration);
        return;
      }
      const elapsed = Math.max(0, (performance.now() - clk.syncedAt) / 1000);
      const interpolated = Math.min(clk.duration, clk.baseTime + elapsed);
      paintProgress(interpolated, clk.duration);
      animId = requestAnimationFrame(tick);
    };

    const syncLoop = () => {
      const clk = clockRef.current;
      paintProgress(clk.baseTime, clk.duration);
      if (
        !isDisposed &&
        !document.hidden &&
        isMiniVisibleRef.current &&
        clk.isPlaying &&
        clk.duration > 0
      ) {
        if (!animId) {
          animId = requestAnimationFrame(tick);
        }
      } else {
        stopLoop();
      }
    };

    syncProgressLoopRef.current = syncLoop;
    const onVisibility = () => syncLoop();
    document.addEventListener('visibilitychange', onVisibility);
    const unsubMiniVis = listenMiniPlayerVisibility((visible) => {
      isMiniVisibleRef.current = visible;
      syncLoop();
    });
    syncLoop();

    return () => {
      isDisposed = true;
      syncProgressLoopRef.current = null;
      stopLoop();
      document.removeEventListener('visibilitychange', onVisibility);
      unsubMiniVis();
    };
  }, [state.isPlaying, state.duration]);

  const handleAction = (e: React.MouseEvent, action: MiniPlayerAction) => {
    e.stopPropagation();
    void sendMiniPlayerAction(action);
  };

  const handleRootMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, [data-no-drag]')) return;
    void startMiniWindowDrag();
  };

  const hasTrack = Boolean(state.title.trim());

  return (
    <div
      data-tauri-drag-region
      style={DRAG_REGION_STYLE}
      onMouseDown={handleRootMouseDown}
      className="relative w-screen h-screen overflow-hidden select-none bg-[var(--bg-base)] text-white border border-[var(--border-active)] flex flex-col justify-between shadow-2xl cursor-grab active:cursor-grabbing"
    >
      {/* Subtle Ambient Theme Backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-60"
        style={{ backgroundImage: 'var(--ambient-gradient)' }}
      />

      {/* Top Row: Cover (w-14 h-14) + Full-Width Title, Artist & 1-Line Live Lyrics */}
      <div
        data-tauri-drag-region
        className="relative z-10 flex items-center gap-3 px-3 pt-2.5 pb-1 min-h-0 flex-1 overflow-hidden"
      >
        <div
          data-tauri-drag-region
          className="relative w-14 h-14 rounded-lg overflow-hidden shrink-0 border border-white/15 bg-white/[0.06] flex items-center justify-center shadow-lg"
        >
          {state.coverUrl && !coverFailed ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={state.coverUrl}
              alt={state.title || 'ECHOLITH'}
              draggable={false}
              onError={() => setFailedCoverUrl(state.coverUrl || null)}
              className="w-full h-full object-cover pointer-events-none"
            />
          ) : (
            <Disc3
              className={`w-6 h-6 text-[var(--accent)]/80 ${
                state.isPlaying ? 'animate-spin' : ''
              }`}
              style={{ animationDuration: '6s' }}
            />
          )}
        </div>

        <div
          data-tauri-drag-region
          className="min-w-0 flex-1 flex flex-col justify-center gap-0.5 overflow-hidden"
        >
          <div
            data-tauri-drag-region
            className="font-display font-semibold text-[13px] leading-snug text-white truncate"
          >
            {hasTrack ? state.title : t('miniPlayer.noTrack')}
          </div>
          <div
            data-tauri-drag-region
            className="text-xs leading-snug text-white/60 truncate"
          >
            {hasTrack ? state.artist || 'ECHOLITH' : 'ECHOLITH'}
          </div>
          <div
            data-tauri-drag-region
            className="mt-0.5 h-4 flex items-center gap-1.5 min-w-0"
          >
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 transition-colors ${
                state.lyricLine
                  ? 'bg-[var(--accent)] shadow-[var(--glow-shadow)]'
                  : 'bg-white/20'
              }`}
            />
            <span
              data-tauri-drag-region
              className={`text-xs truncate leading-none min-w-0 ${
                state.lyricLine
                  ? 'text-[var(--accent)] font-medium'
                  : 'text-white/65 font-mono text-xs'
              }`}
            >
              {state.lyricLine || (state.isPlaying ? 'ECHOLITH // LIVE' : 'ECHOLITH')}
            </span>
          </div>
        </div>
      </div>

      {/* Bottom Row: Timecode + Unified 6-Button Action Bar (w-7 h-7 targets, 0 clipping at 125%-150% DPI) */}
      <div
        data-tauri-drag-region
        className="relative z-10 shrink-0 flex items-center justify-between gap-2 px-3 pb-2.5 pt-0.5"
      >
        <div
          ref={timeLabelRef}
          data-tauri-drag-region
          className="font-mono text-xs text-white/65 tabular-nums shrink-0 whitespace-nowrap"
        />

        <div
          data-no-drag="true"
          style={NO_DRAG_REGION_STYLE}
          className="flex items-center gap-1 shrink-0"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            data-no-drag="true"
            style={NO_DRAG_REGION_STYLE}
            onClick={(e) => handleAction(e, 'prev')}
            title={t('player.previous')}
            aria-label={t('player.previous')}
            className="w-7 h-7 rounded-full flex items-center justify-center text-white/75 hover:text-white hover:bg-white/[0.1] active:scale-90 transition-all cursor-pointer shrink-0"
          >
            <SkipBack className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            data-no-drag="true"
            style={NO_DRAG_REGION_STYLE}
            onClick={(e) => handleAction(e, 'toggle_play')}
            title={state.isPlaying ? t('player.pause') : t('player.play')}
            aria-label={state.isPlaying ? t('player.pause') : t('player.play')}
            className="w-7 h-7 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shadow-[var(--glow-shadow)] hover:scale-105 active:scale-95 transition-transform cursor-pointer shrink-0"
          >
            {state.isPlaying ? (
              <Pause className="w-3.5 h-3.5 fill-current" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
            )}
          </button>

          <button
            type="button"
            data-no-drag="true"
            style={NO_DRAG_REGION_STYLE}
            onClick={(e) => handleAction(e, 'next')}
            title={t('player.next')}
            aria-label={t('player.next')}
            className="w-7 h-7 rounded-full flex items-center justify-center text-white/75 hover:text-white hover:bg-white/[0.1] active:scale-90 transition-all cursor-pointer shrink-0"
          >
            <SkipForward className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            data-no-drag="true"
            style={NO_DRAG_REGION_STYLE}
            onClick={(e) => handleAction(e, 'toggle_like')}
            disabled={!hasTrack}
            title={t('miniPlayer.toggleLike')}
            aria-label={t('miniPlayer.toggleLike')}
            className={`w-7 h-7 rounded-full flex items-center justify-center transition-all active:scale-90 cursor-pointer shrink-0 disabled:opacity-30 ${
              state.isLiked
                ? 'text-[var(--accent)] bg-[var(--accent)]/15'
                : 'text-white/70 hover:text-white hover:bg-white/[0.1]'
            }`}
          >
            <Heart className={`w-3.5 h-3.5 ${state.isLiked ? 'fill-current' : ''}`} />
          </button>

          <div className="w-[1px] h-3.5 bg-white/15 mx-0.5 shrink-0" aria-hidden="true" />

          <button
            type="button"
            data-no-drag="true"
            style={NO_DRAG_REGION_STYLE}
            onClick={(e) => handleAction(e, 'show_main')}
            title={t('miniPlayer.expandMain')}
            aria-label={t('miniPlayer.expandMain')}
            className="w-7 h-7 rounded-full flex items-center justify-center text-white/70 hover:text-white hover:bg-white/[0.1] active:scale-90 transition-all cursor-pointer shrink-0"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            data-no-drag="true"
            style={NO_DRAG_REGION_STYLE}
            onClick={(e) => handleAction(e, 'close_mini')}
            title={t('miniPlayer.hideMini')}
            aria-label={t('miniPlayer.hideMini')}
            className="w-7 h-7 rounded-full flex items-center justify-center text-white/70 hover:text-white hover:bg-white/[0.1] active:scale-90 transition-all cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Bottom Thin Progress Bar (smooth GPU scaleX interpolation) */}
      <div className="absolute bottom-0 left-0 right-0 h-[3px] bg-white/10 pointer-events-none">
        <div
          ref={progressFillRef}
          className="h-full w-full bg-[var(--accent)] origin-left will-change-transform shadow-[var(--glow-shadow)]"
          style={{ transform: 'scaleX(0)' }}
        />
      </div>
    </div>
  );
};

export default MiniPlayerWindow;
