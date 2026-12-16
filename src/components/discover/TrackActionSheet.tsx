'use client';

import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  X,
  CornerDownRight,
  ListPlus,
  Download,
  CheckCircle2,
  Loader2,
  Radio,
  FolderPlus,
  BookmarkPlus,
  BookmarkCheck,
  Share2,
  Check,
  ThumbsDown,
  Heart,
  ArrowUp,
  ArrowDown,
  Trash2,
} from 'lucide-react';
import { useMonolithStore, TrackItem } from '@/lib/store';
import { buildTrackShareUrl } from '@/lib/shareUtils';
import { CoverArt } from '@/components/ui/CoverArt';
import { formatTime } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';

interface TrackActionSheetProps {
  track: TrackItem | null;
  trackIndex?: number;
  canMove?: boolean;
  totalCount?: number;
  onMove?: (from: number, to: number) => void;
  onRemoveAt?: (index: number) => void;
  onRemoveTrack?: (track: TrackItem, index: number) => void | Promise<void>;
  canRemoveTrack?: boolean;
  onRemoveRow?: {
    tooltip: string;
    onRemove: (track: TrackItem, index: number) => void | Promise<void>;
  };
  onRequestAddToPlaylist: (playlistId: string, track: TrackItem) => void;
  onClose: () => void;
}

