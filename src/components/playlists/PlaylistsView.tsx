'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Download, ListMusic, Plus, RotateCcw } from 'lucide-react';
import { useMonolithStore, type TrackItem } from '@/lib/store';
import { createPlaylistShareLink } from '@/lib/shareUtils';
import { useTranslation } from '@/lib/i18n';
import { MonolitikHelpButton } from '@/components/onboarding/MonolitikHelpButton';
import {
  buildDefaultSystemPlaylists,
  mergeUserAndCollabPlaylists,
} from './playlistViewHelpers';
import { useCollabActions } from './hooks/useCollabActions';
import { usePlaylistImport } from './hooks/usePlaylistImport';
import {
  IncomingCollabBanner,
  IncomingSharedSnapshotBanner,
} from './IncomingPlaylistBanners';
import { PlaylistDetail } from './PlaylistDetail';
import { PlaylistGrid } from './PlaylistGrid';
import { CreatePlaylistModal } from './CreatePlaylistModal';
import { EditPlaylistModal } from './EditPlaylistModal';
import { ImportPlaylistModal } from './ImportPlaylistModal';

export const PlaylistsView: React.FC = () => {
  const { t, formatTracksCount } = useTranslation();
  const {
    playlists,
    library,
    playTrack,
    hiddenSystemPlaylistIds,
    restoreSystemPlaylists,
    likedIds,
    authUser,
    collabPlaylists,
    pendingCollabId,
    dismissIncomingCollabPlaylist,
  } = useMonolithStore(
    useShallow((s) => ({
      playlists: s.playlists,
      library: s.library,
      playTrack: s.playTrack,
      hiddenSystemPlaylistIds: s.hiddenSystemPlaylistIds,
      restoreSystemPlaylists: s.restoreSystemPlaylists,
      likedIds: s.likedIds,
      authUser: s.authUser,
      collabPlaylists: s.collabPlaylists,
      pendingCollabId: s.pendingCollabId,
      dismissIncomingCollabPlaylist: s.dismissIncomingCollabPlaylist,
    }))
  );

  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const pendingId = sessionStorage.getItem('monolith_open_playlist_id');
      if (pendingId) {
        sessionStorage.removeItem('monolith_open_playlist_id');
        return pendingId;
      }
    } catch {}
    return null;
  });

  const [playlistSearch, setPlaylistSearch] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingPlaylistId, setEditingPlaylistId] = useState<string | null>(null);
  const [sharedFeedbackId, setSharedFeedbackId] = useState<string | null>(null);

  const collab = useCollabActions();

  const handlePlaylistCreated = useCallback((createdId: string) => {
    setPlaylistSearch('');
    setSelectedPlaylistId(createdId);
  }, []);

  const importer = usePlaylistImport({ onPlaylistCreated: handlePlaylistCreated });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOpenPlaylist = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (typeof id === 'string' && id) {
        setSelectedPlaylistId(id);
        try {
          sessionStorage.removeItem('monolith_open_playlist_id');
        } catch {}
      }
    };
    window.addEventListener('monolith-open-playlist', handleOpenPlaylist);
    return () => window.removeEventListener('monolith-open-playlist', handleOpenPlaylist);
  }, []);

  const likedCount = useMemo(
    () => Object.values(likedIds).filter(Boolean).length,
    [likedIds]
  );

  const defaultPlaylists = useMemo(
    () => buildDefaultSystemPlaylists(library, hiddenSystemPlaylistIds),
    [library, hiddenSystemPlaylistIds]
  );

  const allPlaylists = useMemo(
    () =>
      mergeUserAndCollabPlaylists({
        defaultPlaylists,
        playlists,
        collabPlaylists,
        authUid: authUser?.uid,
        t,
        formatTracksCount,
      }),
    [defaultPlaylists, playlists, collabPlaylists, authUser?.uid, t, formatTracksCount]
  );

  const activePlaylist = useMemo(
    () => allPlaylists.find((p) => p.id === selectedPlaylistId),
    [allPlaylists, selectedPlaylistId]
  );

  const editingPlaylist = useMemo(
    () => allPlaylists.find((p) => p.id === editingPlaylistId),
    [allPlaylists, editingPlaylistId]
  );

  const editingInitialDesc = useMemo(() => {
    if (!editingPlaylistId) return '';
    return playlists.find((p) => p.id === editingPlaylistId)?.description || '';
  }, [editingPlaylistId, playlists]);

  // Auto-trigger gentle delta sync strictly on opening a linked playlist
  useEffect(() => {
    if (!selectedPlaylistId) return;
    const state = useMonolithStore.getState();
    const target = state.playlists.find((p) => p.id === selectedPlaylistId);
    if (!target?.importSource?.autoSync) return;
    void state.syncPlaylistFromSource(selectedPlaylistId, { force: false });
  }, [selectedPlaylistId]);

  // Auto-open deep-linked collaborative playlist (?collab=...) once synced in store
  const matchedPendingCollabId = useMemo(() => {
    if (!pendingCollabId) return null;
    const matched = allPlaylists.find(
      (p) => p.id === pendingCollabId || p.collabDoc?.id === pendingCollabId
    );
    return matched?.id ?? null;
  }, [pendingCollabId, allPlaylists]);

  useEffect(() => {
    if (!matchedPendingCollabId) return;
    const openTimer = window.setTimeout(() => {
      setSelectedPlaylistId(matchedPendingCollabId);
      dismissIncomingCollabPlaylist();
    }, 0);
    return () => window.clearTimeout(openTimer);
  }, [matchedPendingCollabId, dismissIncomingCollabPlaylist]);

  const handlePlayPlaylist = useCallback(
    (tracks: TrackItem[]) => {
      if (tracks.length === 0) return;
      playTrack(tracks[0], 0, tracks);
    },
    [playTrack]
  );

  const handleSharePlaylist = useCallback(
    async (
      pl: { id: string; name: string; tracks: TrackItem[] },
      e?: React.MouseEvent
    ) => {
      e?.stopPropagation();
      if (pl.tracks.length === 0) return;
      try {
        const { url } = await createPlaylistShareLink(pl);
        await navigator.clipboard.writeText(url);
        setSharedFeedbackId(pl.id);
        setTimeout(() => setSharedFeedbackId(null), 2200);
      } catch {}
    },
    []
  );

  const handleCloseDetail = useCallback(() => {
    setSelectedPlaylistId(null);
    setPlaylistSearch('');
    collab.clearCollabSearchResults();
  }, [collab]);

  return (
    <div
      data-playlists-view="true"
      className="p-2 sm:p-6 max-w-6xl mx-auto space-y-6 sm:space-y-8 select-none"
    >
      {/* Header */}
      <div
        data-playlists-header="true"
        className="flex flex-col lg:flex-row lg:items-center justify-between pb-3 border-b border-[var(--border-subtle)] gap-3"
      >
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="font-display font-black text-xl sm:text-2xl tracking-tight text-white flex items-center gap-2 leading-snug">
            <ListMusic className="w-5 h-5 text-[var(--accent)] shrink-0" />
            <span className="break-words">{t('playlists.title')}</span>
          </h1>
          <p className="text-xs text-white/75 font-mono leading-snug">
            {t('playlists.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap lg:flex-nowrap items-center gap-2 shrink-0">
          {hiddenSystemPlaylistIds.length > 0 && (
            <button
              type="button"
              onClick={() => restoreSystemPlaylists()}
              className="min-h-[44px] sm:min-h-[36px] flex items-center gap-1.5 px-3 py-2 sm:py-1.5 rounded-[var(--radius-sm)] bg-[var(--surface-2)] hover:bg-white/[0.12] text-white/90 hover:text-white border border-[var(--border-subtle)] hover:border-[var(--border-active)] font-mono text-xs whitespace-nowrap shrink-0 active:scale-95 transition-all shadow-sm"
            >
              <RotateCcw className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span>{t('playlists.restoreDefaultMixes')}</span>
            </button>
          )}

          <button
            type="button"
            onClick={importer.openImportModal}
            className="min-h-[44px] sm:min-h-[36px] flex items-center gap-1.5 px-3 py-2 sm:py-1.5 rounded-[var(--radius-sm)] bg-[var(--surface-2)] hover:bg-white/[0.12] text-white border border-[var(--border-subtle)] hover:border-[var(--border-active)] font-semibold text-xs whitespace-nowrap shrink-0 active:scale-95 transition-all shadow-sm"
            title={t('playlists.importTooltip')}
          >
            <Download className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span>{t('playlists.importYtSpotify')}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="min-h-[44px] sm:min-h-[36px] flex items-center gap-1.5 px-3 py-2 sm:py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs whitespace-nowrap shrink-0 hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)]"
          >
            <Plus className="w-3.5 h-3.5 shrink-0" />
            <span>{t('playlists.newPlaylist')}</span>
          </button>

          <MonolitikHelpButton
            topicId="playlists"
            size="md"
            className="min-w-[44px] min-h-[44px] w-11 h-11 sm:min-w-0 sm:min-h-0 sm:w-9 sm:h-9"
          />

          {selectedPlaylistId && (
            <button
              type="button"
              onClick={handleCloseDetail}
              className="min-h-[44px] sm:min-h-[36px] text-xs font-mono text-white/80 hover:text-white px-3 py-2 sm:py-1.5 rounded-[var(--radius-sm)] bg-white/[0.05] border border-[var(--border-subtle)] hover:bg-white/[0.1] whitespace-nowrap shrink-0 transition-colors"
            >
              {t('playlists.backToAll')}
            </button>
          )}
        </div>
      </div>

      <IncomingCollabBanner
        allPlaylists={allPlaylists}
        onSelectPlaylist={setSelectedPlaylistId}
      />

      {activePlaylist ? (
        <PlaylistDetail
          playlist={activePlaylist}
          playlistSearch={playlistSearch}
          onPlaylistSearchChange={setPlaylistSearch}
          sharedFeedbackId={sharedFeedbackId}
          collab={collab}
          onPlayPlaylist={handlePlayPlaylist}
          onSharePlaylist={handleSharePlaylist}
          onOpenEdit={() => {
            if (!activePlaylist.isSystem) setEditingPlaylistId(activePlaylist.id);
          }}
          onCloseDetail={handleCloseDetail}
        />
      ) : (
        <PlaylistGrid
          playlists={allPlaylists}
          selectedPlaylistId={selectedPlaylistId}
          onSelectPlaylist={(id) => {
            setPlaylistSearch('');
            setSelectedPlaylistId(id);
          }}
          onPlayPlaylist={handlePlayPlaylist}
          onRemoveOrLeave={(pl, isSelected) =>
            collab.handleRemoveOrLeaveCardPlaylist(pl, isSelected, () =>
              setSelectedPlaylistId(null)
            )
          }
        />
      )}

      <CreatePlaylistModal
        isOpen={showCreateModal}
        likedCount={likedCount}
        onClose={() => setShowCreateModal(false)}
        onCreated={handlePlaylistCreated}
      />

      <EditPlaylistModal
        key={editingPlaylistId ?? 'closed'}
        playlist={editingPlaylist}
        initialDescription={editingInitialDesc}
        onClose={() => setEditingPlaylistId(null)}
      />

      <IncomingSharedSnapshotBanner
        onSelectPlaylist={setSelectedPlaylistId}
        onPlayPlaylist={handlePlayPlaylist}
      />

      <ImportPlaylistModal importer={importer} />
    </div>
  );
};

export default PlaylistsView;
