'use client';

import React, { useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  ArrowUpDown,
  Check,
  CheckCircle2,
  Download,
  Loader2,
  Lock,
  LogOut,
  Pencil,
  Play,
  RefreshCw,
  Search,
  Share2,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useMonolithStore, type TrackItem } from '@/lib/store';
import { CoverArt } from '@/components/ui/CoverArt';
import { TrackTable } from '@/components/discover/TrackTable';
import { useTranslation } from '@/lib/i18n';
import { useClockTick } from '@/hooks/useClientEnv';
import { CollabTrackPanel } from './CollabTrackPanel';
import {
  canRemoveCollabTrack,
  countPlaylistDuplicates,
  filterAndSortPlaylistTracks,
  formatLastSyncedLabel,
  formatProviderLabel,
  type PlaylistSortMode,
  type ResolvedPlaylistViewItem,
} from './playlistViewHelpers';
import type { UseCollabActionsResult } from './hooks/useCollabActions';

interface PlaylistDetailProps {
  playlist: ResolvedPlaylistViewItem;
  playlistSearch: string;
  onPlaylistSearchChange: (value: string) => void;
  sharedFeedbackId: string | null;
  collab: UseCollabActionsResult;
  onPlayPlaylist: (tracks: TrackItem[]) => void;
  onSharePlaylist: (
    pl: { id: string; name: string; tracks: TrackItem[] },
    e?: React.MouseEvent
  ) => void;
  onOpenEdit: () => void;
  onCloseDetail: () => void;
}

