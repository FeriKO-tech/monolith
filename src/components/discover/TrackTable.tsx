'use client';

import React, { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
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
  AlertTriangle,
  Trash2,
} from 'lucide-react';
import { useMonolithStore, TrackItem } from '@/lib/store';
import audioEngine from '@/lib/audioEngine';
import { buildTrackShareUrl } from '@/lib/shareUtils';
import { CoverArt } from '@/components/ui/CoverArt';
import { MiniEqualizer } from '@/components/ui/MiniEqualizer';
import { TrackActionSheet } from './TrackActionSheet';
import { formatTime } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';
import {
  extractYoutubeId,
  isYoutubePrefetched,
  prefetchYoutubeTrack,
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
    currentTrack,
    isPlaying,
    setIsPlaying,
    currentTime,
    playTrack,
    queue,
    queueIndex,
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
    themeConfig,
  } = useMonolithStore();
  const compactMode = themeConfig.compactMode;

  const [playlistMenuTrackId, setPlaylistMenuTrackId] = useState<string | null>(null);
  const [addedFeedback, setAddedFeedback] = useState<string | null>(null);
  const [selectedGenre, setSelectedGenre] = useState<string>('all');
  const [searchFilter, setSearchFilter] = useState('');

  // Mobile Bottom Action Sheet target
  const [actionSheetState, setActionSheetState] = useState<{
    track: TrackItem;
    index: number;
  } | null>(null);

  // Duplicate Track in Playlist Prompt
  const [duplicatePrompt, setDuplicatePrompt] = useState<{
    playlistId: string;
    playlistName: string;
    track: TrackItem;
  } | null>(null);

  // Drag-and-drop state for editable playlists
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dropIdx, setDropIdx] = useState<number | null>(null);

  const hoverPrefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (hoverPrefetchTimerRef.current) {
        clearTimeout(hoverPrefetchTimerRef.current);
      }
    };
  }, []);

  const handleTrackMouseEnter = (track: TrackItem) => {
    if (hoverPrefetchTimerRef.current) {
      clearTimeout(hoverPrefetchTimerRef.current);
      hoverPrefetchTimerRef.current = null;
    }

    const ytId = extractYoutubeId(track);
    if (!ytId || isYoutubePrefetched(ytId)) return;

    hoverPrefetchTimerRef.current = setTimeout(() => {
      prefetchYoutubeTrack(track);
      hoverPrefetchTimerRef.current = null;
    }, 300);
  };

  const handleTrackMouseLeave = () => {
    if (hoverPrefetchTimerRef.current) {
      clearTimeout(hoverPrefetchTimerRef.current);
      hoverPrefetchTimerRef.current = null;
    }
  };

  const handleToggleLike = (track: TrackItem, e: React.MouseEvent) => {
    e.stopPropagation();
    toggleLike(track.id, track);
  };

  const handlePlayTrack = async (track: TrackItem, index: number) => {
    const isSameContextPrefix =
      displayedTracks.length > 0 &&
      queueIndex === index &&
      queue[index]?.id === track.id &&
      queue.length >= displayedTracks.length &&
      displayedTracks.every((t, i) => queue[i]?.id === t.id);

    if (currentTrack?.id === track.id && isSameContextPrefix) {
      if (isPlaying) {
        audioEngine.pause();
        setIsPlaying(false);
      } else {
        if (!audioEngine.isInitialized) await audioEngine.init();
        await audioEngine.resume(track.buffer, currentTime);
        setIsPlaying(true);
      }
    } else {
      playTrack(track, index, displayedTracks);
    }
  };

  const handleRequestAddToPlaylist = (playlistId: string, track: TrackItem) => {
    const targetPl = playlists.find((p) => p.id === playlistId);
    if (!targetPl) return;

    if (targetPl.tracks.some((t) => t.id === track.id)) {
      setPlaylistMenuTrackId(null);
      setDuplicatePrompt({
        playlistId: targetPl.id,
        playlistName: targetPl.name,
        track,
      });
      return;
    }

    addTrackToPlaylist(playlistId, track);
    setAddedFeedback(`pl-${track.id}`);
    setPlaylistMenuTrackId(null);
    setTimeout(() => setAddedFeedback(null), 1200);
  };

  const displayedTracks = tracks.filter((t) => {
    if (selectedGenre !== 'all' && t.genre.toLowerCase() !== selectedGenre.toLowerCase()) {
      return false;
    }
    if (searchFilter.trim()) {
      const q = searchFilter.toLowerCase();
      return (
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.genre.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const allGenres = ['all', ...Array.from(new Set(tracks.map((t) => t.genre)))];
  const canReorderHere = Boolean(
    playlistReorder?.canMove && selectedGenre === 'all' && !searchFilter.trim()
  );

  return (
    <div className="space-y-4 select-none">
      {/* Title & Optional Smart Filter Bar */}
      {!hideHeader && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-3">
            <h2 className="font-display font-bold text-base sm:text-lg text-white tracking-tight">
              {resolvedTitle}
            </h2>
            <span className="font-mono text-xs text-white/40">
              ({displayedTracks.length})
            </span>
          </div>

          {showFilters && (
            <div className="flex items-center gap-2">
              <input
                type="text"
                placeholder={t('table.filterPlaceholder')}
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                className="px-3 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.04] border border-[var(--border-subtle)] text-xs text-white placeholder-white/30 focus:outline-none focus:border-[var(--accent)] font-mono flex-1 sm:w-44"
              />

              <select
                value={selectedGenre}
                onChange={(e) => setSelectedGenre(e.target.value)}
                className="px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.04] border border-[var(--border-subtle)] text-xs text-white/80 focus:outline-none font-mono max-w-[130px]"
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
          <div className="w-16 md:w-8 text-center shrink-0">{t('table.colFav')}</div>
        </div>

        {/* Track Rows */}
        <div className={compactMode ? 'space-y-0.5 mt-1' : 'space-y-1 mt-1'}>
          {displayedTracks.length === 0 ? (
            <div className="py-16 text-center text-xs text-white/30 font-mono">
              {t('table.noMatchingTracks')}
            </div>
          ) : (
            displayedTracks.map((track, index) => {
              const isCurrent = currentTrack?.id === track.id;
              const isLiked = Boolean(likedIds[track.id]);
              const isOffline = offlineTrackIds.includes(track.id);
              const isDownloading = downloadingTrackIds.includes(track.id);
              const dlPct = downloadProgress[track.id];
              const canDownload = Boolean(track.streamUrl);
              const isDropHighlight =
                canReorderHere && dropIdx === index && dragIdx !== null && dragIdx !== index;

              return (
                <div
                  key={`${track.id}-${index}`}
                  draggable={canReorderHere}
                  onDragStart={(e) => {
                    if (!canReorderHere) return;
                    setDragIdx(index);
                    e.dataTransfer.effectAllowed = 'move';
                    try {
                      e.dataTransfer.setData('text/plain', String(index));
                    } catch {}
                  }}
                  onDragOver={(e) => {
                    if (!canReorderHere) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (dropIdx !== index) setDropIdx(index);
                  }}
                  onDrop={(e) => {
                    if (!canReorderHere || !playlistReorder) return;
                    e.preventDefault();
                    if (dragIdx !== null && dragIdx !== index) {
                      playlistReorder.onMove(dragIdx, index);
                    }
                    setDragIdx(null);
                    setDropIdx(null);
                  }}
                  onDragEnd={() => {
                    setDragIdx(null);
                    setDropIdx(null);
                  }}
                  onClick={() => handlePlayTrack(track, index)}
                  onMouseEnter={() => handleTrackMouseEnter(track)}
                  onMouseLeave={handleTrackMouseLeave}
                  className={`flex items-center gap-2.5 sm:gap-3 rounded-[var(--radius-md)] cursor-pointer transition-all border group ${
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
                      >
                        {track.title}
                      </div>
                      <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openArtistPage({ name: track.artist });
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
                      {track.recommendReason && (
                        <div
                          className={`hidden sm:flex text-[9px] font-mono mt-0.5 truncate items-center gap-1 ${
                            isCurrent ? 'opacity-65' : 'text-white/40'
                          }`}
                          title={track.recommendReason}
                        >
                          <Sparkles className="w-2.5 h-2.5 shrink-0 opacity-70" />
                          <span className="truncate">{track.recommendReason}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Column 3: Album & Genre (lg+) */}
                  <div className="hidden lg:block w-36 shrink-0 min-w-0">
                    <span
                      className={`text-xs block truncate ${
                        isCurrent ? 'opacity-80' : 'text-white/60'
                      }`}
                    >
                      {track.album}
                    </span>
                    <span
                      className={`text-[10px] font-mono uppercase block truncate ${
                        isCurrent ? 'opacity-55' : 'text-white/30'
                      }`}
                    >
                      {track.genre}
                    </span>
                  </div>

                  {/* Column 4: BPM & Tags (lg+) */}
                  <div className="hidden lg:flex w-24 shrink-0 items-center gap-1.5">
                    <span
                      className={`font-mono text-[10px] px-2 py-0.5 rounded-[var(--radius-sm)] whitespace-nowrap shrink-0 ${
                        isCurrent
                          ? 'bg-black/15 font-semibold'
                          : 'bg-white/[0.06] text-white/60'
                      }`}
                    >
                      {track.bpm} BPM
                    </span>
                  </div>

                  {/* Column 5: Desktop Quick Actions & Time (>= md only — zero collision on mobile) */}
                  <div className="hidden md:flex items-center justify-end gap-1 shrink-0">
                    {/* Playlist Reorder Up/Down (only when unfiltered manual playlist) */}
                    {canReorderHere && playlistReorder && (
                      <div className="flex items-center gap-0.5 mr-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                        <button
                          type="button"
                          disabled={index === 0}
                          onClick={(e) => {
                            e.stopPropagation();
                            playlistReorder.onMove(index, index - 1);
                          }}
                          className="p-1 rounded hover:bg-white/[0.1] disabled:opacity-25"
                          title={t('table.moveUp')}
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={index === displayedTracks.length - 1}
                          onClick={(e) => {
                            e.stopPropagation();
                            playlistReorder.onMove(index, index + 1);
                          }}
                          className="p-1 rounded hover:bg-white/[0.1] disabled:opacity-25"
                          title={t('table.moveDown')}
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}

                    {/* Explicit Remove from Playlist button (user & collaborative playlists, even filtered) */}
                    {playlistReorder &&
                      (playlistReorder.onRemoveTrack || playlistReorder.onRemoveAt) &&
                      (playlistReorder.canRemoveTrack
                        ? playlistReorder.canRemoveTrack(track, index)
                        : true) && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (playlistReorder.onRemoveTrack) {
                              playlistReorder.onRemoveTrack(track, index);
                            } else {
                              playlistReorder.onRemoveAt?.(index);
                            }
                          }}
                          className={`p-1 rounded opacity-80 group-hover:opacity-100 transition-all ${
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
                    {onRemoveRow && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveRow.onRemove(track, index);
                        }}
                        className={`p-1 rounded opacity-80 group-hover:opacity-100 transition-all ${
                          isCurrent
                            ? 'hover:bg-black/15 hover:text-rose-700'
                            : 'text-white/55 hover:text-rose-400 hover:bg-rose-500/15'
                        }`}
                        title={onRemoveRow.tooltip}
                        aria-label={onRemoveRow.tooltip}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}

                    {/* Offline Download / Cached Action */}
                    {canDownload && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isOffline) removeOfflineTrack(track.id);
                          else downloadTrackOffline(track);
                        }}
                        className={`p-1 rounded transition-all flex items-center gap-0.5 ${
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

                    {/* Save to Vault */}
                    {(track.source === 'audius' || track.source === 'youtube') && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          saveOnlineTrackToLibrary(track);
                          setAddedFeedback(`v-${track.id}`);
                          setTimeout(() => setAddedFeedback(null), 1200);
                        }}
                        className={`p-1 rounded opacity-0 group-hover:opacity-100 transition-all ${
                          isOnlineTrackSaved(track.id)
                            ? 'opacity-100 text-[var(--accent)]'
                            : isCurrent
                            ? 'text-[var(--accent-foreground)]/70 hover:bg-black/15'
                            : 'text-white/50 hover:text-white hover:bg-white/[0.08]'
                        }`}
                        title={isOnlineTrackSaved(track.id) ? t('table.savedInVaultTooltip') : t('table.saveToVaultTooltip')}
                      >
                        {addedFeedback === `v-${track.id}` || isOnlineTrackSaved(track.id) ? (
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
                        startRadioForTrack(track);
                      }}
                      className={`p-1 rounded opacity-0 group-hover:opacity-100 transition-all ${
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
                        playNextInQueue(track);
                        setAddedFeedback(`next-${track.id}`);
                        setTimeout(() => setAddedFeedback(null), 1200);
                      }}
                      className={`p-1 rounded opacity-0 group-hover:opacity-100 transition-all ${
                        isCurrent
                          ? 'text-[var(--accent-foreground)]/75 hover:bg-black/15'
                          : 'text-white/50 hover:text-white hover:bg-white/[0.08]'
                      }`}
                      title={t('table.playNextTooltip')}
                    >
                      {addedFeedback === `next-${track.id}` ? (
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
                        addToQueue(track);
                        setAddedFeedback(`q-${track.id}`);
                        setTimeout(() => setAddedFeedback(null), 1200);
                      }}
                      className={`p-1 rounded opacity-0 group-hover:opacity-100 transition-all ${
                        isCurrent
                          ? 'text-[var(--accent-foreground)]/75 hover:bg-black/15'
                          : 'text-white/50 hover:text-white hover:bg-white/[0.08]'
                      }`}
                      title={t('table.addToQueueTooltip')}
                    >
                      {addedFeedback === `q-${track.id}` ? (
                        <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                      ) : (
                        <ListPlus className="w-3.5 h-3.5" />
                      )}
                    </button>

                    {/* Share Track */}
                    {!track.isLocal && (
                      <button
                        type="button"
                        onClick={async (e) => {
                          e.stopPropagation();
                          try {
                            await navigator.clipboard.writeText(buildTrackShareUrl(track));
                            setAddedFeedback(`sh-${track.id}`);
                            setTimeout(() => setAddedFeedback(null), 1400);
                          } catch {}
                        }}
                        className={`p-1 rounded opacity-0 group-hover:opacity-100 transition-all ${
                          isCurrent
                            ? 'text-[var(--accent-foreground)]/75 hover:bg-black/15'
                            : 'text-white/50 hover:text-white hover:bg-white/[0.08]'
                        }`}
                        title={t('table.shareTrackTooltip')}
                      >
                        {addedFeedback === `sh-${track.id}` ? (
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
                          dislikeTrack(track);
                        }}
                        className={`p-1 rounded opacity-0 group-hover:opacity-100 transition-all ${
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
                          setPlaylistMenuTrackId(playlistMenuTrackId === track.id ? null : track.id);
                        }}
                        className={`p-1 rounded opacity-0 group-hover:opacity-100 transition-all ${
                          isCurrent
                            ? 'text-[var(--accent-foreground)]/75 hover:bg-black/15'
                            : 'text-white/50 hover:text-white hover:bg-white/[0.08]'
                        }`}
                        title={t('table.addToPlaylistTooltip')}
                      >
                        {addedFeedback === `pl-${track.id}` ? (
                          <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                        ) : (
                          <FolderPlus className="w-3.5 h-3.5" />
                        )}
                      </button>

                      <AnimatePresence>
                        {playlistMenuTrackId === track.id && (
                          <motion.div
                            initial={{ opacity: 0, scale: 0.95, y: -4 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.95 }}
                            onClick={(e) => e.stopPropagation()}
                            className="absolute right-0 top-full mt-1 w-48 rounded-[var(--radius-md)] bg-[var(--bg-surface)] border border-[var(--border-active)] p-1.5 shadow-2xl z-50 text-left font-sans"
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
                                const alreadyIn = pl.tracks.some((t) => t.id === track.id);
                                return (
                                  <button
                                    key={pl.id}
                                    onClick={() => handleRequestAddToPlaylist(pl.id, track)}
                                    className="w-full flex items-center justify-between px-2 py-1.5 rounded-[var(--radius-sm)] text-xs text-white/75 hover:text-white hover:bg-white/[0.08] transition-colors"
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
                      {formatTime(track.duration)}
                    </span>
                  </div>

                  {/* Rightmost controls: Mobile (Like + Menu ⋮), Desktop (Like) */}
                  <div className="flex items-center justify-end gap-0.5 sm:gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => handleToggleLike(track, e)}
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
                        setActionSheetState({ track, index });
                      }}
                      className={`md:hidden p-1.5 rounded-[var(--radius-sm)] transition-colors ${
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
              );
            })
          )}
        </div>
      </div>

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

      {/* Duplicate Track Confirmation Prompt */}
      <AnimatePresence>
        {duplicatePrompt && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm select-none"
            onClick={() => setDuplicatePrompt(null)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm p-5 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-[var(--glow-shadow)] space-y-4"
            >
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-full bg-amber-500/15 border border-amber-400/35 flex items-center justify-center text-amber-300 shrink-0">
                  <AlertTriangle className="w-4 h-4" />
                </div>
                <div className="space-y-1">
                  <h3 className="font-display font-bold text-sm text-white">
                    {t('table.duplicateTitle', { name: duplicatePrompt.playlistName })}
                  </h3>
                  <p className="text-xs text-white/60 leading-relaxed">
                    {t('table.duplicateDesc', { title: duplicatePrompt.track.title })}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setDuplicatePrompt(null)}
                  className="px-3.5 py-2 rounded-[var(--radius-sm)] text-xs font-mono text-white/60 hover:text-white bg-white/[0.04]"
                >
                  {t('table.duplicateSkip')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    addTrackToPlaylist(
                      duplicatePrompt.playlistId,
                      duplicatePrompt.track,
                      true
                    );
                    setAddedFeedback(`pl-${duplicatePrompt.track.id}`);
                    setTimeout(() => setAddedFeedback(null), 1200);
                    setDuplicatePrompt(null);
                  }}
                  className="px-4 py-2 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs hover:opacity-90 shadow-[var(--glow-shadow)]"
                >
                  {t('table.duplicateAddAnyway')}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default TrackTable;