export const TrackActionSheet: React.FC<TrackActionSheetProps> = ({
  track,
  trackIndex,
  canMove = false,
  totalCount = 0,
  onMove,
  onRemoveAt,
  onRemoveTrack,
  canRemoveTrack = false,
  onRemoveRow,
  onRequestAddToPlaylist,
  onClose,
}) => {
  const { t } = useTranslation();
  const {
    likedIds,
    toggleLike,
    playNextInQueue,
    addToQueue,
    offlineTrackIds,
    downloadingTrackIds,
    downloadProgress,
    downloadTrackOffline,
    removeOfflineTrack,
    startRadioForTrack,
    saveOnlineTrackToLibrary,
    isOnlineTrackSaved,
    dislikeTrack,
    playlists,
  } = useMonolithStore(
    useShallow((s) => ({
      likedIds: s.likedIds,
      toggleLike: s.toggleLike,
      playNextInQueue: s.playNextInQueue,
      addToQueue: s.addToQueue,
      offlineTrackIds: s.offlineTrackIds,
      downloadingTrackIds: s.downloadingTrackIds,
      downloadProgress: s.downloadProgress,
      downloadTrackOffline: s.downloadTrackOffline,
      removeOfflineTrack: s.removeOfflineTrack,
      startRadioForTrack: s.startRadioForTrack,
      saveOnlineTrackToLibrary: s.saveOnlineTrackToLibrary,
      isOnlineTrackSaved: s.isOnlineTrackSaved,
      dislikeTrack: s.dislikeTrack,
      playlists: s.playlists,
    }))
  );

  const [showPlaylistPicker, setShowPlaylistPicker] = useState(false);
  const [copiedShare, setCopiedShare] = useState(false);

  if (!track) return null;

  const isLiked = Boolean(likedIds[track.id]);
  const isOffline = offlineTrackIds.includes(track.id);
  const isDownloading = downloadingTrackIds.includes(track.id);
  const dlPct = downloadProgress[track.id];
  const canDownload = Boolean(track.streamUrl);
  const isSaved = isOnlineTrackSaved(track.id);

  const handleShare = async () => {
    try {
      await navigator.clipboard.writeText(buildTrackShareUrl(track));
      setCopiedShare(true);
      setTimeout(() => {
        setCopiedShare(false);
        onClose();
      }, 900);
    } catch {
      onClose();
    }
  };

  return (
    <AnimatePresence>
      {track && (
        <div className="md:hidden fixed inset-0 z-50 flex flex-col justify-end select-none">
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-black/75 backdrop-blur-sm"
          />

          {/* Bottom Sheet */}
          <motion.div
            data-mobile-sheet="true"
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ type: 'spring', damping: 28, stiffness: 320 }}
            className="relative z-10 w-full max-h-[85dvh] overflow-y-auto overscroll-contain rounded-t-[24px] bg-[var(--bg-surface)] border-t border-[var(--border-active)] shadow-2xl p-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] space-y-4"
          >
            {/* Drag Indicator */}
            <div className="flex justify-center pb-1">
              <div className="w-10 h-1 rounded-full bg-white/25" />
            </div>

            {/* Track Info Header */}
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
              <div className="flex items-center gap-3 min-w-0">
                <CoverArt
                  seed={track.coverSeed}
                  coverUrl={track.coverUrl}
                  coverFallbacks={track.coverFallbacks}
                  size={46}
                  className="rounded-[var(--radius-sm)] shrink-0"
                />
                <div className="min-w-0">
                  <div className="font-display font-bold text-sm text-white truncate">
                    {track.title}
                  </div>
                  <div className="text-xs text-white/55 truncate flex items-center gap-1.5">
                    <span className="truncate">{track.artist}</span>
                    {track.duration > 0 && (
                      <span className="font-mono text-[10px] text-white/40 shrink-0">
                        • {formatTime(track.duration)}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={onClose}
                className="p-2 rounded-[var(--radius-sm)] text-white/50 hover:text-white bg-white/[0.04]"
                aria-label={t('entity.closeTrackMenuAria')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Action List */}
            <div className="space-y-1">
              <button
                type="button"
                onClick={() => {
                  playNextInQueue(track);
                  onClose();
                }}
                className="w-full flex items-center gap-3 px-3 py-3 rounded-[var(--radius-md)] hover:bg-white/[0.06] active:bg-white/[0.1] text-left text-sm text-white transition-colors"
              >
                <CornerDownRight className="w-4 h-4 text-[var(--accent)] shrink-0" />
                <span>{t('entity.playNext')}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  addToQueue(track);
                  onClose();
                }}
                className="w-full flex items-center gap-3 px-3 py-3 rounded-[var(--radius-md)] hover:bg-white/[0.06] active:bg-white/[0.1] text-left text-sm text-white transition-colors"
              >
                <ListPlus className="w-4 h-4 text-white/75 shrink-0" />
                <span>{t('entity.addToQueue')}</span>
              </button>

              {canDownload && (
                <button
                  type="button"
                  onClick={() => {
                    if (isOffline) removeOfflineTrack(track.id);
                    else downloadTrackOffline(track);
                    onClose();
                  }}
                  className="w-full flex items-center justify-between px-3 py-3 rounded-[var(--radius-md)] hover:bg-white/[0.06] active:bg-white/[0.1] text-left text-sm text-white transition-colors"
                >
                  <span className="flex items-center gap-3">
                    {isDownloading ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)] shrink-0" />
                    ) : isOffline ? (
                      <CheckCircle2 className="w-4 h-4 text-[var(--accent)] shrink-0" />
                    ) : (
                      <Download className="w-4 h-4 text-white/75 shrink-0" />
                    )}
                    <span>
                      {isDownloading
                        ? t('entity.downloadingOffline', { pct: dlPct ?? 0 })
                        : isOffline
                        ? t('entity.removeFromOfflineVault')
                        : t('entity.downloadOffline')}
                    </span>
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  toggleLike(track.id, track);
                  onClose();
                }}
                className="w-full flex items-center gap-3 px-3 py-3 rounded-[var(--radius-md)] hover:bg-white/[0.06] active:bg-white/[0.1] text-left text-sm text-white transition-colors"
              >
                <Heart
                  className={`w-4 h-4 shrink-0 ${
                    isLiked ? 'fill-current text-[var(--accent)]' : 'text-white/75'
                  }`}
                />
                <span>{isLiked ? t('entity.removeFromLikedVault') : t('entity.likeTrack')}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  startRadioForTrack(track);
                  onClose();
                }}
                className="w-full flex items-center gap-3 px-3 py-3 rounded-[var(--radius-md)] hover:bg-white/[0.06] active:bg-white/[0.1] text-left text-sm text-white transition-colors"
              >
                <Radio className="w-4 h-4 text-white/75 shrink-0" />
                <span>{t('entity.startInfiniteRadio')}</span>
              </button>

              {(track.source === 'audius' ||
                track.source === 'youtube' ||
                track.source === 'soundcloud') && (
                <button
                  type="button"
                  onClick={() => {
                    saveOnlineTrackToLibrary(track);
                    onClose();
                  }}
                  className="w-full flex items-center gap-3 px-3 py-3 rounded-[var(--radius-md)] hover:bg-white/[0.06] active:bg-white/[0.1] text-left text-sm text-white transition-colors"
                >
                  {isSaved ? (
                    <BookmarkCheck className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  ) : (
                    <BookmarkPlus className="w-4 h-4 text-white/75 shrink-0" />
                  )}
                  <span>{isSaved ? t('entity.savedInVault') : t('entity.saveToVaultLibrary')}</span>
                </button>
              )}

              {/* Add to Playlist expandable section */}
              <div>
                <button
                  type="button"
                  onClick={() => setShowPlaylistPicker((v) => !v)}
                  className="w-full flex items-center justify-between px-3 py-3 rounded-[var(--radius-md)] hover:bg-white/[0.06] text-left text-sm text-white transition-colors"
                >
                  <span className="flex items-center gap-3">
                    <FolderPlus className="w-4 h-4 text-white/75 shrink-0" />
                    <span>{t('entity.addToPlaylist')}</span>
                  </span>
                  <span className="font-mono text-[10px] text-white/45">
                    {t('entity.listsCount', { count: playlists.length })}
                  </span>
                </button>

                {showPlaylistPicker && (
                  <div className="ml-4 pl-3 border-l border-[var(--border-subtle)] space-y-1 py-1">
                    {playlists.length === 0 ? (
                      <div className="px-2 py-2 text-xs text-white/40 italic">
                        {t('entity.createPlaylistFirstHint')}
                      </div>
                    ) : (
                      playlists.map((pl) => {
                        const alreadyIn = pl.tracks.some((t) => t.id === track.id);
                        return (
                          <button
                            key={pl.id}
                            type="button"
                            onClick={() => {
                              onRequestAddToPlaylist(pl.id, track);
                              onClose();
                            }}
                            className="w-full flex items-center justify-between px-3 py-2 rounded-[var(--radius-sm)] bg-white/[0.03] hover:bg-white/[0.08] text-xs text-white/85"
                          >
                            <span className="truncate">{pl.name}</span>
                            {alreadyIn && (
                              <span className="font-mono text-[9px] text-[var(--accent)] shrink-0 ml-2">
                                {t('entity.inListBadge')}
                              </span>
                            )}
                          </button>
                        );
                      })
                    )}
                  </div>
                )}
              </div>

              {!track.isLocal && (
                <button
                  type="button"
                  onClick={handleShare}
                  className="w-full flex items-center gap-3 px-3 py-3 rounded-[var(--radius-md)] hover:bg-white/[0.06] text-left text-sm text-white transition-colors"
                >
                  {copiedShare ? (
                    <Check className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  ) : (
                    <Share2 className="w-4 h-4 text-white/75 shrink-0" />
                  )}
                  <span>{copiedShare ? t('entity.shareLinkCopied') : t('entity.shareTrackLink')}</span>
                </button>
              )}

              {/* Optional User Playlist Order Controls */}
              {canMove && trackIndex !== undefined && onMove && (
                <div className="pt-2 mt-2 border-t border-[var(--border-subtle)] grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={trackIndex <= 0}
                    onClick={() => {
                      onMove(trackIndex, trackIndex - 1);
                      onClose();
                    }}
                    className="flex items-center justify-center gap-1.5 py-2.5 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] text-xs text-white/85 disabled:opacity-35"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                    <span>{t('entity.moveUp')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={trackIndex >= totalCount - 1}
                    onClick={() => {
                      onMove(trackIndex, trackIndex + 1);
                      onClose();
                    }}
                    className="flex items-center justify-center gap-1.5 py-2.5 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] text-xs text-white/85 disabled:opacity-35"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                    <span>{t('entity.moveDown')}</span>
                  </button>
                </div>
              )}

              {canRemoveTrack && trackIndex !== undefined && (onRemoveTrack || onRemoveAt) && (
                <button
                  type="button"
                  onClick={() => {
                    if (onRemoveTrack) onRemoveTrack(track, trackIndex);
                    else onRemoveAt?.(trackIndex);
                    onClose();
                  }}
                  className="w-full flex items-center gap-3 px-3 py-3 rounded-[var(--radius-md)] bg-rose-500/10 hover:bg-rose-500/20 text-left text-sm text-rose-300 transition-colors"
                >
                  <Trash2 className="w-4 h-4 shrink-0" />
                  <span>{t('entity.removeFromPlaylist')}</span>
                </button>
              )}

              {onRemoveRow && trackIndex !== undefined && (
                <button
                  type="button"
                  onClick={() => {
                    onRemoveRow.onRemove(track, trackIndex);
                    onClose();
                  }}
                  className="w-full flex items-center gap-3 px-3 py-3 rounded-[var(--radius-md)] bg-rose-500/10 hover:bg-rose-500/20 text-left text-sm text-rose-300 transition-colors"
                >
                  <Trash2 className="w-4 h-4 shrink-0" />
                  <span>{onRemoveRow.tooltip}</span>
                </button>
              )}

              {(track.source === 'youtube' || track.id.startsWith('yt-') || !track.isLocal) && (
                <button
                  type="button"
                  onClick={() => {
                    dislikeTrack(track);
                    onClose();
                  }}
                  className="w-full flex items-center gap-3 px-3 py-3 rounded-[var(--radius-md)] hover:bg-rose-500/15 text-left text-sm text-rose-300 transition-colors"
                >
                  <ThumbsDown className="w-4 h-4 shrink-0" />
                  <span>{t('entity.dislikeExclude')}</span>
                </button>
              )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};

export default TrackActionSheet;
