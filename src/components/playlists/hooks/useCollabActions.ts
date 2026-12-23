'use client';

import { useCallback, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useMonolithStore, type TrackItem } from '@/lib/store';
import type { CollabPlaylistDoc } from '@/lib/collabPlaylists';
import { resolveApiUrl } from '@/lib/streamNode';
import { searchAudiusDirect } from '@/lib/directProviders';
import { useTranslation } from '@/lib/i18n';
import {
  buildCollabShareUrl,
  type ResolvedPlaylistViewItem,
} from '../playlistViewHelpers';

export interface UseCollabActionsResult {
  collabFeedbackId: string | null;
  isCollabBusy: boolean;
  collabSearchQuery: string;
  setCollabSearchQuery: (value: string) => void;
  collabSearchResults: TrackItem[];
  clearCollabSearchResults: () => void;
  isCollabSearching: boolean;
  collabAddedId: string | null;
  handleMakeOrCopyCollab: (
    target: ResolvedPlaylistViewItem | undefined,
    e?: React.MouseEvent
  ) => Promise<void>;
  handleCollabTrackSearch: (e: React.FormEvent) => Promise<void>;
  handleAddTrackToCollab: (collabDoc: CollabPlaylistDoc, track: TrackItem) => Promise<void>;
  handleRemoveTrackFromCollab: (collabId: string, index: number) => Promise<void>;
  handleCloseCollabSharing: (collabId: string) => Promise<void>;
  handleLeaveCollabPlaylist: (collabId: string, onLeft?: () => void) => Promise<void>;
  handleRemoveOrLeaveCardPlaylist: (
    pl: ResolvedPlaylistViewItem,
    isCurrentlySelected: boolean,
    onDeselect: () => void
  ) => Promise<void>;
}

