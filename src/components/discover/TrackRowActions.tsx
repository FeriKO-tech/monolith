'use client';

import React from 'react';
import {
  ListPlus,
  FolderPlus,
  Check,
  BookmarkPlus,
  BookmarkCheck,
  Radio,
  ThumbsDown,
  CornerDownRight,
  Share2,
  ArrowUp,
  ArrowDown,
  Trash2,
} from 'lucide-react';
import type { Playlist, TrackItem } from '@/lib/store';
import { formatDuration } from '@/lib/utils';
import type { useTranslation } from '@/lib/i18n';
import type { RowFeedbackType } from './trackTableHelpers';

export interface TrackRowActionsProps {
  track: TrackItem;
  index: number;
  totalCount: number;
  isCurrent: boolean;
  isRowEngaged: boolean;
  isMenuOpen: boolean;
  isSavedOnline: boolean;
  rowFeedback: RowFeedbackType | null;
  canReorderHere: boolean;
  hasPlaylistRemove: boolean;
  canRemovePlaylistRow: boolean;
  removeRowTooltip?: string;
  resolvedDuration: number;
  playlists: Playlist[];
  t: ReturnType<typeof useTranslation>['t'];
  onMoveRow: (from: number, to: number) => void;
  onRemovePlaylistRow: (track: TrackItem, index: number) => void;
  onCustomRemoveRow: (track: TrackItem, index: number) => void;
  onSaveOnline: (track: TrackItem) => void;
  onStartRadio: (track: TrackItem) => void;
  onPlayNext: (track: TrackItem) => void;
  onAddToQueue: (track: TrackItem) => void;
  onShareTrack: (track: TrackItem) => void;
  onDislikeTrack: (track: TrackItem) => void;
  onTogglePlaylistMenu: (trackId: string) => void;
  onRequestAddToPlaylist: (playlistId: string, track: TrackItem) => void;
}

