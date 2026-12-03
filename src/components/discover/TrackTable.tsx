'use client';

import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  Play,
  Heart,
  Sparkles,
  ListPlus,
  FolderPlus,
  Check,
  BookmarkPlus,
  BookmarkCheck,
  Radio,
  ThumbsDown,
  Download,
  CheckCircle2,
  Loader2,
  CornerDownRight,
  Share2,
  MoreVertical,
  GripVertical,
  ArrowUp,
  ArrowDown,
  X,
  Trash2,
} from 'lucide-react';
import {
  useMonolithStore,
  TrackItem,
  Playlist,
  startTracksMetadataSync,
  isPlaybackStartingOrRecent,
} from '@/lib/store';
import audioEngine from '@/lib/audioEngine';
import { buildTrackShareUrl } from '@/lib/shareUtils';
import { CoverArt } from '@/components/ui/CoverArt';
import { MiniEqualizer } from '@/components/ui/MiniEqualizer';
import { TrackActionSheet } from './TrackActionSheet';
import { formatDuration, formatDisplayTrackTitle } from '@/lib/utils';
import {
  getCachedBpm,
  getCachedDuration,
  getTrackMetaFromMap,
  resolveVerifiedTrackBpm,
} from '@/lib/bpmDetector';
import { useTranslation } from '@/lib/i18n';
import {
  extractYoutubeId,
  isYoutubePrefetched,
  prefetchYoutubeTrackNow,
} from '@/lib/streamNode';

interface TrackTableProps {
  tracks: TrackItem[];
  title?: string;
  showFilters?: boolean;
  hideHeader?: boolean;
  playlistReorder?: {
    canMove: boolean;
    onMove: (from: number, to: number) => void;
    onRemoveAt?: (index: number) => void;
    onRemoveTrack?: (track: TrackItem, index: number) => void | Promise<void>;
    canRemoveTrack?: (track: TrackItem, index: number) => boolean;
  };
  onRemoveRow?: {
    tooltip: string;
    onRemove: (track: TrackItem, index: number) => void | Promise<void>;
  };
}

const EMPTY_PLAYLISTS: Playlist[] = [];
const TRACK_ROW_STYLE_DEFAULT: React.CSSProperties = {
  contain: 'layout style paint',
  contentVisibility: 'auto',
  containIntrinsicSize: 'auto 64px',
  transition: 'transform 160ms ease-out',
};
const TRACK_ROW_STYLE_COMPACT: React.CSSProperties = {
  contain: 'layout style paint',
  contentVisibility: 'auto',
  containIntrinsicSize: 'auto 52px',
  transition: 'transform 160ms ease-out',
};
type RowFeedbackType = 'v' | 'next' | 'q' | 'sh' | 'pl';

const PROVIDER_ONLY_LABELS = new Set([
  'youtube music',
  'youtube',
  'youtube stream',
  'audius',
  'soundcloud',
  'stream audio',
]);

function formatTrackAlbumGenre(
  rawAlbum?: string,
  rawGenre?: string
): { primary: string; secondary: string | null; primaryIsGenreOnly: boolean } {
  const albumClean = (rawAlbum || '').trim();
  const genreClean = (rawGenre || '').trim();
  const effectiveAlbum = PROVIDER_ONLY_LABELS.has(albumClean.toLowerCase()) ? '' : albumClean;
  const effectiveGenre = PROVIDER_ONLY_LABELS.has(genreClean.toLowerCase()) ? '' : genreClean;

  if (effectiveAlbum) {
    const isDuplicateGenre =
      !effectiveGenre || effectiveGenre.toLowerCase() === effectiveAlbum.toLowerCase();
    return {
      primary: effectiveAlbum,
      secondary: isDuplicateGenre ? null : effectiveGenre,
      primaryIsGenreOnly: false,
    };
  }

  if (effectiveGenre) {
    return {
      primary: effectiveGenre,
      secondary: null,
      primaryIsGenreOnly: true,
    };
  }

  return {
    primary: '—',
    secondary: null,
    primaryIsGenreOnly: true,
  };
}

function localizeRecommendReasonSegment(
  segment: string,
  t: ReturnType<typeof useTranslation>['t']
): string {
  const s = segment.trim();
  if (!s) return '';

  if (/^Mix$/i.test(s)) {
    return t('table.reasonMixPrefix');
  }

  if (/^(?:YouTube\s+)?Radio\s+Mix$/i.test(s)) {
    return t('table.reasonRadioMix');
  }

  const matchedSeeds = s.match(/^Matched across (\d+) seeds?$/i);
  if (matchedSeeds) {
    return t('table.reasonMatchedSeeds', { count: matchedSeeds[1] });
  }

  const similarTo = s.match(/^Similar to\s+(.+)$/i);
  if (similarTo) {
    return t('table.reasonSimilarTo', { subject: similarTo[1].trim() });
  }

  const becauseListened = s.match(/^Because you listen(?:ed)? to\s+(.+)$/i);
  if (becauseListened) {
    return t('table.reasonBecauseYouListened', { subject: becauseListened[1].trim() });
  }

  const basedOn = s.match(/^(?:Based on|Because you like)\s+(.+)$/i);
  if (basedOn) {
    return t('table.reasonBasedOn', { subject: basedOn[1].trim() });
  }

  if (/^Discovery Mix$/i.test(s) || /^Popular Audio$/i.test(s)) {
    return t('table.reasonDiscoveryMix');
  }

  if (/^Decentralized Trending Wave$/i.test(s)) {
    return t('table.reasonTrendingWave');
  }

  const radarIntensity = s.match(/^Direct Audius Radar(?:\s*[•-]\s*(\d+)%\s*Intensity)?$/i);
  if (radarIntensity) {
    return t('table.reasonRadarIntensity', { pct: radarIntensity[1] || '50' });
  }

  if (/^Up Next(?:\s+Radio)?$/i.test(s)) {
    return t('table.reasonUpNext');
  }

  return s;
}

function localizeRecommendReason(
  rawReason: string | undefined,
  t: ReturnType<typeof useTranslation>['t']
): string {
  if (!rawReason) return '';
  const trimmed = rawReason.trim();
  if (!trimmed) return '';
  if (/^Discovery Mix\s*•\s*Popular Audio$/i.test(trimmed)) {
    return t('table.reasonDiscoveryMix');
  }
  const radarFull = trimmed.match(/^Direct Audius Radar\s*•\s*(\d+)%\s*Intensity$/i);
  if (radarFull) {
    return t('table.reasonRadarIntensity', { pct: radarFull[1] });
  }
  return trimmed
    .split(/\s*•\s*/)
    .map((seg) => localizeRecommendReasonSegment(seg, t))
    .filter(Boolean)
    .join(' • ');
}

