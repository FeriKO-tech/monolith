'use client';

import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useShallow } from 'zustand/react/shallow';
import { ListPlus } from 'lucide-react';
import {
  useMonolithStore,
  TrackItem,
  Playlist,
  startTracksMetadataSync,
  buildArtistNavTargetForTrack,
} from '@/lib/store';
import { buildTrackShareUrl } from '@/lib/shareUrl';
import { triggerHaptic } from '@/lib/haptics';
import { DISMISS_MOBILE_OVERLAY_EVENT } from '@/lib/platform';
import {
  getCachedBpm,
  getCachedDuration,
  getTrackMetaFromMap,
  resolveVerifiedTrackBpm,
} from '@/lib/bpmDetector';
import { useTranslation } from '@/lib/i18n';
import { useIsDesktopViewport } from '@/hooks/useClientEnv';
import { TrackRow } from './TrackRow';
import type { RowFeedbackType } from './trackTableHelpers';

const TrackActionSheet = dynamic(
  () => import('./TrackActionSheet').then((m) => m.TrackActionSheet),
  { ssr: false }
);

const TrackContextMenu = dynamic(
  () => import('./TrackContextMenu').then((m) => m.TrackContextMenu),
  { ssr: false }
);

interface TrackTableProps {
  tracks: TrackItem[];
  title?: string;
  showFilters?: boolean;
  hideHeader?: boolean;
  priorityRowCount?: number;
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
const EMPTY_DOWNLOAD_PROGRESS: Record<string, number> = {};

export const TrackTable: React.FC<TrackTableProps> = React.memo(
  ({
    tracks,
    title,
    showFilters = false,
    hideHeader = false,
    priorityRowCount = 0,
    playlistReorder,
    onRemoveRow,
  }) => {
    const { t } = useTranslation();
    const isDesktop = useIsDesktopViewport();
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
      playTrack,
      likedIds,
      toggleLike,
      addToQueue,
      playNextInQueue,
      playlists,
      library,
      addTrackToPlaylist,
      saveOnlineTrackToLibrary,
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
        playTrack: s.playTrack,
        likedIds: s.likedIds,
        toggleLike: s.toggleLike,
        addToQueue: s.addToQueue,
        playNextInQueue: s.playNextInQueue,
        playlists: s.playlists,
        library: s.library,
        addTrackToPlaylist: s.addTrackToPlaylist,
        saveOnlineTrackToLibrary: s.saveOnlineTrackToLibrary,
        startRadioForTrack: s.startRadioForTrack,
        dislikeTrack: s.dislikeTrack,
        offlineTrackIds: s.offlineTrackIds,
        downloadingTrackIds: s.downloadingTrackIds,
        downloadProgress:
          s.downloadingTrackIds.length > 0 ? s.downloadProgress : EMPTY_DOWNLOAD_PROGRESS,
        downloadTrackOffline: s.downloadTrackOffline,
        removeOfflineTrack: s.removeOfflineTrack,
        openArtistPage: s.openArtistPage,
        compactMode: s.themeConfig.compactMode,
      }))
    );

    const [playlistMenuTrackId, setPlaylistMenuTrackId] = useState<string | null>(null);
    const [addedFeedback, setAddedFeedback] = useState<{
      type: RowFeedbackType;
      id: string;
    } | null>(null);
    const [queueToastTitle, setQueueToastTitle] = useState<string | null>(null);
    const queueToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [selectedGenre, setSelectedGenre] = useState<string>('all');
    const [searchFilter, setSearchFilter] = useState('');

    const [actionSheetState, setActionSheetState] = useState<{
      track: TrackItem;
      index: number;
    } | null>(null);

    const [contextMenu, setContextMenu] = useState<{
      track: TrackItem;
      index: number;
      x: number;
      y: number;
    } | null>(null);

    const handleOpenContextMenu = useCallback(
      (track: TrackItem, index: number, clientX: number, clientY: number) => {
        setPlaylistMenuTrackId(null);
        const menuW = 244;
        const menuH = 340;
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
        const x = Math.max(8, Math.min(clientX, vw - menuW - 10));
        const y = Math.max(38, Math.min(clientY, vh - menuH - 12));
        setContextMenu({ track, index, x, y });
      },
      []
    );

    const handleCloseContextMenu = useCallback(() => {
      setContextMenu(null);
    }, []);

    useEffect(() => {
      if (!actionSheetState) return;
      const onDismissOverlay = (e: Event) => {
        if (e.defaultPrevented) return;
        e.preventDefault();
        setActionSheetState(null);
      };
      window.addEventListener(DISMISS_MOBILE_OVERLAY_EVENT, onDismissOverlay);
      return () => {
        window.removeEventListener(DISMISS_MOBILE_OVERLAY_EVENT, onDismissOverlay);
      };
    }, [actionSheetState]);

    const [dragIdx, setDragIdx] = useState<number | null>(null);
    const [dropIdx, setDropIdx] = useState<number | null>(null);

    const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const offlineSet = useMemo(() => new Set(offlineTrackIds), [offlineTrackIds]);
    const downloadingSet = useMemo(() => new Set(downloadingTrackIds), [downloadingTrackIds]);
    const savedLibrarySet = useMemo(() => new Set(library.map((tr) => tr.id)), [library]);

    const INITIAL_TRACK_BATCH_SIZE = 20;
    const LOAD_MORE_TRACK_BATCH_SIZE = 30;
    const [visibleCount, setVisibleCount] = useState(INITIAL_TRACK_BATCH_SIZE);
    const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);

    const displayedTracks = useMemo(() => {
      return tracks.filter((tr) => {
        const genreText = (tr.genre || '').toLowerCase();
        if (selectedGenre !== 'all' && genreText !== selectedGenre.toLowerCase()) {
          return false;
        }
        if (searchFilter.trim()) {
          const q = searchFilter.toLowerCase();
          return (
            (tr.title || '').toLowerCase().includes(q) ||
            (tr.artist || '').toLowerCase().includes(q) ||
            genreText.includes(q)
          );
        }
        return true;
      });
    }, [tracks, selectedGenre, searchFilter]);

    const dragIdxRef = useRef(dragIdx);
    dragIdxRef.current = dragIdx;
    const dropIdxRef = useRef(dropIdx);
    dropIdxRef.current = dropIdx;

    const firstTrackKey = tracks.length > 0 ? tracks[0].id : '';
    useEffect(() => {
      if (dragIdxRef.current !== null) return;
      setVisibleCount(INITIAL_TRACK_BATCH_SIZE);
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
              Math.min(displayedTracks.length, prev + LOAD_MORE_TRACK_BATCH_SIZE)
            );
          }
        },
        { rootMargin: '400px 0px' }
      );

      observer.observe(sentinel);
      return () => observer.disconnect();
    }, [hasMoreTracks, displayedTracks.length]);

    const displayedMetaKey = useMemo(
      () => visibleTracks.map((tr) => `${tr.id}:${tr.bpm}:${tr.duration}`).join('|'),
      [visibleTracks]
    );

    const visibleTracksRef = useRef(visibleTracks);
    const displayedTracksRef = useRef(displayedTracks);
    const playlistReorderRef = useRef(playlistReorder);
    const onRemoveRowRef = useRef(onRemoveRow);

    useEffect(() => {
      visibleTracksRef.current = visibleTracks;
      displayedTracksRef.current = displayedTracks;
      playlistReorderRef.current = playlistReorder;
      onRemoveRowRef.current = onRemoveRow;
    }, [visibleTracks, displayedTracks, playlistReorder, onRemoveRow]);

    useEffect(() => {
      const tracksSnapshot = visibleTracksRef.current;
      if (tracksSnapshot.length === 0) return;
      return startTracksMetadataSync(tracksSnapshot);
    }, [displayedMetaKey, streamNodeStatus, streamNodeUrl]);

    useEffect(() => {
      return () => {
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

    const handleToggleLike = useCallback(
      (track: TrackItem, e: React.MouseEvent) => {
        e.stopPropagation();
        triggerHaptic('medium');
        toggleLike(track.id, track);
      },
      [toggleLike]
    );

    const handlePlayTrack = useCallback(
      async (track: TrackItem, index: number) => {
        const {
          currentTrack: liveTrack,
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
      (artistName: string, track?: TrackItem) =>
        openArtistPage(buildArtistNavTargetForTrack(track, artistName)),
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
      () => [
        'all',
        ...Array.from(
          new Set(
            tracks
              .map((tr) => (typeof tr.genre === 'string' ? tr.genre.trim() : ''))
              .filter(Boolean)
          )
        ),
      ],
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
        {!hideHeader && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2 border-b border-[var(--border-subtle)] min-w-0">
            <div className="flex items-baseline gap-2 min-w-0 flex-1">
              <h2
                data-track-table-title="true"
                className="font-display font-bold text-sm sm:text-lg text-white tracking-tight leading-snug break-words min-w-0"
              >
                {resolvedTitle}
              </h2>
              <span className="font-mono text-xs text-white/75 shrink-0">
                ({displayedTracks.length})
              </span>
            </div>

            {showFilters && (
              <div className="flex items-center gap-2 min-w-0 w-full sm:w-auto">
                <input
                  type="text"
                  aria-label={t('table.filterPlaceholder')}
                  placeholder={t('table.filterPlaceholder')}
                  value={searchFilter}
                  onChange={(e) => setSearchFilter(e.target.value)}
                  className="min-w-0 min-h-[44px] sm:min-h-[34px] px-3 py-2 sm:py-1.5 rounded-[var(--radius-sm)] bg-white/[0.04] border border-[var(--border-subtle)] text-xs text-white placeholder-white/70 focus:outline-none focus:border-[var(--accent)] font-mono flex-1 sm:w-44"
                />

                <select
                  aria-label={t('table.genreFilterAria')}
                  value={selectedGenre}
                  onChange={(e) => setSelectedGenre(e.target.value)}
                  className="min-h-[44px] sm:min-h-[34px] px-2.5 py-2 sm:py-1.5 rounded-[var(--radius-sm)] bg-white/[0.04] border border-[var(--border-subtle)] text-xs text-white/85 focus:outline-none font-mono max-w-[135px] shrink-0"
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

        <div className="w-full">
          {isDesktop && (
            <div className="flex items-center gap-2.5 sm:gap-3 px-2.5 sm:px-3 py-2 text-xs font-mono uppercase tracking-wider text-white/70 border-b border-white/[0.04]">
              <div className="w-7 text-center shrink-0">#</div>
              <div className="min-w-0 flex-1">{t('table.colTitleArtist')}</div>
              <div className="hidden lg:block w-36 shrink-0">{t('table.colAlbumGenre')}</div>
              <div className="hidden lg:block w-24 shrink-0">BPM</div>
              <div className="shrink-0 text-right pr-2">{t('table.colActionsTime')}</div>
              <div className="w-16 md:w-14 text-right pr-1 shrink-0">{t('table.colFav')}</div>
            </div>
          )}

          <div className={compactMode ? 'space-y-0.5 mt-1' : 'space-y-1 mt-1'}>
            {displayedTracks.length === 0 ? (
              <div className="py-16 text-center text-xs text-white/65 font-mono">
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
                      isDesktop={isDesktop}
                      priorityCover={priorityRowCount > 0 && index < priorityRowCount}
                      compactMode={compactMode}
                      isCurrent={isCurrent}
                      isPlaying={isCurrent && isPlaying}
                      liveDuration={
                        isCurrent && currentTrackDuration > 0
                          ? currentTrackDuration
                          : cachedDuration ?? undefined
                      }
                      liveBpm={
                        isCurrent && currentTrackBpm > 0 ? currentTrackBpm : cachedBpm ?? undefined
                      }
                      isLiked={Boolean(likedIds[track.id])}
                      isOffline={offlineSet.has(track.id)}
                      isDownloading={isDownloading}
                      dlPct={isDownloading ? downloadProgress[track.id] : undefined}
                      isSavedOnline={savedLibrarySet.has(track.id)}
                      isMenuOpen={isMenuOpen}
                      rowFeedback={addedFeedback?.id === track.id ? addedFeedback.type : null}
                      canReorderHere={canReorderHere}
                      isDropHighlight={
                        canReorderHere &&
                        dropIdx === index &&
                        dragIdx !== null &&
                        dragIdx !== index
                      }
                      playlists={isMenuOpen ? playlists : EMPTY_PLAYLISTS}
                      hasPlaylistRemove={hasPlaylistRemove}
                      canRemovePlaylistRow={canRemovePlaylistRow}
                      removeRowTooltip={onRemoveRow?.tooltip}
                      t={t}
                      onPlay={handlePlayTrack}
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
                      onOpenContextMenu={handleOpenContextMenu}
                      onDragStartRow={handleDragStartRow}
                      onDragOverRow={handleDragOverRow}
                      onDropRow={handleDropRow}
                      onDragEndRow={handleDragEndRow}
                    />
                  );
                })}
                {hasMoreTracks && (
                  <div ref={loadMoreSentinelRef} className="flex items-center justify-center pt-2">
                    <button
                      type="button"
                      onClick={() =>
                        setVisibleCount((prev) =>
                          Math.min(displayedTracks.length, prev + LOAD_MORE_TRACK_BATCH_SIZE)
                        )
                      }
                      className="min-h-[44px] md:min-h-[32px] px-4 py-1.5 rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-white/[0.1] border border-[var(--border-subtle)] text-xs font-mono text-white/80 hover:text-white transition-[background-color,color] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    >
                      +{displayedTracks.length - visibleCount}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {queueToastTitle && (
          <div className="md:hidden fixed bottom-[calc(7.5rem+env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-[65] max-w-[90vw] px-3.5 py-2 rounded-full bg-[#0a0a0e]/[0.96] border border-[var(--border-active)] shadow-[var(--glow-shadow)] flex items-center gap-2 text-xs font-mono text-white pointer-events-none ui-toast-up">
            <ListPlus className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span className="truncate">
              {t('table.addedToQueueToast', { title: queueToastTitle })}
            </span>
          </div>
        )}

        {actionSheetState && (
          <TrackActionSheet
            track={actionSheetState.track}
            trackIndex={actionSheetState.index}
            canMove={canReorderHere}
            totalCount={displayedTracks.length}
            onMove={playlistReorder?.onMove}
            onRemoveAt={playlistReorder?.onRemoveAt}
            onRemoveTrack={playlistReorder?.onRemoveTrack}
            canRemoveTrack={Boolean(
              playlistReorder &&
                (playlistReorder.onRemoveTrack || playlistReorder.onRemoveAt) &&
                (playlistReorder.canRemoveTrack
                  ? playlistReorder.canRemoveTrack(actionSheetState.track, actionSheetState.index)
                  : true)
            )}
            onRemoveRow={onRemoveRow}
            onRequestAddToPlaylist={handleRequestAddToPlaylist}
            onClose={() => setActionSheetState(null)}
          />
        )}

        {contextMenu && (
          <TrackContextMenu
            track={contextMenu.track}
            index={contextMenu.index}
            x={contextMenu.x}
            y={contextMenu.y}
            isPlaying={currentTrackId === contextMenu.track.id && isPlaying}
            isLiked={Boolean(likedIds[contextMenu.track.id])}
            isOffline={offlineSet.has(contextMenu.track.id)}
            playlists={playlists}
            t={t}
            onClose={handleCloseContextMenu}
            onPlay={handlePlayTrack}
            onPlayNext={handlePlayNextRow}
            onAddToQueue={handleAddToQueueRow}
            onToggleLike={toggleLike}
            onRequestAddToPlaylist={handleRequestAddToPlaylist}
            onOpenArtist={handleOpenArtist}
            onShareTrack={handleShareTrackRow}
            onToggleOffline={handleToggleOffline}
          />
        )}
      </div>
    );
  }
);

TrackTable.displayName = 'TrackTable';

export default TrackTable;