export const TrackRowActions: React.FC<TrackRowActionsProps> = ({
  track,
  index,
  totalCount,
  isCurrent,
  isRowEngaged,
  isMenuOpen,
  isSavedOnline,
  rowFeedback,
  canReorderHere,
  hasPlaylistRemove,
  canRemovePlaylistRow,
  removeRowTooltip,
  resolvedDuration,
  playlists,
  t,
  onMoveRow,
  onRemovePlaylistRow,
  onCustomRemoveRow,
  onSaveOnline,
  onStartRadio,
  onPlayNext,
  onAddToQueue,
  onShareTrack,
  onDislikeTrack,
  onTogglePlaylistMenu,
  onRequestAddToPlaylist,
}) => (
  <div className="flex items-center justify-end gap-1 shrink-0">
    {canReorderHere && isRowEngaged && (
      <div className="flex items-center gap-0.5 mr-0.5">
        <button
          type="button"
          disabled={index === 0}
          onClick={(e) => {
            e.stopPropagation();
            onMoveRow(index, index - 1);
          }}
          className="p-1.5 rounded hover:bg-white/[0.1] disabled:opacity-35 transition-colors duration-150"
          title={t('table.moveUp')}
          aria-label={t('table.moveUp')}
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
          className="p-1.5 rounded hover:bg-white/[0.1] disabled:opacity-35 transition-colors duration-150"
          title={t('table.moveDown')}
          aria-label={t('table.moveDown')}
        >
          <ArrowDown className="w-3.5 h-3.5" />
        </button>
      </div>
    )}

    {hasPlaylistRemove && canRemovePlaylistRow && (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onRemovePlaylistRow(track, index);
        }}
        className={`p-1.5 rounded opacity-85 group-hover:opacity-100 transition-colors duration-150 ${
          isCurrent
            ? 'hover:bg-black/15 hover:text-rose-700'
            : 'text-white/75 hover:text-rose-400 hover:bg-rose-500/15'
        }`}
        title={t('table.removeFromPlaylist')}
        aria-label={t('table.removeFromPlaylist')}
      >
        <Trash2 className="w-3.5 h-3.5" />
      </button>
    )}

    {removeRowTooltip && (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onCustomRemoveRow(track, index);
        }}
        className={`p-1.5 rounded opacity-85 group-hover:opacity-100 transition-colors duration-150 ${
          isCurrent
            ? 'hover:bg-black/15 hover:text-rose-700'
            : 'text-white/75 hover:text-rose-400 hover:bg-rose-500/15'
        }`}
        title={removeRowTooltip}
        aria-label={removeRowTooltip}
      >
        <Trash2 className="w-3.5 h-3.5" />
      </button>
    )}

    {(track.source === 'audius' || track.source === 'youtube' || track.source === 'soundcloud') &&
      (isSavedOnline || isRowEngaged || rowFeedback === 'v') && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSaveOnline(track);
          }}
          className={`p-1.5 rounded transition-colors duration-150 ${
            isSavedOnline
              ? 'text-[var(--accent)]'
              : isCurrent
              ? 'text-[var(--accent-foreground)]/80 hover:bg-black/15'
              : 'text-white/75 hover:text-white hover:bg-white/[0.08]'
          }`}
          title={isSavedOnline ? t('table.savedInVaultTooltip') : t('table.saveToVaultTooltip')}
          aria-label={
            isSavedOnline ? t('table.savedInVaultTooltip') : t('table.saveToVaultTooltip')
          }
        >
          {rowFeedback === 'v' || isSavedOnline ? (
            <BookmarkCheck className="w-3.5 h-3.5" />
          ) : (
            <BookmarkPlus className="w-3.5 h-3.5" />
          )}
        </button>
      )}

    {(isRowEngaged || isMenuOpen || rowFeedback !== null) && (
      <>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onStartRadio(track);
          }}
          className={`p-1.5 rounded transition-colors duration-150 ${
            isCurrent
              ? 'text-[var(--accent-foreground)]/80 hover:bg-black/15'
              : 'text-white/75 hover:text-white hover:bg-white/[0.08]'
          }`}
          title={t('table.startRadioTooltip')}
          aria-label={t('table.startRadioTooltip')}
        >
          <Radio className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onPlayNext(track);
          }}
          className={`p-1.5 rounded transition-colors duration-150 ${
            isCurrent
              ? 'text-[var(--accent-foreground)]/80 hover:bg-black/15'
              : 'text-white/75 hover:text-white hover:bg-white/[0.08]'
          }`}
          title={t('table.playNextTooltip')}
          aria-label={t('table.playNextTooltip')}
        >
          {rowFeedback === 'next' ? (
            <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
          ) : (
            <CornerDownRight className="w-3.5 h-3.5" />
          )}
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onAddToQueue(track);
          }}
          className={`p-1.5 rounded transition-colors duration-150 ${
            isCurrent
              ? 'text-[var(--accent-foreground)]/80 hover:bg-black/15'
              : 'text-white/75 hover:text-white hover:bg-white/[0.08]'
          }`}
          title={t('table.addToQueueTooltip')}
          aria-label={t('table.addToQueueTooltip')}
        >
          {rowFeedback === 'q' ? (
            <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
          ) : (
            <ListPlus className="w-3.5 h-3.5" />
          )}
        </button>

        {!track.isLocal && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onShareTrack(track);
            }}
            className={`p-1.5 rounded transition-colors duration-150 ${
              isCurrent
                ? 'text-[var(--accent-foreground)]/80 hover:bg-black/15'
                : 'text-white/75 hover:text-white hover:bg-white/[0.08]'
            }`}
            title={t('table.shareTrackTooltip')}
            aria-label={t('table.shareTrackTooltip')}
          >
            {rowFeedback === 'sh' ? (
              <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
            ) : (
              <Share2 className="w-3.5 h-3.5" />
            )}
          </button>
        )}

        {(track.source === 'youtube' || track.id.startsWith('yt-') || !track.isLocal) && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDislikeTrack(track);
            }}
            className={`p-1.5 rounded transition-colors duration-150 ${
              isCurrent
                ? 'text-[var(--accent-foreground)]/80 hover:text-rose-600 hover:bg-black/15'
                : 'text-white/75 hover:text-rose-400 hover:bg-white/[0.08]'
            }`}
            title={t('table.dislikeTooltip')}
            aria-label={t('table.dislikeTooltip')}
          >
            <ThumbsDown className="w-3.5 h-3.5" />
          </button>
        )}

        <div className="relative">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onTogglePlaylistMenu(track.id);
            }}
            className={`p-1.5 rounded transition-colors duration-150 ${
              isCurrent
                ? 'text-[var(--accent-foreground)]/80 hover:bg-black/15'
                : 'text-white/75 hover:text-white hover:bg-white/[0.08]'
            }`}
            title={t('table.addToPlaylistTooltip')}
            aria-label={t('table.addToPlaylistTooltip')}
          >
            {rowFeedback === 'pl' ? (
              <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
            ) : (
              <FolderPlus className="w-3.5 h-3.5" />
            )}
          </button>

          {isMenuOpen && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute right-0 top-full mt-1 w-48 rounded-[var(--radius-md)] bg-[#0c0c10]/[0.97] border border-[var(--border-active)] p-1.5 shadow-2xl z-50 text-left font-sans"
            >
              <div className="px-2 py-1 text-xs font-mono uppercase tracking-wider text-white/70 border-b border-[var(--border-subtle)] mb-1">
                {t('table.addToPlaylistHeader')}
              </div>
              {playlists.length === 0 ? (
                <div className="px-2 py-1.5 text-xs text-white/70 italic">
                  {t('table.noPlaylistsYet')}
                </div>
              ) : (
                playlists.map((pl) => {
                  const alreadyIn = pl.tracks.some((pt) => pt.id === track.id);
                  return (
                    <button
                      key={pl.id}
                      type="button"
                      onClick={() => onRequestAddToPlaylist(pl.id, track)}
                      className="w-full flex items-center justify-between px-2 py-1.5 rounded-[var(--radius-sm)] text-xs text-white/80 hover:text-white hover:bg-white/[0.08] transition-colors duration-150"
                    >
                      <span className="truncate">{pl.name}</span>
                      {alreadyIn && (
                        <span className="font-mono text-xs text-[var(--accent)] shrink-0 ml-1.5">
                          {t('table.inList')}
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>
      </>
    )}

    <span
      className={`font-mono text-xs ml-1.5 w-10 text-right ${
        isCurrent ? 'opacity-85 font-bold' : 'text-white/75'
      }`}
    >
      {formatDuration(resolvedDuration)}
    </span>
  </div>
);