export function useCollabActions(): UseCollabActionsResult {
  const { t } = useTranslation();
  const {
    playlists,
    authUser,
    streamNodeStatus,
    makePlaylistCollaborative,
    addTrackToCollab,
    removeTrackFromCollab,
    closeCollabSharing,
    leaveCollabPlaylist,
    deletePlaylist,
    hideSystemPlaylist,
    showPlaylistToast,
  } = useMonolithStore(
    useShallow((s) => ({
      playlists: s.playlists,
      authUser: s.authUser,
      streamNodeStatus: s.streamNodeStatus,
      makePlaylistCollaborative: s.makePlaylistCollaborative,
      addTrackToCollab: s.addTrackToCollab,
      removeTrackFromCollab: s.removeTrackFromCollab,
      closeCollabSharing: s.closeCollabSharing,
      leaveCollabPlaylist: s.leaveCollabPlaylist,
      deletePlaylist: s.deletePlaylist,
      hideSystemPlaylist: s.hideSystemPlaylist,
      showPlaylistToast: s.showPlaylistToast,
    }))
  );

  const [collabFeedbackId, setCollabFeedbackId] = useState<string | null>(null);
  const [isCollabBusy, setIsCollabBusy] = useState(false);
  const [collabSearchQuery, setCollabSearchQuery] = useState('');
  const [collabSearchResults, setCollabSearchResults] = useState<TrackItem[]>([]);
  const [isCollabSearching, setIsCollabSearching] = useState(false);
  const [collabAddedId, setCollabAddedId] = useState<string | null>(null);

  const clearCollabSearchResults = useCallback(() => {
    setCollabSearchResults([]);
  }, []);

  const handleMakeOrCopyCollab = useCallback(
    async (target: ResolvedPlaylistViewItem | undefined, e?: React.MouseEvent) => {
      e?.stopPropagation();
      if (!target || target.isSystem) return;

      setIsCollabBusy(true);
      try {
        let url: string | null = null;
        if (target.collabDoc) {
          url = buildCollabShareUrl(
            window.location.origin,
            window.location.pathname,
            target.collabDoc.id
          );
        } else {
          url = await makePlaylistCollaborative(target.id);
        }

        if (url) {
          await navigator.clipboard.writeText(url).catch(() => {});
          setCollabFeedbackId(target.id);
          setTimeout(() => setCollabFeedbackId(null), 2400);
        }
      } finally {
        setIsCollabBusy(false);
      }
    },
    [makePlaylistCollaborative]
  );

  const handleCollabTrackSearch = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const q = collabSearchQuery.trim();
      if (!q) return;
      setIsCollabSearching(true);
      try {
        if (streamNodeStatus === 'offline') {
          const direct = await searchAudiusDirect(q, 8);
          setCollabSearchResults(direct);
        } else {
          const res = await fetch(
            resolveApiUrl(`/api/music/search?q=${encodeURIComponent(q)}&provider=all`)
          );
          if (res.ok) {
            const data = (await res.json()) as { tracks?: TrackItem[] };
            setCollabSearchResults(
              Array.isArray(data?.tracks) ? data.tracks.slice(0, 8) : []
            );
          }
        }
      } catch {
        try {
          const direct = await searchAudiusDirect(q, 8);
          setCollabSearchResults(direct);
        } catch {}
      } finally {
        setIsCollabSearching(false);
      }
    },
    [collabSearchQuery, streamNodeStatus]
  );

  const handleAddTrackToCollab = useCallback(
    async (collabDoc: CollabPlaylistDoc, track: TrackItem) => {
      if (collabDoc.tracks.some((ct) => ct.id === track.id)) {
        showPlaylistToast(t('playlists.alreadyInPlaylistToast'));
        return;
      }
      const ok = await addTrackToCollab(collabDoc.id, track);
      if (ok) {
        setCollabAddedId(track.id);
        setTimeout(() => setCollabAddedId(null), 1600);
      }
    },
    [addTrackToCollab, showPlaylistToast, t]
  );

  const handleRemoveTrackFromCollab = useCallback(
    async (collabId: string, index: number) => {
      await removeTrackFromCollab(collabId, index);
    },
    [removeTrackFromCollab]
  );

  const handleCloseCollabSharing = useCallback(
    async (collabId: string) => {
      await closeCollabSharing(collabId);
    },
    [closeCollabSharing]
  );

  const handleLeaveCollabPlaylist = useCallback(
    async (collabId: string, onLeft?: () => void) => {
      await leaveCollabPlaylist(collabId);
      onLeft?.();
    },
    [leaveCollabPlaylist]
  );

  const handleRemoveOrLeaveCardPlaylist = useCallback(
    async (
      pl: ResolvedPlaylistViewItem,
      isCurrentlySelected: boolean,
      onDeselect: () => void
    ) => {
      if (isCurrentlySelected) {
        onDeselect();
      }
      if (pl.isSystem) {
        hideSystemPlaylist(pl.id);
        return;
      }
      if (pl.collabDoc) {
        if (pl.collabDoc.ownerUid === authUser?.uid) {
          await closeCollabSharing(pl.collabDoc.id);
          if (playlists.some((p) => p.id === pl.id)) {
            deletePlaylist(pl.id);
          }
        } else {
          await leaveCollabPlaylist(pl.collabDoc.id);
        }
        return;
      }
      deletePlaylist(pl.id);
    },
    [authUser?.uid, closeCollabSharing, deletePlaylist, hideSystemPlaylist, leaveCollabPlaylist, playlists]
  );

  return {
    collabFeedbackId,
    isCollabBusy,
    collabSearchQuery,
    setCollabSearchQuery,
    collabSearchResults,
    clearCollabSearchResults,
    isCollabSearching,
    collabAddedId,
    handleMakeOrCopyCollab,
    handleCollabTrackSearch,
    handleAddTrackToCollab,
    handleRemoveTrackFromCollab,
    handleCloseCollabSharing,
    handleLeaveCollabPlaylist,
    handleRemoveOrLeaveCardPlaylist,
  };
}
