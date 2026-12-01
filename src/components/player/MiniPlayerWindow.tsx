'use client';

import React, { useEffect, useState } from 'react';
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
  listenMiniPlayerState,
  MiniPlayerAction,
  MiniPlayerStatePayload,
  sendMiniPlayerAction,
  startMiniWindowDrag,
} from '@/lib/tauriBridge';
import { formatDuration, formatTime } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';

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
  const [coverFailed, setCoverFailed] = useState(false);

  useEffect(() => {
    const unsub = listenMiniPlayerState((next) => {
      setState(next);
    });

    void sendMiniPlayerAction('request_mini_state');
    const retryTimer = setTimeout(() => {
      void sendMiniPlayerAction('request_mini_state');
    }, 450);

    return () => {
      clearTimeout(retryTimer);
      unsub();
    };
  }, []);

  useEffect(() => {
    setCoverFailed(false);
  }, [state.coverUrl]);

  const handleAction = (e: React.MouseEvent, action: MiniPlayerAction) => {
    e.stopPropagation();
    void sendMiniPlayerAction(action);
  };

  const handleRootMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input')) return;
    void startMiniWindowDrag();
  };

  const progressPct =
    state.duration > 0
      ? Math.max(0, Math.min(100, (state.currentTime / state.duration) * 100))
      : 0;
  const hasTrack = Boolean(state.title.trim());

  return (
    <div
      data-tauri-drag-region
      onMouseDown={handleRootMouseDown}
      title={t('miniPlayer.dragHint')}
      className="relative w-screen h-screen overflow-hidden select-none bg-[var(--bg-base)] text-white border border-[var(--border-active)] flex flex-col justify-between shadow-2xl cursor-grab active:cursor-grabbing"
    >
      {/* Subtle Ambient Theme Backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-60"
        style={{ backgroundImage: 'var(--ambient-gradient)' }}
      />

      {/* Top Row: Cover + Track Meta + Live Karaoke Line + Window Actions */}
      <div
        data-tauri-drag-region
        className="relative z-10 flex items-center gap-2.5 px-3 pt-2.5 pb-1 min-h-0 flex-1"
      >
        {/* Cover Art */}
        <div
          data-tauri-drag-region
          className="relative w-[56px] h-[56px] rounded-[var(--radius-sm)] overflow-hidden shrink-0 border border-white/15 bg-white/[0.06] flex items-center justify-center shadow-lg"
        >
          {state.coverUrl && !coverFailed ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={state.coverUrl}
              alt={state.title || 'MONOLITH'}
              draggable={false}
              onError={() => setCoverFailed(true)}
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

        {/* Metadata & Live Karaoke Line */}
        <div data-tauri-drag-region className="min-w-0 flex-1 flex flex-col justify-center">
          <div className="flex items-start justify-between gap-1.5">
            <div data-tauri-drag-region className="min-w-0 flex-1">
              <div
                data-tauri-drag-region
                className="font-display font-semibold text-[13px] leading-tight text-white truncate"
              >
                {hasTrack ? state.title : t('miniPlayer.noTrack')}
              </div>
              <div
                data-tauri-drag-region
                className="text-[11px] leading-tight text-white/55 truncate mt-0.5"
              >
                {hasTrack ? state.artist || 'MONOLITH' : 'MONOLITH'}
              </div>
            </div>

            {/* Expand & Hide Buttons */}
            <div
              className="flex items-center gap-0.5 shrink-0 -mr-1 -mt-0.5"
              onMouseDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={(e) => handleAction(e, 'show_main')}
                title={t('miniPlayer.expandMain')}
                aria-label={t('miniPlayer.expandMain')}
                className="p-1 rounded-[var(--radius-sm)] text-white/50 hover:text-white hover:bg-white/[0.1] transition-colors cursor-pointer"
              >
                <Maximize2 className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={(e) => handleAction(e, 'close_mini')}
                title={t('miniPlayer.hideMini')}
                aria-label={t('miniPlayer.hideMini')}
                className="p-1 rounded-[var(--radius-sm)] text-white/50 hover:text-white hover:bg-white/[0.1] transition-colors cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Live Karaoke Line */}
          <div
            data-tauri-drag-region
            className="mt-1 h-4 flex items-center gap-1.5 min-w-0"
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
              className={`text-[11px] truncate leading-none ${
                state.lyricLine
                  ? 'text-[var(--accent)] font-medium'
                  : 'text-white/35 font-mono text-[10px]'
              }`}
            >
              {state.lyricLine || (state.isPlaying ? 'MONOLITH // LIVE' : 'MONOLITH')}
            </span>
          </div>
        </div>
      </div>

      {/* Bottom Row: Timecode + Playback Transport + Like */}
      <div
        data-tauri-drag-region
        className="relative z-10 flex items-center justify-between px-3 pb-2.5 pt-0.5"
      >
        {/* Elapsed / Duration */}
        <div
          data-tauri-drag-region
          className="font-mono text-[10px] text-white/45 tabular-nums w-20 shrink-0 truncate"
        >
          {formatTime(state.currentTime)}
          {state.duration > 0 ? ` / ${formatDuration(state.duration)}` : ''}
        </div>

        {/* Transport Controls */}
        <div
          className="flex items-center gap-2 shrink-0"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={(e) => handleAction(e, 'prev')}
            title={t('player.previous')}
            aria-label={t('player.previous')}
            className="p-1.5 rounded-full text-white/70 hover:text-white hover:bg-white/[0.08] active:scale-90 transition-all cursor-pointer"
          >
            <SkipBack className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={(e) => handleAction(e, 'toggle_play')}
            title={state.isPlaying ? t('player.pause') : t('player.play')}
            aria-label={state.isPlaying ? t('player.pause') : t('player.play')}
            className="w-7 h-7 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shadow-[var(--glow-shadow)] hover:scale-105 active:scale-95 transition-transform cursor-pointer"
          >
            {state.isPlaying ? (
              <Pause className="w-3.5 h-3.5 fill-current" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
            )}
          </button>

          <button
            type="button"
            onClick={(e) => handleAction(e, 'next')}
            title={t('player.next')}
            aria-label={t('player.next')}
            className="p-1.5 rounded-full text-white/70 hover:text-white hover:bg-white/[0.08] active:scale-90 transition-all cursor-pointer"
          >
            <SkipForward className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Like Button (balanced width on right) */}
        <div
          className="flex items-center justify-end w-20 shrink-0"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={(e) => handleAction(e, 'toggle_like')}
            disabled={!hasTrack}
            title={t('miniPlayer.toggleLike')}
            aria-label={t('miniPlayer.toggleLike')}
            className={`p-1.5 rounded-full transition-all active:scale-90 cursor-pointer disabled:opacity-30 ${
              state.isLiked
                ? 'text-[var(--accent)] bg-[var(--accent)]/15'
                : 'text-white/50 hover:text-white hover:bg-white/[0.08]'
            }`}
          >
            <Heart
              className={`w-3.5 h-3.5 ${state.isLiked ? 'fill-current' : ''}`}
            />
          </button>
        </div>
      </div>

      {/* Bottom Thin Progress Bar */}
      <div className="absolute bottom-0 left-0 right-0 h-[3px] bg-white/10 pointer-events-none">
        <div
          className="h-full bg-[var(--accent)] transition-[width] duration-300 ease-linear shadow-[var(--glow-shadow)]"
          style={{ width: `${progressPct}%` }}
        />
      </div>
    </div>
  );
};

export default MiniPlayerWindow;