interface TrackRowProps {
  track: TrackItem;
  index: number;
  totalCount: number;
  compactMode: boolean;
  isCurrent: boolean;
  isPlaying: boolean;
  liveDuration?: number;
  liveBpm?: number;
  isLiked: boolean;
  isOffline: boolean;
  isDownloading: boolean;
  dlPct?: number;
  isSavedOnline: boolean;
  isMenuOpen: boolean;
  rowFeedback: RowFeedbackType | null;
  canReorderHere: boolean;
  isDropHighlight: boolean;
  playlists: Playlist[];
  hasPlaylistRemove: boolean;
  canRemovePlaylistRow: boolean;
  removeRowTooltip?: string;
  t: ReturnType<typeof useTranslation>['t'];
  onPlay: (track: TrackItem, index: number) => void;
  onPointerEnterTrack: (track: TrackItem) => void;
  onPointerLeaveTrack: () => void;
  onTouchPrefetchTrack: (track: TrackItem) => void;
  onOpenArtist: (artistName: string) => void;
  onToggleLike: (track: TrackItem, e: React.MouseEvent) => void;
  onToggleOffline: (track: TrackItem, isOffline: boolean) => void;
  onSaveOnline: (track: TrackItem) => void;
  onStartRadio: (track: TrackItem) => void;
  onPlayNext: (track: TrackItem) => void;
  onAddToQueue: (track: TrackItem) => void;
  onShareTrack: (track: TrackItem) => void;
  onDislikeTrack: (track: TrackItem) => void;
  onTogglePlaylistMenu: (trackId: string) => void;
  onRequestAddToPlaylist: (playlistId: string, track: TrackItem) => void;
  onMoveRow: (from: number, to: number) => void;
  onRemovePlaylistRow: (track: TrackItem, index: number) => void;
  onCustomRemoveRow: (track: TrackItem, index: number) => void;
  onOpenActionSheet: (track: TrackItem, index: number) => void;
  onDragStartRow: (index: number, e: React.DragEvent) => void;
  onDragOverRow: (index: number, e: React.DragEvent) => void;
  onDropRow: (index: number, e: React.DragEvent) => void;
  onDragEndRow: () => void;
}

