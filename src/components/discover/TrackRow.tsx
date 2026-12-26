'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  Play,
  Heart,
  Sparkles,
  ListPlus,
  Download,
  CheckCircle2,
  Loader2,
  MoreVertical,
  GripVertical,
} from 'lucide-react';
import type { Playlist, TrackItem } from '@/lib/store';
import { CoverArt } from '@/components/ui/CoverArt';
import { ArtistLinks } from '@/components/ui/ArtistLinks';
import { MiniEqualizer } from '@/components/ui/MiniEqualizer';
import { triggerHaptic } from '@/lib/haptics';
import { formatDisplayTrackTitle } from '@/lib/utils';
import { resolveVerifiedTrackBpm } from '@/lib/bpmDetector';
import type { useTranslation } from '@/lib/i18n';
import {
  armPointerDownPrefetch,
  cancelPendingHoverPrefetch,
  cancelPendingTouchPrefetch,
  movePointerDownPrefetch,
  prefetchTrackDebounced,
  releasePointerDownPrefetch,
} from '@/lib/streamNode';
import {
  formatTrackAlbumGenre,
  localizeRecommendReason,
  type RowFeedbackType,
} from './trackTableHelpers';
import { TrackRowActions } from './TrackRowActions';

const TRACK_ROW_STYLE_DEFAULT: React.CSSProperties = {
  contain: 'layout style',
  contentVisibility: 'auto',
  containIntrinsicSize: 'auto 58px',
};
const TRACK_ROW_STYLE_COMPACT: React.CSSProperties = {
  contain: 'layout style',
  contentVisibility: 'auto',
  containIntrinsicSize: 'auto 46px',
};

export interface TrackRowProps {
  track: TrackItem;
  index: number;
  totalCount: number;
  isDesktop: boolean;
  priorityCover: boolean;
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
  onOpenArtist: (artistName: string, track?: TrackItem) => void;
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
  onOpenContextMenu: (track: TrackItem, index: number, x: number, y: number) => void;
  onDragStartRow: (index: number, e: React.DragEvent) => void;
  onDragOverRow: (index: number, e: React.DragEvent) => void;
  onDropRow: (index: number, e: React.DragEvent) => void;
  onDragEndRow: () => void;
}