export const PlaylistDetail: React.FC<PlaylistDetailProps> = ({
  playlist,
  playlistSearch,
  onPlaylistSearchChange,
  sharedFeedbackId,
  collab,
  onPlayPlaylist,
  onSharePlaylist,
  onOpenEdit,
  onCloseDetail,
}) => {
  const { t, formatTracksCount } = useTranslation();
  const {
    authUser,
    currentTrack,
    playTrack,
    offlineTrackIds,
    playlistDownloadProgress,
    playlistDownloadNotice,
    downloadPlaylistOffline,
    cancelPlaylistDownload,
    removePlaylistOffline,
    hideSystemPlaylist,
    deletePlaylist,
    reorderPlaylistTracks,
    removePlaylistDuplicates,
    removeTrackAtIndexFromPlaylist,
    showPlaylistToast,
    syncingPlaylistIds,
    syncPlaylistFromSource,
    setPlaylistAutoSync,
  } = useMonolithStore(
    useShallow((s) => ({
      authUser: s.authUser,
      currentTrack: s.currentTrack,
      playTrack: s.playTrack,
      offlineTrackIds: s.offlineTrackIds,
      playlistDownloadProgress: s.playlistDownloadProgress,
      playlistDownloadNotice: s.playlistDownloadNotice,
      downloadPlaylistOffline: s.downloadPlaylistOffline,
      cancelPlaylistDownload: s.cancelPlaylistDownload,
      removePlaylistOffline: s.removePlaylistOffline,
      hideSystemPlaylist: s.hideSystemPlaylist,
      deletePlaylist: s.deletePlaylist,
      reorderPlaylistTracks: s.reorderPlaylistTracks,
      removePlaylistDuplicates: s.removePlaylistDuplicates,
      removeTrackAtIndexFromPlaylist: s.removeTrackAtIndexFromPlaylist,
      showPlaylistToast: s.showPlaylistToast,
      syncingPlaylistIds: s.syncingPlaylistIds,
      syncPlaylistFromSource: s.syncPlaylistFromSource,
      setPlaylistAutoSync: s.setPlaylistAutoSync,
    }))
  );

  const [playlistSort, setPlaylistSort] = useState<PlaylistSortMode>('manual');
  const syncClockTick = useClockTick(Boolean(playlist.importSource), 60_000);

  const duplicateCount = useMemo(
    () => (playlist.isSystem ? 0 : countPlaylistDuplicates(playlist.tracks)),
    [playlist]
  );

  const filteredActiveTracks = useMemo(
    () => filterAndSortPlaylistTracks(playlist.tracks, playlistSearch, playlistSort),
    [playlist.tracks, playlistSearch, playlistSort]
  );

  const playlistReorderProp = useMemo(() => {
    if (playlist.isSystem) return undefined;
    if (playlist.collabDoc) {
      const collabDoc = playlist.collabDoc;
      const tracksRef = playlist.tracks;
      return {
        canMove: false,
        onMove: () => {},
        canRemoveTrack: (track: TrackItem) => {
          const origIdx = tracksRef.indexOf(track);
          return canRemoveCollabTrack(collabDoc, origIdx, authUser?.uid);
        },
        onRemoveTrack: (track: TrackItem) => {
          const origIdx = tracksRef.indexOf(track);
          if (origIdx !== -1) {
            return collab.handleRemoveTrackFromCollab(collabDoc.id, origIdx);
          }
        },
      };
    }
    const playlistId = playlist.id;
    const tracksRef = playlist.tracks;
    return {
      canMove: !playlistSearch.trim() && playlistSort === 'manual',
      onMove: (from: number, to: number) => reorderPlaylistTracks(playlistId, from, to),
      onRemoveTrack: (track: TrackItem) => {
        const origIdx = tracksRef.indexOf(track);
        if (origIdx !== -1) {
          removeTrackAtIndexFromPlaylist(playlistId, origIdx);
        }
      },
    };
  }, [
    playlist,
    authUser?.uid,
    playlistSearch,
    playlistSort,
    collab,
    reorderPlaylistTracks,
    removeTrackAtIndexFromPlaylist,
  ]);

  const streamTracks = playlist.tracks.filter((tr) => Boolean(tr.streamUrl));
  const cachedCount = streamTracks.filter((tr) => offlineTrackIds.includes(tr.id)).length;
  const allCached = streamTracks.length > 0 && cachedCount === streamTracks.length;
  const prog = playlistDownloadProgress[playlist.id];
  const notice = playlistDownloadNotice[playlist.id];
  const isSyncing = syncingPlaylistIds.includes(playlist.id);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6 p-5 sm:p-6 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
        <div className="flex flex-col sm:flex-row items-start sm:items-center gap-5 sm:gap-6 w-full">
          <CoverArt
            seed={playlist.seed}
            coverUrl={playlist.coverUrl}
            size={140}
            className="rounded-[var(--radius-md)] shrink-0"
          />
          <div className="space-y-2 min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-mono tracking-widest text-white/65 uppercase">
                {playlist.isSystem
                  ? t('playlists.curatedArchive')
                  : playlist.collabDoc
                  ? t('playlists.collabPlaylistBadge')
                  : t('playlists.userVaultPlaylist')}
              </span>
              {playlist.collabDoc && (
                <span className="px-2 py-0.5 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] font-mono text-xs font-bold">
                  {t('playlists.collabMembersBadge', {
                    count: playlist.collabDoc.memberUids.length,
                  })}
                </span>
              )}
            </div>
            <h3 className="font-display font-extrabold text-xl sm:text-2xl text-white break-words">
              {playlist.name}
            </h3>
            <p className="text-xs text-white/60 max-w-xl">
              {playlist.description}
              {playlist.collabDoc
                ? ` • ${t('playlists.collabHostPrefix', { name: playlist.collabDoc.ownerName })}`
                : ''}
            </p>

            {playlist.importSource && (
              <div className="pt-1 flex flex-wrap items-center gap-2">
                <div className="inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-[var(--radius-md)] bg-white/[0.04] border border-[var(--border-subtle)] text-xs font-mono">
                  <span className="inline-flex items-center gap-1.5 text-white font-semibold">
                    <RefreshCw
                      className={`w-3 h-3 text-[var(--accent)] shrink-0 ${
                        isSyncing ? 'animate-spin' : ''
                      }`}
                    />
                    <span>{formatProviderLabel(playlist.importSource.provider)}</span>
                  </span>
                  <span className="text-white/25">•</span>
                  <span
                    className={
                      playlist.importSource.autoSync ? 'text-emerald-300' : 'text-white/65'
                    }
                  >
                    {playlist.importSource.autoSync
                      ? t('playlists.syncAutoOn')
                      : t('playlists.syncAutoOff')}
                  </span>
                  <span className="text-white/25">•</span>
                  <span className="text-white/70">
                    {formatLastSyncedLabel(playlist.importSource.lastSyncedAt, syncClockTick, t)}
                  </span>
                </div>

                <button
                  type="button"
                  disabled={isSyncing}
                  onClick={() => void syncPlaylistFromSource(playlist.id, { force: true })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--surface-2)] hover:bg-white/[0.12] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-xs font-mono font-semibold text-white transition-colors disabled:opacity-55"
                >
                  <RefreshCw
                    className={`w-3 h-3 text-[var(--accent)] ${isSyncing ? 'animate-spin' : ''}`}
                  />
                  <span>
                    {isSyncing ? t('playlists.syncSyncingBtn') : t('playlists.syncNowBtn')}
                  </span>
                </button>

                <button
                  type="button"
                  role="switch"
                  aria-checked={playlist.importSource.autoSync}
                  onClick={() =>
                    setPlaylistAutoSync(playlist.id, !playlist.importSource!.autoSync)
                  }
                  className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-[var(--radius-md)] border text-xs font-mono transition-colors ${
                    playlist.importSource.autoSync
                      ? 'bg-[var(--accent)]/15 border-[var(--border-active)] text-white'
                      : 'bg-white/[0.03] border-[var(--border-subtle)] text-white/60 hover:text-white'
                  }`}
                >
                  <span>{t('playlists.syncAutoToggleLabel')}</span>
                  <span
                    className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                      playlist.importSource.autoSync ? 'bg-[var(--accent)]' : 'bg-white/20'
                    }`}
                  >
                    <span
                      className={`inline-block h-3 w-3 transform rounded-full bg-white transition-transform ${
                        playlist.importSource.autoSync ? 'translate-x-3.5' : 'translate-x-0.5'
                      }`}
                    />
                  </span>
                </button>
              </div>
            )}

            <div className="pt-2 flex flex-wrap items-center gap-2 sm:gap-2.5">
              <button
                type="button"
                onClick={() => onPlayPlaylist(playlist.tracks)}
                disabled={playlist.tracks.length === 0}
                className="flex items-center gap-2 px-4 sm:px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:scale-105 active:scale-95 transition-transform disabled:opacity-40 shadow-[var(--glow-shadow)]"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>{t('playlists.playAll', { count: playlist.tracks.length })}</span>
              </button>

              {streamTracks.length > 0 && (
                <>
                  {prog ? (
                    <div className="flex items-center gap-1.5">
                      <div className="flex items-center gap-2 px-3.5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-xs font-mono text-[var(--accent)]">
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                        <span>
                          {t('playlists.downloadingProgress', {
                            done: prog.completed,
                            total: prog.total,
                          })}
                          {prog.failed > 0 ? ` (${prog.failed} err)` : ''}...
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => cancelPlaylistDownload(playlist.id)}
                        className="flex items-center gap-1 px-3 py-2 rounded-[var(--radius-md)] bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-200 font-mono text-xs transition-colors"
                        title={t('playlists.cancelBatchTooltip')}
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>{t('common.cancel')}</span>
                      </button>
                    </div>
                  ) : allCached ? (
                    <button
                      type="button"
                      onClick={() => removePlaylistOffline(playlist.id, playlist.tracks)}
                      className="flex items-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-white/[0.06] hover:bg-rose-500/15 text-white hover:text-rose-200 font-semibold text-xs border border-[var(--border-active)] hover:border-rose-400/40 transition-all"
                      title={t('playlists.removeOfflineTooltip')}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>{t('playlists.removeOffline', { count: cachedCount })}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => downloadPlaylistOffline(playlist.id, playlist.tracks)}
                      className="flex items-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] hover:bg-white/[0.12] text-white font-semibold text-xs border border-[var(--border-subtle)] hover:border-[var(--border-active)] active:scale-95 transition-all"
                    >
                      <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>
                        {t('playlists.downloadPlaylistOffline', {
                          cached: cachedCount,
                          total: streamTracks.length,
                        })}
                      </span>
                    </button>
                  )}

                  {notice && (
                    <span
                      className={`text-xs font-mono px-2.5 py-1 rounded-[var(--radius-sm)] border ${
                        notice.isError
                          ? 'bg-amber-500/10 border-amber-400/35 text-amber-200'
                          : 'bg-[var(--accent)]/15 border-[var(--border-active)] text-[var(--accent)]'
                      }`}
                    >
                      {notice.message}
                    </span>
                  )}
                </>
              )}

              {playlist.tracks.length > 0 && (
                <button
                  type="button"
                  onClick={(e) => onSharePlaylist(playlist, e)}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] hover:bg-white/[0.12] text-white border border-[var(--border-subtle)] hover:border-[var(--border-active)] font-semibold text-xs transition-all"
                  title={t('playlists.shareTooltip')}
                >
                  {sharedFeedbackId === playlist.id ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span className="text-[var(--accent)]">{t('common.copied')}</span>
                    </>
                  ) : (
                    <>
                      <Share2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>{t('common.share')}</span>
                    </>
                  )}
                </button>
              )}

              {playlist.isSystem ? (
                <button
                  type="button"
                  onClick={() => {
                    hideSystemPlaylist(playlist.id);
                    onCloseDetail();
                  }}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-rose-500/15 text-white/60 hover:text-rose-200 text-xs font-mono border border-[var(--border-subtle)] transition-colors"
                  title={t('playlists.hideSystemTooltip')}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{t('common.delete')}</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={collab.isCollabBusy}
                    onClick={(e) => void collab.handleMakeOrCopyCollab(playlist, e)}
                    className="flex items-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] hover:bg-white/[0.12] text-white border border-[var(--border-active)] font-semibold text-xs transition-all disabled:opacity-50"
                    title={
                      playlist.collabDoc
                        ? t('playlists.copyCollabTooltip')
                        : t('playlists.makeCollabTooltip')
                    }
                  >
                    {collab.collabFeedbackId === playlist.id ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span className="text-[var(--accent)]">
                          {t('playlists.collabLinkCopied')}
                        </span>
                      </>
                    ) : (
                      <>
                        <Users className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>
                          {playlist.collabDoc
                            ? t('playlists.shareCollabLink')
                            : t('playlists.makeCollab')}
                        </span>
                      </>
                    )}
                  </button>

                  {(!playlist.collabDoc || playlist.collabDoc.ownerUid === authUser?.uid) && (
                    <button
                      type="button"
                      onClick={onOpenEdit}
                      className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] hover:bg-white/[0.1] text-white/75 hover:text-white text-xs font-mono border border-[var(--border-subtle)] transition-colors"
                      title={t('playlists.editTooltip')}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>{t('common.edit')}</span>
                    </button>
                  )}

                  {playlist.collabDoc ? (
                    playlist.collabDoc.ownerUid === authUser?.uid ? (
                      <button
                        type="button"
                        onClick={() => void collab.handleCloseCollabSharing(playlist.collabDoc!.id)}
                        className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-rose-500/15 text-white/70 hover:text-rose-200 text-xs font-mono border border-[var(--border-subtle)] transition-colors"
                        title={t('playlists.closeCollabTooltip')}
                      >
                        <Lock className="w-3.5 h-3.5" />
                        <span>{t('playlists.closeCollab')}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          void collab.handleLeaveCollabPlaylist(
                            playlist.collabDoc!.id,
                            onCloseDetail
                          )
                        }
                        className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-rose-500/15 text-white/70 hover:text-rose-200 text-xs font-mono border border-[var(--border-subtle)] transition-colors"
                        title={t('playlists.leaveCollabTooltip')}
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        <span>{t('playlists.leaveCollab')}</span>
                      </button>
                    )
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        deletePlaylist(playlist.id);
                        onCloseDetail();
                      }}
                      className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-rose-500/15 text-white/60 hover:text-rose-200 text-xs font-mono border border-[var(--border-subtle)] transition-colors"
                      title={t('playlists.deleteTooltip')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{t('common.delete')}</span>
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {playlist.tracks.length > 0 && (
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 flex-1">
            <div className="relative flex-1 min-w-[200px] max-w-md">
              <Search className="w-3.5 h-3.5 text-white/65 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={playlistSearch}
                onChange={(e) => onPlaylistSearchChange(e.target.value)}
                placeholder={t('playlists.searchInsidePlaceholder')}
                className="w-full pl-9 pr-8 py-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white placeholder-white/65 focus:outline-none font-mono"
              />
              {playlistSearch && (
                <button
                  type="button"
                  onClick={() => onPlaylistSearchChange('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-white/65 hover:text-white"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)]">
              <ArrowUpDown className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <select
                value={playlistSort}
                onChange={(e) => setPlaylistSort(e.target.value as PlaylistSortMode)}
                className="bg-transparent text-xs font-mono text-white focus:outline-none cursor-pointer"
                aria-label={t('playlists.sortLabel')}
              >
                <option value="manual" className="bg-[#111] text-white">
                  {t('playlists.sortManual')}
                </option>
                <option value="dateAdded" className="bg-[#111] text-white">
                  {t('playlists.sortDateAdded')}
                </option>
                <option value="title" className="bg-[#111] text-white">
                  {t('playlists.sortTitle')}
                </option>
                <option value="artist" className="bg-[#111] text-white">
                  {t('playlists.sortArtist')}
                </option>
                <option value="bpm" className="bg-[#111] text-white">
                  {t('playlists.sortBpm')}
                </option>
                <option value="duration" className="bg-[#111] text-white">
                  {t('playlists.sortDuration')}
                </option>
              </select>
            </div>

            {!playlist.isSystem && !playlist.collabDoc && duplicateCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  const removed = removePlaylistDuplicates(playlist.id);
                  if (removed > 0) {
                    showPlaylistToast(
                      t('playlists.duplicatesRemovedToast', { count: removed })
                    );
                  }
                }}
                className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-md)] bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-amber-200 text-xs font-mono font-semibold transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{t('playlists.removeDuplicatesBtn', { count: duplicateCount })}</span>
              </button>
            )}
          </div>

          {!playlist.isSystem && (!playlist.collabDoc || playlistSearch.trim()) && (
            <div className="text-xs font-mono text-white/65 shrink-0">
              {playlistSearch.trim()
                ? t('playlists.showingOfTracks', {
                    shown: filteredActiveTracks.length,
                    tracksLabel: formatTracksCount(playlist.tracks.length),
                  })
                : t('playlists.reorderHint')}
            </div>
          )}
        </div>
      )}

      {playlist.collabDoc && (
        <CollabTrackPanel
          collabDoc={playlist.collabDoc}
          tracks={playlist.tracks}
          authUid={authUser?.uid}
          currentTrack={currentTrack}
          collab={collab}
          onPlayTrack={(track, idx, list) => playTrack(track, idx, list)}
        />
      )}

      <TrackTable
        tracks={filteredActiveTracks}
        title={t('playlists.playlistTracksTitle')}
        playlistReorder={playlistReorderProp}
      />
    </div>
  );
};