const TrackRow = React.memo<TrackRowProps>(
  ({
    track,
    index,
    totalCount,
    compactMode,
    isCurrent,
    isPlaying,
    liveDuration,
    liveBpm,
    isLiked,
    isOffline,
    isDownloading,
    dlPct,
    isSavedOnline,
    isMenuOpen,
    rowFeedback,
    canReorderHere,
    isDropHighlight,
    playlists,
    hasPlaylistRemove,
    canRemovePlaylistRow,
    removeRowTooltip,
    t,
    onPlay,
    onPointerEnterTrack,
    onPointerLeaveTrack,
    onTouchPrefetchTrack,
    onOpenArtist,
    onToggleLike,
    onToggleOffline,
    onSaveOnline,
    onStartRadio,
    onPlayNext,
    onAddToQueue,
    onShareTrack,
    onDislikeTrack,
    onTogglePlaylistMenu,
    onRequestAddToPlaylist,
    onMoveRow,
    onRemovePlaylistRow,
    onCustomRemoveRow,
    onOpenActionSheet,
    onDragStartRow,
    onDragOverRow,
    onDropRow,
    onDragEndRow,
  }) => {
    const canDownload = Boolean(track.streamUrl);
    const displayTitle = formatDisplayTrackTitle(track.title, track.artist) || track.title;
    const resolvedDuration =
      liveDuration && liveDuration > 0 ? Math.round(liveDuration) : track.duration;
    const verifiedTrackBpm = resolveVerifiedTrackBpm(track);
    const rawBpm = (liveBpm && liveBpm > 0 ? liveBpm : 0) || verifiedTrackBpm;
    const resolvedBpm = Number.isFinite(rawBpm) && rawBpm > 0 ? Math.round(rawBpm) : 0;
    const albumGenreMeta = formatTrackAlbumGenre(track.album, track.genre);

    // Mobile swipe-right to add to queue (< md)
    const [swipeX, setSwipeX] = useState(0);
    const touchStartRef = useRef<{ x: number; y: number } | null>(null);
    const suppressClickRef = useRef(false);

    const handleRowTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
      onTouchPrefetchTrack(track);
      if (e.touches.length !== 1) return;
      if (typeof window !== 'undefined' && window.innerWidth >= 768) return;
      touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      suppressClickRef.current = false;
    };

    const handleRowTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
      const start = touchStartRef.current;
      if (!start || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - start.x;
      const dy = e.touches[0].clientY - start.y;
      if (dx > 14 && dx > Math.abs(dy) * 1.4) {
        setSwipeX(Math.min(76, dx * 0.72));
      } else if (dx <= 8 && swipeX > 0) {
        setSwipeX(0);
      }
    };

    const handleRowTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
      const start = touchStartRef.current;
      touchStartRef.current = null;
      setSwipeX(0);
      if (!start || e.changedTouches.length === 0) return;
      const dx = e.changedTouches[0].clientX - start.x;
      const dy = e.changedTouches[0].clientY - start.y;
      if (dx >= 60 && dx > Math.abs(dy) * 1.4) {
        suppressClickRef.current = true;
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(15);
        }
        onAddToQueue(track);
      }
    };

    return (
      <div
        className={`relative rounded-[var(--radius-md)] ${swipeX > 0 ? 'overflow-hidden' : ''}`}
      >
        {swipeX > 0 && (
          <div className="md:hidden pointer-events-none absolute inset-y-0 left-0 w-24 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center gap-1.5 pl-3 font-mono text-[10px] font-bold uppercase tracking-wider">
            <ListPlus className="w-4 h-4 shrink-0" />
            <span>{t('table.swipeQueueLabel')}</span>
          </div>
        )}
      <div
        draggable={canReorderHere}
        onDragStart={(e) => onDragStartRow(index, e)}
        onDragOver={(e) => onDragOverRow(index, e)}
        onDrop={(e) => onDropRow(index, e)}
        onDragEnd={onDragEndRow}
        onTouchStart={handleRowTouchStart}
        onTouchMove={handleRowTouchMove}
        onTouchEnd={handleRowTouchEnd}
        onTouchCancel={() => {
          touchStartRef.current = null;
          setSwipeX(0);
        }}
        onClick={() => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
          }
          onPlay(track, index);
        }}
        onPointerEnter={(e) => {
          if (e.pointerType !== 'touch') {
            onPointerEnterTrack(track);
          }
        }}
        onPointerLeave={onPointerLeaveTrack}
        style={
          isMenuOpen
            ? undefined
            : swipeX > 0
            ? { transform: `translate3d(${swipeX}px, 0, 0)`, transition: 'none' }
            : compactMode
            ? TRACK_ROW_STYLE_COMPACT
            : TRACK_ROW_STYLE_DEFAULT
        }
        className={`flex items-center gap-2.5 sm:gap-3 rounded-[var(--radius-md)] cursor-pointer transition-colors duration-150 border group relative touch-pan-y ${
          isMenuOpen ? 'z-40' : ''
        } ${
          compactMode ? 'px-2 sm:px-2.5 py-1.5' : 'px-2.5 sm:px-3 py-2 sm:py-2.5'
        } ${
          isDropHighlight
            ? 'border-[var(--accent)] bg-[var(--accent)]/10 scale-[1.005]'
            : isCurrent
            ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] shadow-[var(--glow-shadow)]'
            : 'bg-white/[0.015] border-[var(--border-subtle)] hover:bg-white/[0.05] hover:border-[var(--border-active)] text-white'
        }`}
      >
        {/* Column 1: Index / Reorder Grip (Desktop >= sm) */}
        <div className="hidden sm:flex w-7 items-center justify-center shrink-0">
          {canReorderHere && (
            <GripVertical
              className={`w-3.5 h-3.5 hidden md:group-hover:hidden mr-0.5 cursor-grab ${
                isCurrent ? 'opacity-65' : 'text-white/30'
              }`}
            />
          )}
          {isCurrent ? (
            <MiniEqualizer isPlaying={isPlaying} />
          ) : (
            <span className="font-mono text-xs text-white/40 group-hover:hidden">
              {index + 1}
            </span>
          )}
          <Play
            className={`w-3.5 h-3.5 hidden group-hover:block ml-0.5 ${
              isCurrent ? 'text-[var(--accent-foreground)] fill-current' : 'text-white fill-white'
            }`}
          />
        </div>

        {/* Column 2: Cover & Title / Artist (Strictly bounded flex-1) */}
        <div className="min-w-0 flex-1 flex items-center gap-2.5 sm:gap-3">
          <div className="relative shrink-0">
            <CoverArt
              seed={track.coverSeed}
              coverUrl={track.coverUrl}
              coverFallbacks={track.coverFallbacks}
              size={compactMode ? 32 : 38}
              className="rounded-[var(--radius-sm)] shadow-sm"
            />
            {isCurrent && (
              <div className="sm:hidden absolute inset-0 bg-black/45 rounded-[var(--radius-sm)] flex items-center justify-center">
                <MiniEqualizer isPlaying={isPlaying} />
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1 pr-1">
            <div
              className={`font-display font-semibold truncate ${
                compactMode ? 'text-xs' : 'text-xs sm:text-sm'
              }`}
              title={displayTitle}
            >
              {displayTitle}
            </div>
            <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenArtist(track.artist);
                }}
                className={`text-[11px] truncate text-left hover:underline ${
                  isCurrent ? 'opacity-80 hover:opacity-100' : 'text-white/50 hover:text-white'
                }`}
                title={`${t('nav.artistProfile')}: ${track.artist}`}
              >
                {track.artist}
              </button>
              <span
                className={`font-mono text-[8px] sm:text-[9px] px-1 py-0.2 rounded-[var(--radius-sm)] border shrink-0 ${
                  isCurrent
                    ? 'border-current/25 bg-black/10 opacity-80'
                    : 'border-[var(--border-subtle)] bg-white/[0.04] text-white/50'
                }`}
              >
                {track.source === 'audius'
                  ? 'AUDIUS'
                  : track.source === 'youtube'
                  ? 'YT'
                  : track.isLocal || track.source === 'local'
                  ? 'LOCAL'
                  : 'STREAM'}
              </span>
              {isOffline && (
                <span
                  className={`font-mono text-[8px] px-1 py-0.2 rounded-[var(--radius-sm)] font-bold shrink-0 ${
                    isCurrent
                      ? 'bg-black/20 text-[var(--accent-foreground)]'
                      : 'bg-[var(--accent)] text-[var(--accent-foreground)]'
                  }`}
                >
                  {t('common.offline')}
                </span>
              )}
            </div>
            {track.recommendReason && (() => {
              const localizedReason = localizeRecommendReason(track.recommendReason, t);
              return (
                <div
                  className={`hidden sm:flex text-[9px] font-mono mt-0.5 truncate items-center gap-1 ${
                    isCurrent ? 'opacity-65' : 'text-white/40'
                  }`}
                  title={localizedReason}
                >
                  <Sparkles className="w-2.5 h-2.5 shrink-0 opacity-70" />
                  <span className="truncate">{localizedReason}</span>
                </div>
              );
            })()}
          </div>
        </div>

        {/* Column 3: Album & Genre (lg+) */}
        <div className="hidden lg:block w-36 shrink-0 min-w-0">
          {albumGenreMeta.primaryIsGenreOnly ? (
            <span
              className={`text-[10px] font-mono uppercase block truncate ${
                isCurrent ? 'opacity-70' : 'text-white/45'
              }`}
              title={albumGenreMeta.primary}
            >
              {albumGenreMeta.primary}
            </span>
          ) : (
            <>
              <span
                className={`text-xs block truncate ${
                  isCurrent ? 'opacity-80' : 'text-white/60'
                }`}
                title={albumGenreMeta.primary}
              >
                {albumGenreMeta.primary}
              </span>
              {albumGenreMeta.secondary && (
                <span
                  className={`text-[10px] font-mono uppercase block truncate ${
                    isCurrent ? 'opacity-55' : 'text-white/30'
                  }`}
                  title={albumGenreMeta.secondary}
                >
                  {albumGenreMeta.secondary}
                </span>
              )}
            </>
          )}
        </div>

        {/* Column 4: BPM & Tags (lg+) */}
        <div className="hidden lg:flex w-24 shrink-0 items-center gap-1.5">
          <span
            className={`font-mono text-[10px] px-2 py-0.5 rounded-[var(--radius-sm)] whitespace-nowrap shrink-0 ${
              isCurrent
                ? 'bg-black/15 font-semibold'
                : resolvedBpm > 0
                ? 'bg-white/[0.06] text-white/60'
                : 'bg-white/[0.04] text-white/30'
            } ${resolvedBpm === 0 && isCurrent && isPlaying ? 'animate-pulse' : ''}`}
            title={
              resolvedBpm > 0
                ? `${resolvedBpm} BPM`
                : isCurrent && isPlaying
                ? t('table.bpmAnalyzingTooltip')
                : t('table.bpmNotAnalyzedTooltip')
            }
          >
            {resolvedBpm > 0
              ? `${resolvedBpm} BPM`
              : isCurrent && isPlaying
              ? '... BPM'
              : '— BPM'}
          </span>
        </div>

        {/* Column 5: Desktop Quick Actions & Time (>= md only — zero collision on mobile) */}
        <div className="hidden md:flex items-center justify-end gap-1 shrink-0">
          {/* Playlist Reorder Up/Down (only when unfiltered manual playlist) */}
          {canReorderHere && (
            <div className="flex items-center gap-0.5 mr-0.5 opacity-0 group-hover:opacity-100 transition-opacity duration-150">
              <button
                type="button"
                disabled={index === 0}
                onClick={(e) => {
                  e.stopPropagation();
                  onMoveRow(index, index - 1);
                }}
                className="p-1 rounded hover:bg-white/[0.1] disabled:opacity-25 transition-colors duration-150"
                title={t('table.moveUp')}
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={index === totalCount - 1}
                onClick={(e) => {
                  e.stopPropagation();
                  onMoveRow(index, index + 1);
                }}
                className="p-1 rounded hover:bg-white/[0.1] disabled:opacity-25 transition-colors duration-150"
                title={t('table.moveDown')}
              >
                <ArrowDown className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Explicit Remove from Playlist button */}
          {hasPlaylistRemove && canRemovePlaylistRow && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRemovePlaylistRow(track, index);
              }}
              className={`p-1 rounded opacity-80 group-hover:opacity-100 transition-colors duration-150 ${
                isCurrent
                  ? 'hover:bg-black/15 hover:text-rose-700'
                  : 'text-white/55 hover:text-rose-400 hover:bg-rose-500/15'
              }`}
              title={t('table.removeFromPlaylist')}
              aria-label={t('table.removeFromPlaylist')}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Explicit Remove from Vault / Offline Cache button */}
          {removeRowTooltip && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onCustomRemoveRow(track, index);
              }}
              className={`p-1 rounded opacity-80 group-hover:opacity-100 transition-colors duration-150 ${
                isCurrent
                  ? 'hover:bg-black/15 hover:text-rose-700'
                  : 'text-white/55 hover:text-rose-400 hover:bg-rose-500/15'
              }`}
              title={removeRowTooltip}
              aria-label={removeRowTooltip}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Save to Vault */}
          {(track.source === 'audius' || track.source === 'youtube') && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSaveOnline(track);
              }}
              className={`p-1 rounded opacity-0 group-hover:opacity-100 transition-[opacity,background-color,color] duration-150 ${
                isSavedOnline
                  ? 'opacity-100 text-[var(--accent)]'
                  : isCurrent
                  ? 'text-[var(--accent-foreground)]/70 hover:bg-black/15'
                  : 'text-white/50 hover:text-white hover:bg-white/[0.08]'
              }`}
              title={isSavedOnline ? t('table.savedInVaultTooltip') : t('table.saveToVaultTooltip')}
            >
              {rowFeedback === 'v' || isSavedOnline ? (
                <BookmarkCheck className="w-3.5 h-3.5" />
              ) : (
                <BookmarkPlus className="w-3.5 h-3.5" />
              )}
            </button>
          )}

          {/* Radio */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onStartRadio(track);
            }}
            className={`p-1 rounded opacity-0 group-hover:opacity-100 transition-[opacity,background-color,color] duration-150 ${
              isCurrent
                ? 'text-[var(--accent-foreground)]/75 hover:bg-black/15'
                : 'text-white/50 hover:text-white hover:bg-white/[0.08]'
            }`}
            title={t('table.startRadioTooltip')}
          >
            <Radio className="w-3.5 h-3.5" />
          </button>

          {/* Play Next */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onPlayNext(track);
            }}
            className={`p-1 rounded opacity-0 group-hover:opacity-100 transition-[opacity,background-color,color] duration-150 ${
              isCurrent
                ? 'text-[var(--accent-foreground)]/75 hover:bg-black/15'
                : 'text-white/50 hover:text-white hover:bg-white/[0.08]'
            }`}
            title={t('table.playNextTooltip')}
          >
            {rowFeedback === 'next' ? (
              <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
            ) : (
              <CornerDownRight className="w-3.5 h-3.5" />
            )}
          </button>

          {/* Add to Queue */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onAddToQueue(track);
            }}
            className={`p-1 rounded opacity-0 group-hover:opacity-100 transition-[opacity,background-color,color] duration-150 ${
              isCurrent
                ? 'text-[var(--accent-foreground)]/75 hover:bg-black/15'
                : 'text-white/50 hover:text-white hover:bg-white/[0.08]'
            }`}
            title={t('table.addToQueueTooltip')}
          >
            {rowFeedback === 'q' ? (
              <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
            ) : (
              <ListPlus className="w-3.5 h-3.5" />
            )}
          </button>

          {/* Share Track */}
          {!track.isLocal && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onShareTrack(track);
              }}
              className={`p-1 rounded opacity-0 group-hover:opacity-100 transition-[opacity,background-color,color] duration-150 ${
                isCurrent
                  ? 'text-[var(--accent-foreground)]/75 hover:bg-black/15'
                  : 'text-white/50 hover:text-white hover:bg-white/[0.08]'
              }`}
              title={t('table.shareTrackTooltip')}
            >
              {rowFeedback === 'sh' ? (
                <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
              ) : (
                <Share2 className="w-3.5 h-3.5" />
              )}
            </button>
          )}

          {/* Dislike */}
          {(track.source === 'youtube' || track.id.startsWith('yt-') || !track.isLocal) && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDislikeTrack(track);
              }}
              className={`p-1 rounded opacity-0 group-hover:opacity-100 transition-[opacity,background-color,color] duration-150 ${
                isCurrent
                  ? 'text-[var(--accent-foreground)]/75 hover:text-rose-600 hover:bg-black/15'
                  : 'text-white/45 hover:text-rose-400 hover:bg-white/[0.08]'
              }`}
              title={t('table.dislikeTooltip')}
            >
              <ThumbsDown className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Add to Playlist Popover */}
          <div className="relative">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onTogglePlaylistMenu(track.id);
              }}
              className={`p-1 rounded opacity-0 group-hover:opacity-100 transition-[opacity,background-color,color] duration-150 ${
                isCurrent
                  ? 'text-[var(--accent-foreground)]/75 hover:bg-black/15'
                  : 'text-white/50 hover:text-white hover:bg-white/[0.08]'
              }`}
              title={t('table.addToPlaylistTooltip')}
            >
              {rowFeedback === 'pl' ? (
                <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
              ) : (
                <FolderPlus className="w-3.5 h-3.5" />
              )}
            </button>

            <AnimatePresence>
              {isMenuOpen && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.95, y: -4 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.95 }}
                  onClick={(e) => e.stopPropagation()}
                  className="absolute right-0 top-full mt-1 w-48 rounded-[var(--radius-md)] glass-panel border-[var(--border-active)] p-1.5 shadow-2xl z-50 text-left font-sans"
                >
                  <div className="px-2 py-1 text-[9px] font-mono uppercase tracking-wider text-white/40 border-b border-[var(--border-subtle)] mb-1">
                    {t('table.addToPlaylistHeader')}
                  </div>
                  {playlists.length === 0 ? (
                    <div className="px-2 py-1.5 text-[11px] text-white/30 italic">
                      {t('table.noPlaylistsYet')}
                    </div>
                  ) : (
                    playlists.map((pl) => {
                      const alreadyIn = pl.tracks.some((pt) => pt.id === track.id);
                      return (
                        <button
                          key={pl.id}
                          onClick={() => onRequestAddToPlaylist(pl.id, track)}
                          className="w-full flex items-center justify-between px-2 py-1.5 rounded-[var(--radius-sm)] text-xs text-white/75 hover:text-white hover:bg-white/[0.08] transition-colors duration-150"
                        >
                          <span className="truncate">{pl.name}</span>
                          {alreadyIn && (
                            <span className="font-mono text-[8px] text-[var(--accent)] shrink-0 ml-1.5">
                              {t('table.inList')}
                            </span>
                          )}
                        </button>
                      );
                    })
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Duration */}
          <span
            className={`font-mono text-xs ml-1.5 w-10 text-right ${
              isCurrent ? 'opacity-80 font-bold' : 'text-white/50'
            }`}
          >
            {formatDuration(resolvedDuration)}
          </span>
        </div>

        {/* Rightmost controls: Desktop Offline Download (>= md) + Like + Mobile Menu (< md) */}
        <div className="flex items-center justify-end gap-0.5 sm:gap-1 shrink-0">
          {canDownload && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleOffline(track, isOffline);
              }}
              className={`hidden md:flex p-1 rounded transition-[opacity,background-color,color] duration-150 items-center gap-0.5 ${
                isOffline || isDownloading
                  ? 'opacity-100'
                  : 'opacity-0 group-hover:opacity-100'
              } ${
                isCurrent
                  ? 'opacity-85 hover:opacity-100 hover:bg-black/15'
                  : 'text-white/60 hover:text-white hover:bg-white/[0.08]'
              }`}
              title={
                isDownloading
                  ? t('table.downloadingPct', { pct: dlPct ?? 0 })
                  : isOffline
                  ? t('table.cachedOfflineTooltip')
                  : t('table.downloadOfflineTooltip')
              }
              aria-label={
                isOffline
                  ? t('table.cachedOfflineTooltip')
                  : t('table.downloadOfflineTooltip')
              }
            >
              {isDownloading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  {typeof dlPct === 'number' && dlPct > 0 && (
                    <span className="font-mono text-[9px]">{dlPct}%</span>
                  )}
                </>
              ) : isOffline ? (
                <CheckCircle2
                  className={`w-3.5 h-3.5 ${
                    isCurrent ? 'text-[var(--accent-foreground)]' : 'text-[var(--accent)]'
                  }`}
                />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={(e) => onToggleLike(track, e)}
            className={`p-1.5 transition-transform active:scale-125 ${
              isLiked
                ? isCurrent
                  ? 'text-[var(--accent-foreground)]'
                  : 'text-[var(--accent)]'
                : isCurrent
                ? 'opacity-60 hover:opacity-100'
                : 'text-white/35 hover:text-white'
            }`}
            title={isLiked ? t('table.unlikeTooltip') : t('table.likeTooltip')}
            aria-label={isLiked ? t('table.unlikeTooltip') : t('table.likeTooltip')}
          >
            <Heart
              className={`w-4 h-4 sm:w-3.5 sm:h-3.5 ${
                isLiked
                  ? isCurrent
                    ? 'fill-current'
                    : 'fill-current drop-shadow-[0_0_6px_var(--accent)]'
                  : ''
              }`}
            />
          </button>

          {/* Mobile More Action Sheet Trigger (< md only) */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenActionSheet(track, index);
            }}
            className={`md:hidden p-1.5 rounded-[var(--radius-sm)] transition-colors duration-150 ${
              isCurrent
                ? 'text-[var(--accent-foreground)]/80 hover:bg-black/15'
                : 'text-white/55 hover:text-white hover:bg-white/[0.08]'
            }`}
            title={t('table.trackActionsTooltip')}
            aria-label={t('table.trackActionsTooltip')}
          >
            <MoreVertical className="w-4 h-4" />
          </button>
        </div>
      </div>
      </div>
    );
  }
);