export const TrackRow = React.memo<TrackRowProps>(
  ({
    track,
    index,
    totalCount,
    isDesktop,
    priorityCover,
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
    onOpenContextMenu,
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

    // Mobile swipe-right to add to queue + long-press for TrackActionSheet (< md)
    const [swipeX, setSwipeX] = useState(0);
    const [isRowEngaged, setIsRowEngaged] = useState(false);
    const touchStartRef = useRef<{ x: number; y: number } | null>(null);
    const suppressClickRef = useRef(false);
    const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const clearLongPressTimer = () => {
      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
    };

    useEffect(() => {
      return () => {
        if (longPressTimerRef.current) {
          clearTimeout(longPressTimerRef.current);
          longPressTimerRef.current = null;
        }
      };
    }, []);

    const handleRowTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
      if (e.touches.length !== 1) return;
      if (typeof window !== 'undefined' && window.innerWidth >= 768) return;
      touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      suppressClickRef.current = false;
      clearLongPressTimer();
      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null;
        if (!touchStartRef.current) return;
        suppressClickRef.current = true;
        touchStartRef.current = null;
        setSwipeX(0);
        triggerHaptic('medium');
        onOpenActionSheet(track, index);
      }, 480);
    };

    const handleRowTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
      const start = touchStartRef.current;
      if (!start || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - start.x;
      const dy = e.touches[0].clientY - start.y;
      if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
        clearLongPressTimer();
      }
      if (dx > 14 && dx > Math.abs(dy) * 1.4) {
        setSwipeX(Math.min(76, dx * 0.72));
      } else if (dx <= 8 && swipeX > 0) {
        setSwipeX(0);
      }
    };

    const handleRowTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
      clearLongPressTimer();
      const start = touchStartRef.current;
      touchStartRef.current = null;
      setSwipeX(0);
      if (!start || e.changedTouches.length === 0) return;
      const dx = e.changedTouches[0].clientX - start.x;
      const dy = e.changedTouches[0].clientY - start.y;
      if (dx >= 60 && dx > Math.abs(dy) * 1.4) {
        suppressClickRef.current = true;
        triggerHaptic('medium');
        onAddToQueue(track);
      }
    };

    return (
      <div
        className={`relative rounded-[var(--radius-md)] ${swipeX > 0 ? 'overflow-hidden' : ''}`}
      >
        {swipeX > 0 && (
          <div className="md:hidden pointer-events-none absolute inset-y-0 left-0 w-24 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center gap-1.5 pl-3 font-mono text-xs font-bold uppercase tracking-wider">
            <ListPlus className="w-4 h-4 shrink-0" />
            <span>{t('table.swipeQueueLabel')}</span>
          </div>
        )}
        <div
          data-track-row="true"
          draggable={canReorderHere}
          onDragStart={(e) => onDragStartRow(index, e)}
          onDragOver={(e) => onDragOverRow(index, e)}
          onDrop={(e) => onDropRow(index, e)}
          onDragEnd={onDragEndRow}
          onTouchStart={handleRowTouchStart}
          onTouchMove={handleRowTouchMove}
          onTouchEnd={handleRowTouchEnd}
          onTouchCancel={() => {
            clearLongPressTimer();
            touchStartRef.current = null;
            setSwipeX(0);
          }}
          onMouseEnter={() => {
            if (isDesktop) setIsRowEngaged(true);
            if (!isCurrent && !isOffline) {
              prefetchTrackDebounced(track, 90);
            }
          }}
          onMouseLeave={() => {
            if (isDesktop) setIsRowEngaged(false);
            cancelPendingHoverPrefetch();
          }}
          onFocus={() => {
            if (isDesktop) setIsRowEngaged(true);
          }}
          onBlur={(e) => {
            if (isDesktop && !e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setIsRowEngaged(false);
            }
          }}
          onPointerDown={(e) => {
            if (!isCurrent && !isOffline && !track.isLocal && track.source !== 'local') {
              armPointerDownPrefetch(track, e);
            }
          }}
          onPointerMove={(e) => {
            movePointerDownPrefetch(e);
          }}
          onPointerUp={(e) => {
            releasePointerDownPrefetch(e);
          }}
          onPointerCancel={() => {
            cancelPendingTouchPrefetch();
          }}
          onClick={() => {
            if (suppressClickRef.current) {
              suppressClickRef.current = false;
              return;
            }
            onPlay(track, index);
          }}
          onContextMenu={(e) => {
            if (typeof window !== 'undefined' && window.innerWidth < 768) return;
            e.preventDefault();
            e.stopPropagation();
            onOpenContextMenu(track, index, e.clientX, e.clientY);
          }}
          style={
            isMenuOpen
              ? undefined
              : swipeX > 0
              ? { transform: `translate3d(${swipeX}px, 0, 0)`, transition: 'none' }
              : compactMode
              ? TRACK_ROW_STYLE_COMPACT
              : TRACK_ROW_STYLE_DEFAULT
          }
          className={`flex items-center gap-2.5 sm:gap-3 rounded-[var(--radius-md)] cursor-pointer transition-[background-color] duration-150 border group relative touch-pan-y ${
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
          {/* Column 1: Index / Reorder Grip */}
          {isDesktop && (
            <div className="flex relative w-7 h-5 items-center justify-center shrink-0">
              {canReorderHere && (
                <GripVertical
                  className={`w-3.5 h-3.5 hidden mr-0.5 cursor-grab ${
                    isCurrent ? 'opacity-80' : 'text-white/70'
                  }`}
                />
              )}
              <span className="flex items-center justify-center opacity-100 group-hover:opacity-0 transition-opacity duration-100 pointer-events-none">
                {isCurrent ? (
                  <MiniEqualizer isPlaying={isPlaying} />
                ) : (
                  <span className="font-mono text-xs text-white/70">{index + 1}</span>
                )}
              </span>
              <Play
                className={`w-3.5 h-3.5 absolute inset-0 m-auto opacity-0 group-hover:opacity-100 transition-opacity duration-100 pointer-events-none translate-x-[1px] ${
                  isCurrent ? 'text-[var(--accent-foreground)] fill-current' : 'text-white fill-white'
                }`}
              />
            </div>
          )}

          {/* Column 2: Cover & Title / Artist */}
          <div className="min-w-0 flex-1 flex items-center gap-2.5 sm:gap-3">
            <div className="relative shrink-0">
              <CoverArt
                seed={track.coverSeed}
                coverUrl={track.coverUrl}
                coverFallbacks={track.coverFallbacks}
                size={compactMode ? 32 : 38}
                priority={priorityCover}
                className="rounded-[var(--radius-sm)] shadow-sm"
              />
              {!isDesktop && isCurrent && (
                <div className="absolute inset-0 bg-black/45 rounded-[var(--radius-sm)] flex items-center justify-center">
                  <MiniEqualizer isPlaying={isPlaying} />
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1 pr-1">
              <div
                className={`font-display font-semibold truncate ${
                  compactMode ? 'text-xs' : 'text-sm'
                }`}
                title={displayTitle}
              >
                {displayTitle}
              </div>
              <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
                {isDesktop ? (
                  <span className="flex items-center min-w-0">
                    <ArtistLinks
                      artist={track.artist}
                      onOpenArtist={(name) => onOpenArtist(name, track)}
                      stopPropagation
                      titlePrefix={t('nav.artistProfile')}
                      className={`text-xs truncate text-left ${
                        isCurrent ? 'opacity-85' : 'text-white/75'
                      }`}
                      buttonClassName={
                        isCurrent
                          ? 'hover:opacity-100 hover:underline'
                          : 'hover:text-white hover:underline'
                      }
                    />
                  </span>
                ) : (
                  <span
                    className={`min-w-0 max-w-full block truncate text-xs text-left ${
                      isCurrent ? 'opacity-85' : 'text-white/75'
                    }`}
                  >
                    {track.artist}
                  </span>
                )}
                <span
                  className={`font-mono text-xs px-1 py-0.2 rounded-[var(--radius-sm)] border shrink-0 ${
                    isCurrent
                      ? 'border-current/25 bg-black/10 opacity-85'
                      : 'border-[var(--border-subtle)] bg-white/[0.04] text-white/75'
                  }`}
                >
                  {track.source === 'audius'
                    ? 'AUDIUS'
                    : track.source === 'youtube'
                    ? 'YT'
                    : track.source === 'soundcloud'
                    ? 'SC'
                    : track.source === 'spotify'
                    ? 'CATALOG'
                    : track.isLocal || track.source === 'local'
                    ? 'LOCAL'
                    : 'STREAM'}
                </span>
                {isOffline && (
                  <span
                    className={`font-mono text-xs px-1 py-0.2 rounded-[var(--radius-sm)] font-bold shrink-0 ${
                      isCurrent
                        ? 'bg-black/20 text-[var(--accent-foreground)]'
                        : 'bg-[var(--accent)] text-[var(--accent-foreground)]'
                    }`}
                  >
                    {t('common.offline')}
                  </span>
                )}
              </div>
              {isDesktop &&
                track.recommendReason &&
                (() => {
                  const localizedReason = localizeRecommendReason(track.recommendReason, t);
                  return (
                    <div
                      className={`flex text-xs font-mono mt-0.5 truncate items-center gap-1 ${
                        isCurrent ? 'opacity-80' : 'text-white/70'
                      }`}
                      title={localizedReason}
                    >
                      <Sparkles className="w-2.5 h-2.5 shrink-0 opacity-80" />
                      <span className="truncate">{localizedReason}</span>
                    </div>
                  );
                })()}
            </div>
          </div>

          {/* Column 3: Album & Genre */}
          {isDesktop && (
            <div className="hidden lg:block w-36 shrink-0 min-w-0">
              {albumGenreMeta.primaryIsGenreOnly ? (
                <span
                  className={`text-xs font-mono uppercase block truncate ${
                    isCurrent ? 'opacity-80' : 'text-white/70'
                  }`}
                  title={albumGenreMeta.primary}
                >
                  {albumGenreMeta.primary}
                </span>
              ) : (
                <>
                  <span
                    className={`text-xs block truncate ${
                      isCurrent ? 'opacity-85' : 'text-white/75'
                    }`}
                    title={albumGenreMeta.primary}
                  >
                    {albumGenreMeta.primary}
                  </span>
                  {albumGenreMeta.secondary && (
                    <span
                      className={`text-xs font-mono uppercase block truncate ${
                        isCurrent ? 'opacity-80' : 'text-white/70'
                      }`}
                      title={albumGenreMeta.secondary}
                    >
                      {albumGenreMeta.secondary}
                    </span>
                  )}
                </>
              )}
            </div>
          )}

          {/* Column 4: BPM */}
          {isDesktop && (
            <div className="hidden lg:flex w-24 shrink-0 items-center gap-1.5">
              <span
                className={`font-mono text-xs px-2 py-0.5 rounded-[var(--radius-sm)] whitespace-nowrap shrink-0 ${
                  isCurrent
                    ? 'bg-black/15 font-semibold'
                    : resolvedBpm > 0
                    ? 'bg-white/[0.06] text-white/75'
                    : 'bg-white/[0.04] text-white/70'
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
                  : '-- BPM'}
              </span>
            </div>
          )}

          {/* Column 5: Desktop Quick Actions & Time */}
          {isDesktop && (
            <TrackRowActions
              track={track}
              index={index}
              totalCount={totalCount}
              isCurrent={isCurrent}
              isRowEngaged={isRowEngaged}
              isMenuOpen={isMenuOpen}
              isSavedOnline={isSavedOnline}
              rowFeedback={rowFeedback}
              canReorderHere={canReorderHere}
              hasPlaylistRemove={hasPlaylistRemove}
              canRemovePlaylistRow={canRemovePlaylistRow}
              removeRowTooltip={removeRowTooltip}
              resolvedDuration={resolvedDuration}
              playlists={playlists}
              t={t}
              onMoveRow={onMoveRow}
              onRemovePlaylistRow={onRemovePlaylistRow}
              onCustomRemoveRow={onCustomRemoveRow}
              onSaveOnline={onSaveOnline}
              onStartRadio={onStartRadio}
              onPlayNext={onPlayNext}
              onAddToQueue={onAddToQueue}
              onShareTrack={onShareTrack}
              onDislikeTrack={onDislikeTrack}
              onTogglePlaylistMenu={onTogglePlaylistMenu}
              onRequestAddToPlaylist={onRequestAddToPlaylist}
            />
          )}

          {/* Rightmost controls */}
          <div className="flex items-center justify-end gap-0.5 sm:gap-1 shrink-0">
            {isDesktop && canDownload && (isOffline || isDownloading || isRowEngaged) && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleOffline(track, isOffline);
                }}
                className={`flex p-1.5 rounded transition-colors duration-150 items-center gap-0.5 ${
                  isCurrent
                    ? 'opacity-90 hover:opacity-100 hover:bg-black/15'
                    : 'text-white/75 hover:text-white hover:bg-white/[0.08]'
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
                      <span className="font-mono text-xs">{dlPct}%</span>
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
              className={`w-11 h-11 min-w-[44px] min-h-[44px] md:w-7 md:h-7 md:min-w-[28px] md:min-h-[28px] md:p-1.5 flex items-center justify-center rounded-[var(--radius-sm)] transition-transform active:scale-125 ${
                isLiked
                  ? isCurrent
                    ? 'text-[var(--accent-foreground)]'
                    : 'text-[var(--accent)]'
                  : isCurrent
                  ? 'opacity-80 hover:opacity-100'
                  : 'text-white/75 hover:text-white'
              }`}
              title={isLiked ? t('table.unlikeTooltip') : t('table.likeTooltip')}
              aria-label={isLiked ? t('table.unlikeTooltip') : t('table.likeTooltip')}
            >
              <Heart className={`w-4 h-4 sm:w-3.5 sm:h-3.5 ${isLiked ? 'fill-current' : ''}`} />
            </button>

            {!isDesktop && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenActionSheet(track, index);
                }}
                className={`w-11 h-11 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-[var(--radius-sm)] transition-colors duration-150 ${
                  isCurrent
                    ? 'text-[var(--accent-foreground)]/85 hover:bg-black/15'
                    : 'text-white/75 hover:text-white hover:bg-white/[0.08]'
                }`}
                title={t('table.trackActionsTooltip')}
                aria-label={t('table.trackActionsTooltip')}
              >
                <MoreVertical className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
);

TrackRow.displayName = 'TrackRow';