TrackRow.displayName = 'TrackRow';

export const TrackTable: React.FC<TrackTableProps> = ({
  tracks,
  title,
  showFilters = false,
  hideHeader = false,
  playlistReorder,
  onRemoveRow,
}) => {
  const { t } = useTranslation();
  const resolvedTitle = title ?? t('table.tracksDefaultTitle');
  const {
    currentTrackId,
    currentTrackDuration,
    currentTrackBpm,
    trackMetaById,
    trackMetaRevision,
    streamNodeStatus,
    streamNodeUrl,
    isPlaying,
    setIsPlaying,
    playTrack,
    likedIds,
    toggleLike,
    addToQueue,
    playNextInQueue,
    playlists,
    addTrackToPlaylist,
    saveOnlineTrackToLibrary,
    isOnlineTrackSaved,
    startRadioForTrack,
    dislikeTrack,
    offlineTrackIds,
    downloadingTrackIds,
    downloadProgress,
    downloadTrackOffline,
    removeOfflineTrack,
    openArtistPage,
    compactMode,
  } = useMonolithStore(
    useShallow((s) => ({
      currentTrackId: s.currentTrack?.id || null,
      currentTrackDuration: s.currentTrack?.duration || 0,
      currentTrackBpm: s.currentTrack ? resolveVerifiedTrackBpm(s.currentTrack) : 0,
      trackMetaById: s.trackMetaById,
      trackMetaRevision: s.trackMetaRevision,
      streamNodeStatus: s.streamNodeStatus,
      streamNodeUrl: s.streamNodeUrl,
      isPlaying: s.isPlaying,
      setIsPlaying: s.setIsPlaying,
      playTrack: s.playTrack,
      likedIds: s.likedIds,
      toggleLike: s.toggleLike,
      addToQueue: s.addToQueue,
      playNextInQueue: s.playNextInQueue,
      playlists: s.playlists,
      addTrackToPlaylist: s.addTrackToPlaylist,
      saveOnlineTrackToLibrary: s.saveOnlineTrackToLibrary,
      isOnlineTrackSaved: s.isOnlineTrackSaved,
      startRadioForTrack: s.startRadioForTrack,
      dislikeTrack: s.dislikeTrack,
      offlineTrackIds: s.offlineTrackIds,
      downloadingTrackIds: s.downloadingTrackIds,
      downloadProgress: s.downloadProgress,
      downloadTrackOffline: s.downloadTrackOffline,
      removeOfflineTrack: s.removeOfflineTrack,
      openArtistPage: s.openArtistPage,
      compactMode: s.themeConfig.compactMode,
    }))
  );

  const [playlistMenuTrackId, setPlaylistMenuTrackId] = useState<string | null>(null);
  const [addedFeedback, setAddedFeedback] = useState<{ type: RowFeedbackType; id: string } | null>(
    null
  );
  const [queueToastTitle, setQueueToastTitle] = useState<string | null>(null);
  const queueToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [selectedGenre, setSelectedGenre] = useState<string>('all');
  const [searchFilter, setSearchFilter] = useState('');

  // Mobile Bottom Action Sheet target
  const [actionSheetState, setActionSheetState] = useState<{
    track: TrackItem;
    index: number;
  } | null>(null);

  // Drag-and-drop state for editable playlists
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dropIdx, setDropIdx] = useState<number | null>(null);

  const hoverPrefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const offlineSet = useMemo(() => new Set(offlineTrackIds), [offlineTrackIds]);
  const downloadingSet = useMemo(() => new Set(downloadingTrackIds), [downloadingTrackIds]);

  const PROGRESSIVE_BATCH_SIZE = 80;
  const [visibleCount, setVisibleCount] = useState(PROGRESSIVE_BATCH_SIZE);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);

  const displayedTracks = useMemo(() => {
    return tracks.filter((tr) => {
      if (selectedGenre !== 'all' && tr.genre.toLowerCase() !== selectedGenre.toLowerCase()) {
        return false;
      }
      if (searchFilter.trim()) {
        const q = searchFilter.toLowerCase();
        return (
          tr.title.toLowerCase().includes(q) ||
          tr.artist.toLowerCase().includes(q) ||
          tr.genre.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [tracks, selectedGenre, searchFilter]);

  const dragIdxRef = useRef(dragIdx);
  dragIdxRef.current = dragIdx;
  const dropIdxRef = useRef(dropIdx);
  dropIdxRef.current = dropIdx;

  // Reset progressive render window when filter/tab/list identity changes
  const firstTrackKey = tracks.length > 0 ? tracks[0].id : '';
  useEffect(() => {
    if (dragIdxRef.current !== null) return;
    setVisibleCount(PROGRESSIVE_BATCH_SIZE);
  }, [title, selectedGenre, searchFilter, firstTrackKey]);

  const visibleTracks = useMemo(
    () =>
      displayedTracks.length > visibleCount
        ? displayedTracks.slice(0, visibleCount)
        : displayedTracks,
    [displayedTracks, visibleCount]
  );

  const hasMoreTracks = visibleCount < displayedTracks.length;

  useEffect(() => {
    if (!hasMoreTracks) return;
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleCount((prev) =>
            Math.min(displayedTracks.length, prev + PROGRESSIVE_BATCH_SIZE)
          );
        }
      },
      { rootMargin: '400px 0px' }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMoreTracks, displayedTracks.length]);

  const displayedMetaKey = useMemo(
    () =>
      visibleTracks
        .map((tr) => `${tr.id}:${tr.bpm}:${tr.duration}`)
        .join('|'),
    [visibleTracks]
  );

  useEffect(() => {
    if (visibleTracks.length === 0) return;
    return startTracksMetadataSync(visibleTracks);
  }, [displayedMetaKey, streamNodeStatus, streamNodeUrl]);

  const displayedTracksRef = useRef(displayedTracks);
  displayedTracksRef.current = displayedTracks;
  const playlistReorderRef = useRef(playlistReorder);
  playlistReorderRef.current = playlistReorder;
  const onRemoveRowRef = useRef(onRemoveRow);
  onRemoveRowRef.current = onRemoveRow;

  useEffect(() => {
    return () => {
      if (hoverPrefetchTimerRef.current) clearTimeout(hoverPrefetchTimerRef.current);
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    };
  }, []);

  const showRowFeedback = useCallback((type: RowFeedbackType, id: string, ms = 1200) => {
    setAddedFeedback({ type, id });
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = setTimeout(() => {
      setAddedFeedback(null);
      feedbackTimerRef.current = null;
    }, ms);
  }, []);

  // Soft hover (onPointerEnter + 300ms delay) and touch (onTouchStart) prefetch for YouTube tracks.
  // Strictly deduplicated 1x per track per session via prefetchedYtIds & skipped while playback starts.
  const handleTrackPointerEnter = useCallback((track: TrackItem) => {
    if (hoverPrefetchTimerRef.current) {
      clearTimeout(hoverPrefetchTimerRef.current);
      hoverPrefetchTimerRef.current = null;
    }
    if (!extractYoutubeId(track) || isYoutubePrefetched(track.id)) return;
    hoverPrefetchTimerRef.current = setTimeout(() => {
      hoverPrefetchTimerRef.current = null;
      if (isPlaybackStartingOrRecent()) return;
      void prefetchYoutubeTrackNow(track);
    }, 300);
  }, []);

  const handleTrackPointerLeave = useCallback(() => {
    if (hoverPrefetchTimerRef.current) {
      clearTimeout(hoverPrefetchTimerRef.current);
      hoverPrefetchTimerRef.current = null;
    }
  }, []);

  const handleTrackTouchPrefetch = useCallback((track: TrackItem) => {
    if (!extractYoutubeId(track) || isYoutubePrefetched(track.id)) return;
    if (isPlaybackStartingOrRecent()) return;
    void prefetchYoutubeTrackNow(track);
  }, []);

  const handleToggleLike = useCallback(
    (track: TrackItem, e: React.MouseEvent) => {
      e.stopPropagation();
      toggleLike(track.id, track);
    },
    [toggleLike]
  );

  const handlePlayTrack = useCallback(
    async (track: TrackItem, index: number) => {
      const {
        currentTrack: liveTrack,
        isPlaying: livePlaying,
        currentTime: liveTime,
        queue: liveQueue,
        queueIndex: liveQueueIndex,
      } = useMonolithStore.getState();
      const list = displayedTracksRef.current;

      const isSameContextPrefix =
        list.length > 0 &&
        liveQueueIndex === index &&
        liveQueue[index]?.id === track.id &&
        liveQueue.length >= list.length &&
        list.every((tr, i) => liveQueue[i]?.id === tr.id);

      if (liveTrack?.id === track.id && isSameContextPrefix) {
        await useMonolithStore.getState().togglePlay();
      } else {
        playTrack(track, index, list);
      }
    },
    [playTrack]
  );

  const handleRequestAddToPlaylist = useCallback(
    (playlistId: string, track: TrackItem) => {
      const added = addTrackToPlaylist(playlistId, track);
      if (added) {
        showRowFeedback('pl', track.id);
      }
      setPlaylistMenuTrackId(null);
    },
    [addTrackToPlaylist, showRowFeedback]
  );

  const handleOpenArtist = useCallback(
    (artistName: string) => openArtistPage({ name: artistName }),
    [openArtistPage]
  );

  const handleToggleOffline = useCallback(
    (track: TrackItem, wasOffline: boolean) => {
      if (wasOffline) removeOfflineTrack(track.id);
      else downloadTrackOffline(track);
    },
    [removeOfflineTrack, downloadTrackOffline]
  );

  const handleSaveOnline = useCallback(
    (track: TrackItem) => {
      saveOnlineTrackToLibrary(track);
      showRowFeedback('v', track.id);
    },
    [saveOnlineTrackToLibrary, showRowFeedback]
  );

  const handlePlayNextRow = useCallback(
    (track: TrackItem) => {
      playNextInQueue(track);
      showRowFeedback('next', track.id);
    },
    [playNextInQueue, showRowFeedback]
  );

  const handleAddToQueueRow = useCallback(
    (track: TrackItem) => {
      addToQueue(track);
      showRowFeedback('q', track.id);
      if (typeof window !== 'undefined' && window.innerWidth < 768) {
        setQueueToastTitle(track.title);
        if (queueToastTimerRef.current) clearTimeout(queueToastTimerRef.current);
        queueToastTimerRef.current = setTimeout(() => {
          setQueueToastTitle(null);
          queueToastTimerRef.current = null;
        }, 1900);
      }
    },
    [addToQueue, showRowFeedback]
  );

  useEffect(() => {
    return () => {
      if (queueToastTimerRef.current) clearTimeout(queueToastTimerRef.current);
    };
  }, []);

  const handleShareTrackRow = useCallback(
    async (track: TrackItem) => {
      try {
        await navigator.clipboard.writeText(buildTrackShareUrl(track));
        showRowFeedback('sh', track.id, 1400);
      } catch {}
    },
    [showRowFeedback]
  );

  const handleTogglePlaylistMenu = useCallback((trackId: string) => {
    setPlaylistMenuTrackId((prev) => (prev === trackId ? null : trackId));
  }, []);

  const handleMoveRow = useCallback((from: number, to: number) => {
    playlistReorderRef.current?.onMove(from, to);
  }, []);

  const handleRemovePlaylistRow = useCallback((track: TrackItem, index: number) => {
    if (playlistReorderRef.current?.onRemoveTrack) {
      playlistReorderRef.current.onRemoveTrack(track, index);
    } else {
      playlistReorderRef.current?.onRemoveAt?.(index);
    }
  }, []);

  const handleCustomRemoveRow = useCallback((track: TrackItem, index: number) => {
    onRemoveRowRef.current?.onRemove(track, index);
  }, []);

  const handleOpenActionSheet = useCallback((track: TrackItem, index: number) => {
    setActionSheetState({ track, index });
  }, []);

  const allGenres = useMemo(
    () => ['all', ...Array.from(new Set(tracks.map((tr) => tr.genre)))],
    [tracks]
  );
  const canReorderHere = Boolean(
    playlistReorder?.canMove && selectedGenre === 'all' && !searchFilter.trim()
  );
  const canReorderRef = useRef(canReorderHere);
  canReorderRef.current = canReorderHere;

  const handleDragStartRow = useCallback((index: number, e: React.DragEvent) => {
    if (!canReorderRef.current) return;
    setDragIdx(index);
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData('text/plain', String(index));
    } catch {}
  }, []);

  const handleDragOverRow = useCallback((index: number, e: React.DragEvent) => {
    if (!canReorderRef.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dropIdxRef.current !== index) setDropIdx(index);
  }, []);

  const handleDropRow = useCallback((index: number, e: React.DragEvent) => {
    if (!canReorderRef.current || !playlistReorderRef.current) return;
    e.preventDefault();
    const currentDrag = dragIdxRef.current;
    if (currentDrag !== null && currentDrag !== index) {
      playlistReorderRef.current.onMove(currentDrag, index);
    }
    setDragIdx(null);
    setDropIdx(null);
  }, []);

  const handleDragEndRow = useCallback(() => {
    setDragIdx(null);
    setDropIdx(null);
  }, []);

  return (
    <div className="space-y-4 select-none">
      {/* Title & Optional Smart Filter Bar */}
      {!hideHeader && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2 border-b border-[var(--border-subtle)] min-w-0">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <h2 className="font-display font-bold text-base sm:text-lg text-white tracking-tight truncate min-w-0">
              {resolvedTitle}
            </h2>
            <span className="font-mono text-xs text-white/40 shrink-0">
              ({displayedTracks.length})
            </span>
          </div>

          {showFilters && (
            <div className="flex items-center gap-2 min-w-0 w-full sm:w-auto">
              <input
                type="text"
                placeholder={t('table.filterPlaceholder')}
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                className="min-w-0 px-3 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.04] border border-[var(--border-subtle)] text-xs text-white placeholder-white/30 focus:outline-none focus:border-[var(--accent)] font-mono flex-1 sm:w-44"
              />

              <select
                value={selectedGenre}
                onChange={(e) => setSelectedGenre(e.target.value)}
                className="px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.04] border border-[var(--border-subtle)] text-xs text-white/80 focus:outline-none font-mono max-w-[125px] shrink-0"
              >
                {allGenres.map((g) => (
                  <option key={g} value={g} className="bg-[#111111] text-white">
                    {g === 'all' ? t('common.all').toUpperCase() : g.toUpperCase()}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}

      {/* Table Container */}
      <div className="w-full">
        {/* Header Columns (desktop only >= md; mobile stays Spotify-clean) */}
        <div className="hidden md:flex items-center gap-2.5 sm:gap-3 px-2.5 sm:px-3 py-2 text-[10px] font-mono uppercase tracking-wider text-white/40 border-b border-white/[0.04]">
          <div className="hidden sm:block w-7 text-center shrink-0">#</div>
          <div className="min-w-0 flex-1">{t('table.colTitleArtist')}</div>
          <div className="hidden lg:block w-36 shrink-0">{t('table.colAlbumGenre')}</div>
          <div className="hidden lg:block w-24 shrink-0">BPM</div>
          <div className="hidden md:block shrink-0 text-right pr-2">{t('table.colActionsTime')}</div>
          <div className="w-16 md:w-14 text-right pr-1 shrink-0">{t('table.colFav')}</div>
        </div>

        {/* Track Rows */}
        <div className={compactMode ? 'space-y-0.5 mt-1' : 'space-y-1 mt-1'}>
          {displayedTracks.length === 0 ? (
            <div className="py-16 text-center text-xs text-white/30 font-mono">
              {t('table.noMatchingTracks')}
            </div>
          ) : (
            <>
            {visibleTracks.map((track, index) => {
              const isCurrent = currentTrackId === track.id;
              const isMenuOpen = playlistMenuTrackId === track.id;
              const isDownloading = downloadingSet.has(track.id);
              const reactiveMeta = getTrackMetaFromMap(trackMetaById, track.id);
              const cachedBpm =
                (reactiveMeta?.bpm && reactiveMeta.bpm > 0 ? reactiveMeta.bpm : null) ??
                (trackMetaRevision >= 0 ? getCachedBpm(track.id) : null);
              const cachedDuration =
                (reactiveMeta?.duration && reactiveMeta.duration > 0
                  ? reactiveMeta.duration
                  : null) ??
                (trackMetaRevision >= 0 ? getCachedDuration(track.id) : null);
              const hasPlaylistRemove = Boolean(
                playlistReorder && (playlistReorder.onRemoveTrack || playlistReorder.onRemoveAt)
              );
              const canRemovePlaylistRow = hasPlaylistRemove
                ? playlistReorder?.canRemoveTrack
                  ? playlistReorder.canRemoveTrack(track, index)
                  : true
                : false;

              return (
                <TrackRow
                  key={`${track.id}-${index}`}
                  track={track}
                  index={index}
                  totalCount={displayedTracks.length}
                  compactMode={compactMode}
                  isCurrent={isCurrent}
                  isPlaying={isCurrent && isPlaying}
                  liveDuration={
                    isCurrent && currentTrackDuration > 0
                      ? currentTrackDuration
                      : cachedDuration ?? undefined
                  }
                  liveBpm={
                    isCurrent && currentTrackBpm > 0
                      ? currentTrackBpm
                      : cachedBpm ?? undefined
                  }
                  isLiked={Boolean(likedIds[track.id])}
                  isOffline={offlineSet.has(track.id)}
                  isDownloading={isDownloading}
                  dlPct={isDownloading ? downloadProgress[track.id] : undefined}
                  isSavedOnline={isOnlineTrackSaved(track.id)}
                  isMenuOpen={isMenuOpen}
                  rowFeedback={addedFeedback?.id === track.id ? addedFeedback.type : null}
                  canReorderHere={canReorderHere}
                  isDropHighlight={
                    canReorderHere && dropIdx === index && dragIdx !== null && dragIdx !== index
                  }
                  playlists={isMenuOpen ? playlists : EMPTY_PLAYLISTS}
                  hasPlaylistRemove={hasPlaylistRemove}
                  canRemovePlaylistRow={canRemovePlaylistRow}
                  removeRowTooltip={onRemoveRow?.tooltip}
                  t={t}
                  onPlay={handlePlayTrack}
                  onPointerEnterTrack={handleTrackPointerEnter}
                  onPointerLeaveTrack={handleTrackPointerLeave}
                  onTouchPrefetchTrack={handleTrackTouchPrefetch}
                  onOpenArtist={handleOpenArtist}
                  onToggleLike={handleToggleLike}
                  onToggleOffline={handleToggleOffline}
                  onSaveOnline={handleSaveOnline}
                  onStartRadio={startRadioForTrack}
                  onPlayNext={handlePlayNextRow}
                  onAddToQueue={handleAddToQueueRow}
                  onShareTrack={handleShareTrackRow}
                  onDislikeTrack={dislikeTrack}
                  onTogglePlaylistMenu={handleTogglePlaylistMenu}
                  onRequestAddToPlaylist={handleRequestAddToPlaylist}
                  onMoveRow={handleMoveRow}
                  onRemovePlaylistRow={handleRemovePlaylistRow}
                  onCustomRemoveRow={handleCustomRemoveRow}
                  onOpenActionSheet={handleOpenActionSheet}
                  onDragStartRow={handleDragStartRow}
                  onDragOverRow={handleDragOverRow}
                  onDropRow={handleDropRow}
                  onDragEndRow={handleDragEndRow}
                />
              );
            })}
            {hasMoreTracks && (
              <div
                ref={loadMoreSentinelRef}
                className="h-6 w-full"
                aria-hidden="true"
              />
            )}
            </>
          )}
        </div>
      </div>

      {/* Mobile Swipe-to-Queue Toast (< md) */}
      <AnimatePresence>
        {queueToastTitle && (
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            className="md:hidden fixed bottom-[calc(7.5rem+env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-[65] max-w-[90vw] px-3.5 py-2 rounded-full bg-[#0a0a0e]/[0.96] border border-[var(--border-active)] shadow-[var(--glow-shadow)] flex items-center gap-2 text-xs font-mono text-white pointer-events-none"
          >
            <ListPlus className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span className="truncate">
              {t('table.addedToQueueToast', { title: queueToastTitle })}
            </span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Mobile Bottom Sheet Track Menu (< md) */}
      <TrackActionSheet
        track={actionSheetState?.track || null}
        trackIndex={actionSheetState?.index}
        canMove={canReorderHere}
        totalCount={displayedTracks.length}
        onMove={playlistReorder?.onMove}
        onRemoveAt={playlistReorder?.onRemoveAt}
        onRemoveTrack={playlistReorder?.onRemoveTrack}
        canRemoveTrack={
          Boolean(
            actionSheetState &&
              playlistReorder &&
              (playlistReorder.onRemoveTrack || playlistReorder.onRemoveAt) &&
              (playlistReorder.canRemoveTrack
                ? playlistReorder.canRemoveTrack(actionSheetState.track, actionSheetState.index)
                : true)
          )
        }
        onRemoveRow={onRemoveRow}
        onRequestAddToPlaylist={handleRequestAddToPlaylist}
        onClose={() => setActionSheetState(null)}
      />
    </div>
  );
};

export default TrackTable;
