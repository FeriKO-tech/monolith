'use client';

import React, { useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ListMusic,
  Plus,
  Play,
  Trash2,
  Heart,
  X,
  Download,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Share2,
  Check,
  Sparkles,
  Pencil,
  Search,
  Image as ImageIcon,
  Users,
  Lock,
  LogOut,
  AlertTriangle,
  Cloud,
  Disc3,
  StopCircle,
} from 'lucide-react';
import { useMonolithStore, TrackItem } from '@/lib/store';
import { CoverArt } from '@/components/ui/CoverArt';
import { TrackTable } from '@/components/discover/TrackTable';
import { resolveApiUrl, isLocalOrigin } from '@/lib/streamNode';
import { searchAudiusDirect } from '@/lib/directProviders';
import {
  pickBestYouTubeMatch,
  SpotifyImportPreviewData,
} from '@/lib/spotifyMatch';
import {
  CollabPlaylistDoc,
  CollabPlaylistTrack,
  updateCollabPlaylistMeta,
} from '@/lib/collabPlaylists';
import { hydrateSocialTrack } from '@/lib/firestoreSocialUtils';
import {
  createPlaylistShareLink,
  hydrateSnapshotTracks,
} from '@/lib/shareUtils';
import { formatTime } from '@/lib/utils';

function hashString(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}

export const PlaylistsView: React.FC = () => {
  const {
    playlists,
    library,
    setQueue,
    playTrack,
    createPlaylist,
    addImportedPlaylist,
    updatePlaylistMeta,
    deletePlaylist,
    moveTrackInPlaylist,
    removeTrackAtIndexFromPlaylist,
    likedIds,
    offlineTrackIds,
    playlistDownloadProgress,
    playlistDownloadNotice,
    downloadPlaylistOffline,
    cancelPlaylistDownload,
    removePlaylistOffline,
    incomingSharedPlaylist,
    setIncomingSharedPlaylist,
    authUser,
    setAuthModalOpen,
    currentTrack,
    streamNodeStatus,
    collabPlaylists,
    collabError,
    incomingCollabPlaylist,
    makePlaylistCollaborative,
    joinIncomingCollabPlaylist,
    dismissIncomingCollabPlaylist,
    addTrackToCollab,
    removeTrackFromCollab,
    closeCollabSharing,
    leaveCollabPlaylist,
    clearCollabError,
  } = useMonolithStore();

  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [createFromLiked, setCreateFromLiked] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);

  // Inside-playlist filter search
  const [playlistSearch, setPlaylistSearch] = useState('');

  // Edit Playlist Modal state
  const [editingPlaylistId, setEditingPlaylistId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editCoverUrl, setEditCoverUrl] = useState('');

  // Import Playlist Modal State (YouTube Playlist OR Spotify Playlist / Album)
  const [showImportModal, setShowImportModal] = useState(false);
  const [importTab, setImportTab] = useState<'youtube' | 'spotify'>('youtube');
  const [importUrl, setImportUrl] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importPreview, setImportPreview] = useState<{
    playlistName: string;
    tracks: TrackItem[];
  } | null>(null);
  const [previewEditableName, setPreviewEditableName] = useState('');

  // Spotify Import State
  const [spotifyUrl, setSpotifyUrl] = useState('');
  const [isLoadingSpotify, setIsLoadingSpotify] = useState(false);
  const [spotifyError, setSpotifyError] = useState<string | null>(null);
  const [spotifyPreview, setSpotifyPreview] = useState<SpotifyImportPreviewData | null>(null);
  const [spotifyEditableName, setSpotifyEditableName] = useState('');
  const [isMatchingSpotify, setIsMatchingSpotify] = useState(false);
  const [spotifyMatchProgress, setSpotifyMatchProgress] = useState({
    done: 0,
    total: 0,
    matched: 0,
  });
  const spotifyAbortRef = React.useRef<AbortController | null>(null);

  // Share link copy feedback
  const [sharedFeedbackId, setSharedFeedbackId] = useState<string | null>(null);
  const [collabFeedbackId, setCollabFeedbackId] = useState<string | null>(null);
  const [isCollabBusy, setIsCollabBusy] = useState(false);

  // Collaborative quick-search to add tracks
  const [collabSearchQuery, setCollabSearchQuery] = useState('');
  const [collabSearchResults, setCollabSearchResults] = useState<TrackItem[]>([]);
  const [isCollabSearching, setIsCollabSearching] = useState(false);
  const [collabAddedId, setCollabAddedId] = useState<string | null>(null);

  const likedCount = Object.values(likedIds).filter(Boolean).length;

  const defaultPlaylists = [
    {
      id: 'pl-dark-frequency',
      name: 'DEEP NIGHT // FREQUENCY OVERRIDE',
      description: 'Heavy 808s, Phonk, and industrial synth basslines.',
      coverUrl: undefined as string | undefined,
      tracks: library.filter((t) => t.tags.includes('dark') || t.tags.includes('aggressive')),
      seed: 9482,
      isSystem: true,
    },
    {
      id: 'pl-ambient-void',
      name: 'NEO-TOKYO LIMINAL DRIFT',
      description: 'Hypnotic ambient soundscapes and atmospheric lo-fi beats.',
      coverUrl: undefined as string | undefined,
      tracks: library.filter((t) => t.tags.includes('atmospheric') || t.tags.includes('chill')),
      seed: 1847,
      isSystem: true,
    },
    {
      id: 'pl-kinetic-overdrive',
      name: 'HIGH VELOCITY OVERCLOCK',
      description: '130+ BPM pure techno, breakbeat, and drum & bass.',
      coverUrl: undefined as string | undefined,
      tracks: library.filter((t) => t.bpm >= 130),
      seed: 5291,
      isSystem: true,
    },
  ].filter((pl) => pl.tracks.length > 0);

  const collabById = useMemo(() => {
    const map = new Map<string, CollabPlaylistDoc>();
    collabPlaylists.forEach((docItem) => map.set(docItem.id, docItem));
    return map;
  }, [collabPlaylists]);

  const linkedCollabIds = new Set<string>();

  const userMappedPlaylists = playlists.map((pl) => {
    const collabDoc = pl.collabPlaylistId ? collabById.get(pl.collabPlaylistId) : undefined;
    if (collabDoc) {
      linkedCollabIds.add(collabDoc.id);
    }
    const resolvedTracks = collabDoc
      ? collabDoc.tracks.map((ct) => hydrateSocialTrack(ct))
      : pl.tracks;

    return {
      id: pl.id,
      name: collabDoc?.name || pl.name,
      description:
        collabDoc?.description ||
        pl.description ||
        `User Vault Collection • ${resolvedTracks.length} Tracks`,
      coverUrl: collabDoc?.coverUrl || pl.coverUrl,
      tracks: resolvedTracks,
      seed: hashString(pl.id || pl.name),
      isSystem: false,
      collabDoc: collabDoc as CollabPlaylistDoc | undefined,
      isJoinedCollab: false,
    };
  });

  const externalCollabPlaylists = collabPlaylists
    .filter((c) => !linkedCollabIds.has(c.id))
    .map((c) => ({
      id: c.id,
      name: c.name,
      description:
        c.description || `Collaborative by ${c.ownerName} • ${c.tracks.length} Tracks`,
      coverUrl: c.coverUrl,
      tracks: c.tracks.map((ct) => hydrateSocialTrack(ct)),
      seed: hashString(c.id || c.name),
      isSystem: false,
      collabDoc: c as CollabPlaylistDoc | undefined,
      isJoinedCollab: c.ownerUid !== authUser?.uid,
    }));

  const allPlaylists = [
    ...defaultPlaylists.map((d) => ({
      ...d,
      collabDoc: undefined as CollabPlaylistDoc | undefined,
      isJoinedCollab: false,
    })),
    ...userMappedPlaylists,
    ...externalCollabPlaylists,
  ];

  const activePlaylist = allPlaylists.find((p) => p.id === selectedPlaylistId);
  const editingPlaylist = allPlaylists.find((p) => p.id === editingPlaylistId);

  const filteredActiveTracks = useMemo(() => {
    if (!activePlaylist) return [];
    const q = playlistSearch.trim().toLowerCase();
    if (!q) return activePlaylist.tracks;
    return activePlaylist.tracks.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q)
    );
  }, [activePlaylist, playlistSearch]);

  const editCandidateCovers = useMemo(() => {
    if (!editingPlaylist) return [];
    const seen = new Set<string>();
    const list: { title: string; url: string }[] = [];
    for (const t of editingPlaylist.tracks) {
      if (t.coverUrl && !seen.has(t.coverUrl)) {
        seen.add(t.coverUrl);
        list.push({ title: t.title, url: t.coverUrl });
      }
    }
    return list.slice(0, 12);
  }, [editingPlaylist]);

  const handlePlayPlaylist = (tracks: TrackItem[]) => {
    if (tracks.length === 0) return;
    setQueue(tracks);
    playTrack(tracks[0], 0);
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const name = newPlaylistName.trim() || (createFromLiked ? 'Liked Vault' : 'New Playlist');
    const createdId = createPlaylist(name, createFromLiked);
    setNewPlaylistName('');
    setCreateFromLiked(false);
    setShowCreateModal(false);
    setPlaylistSearch('');
    setSelectedPlaylistId(createdId);
  };

  const handleOpenEdit = () => {
    if (!activePlaylist || activePlaylist.isSystem) return;
    const rawUserPl = playlists.find((p) => p.id === activePlaylist.id);
    setEditName(activePlaylist.name);
    setEditDesc(rawUserPl?.description || '');
    setEditCoverUrl(activePlaylist.coverUrl || '');
    setEditingPlaylistId(activePlaylist.id);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPlaylistId) return;
    const trimmedName = editName.trim() || 'Untitled Playlist';
    const targetPl = allPlaylists.find((p) => p.id === editingPlaylistId);

    if (playlists.some((p) => p.id === editingPlaylistId)) {
      updatePlaylistMeta(editingPlaylistId, {
        name: trimmedName,
        description: editDesc,
        coverUrl: editCoverUrl,
      });
    }
    if (targetPl?.collabDoc && targetPl.collabDoc.ownerUid === authUser?.uid) {
      updateCollabPlaylistMeta(targetPl.collabDoc.id, {
        name: trimmedName,
        description: editDesc,
        coverUrl: editCoverUrl,
      }).catch(() => {});
    }
    setEditingPlaylistId(null);
  };

  const handleMakeOrCopyCollab = async (playlistId: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const target = allPlaylists.find((p) => p.id === playlistId);
    if (!target || target.isSystem) return;

    setIsCollabBusy(true);
    try {
      let url: string | null = null;
      if (target.collabDoc) {
        url = `${window.location.origin}${window.location.pathname}?collab=${encodeURIComponent(
          target.collabDoc.id
        )}`;
      } else {
        url = await makePlaylistCollaborative(target.id);
      }

      if (url) {
        await navigator.clipboard.writeText(url).catch(() => {});
        setCollabFeedbackId(playlistId);
        setTimeout(() => setCollabFeedbackId(null), 2400);
      }
    } finally {
      setIsCollabBusy(false);
    }
  };

  const handleCollabTrackSearch = async (e: React.FormEvent) => {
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
          const data = await res.json();
          setCollabSearchResults(Array.isArray(data?.tracks) ? data.tracks.slice(0, 8) : []);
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
  };

  const handleImportPreview = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = importUrl.trim();
    if (!trimmed) return;

    if (!isLocalOrigin() && useMonolithStore.getState().streamNodeStatus === 'offline') {
      setImportError('Home Stream Node offline — connect your PC node to import YouTube playlists');
      return;
    }

    setIsImporting(true);
    setImportError(null);

    try {
      const res = await fetch(resolveApiUrl(`/api/music/playlist?url=${encodeURIComponent(trimmed)}`));
      const data = await res.json();

      if (!res.ok || data.error) {
        throw new Error(data.error || 'Failed to fetch playlist preview');
      }

      if (!data.tracks || data.tracks.length === 0) {
        throw new Error('Playlist contains no playable tracks or is private.');
      }

      const resolvedName = data.playlistName || 'Imported Playlist';
      setImportPreview({ playlistName: resolvedName, tracks: data.tracks });
      setPreviewEditableName(resolvedName);
    } catch (err: any) {
      console.error('[IMPORT ERROR]', err);
      setImportError(err.message || 'Error fetching playlist from YouTube.');
    } finally {
      setIsImporting(false);
    }
  };

  const handleConfirmSavePreview = () => {
    if (!importPreview || importPreview.tracks.length === 0) return;
    const finalName = previewEditableName.trim() || importPreview.playlistName;
    const createdId = addImportedPlaylist(finalName, importPreview.tracks);
    setImportUrl('');
    setImportPreview(null);
    setPreviewEditableName('');
    setShowImportModal(false);
    setPlaylistSearch('');
    setSelectedPlaylistId(createdId);
  };

  const handleLoadSpotifyPreview = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = spotifyUrl.trim();
    if (!trimmed) return;

    if (!isLocalOrigin() && useMonolithStore.getState().streamNodeStatus === 'offline') {
      setSpotifyError('Home Stream Node offline — connect your node to load Spotify tracks.');
      return;
    }

    setIsLoadingSpotify(true);
    setSpotifyError(null);
    try {
      const res = await fetch(resolveApiUrl('/api/music/import-spotify'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ url: trimmed }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.error) {
        throw new Error(data?.error || `Failed to load Spotify (${res.status})`);
      }
      if (!Array.isArray(data?.tracks) || data.tracks.length === 0) {
        throw new Error('No tracks found in this Spotify playlist or album.');
      }

      const payload: SpotifyImportPreviewData = {
        kind: data.kind === 'album' ? 'album' : 'playlist',
        spotifyId: String(data.spotifyId || ''),
        title: String(data.title || 'Spotify Import'),
        ownerOrArtist: String(data.ownerOrArtist || 'Spotify'),
        coverUrl: typeof data.coverUrl === 'string' ? data.coverUrl : undefined,
        tracks: data.tracks,
      };
      setSpotifyPreview(payload);
      setSpotifyEditableName(payload.title);
    } catch (err) {
      setSpotifyError(err instanceof Error ? err.message : 'Failed loading Spotify link.');
    } finally {
      setIsLoadingSpotify(false);
    }
  };

  const handleCancelSpotifyMatch = () => {
    spotifyAbortRef.current?.abort();
  };

  const handleMatchAndImportSpotify = async () => {
    if (!spotifyPreview || spotifyPreview.tracks.length === 0) return;

    if (!isLocalOrigin() && useMonolithStore.getState().streamNodeStatus === 'offline') {
      setSpotifyError('Home Stream Node offline — connect your node to match Spotify tracks.');
      return;
    }

    const controller = new AbortController();
    spotifyAbortRef.current = controller;
    setIsMatchingSpotify(true);
    setSpotifyError(null);

    const total = spotifyPreview.tracks.length;
    setSpotifyMatchProgress({ done: 0, total, matched: 0 });

    const matched: TrackItem[] = [];
    const seenTrackIds = new Set<string>();
    const BATCH_SIZE = 3;

    try {
      for (let i = 0; i < total; i += BATCH_SIZE) {
        if (controller.signal.aborted) break;
        const batch = spotifyPreview.tracks.slice(i, i + BATCH_SIZE);

        const batchHits = await Promise.all(
          batch.map(async (st) => {
            if (controller.signal.aborted) return null;
            const query = `${st.artist} - ${st.title}`.trim();
            try {
              const res = await fetch(
                resolveApiUrl(`/api/music/search?q=${encodeURIComponent(query)}&source=youtube`),
                { signal: controller.signal }
              );
              if (!res.ok) return null;
              const data = await res.json().catch(() => ({}));
              const candidates: TrackItem[] = Array.isArray(data?.tracks) ? data.tracks : [];
              return pickBestYouTubeMatch(st, candidates);
            } catch (err) {
              if ((err as { name?: string })?.name === 'AbortError') {
                throw err;
              }
              return null;
            }
          })
        );

        for (const hit of batchHits) {
          if (hit && !seenTrackIds.has(hit.id)) {
            seenTrackIds.add(hit.id);
            matched.push(hit);
          }
        }

        setSpotifyMatchProgress({
          done: Math.min(total, i + batch.length),
          total,
          matched: matched.length,
        });
      }

      if (controller.signal.aborted) {
        setSpotifyError(
          `Import canceled at ${matched.length} matched track(s). You can retry or return back.`
        );
        return;
      }

      if (matched.length === 0) {
        setSpotifyError('Could not find YouTube Audio matches for any tracks in this Spotify link.');
        return;
      }

      const finalName = spotifyEditableName.trim() || spotifyPreview.title;
      const newId = addImportedPlaylist(finalName, matched, {
        coverUrl: spotifyPreview.coverUrl,
        description: `Imported from Spotify ${spotifyPreview.kind} • ${spotifyPreview.ownerOrArtist} (${matched.length}/${total} matched)`,
      });

      setSpotifyUrl('');
      setSpotifyPreview(null);
      setSpotifyEditableName('');
      setSpotifyMatchProgress({ done: 0, total: 0, matched: 0 });
      setShowImportModal(false);
      setPlaylistSearch('');
      setSelectedPlaylistId(newId);
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        setSpotifyError('Spotify matching canceled.');
      } else {
        setSpotifyError(err instanceof Error ? err.message : 'Spotify import failed.');
      }
    } finally {
      if (spotifyAbortRef.current === controller) {
        spotifyAbortRef.current = null;
      }
      setIsMatchingSpotify(false);
    }
  };

  const handleSharePlaylist = async (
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
  };

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-8 select-none">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-[var(--border-subtle)] gap-4">
        <div>
          <h2 className="font-display font-black text-xl sm:text-2xl tracking-tight text-white flex items-center gap-2">
            <ListMusic className="w-5 h-5 text-[var(--accent)]" />
            <span>CURATED PLAYLISTS &amp; COLLECTIONS</span>
          </h2>
          <p className="text-xs text-white/40 font-mono">
            Structured thematic sets for flow states, offline caching &amp; live collaboration
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={() => {
              setImportError(null);
              setImportPreview(null);
              setSpotifyError(null);
              setSpotifyPreview(null);
              setShowImportModal(true);
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--surface-2)] hover:bg-white/[0.12] text-white border border-[var(--border-subtle)] hover:border-[var(--border-active)] font-semibold text-xs active:scale-95 transition-all shadow-sm"
            title="Import YouTube or Spotify playlist / album"
          >
            <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>Import YT / Spotify</span>
          </button>

          <button
            onClick={() => setShowCreateModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)]"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Playlist</span>
          </button>

          {selectedPlaylistId && (
            <button
              onClick={() => {
                setSelectedPlaylistId(null);
                setPlaylistSearch('');
                setCollabSearchResults([]);
              }}
              className="text-xs font-mono text-white/60 hover:text-white px-3 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.05] border border-[var(--border-subtle)] hover:bg-white/[0.1] transition-colors"
            >
              ← Back to All
            </button>
          )}
        </div>
      </div>

      {/* Collaborative Error / Permission Notice Banner */}
      {collabError && (
        <div className="flex items-start justify-between gap-3 p-3.5 rounded-[var(--radius-md)] bg-amber-500/10 border border-amber-400/35 text-xs font-mono text-amber-200">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
            <span>{collabError}</span>
          </div>
          <button
            type="button"
            onClick={clearCollabError}
            className="text-amber-200/70 hover:text-white shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Incoming Collaborative Playlist Invite Banner */}
      <AnimatePresence>
        {incomingCollabPlaylist && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            className="p-5 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-[var(--glow-shadow)] space-y-4"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-widest text-[var(--accent)]">
                  <Users className="w-3.5 h-3.5" />
                  <span>Collaborative Playlist Invite • By {incomingCollabPlaylist.ownerName}</span>
                </div>
                <h3 className="font-display font-black text-lg text-white">
                  {incomingCollabPlaylist.name}
                </h3>
                <p className="text-xs font-mono text-white/45">
                  {incomingCollabPlaylist.tracks.length} tracks • {incomingCollabPlaylist.memberUids.length} collaborator(s)
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {!authUser ? (
                  <button
                    type="button"
                    onClick={() => setAuthModalOpen(true)}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)]"
                  >
                    <Cloud className="w-3.5 h-3.5" />
                    <span>Sign In to Join Playlist</span>
                  </button>
                ) : incomingCollabPlaylist.memberUids.includes(authUser.uid) ? (
                  <button
                    type="button"
                    onClick={() => {
                      const matched = allPlaylists.find(
                        (p) => p.collabDoc?.id === incomingCollabPlaylist.id
                      );
                      setSelectedPlaylistId(matched?.id || incomingCollabPlaylist.id);
                      dismissIncomingCollabPlaylist();
                    }}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)]"
                  >
                    <Users className="w-3.5 h-3.5" />
                    <span>Open Collaborative Playlist</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={async () => {
                      const targetCollabId = incomingCollabPlaylist.id;
                      await joinIncomingCollabPlaylist();
                      setSelectedPlaylistId(targetCollabId);
                    }}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)]"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Join Collaborative Playlist</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={dismissIncomingCollabPlaylist}
                  className="p-2 rounded-[var(--radius-sm)] text-white/45 hover:text-white hover:bg-white/[0.06]"
                  aria-label="Dismiss collaborative invite"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {incomingCollabPlaylist.tracks.length > 0 && (
              <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                {incomingCollabPlaylist.tracks.slice(0, 12).map((ct, idx) => (
                  <div
                    key={`inc-collab-${ct.id}-${idx}`}
                    className="flex items-center justify-between px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-black/30 border border-[var(--border-subtle)] text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono text-[10px] text-[var(--accent)] w-5 shrink-0">
                        {idx + 1}
                      </span>
                      <span className="font-semibold text-white truncate">{ct.title}</span>
                      <span className="text-white/45 truncate">— {ct.artist}</span>
                    </div>
                    <span className="text-[10px] font-mono text-[var(--accent)] shrink-0 ml-2">
                      Added by {ct.addedByName}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Playlist Detail or Grid */}
      {activePlaylist ? (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6 p-5 sm:p-6 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-5 sm:gap-6 w-full">
              <CoverArt
                seed={activePlaylist.seed}
                coverUrl={activePlaylist.coverUrl}
                size={140}
                className="rounded-[var(--radius-md)] shrink-0"
              />
              <div className="space-y-2 min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[10px] font-mono tracking-widest text-white/40 uppercase">
                    {activePlaylist.isSystem
                      ? 'CURATED ARCHIVE'
                      : activePlaylist.collabDoc
                      ? 'COLLABORATIVE PLAYLIST'
                      : 'USER VAULT PLAYLIST'}
                  </span>
                  {activePlaylist.collabDoc && (
                    <span className="px-2 py-0.5 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] font-mono text-[9px] font-bold">
                      COLLAB · {activePlaylist.collabDoc.memberUids.length} MEMBERS
                    </span>
                  )}
                </div>
                <h3 className="font-display font-extrabold text-xl sm:text-2xl text-white break-words">
                  {activePlaylist.name}
                </h3>
                <p className="text-xs text-white/60 max-w-xl">
                  {activePlaylist.description}
                  {activePlaylist.collabDoc
                    ? ` • Host: ${activePlaylist.collabDoc.ownerName}`
                    : ''}
                </p>

                <div className="pt-2 flex flex-wrap items-center gap-2 sm:gap-2.5">
                  <button
                    onClick={() => handlePlayPlaylist(activePlaylist.tracks)}
                    disabled={activePlaylist.tracks.length === 0}
                    className="flex items-center gap-2 px-4 sm:px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:scale-105 active:scale-95 transition-transform disabled:opacity-40 shadow-[var(--glow-shadow)]"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>Play All ({activePlaylist.tracks.length})</span>
                  </button>

                  {(() => {
                    const streamTracks = activePlaylist.tracks.filter((t) => Boolean(t.streamUrl));
                    if (streamTracks.length === 0) return null;
                    const cachedCount = streamTracks.filter((t) =>
                      offlineTrackIds.includes(t.id)
                    ).length;
                    const allCached = cachedCount === streamTracks.length;
                    const prog = playlistDownloadProgress[activePlaylist.id];
                    const notice = playlistDownloadNotice[activePlaylist.id];

                    return (
                      <>
                        {prog ? (
                          <div className="flex items-center gap-1.5">
                            <div className="flex items-center gap-2 px-3.5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-xs font-mono text-[var(--accent)]">
                              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                              <span>
                                Downloading {prog.completed}/{prog.total}
                                {prog.failed > 0 ? ` (${prog.failed} err)` : ''}...
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => cancelPlaylistDownload(activePlaylist.id)}
                              className="flex items-center gap-1 px-3 py-2 rounded-[var(--radius-md)] bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-200 font-mono text-xs transition-colors"
                              title="Cancel batch download"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>Cancel</span>
                            </button>
                          </div>
                        ) : allCached ? (
                          <button
                            type="button"
                            onClick={() =>
                              removePlaylistOffline(activePlaylist.id, activePlaylist.tracks)
                            }
                            className="flex items-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-white/[0.06] hover:bg-rose-500/15 text-white hover:text-rose-200 font-semibold text-xs border border-[var(--border-active)] hover:border-rose-400/40 transition-all"
                            title="Remove all offline files of this playlist from IndexedDB"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                            <span>Remove Offline ({cachedCount})</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              downloadPlaylistOffline(activePlaylist.id, activePlaylist.tracks)
                            }
                            className="flex items-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] hover:bg-white/[0.12] text-white font-semibold text-xs border border-[var(--border-subtle)] hover:border-[var(--border-active)] active:scale-95 transition-all"
                          >
                            <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
                            <span>
                              Download Playlist Offline ({cachedCount}/{streamTracks.length})
                            </span>
                          </button>
                        )}

                        {notice && (
                          <span
                            className={`text-[11px] font-mono px-2.5 py-1 rounded-[var(--radius-sm)] border ${
                              notice.isError
                                ? 'bg-amber-500/10 border-amber-400/35 text-amber-200'
                                : 'bg-[var(--accent)]/15 border-[var(--border-active)] text-[var(--accent)]'
                            }`}
                          >
                            {notice.message}
                          </span>
                        )}
                      </>
                    );
                  })()}

                  {activePlaylist.tracks.length > 0 && (
                    <button
                      type="button"
                      onClick={(e) => handleSharePlaylist(activePlaylist, e)}
                      className="flex items-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] hover:bg-white/[0.12] text-white border border-[var(--border-subtle)] hover:border-[var(--border-active)] font-semibold text-xs transition-all"
                      title="Create Shareable Playlist Link"
                    >
                      {sharedFeedbackId === activePlaylist.id ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                          <span className="text-[var(--accent)]">Copied!</span>
                        </>
                      ) : (
                        <>
                          <Share2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                          <span>Share</span>
                        </>
                      )}
                    </button>
                  )}

                  {!activePlaylist.isSystem && (
                    <>
                      <button
                        type="button"
                        disabled={isCollabBusy}
                        onClick={(e) => handleMakeOrCopyCollab(activePlaylist.id, e)}
                        className="flex items-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] hover:bg-white/[0.12] text-white border border-[var(--border-active)] font-semibold text-xs transition-all disabled:opacity-50"
                        title={
                          activePlaylist.collabDoc
                            ? 'Copy Collaborative Invite Link'
                            : 'Convert to real-time Collaborative Playlist'
                        }
                      >
                        {collabFeedbackId === activePlaylist.id ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                            <span className="text-[var(--accent)]">Collab Link Copied!</span>
                          </>
                        ) : (
                          <>
                            <Users className="w-3.5 h-3.5 text-[var(--accent)]" />
                            <span>
                              {activePlaylist.collabDoc
                                ? 'Share Collab Link'
                                : 'Make Collaborative'}
                            </span>
                          </>
                        )}
                      </button>

                      {(!activePlaylist.collabDoc ||
                        activePlaylist.collabDoc.ownerUid === authUser?.uid) && (
                        <button
                          type="button"
                          onClick={handleOpenEdit}
                          className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] hover:bg-white/[0.1] text-white/75 hover:text-white text-xs font-mono border border-[var(--border-subtle)] transition-colors"
                          title="Rename, describe & set playlist cover"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Edit</span>
                        </button>
                      )}

                      {activePlaylist.collabDoc ? (
                        activePlaylist.collabDoc.ownerUid === authUser?.uid ? (
                          <button
                            type="button"
                            onClick={() => closeCollabSharing(activePlaylist.collabDoc!.id)}
                            className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-rose-500/15 text-white/70 hover:text-rose-200 text-xs font-mono border border-[var(--border-subtle)] transition-colors"
                            title="Close collaborative access (keeps local tracks)"
                          >
                            <Lock className="w-3.5 h-3.5" />
                            <span>Close Collab</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={async () => {
                              await leaveCollabPlaylist(activePlaylist.collabDoc!.id);
                              setSelectedPlaylistId(null);
                            }}
                            className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-rose-500/15 text-white/70 hover:text-rose-200 text-xs font-mono border border-[var(--border-subtle)] transition-colors"
                            title="Leave collaborative playlist"
                          >
                            <LogOut className="w-3.5 h-3.5" />
                            <span>Leave Collab</span>
                          </button>
                        )
                      ) : (
                        <button
                          onClick={() => {
                            deletePlaylist(activePlaylist.id);
                            setSelectedPlaylistId(null);
                            setPlaylistSearch('');
                          }}
                          className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-rose-500/15 text-white/60 hover:text-rose-200 text-xs font-mono border border-[var(--border-subtle)] transition-colors"
                          title="Delete this playlist"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Delete</span>
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Search & Filter inside Active Playlist */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-3.5 h-3.5 text-white/40 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={playlistSearch}
                onChange={(e) => setPlaylistSearch(e.target.value)}
                placeholder="Search title or artist inside this playlist..."
                className="w-full pl-9 pr-8 py-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white placeholder-white/35 focus:outline-none font-mono"
              />
              {playlistSearch && (
                <button
                  type="button"
                  onClick={() => setPlaylistSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-white/40 hover:text-white"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {!activePlaylist.isSystem && (
              <div className="text-[11px] font-mono text-white/40">
                {playlistSearch.trim()
                  ? `Showing ${filteredActiveTracks.length} of ${activePlaylist.tracks.length} tracks`
                  : 'Drag rows or use arrows to reorder tracks'}
              </div>
            )}
          </div>

          {/* Collaborative Quick Add Bar & Live Sync Tracklist */}
          {activePlaylist.collabDoc && (
            <div className="p-4 rounded-[var(--radius-md)] bg-[var(--bg-surface)] border border-[var(--border-active)] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-mono text-white/75 flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>Add Tracks Collaboratively (Live Firestore Sync)</span>
                </span>
                {currentTrack && currentTrack.streamUrl && (
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await addTrackToCollab(
                        activePlaylist.collabDoc!.id,
                        currentTrack
                      );
                      if (ok) {
                        setCollabAddedId(currentTrack.id);
                        setTimeout(() => setCollabAddedId(null), 1600);
                      }
                    }}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)]"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>
                      {collabAddedId === currentTrack.id
                        ? 'Added Current Track!'
                        : 'Add Playing Track'}
                    </span>
                  </button>
                )}
              </div>

              <form onSubmit={handleCollabTrackSearch} className="flex gap-2">
                <input
                  type="text"
                  value={collabSearchQuery}
                  onChange={(e) => setCollabSearchQuery(e.target.value)}
                  placeholder="Search a song to add to this collaborative playlist..."
                  className="flex-1 px-3 py-2 rounded-[var(--radius-sm)] bg-black/55 border border-[var(--border-subtle)] focus:border-[var(--border-active)] text-xs font-mono text-white placeholder-white/35 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={isCollabSearching || !collabSearchQuery.trim()}
                  className="px-3.5 py-2 rounded-[var(--radius-sm)] bg-white/[0.08] hover:bg-white/[0.14] border border-[var(--border-subtle)] text-xs font-mono text-white disabled:opacity-50"
                >
                  {isCollabSearching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Find'}
                </button>
              </form>

              {collabSearchResults.length > 0 && (
                <div className="max-h-44 overflow-y-auto rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] divide-y divide-white/[0.05]">
                  {collabSearchResults.map((rt) => (
                    <div
                      key={`collab-res-${rt.id}`}
                      className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-white font-semibold truncate">{rt.title}</div>
                        <div className="text-[10px] font-mono text-white/45 truncate">
                          {rt.artist}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          const ok = await addTrackToCollab(activePlaylist.collabDoc!.id, rt);
                          if (ok) {
                            setCollabAddedId(rt.id);
                            setTimeout(() => setCollabAddedId(null), 1600);
                          }
                        }}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-[10px] font-mono font-bold shrink-0"
                      >
                        {collabAddedId === rt.id ? (
                          <>
                            <Check className="w-3 h-3" />
                            <span>Added</span>
                          </>
                        ) : (
                          <>
                            <Plus className="w-3 h-3" />
                            <span>Add</span>
                          </>
                        )}
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Contributor Attribution List */}
              {activePlaylist.collabDoc.tracks.length > 0 && (
                <div className="pt-2 border-t border-[var(--border-subtle)] space-y-1.5">
                  <div className="text-[10px] font-mono uppercase tracking-widest text-white/45">
                    Collaborator Log ({activePlaylist.collabDoc.tracks.length} tracks)
                  </div>
                  <div className="max-h-60 overflow-y-auto space-y-1 pr-1">
                    {activePlaylist.collabDoc.tracks.map((ct: CollabPlaylistTrack, idx: number) => {
                      const canDel =
                        activePlaylist.collabDoc!.ownerUid === authUser?.uid ||
                        ct.addedByUid === authUser?.uid;
                      return (
                        <div
                          key={`collab-row-${ct.id}-${idx}`}
                          onClick={() => {
                            setQueue(activePlaylist.tracks);
                            playTrack(activePlaylist.tracks[idx], idx);
                          }}
                          className="flex items-center justify-between gap-2 px-3 py-2 rounded-[var(--radius-sm)] bg-black/35 hover:bg-white/[0.06] border border-[var(--border-subtle)] text-xs cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <span className="font-mono text-[10px] text-white/40 w-5 shrink-0">
                              {idx + 1}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="font-semibold text-white truncate">{ct.title}</div>
                              <div className="flex items-center gap-2 text-[10px] font-mono text-white/45 truncate">
                                <span className="truncate">{ct.artist}</span>
                                <span>•</span>
                                <span className="text-[var(--accent)] shrink-0">
                                  Added by {ct.addedByName}
                                </span>
                              </div>
                            </div>
                          </div>

                          {canDel && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                removeTrackFromCollab(activePlaylist.collabDoc!.id, idx);
                              }}
                              className="p-1.5 rounded text-white/40 hover:text-rose-300 hover:bg-rose-500/15 shrink-0"
                              title="Remove track from collaborative playlist"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          <TrackTable
            tracks={filteredActiveTracks}
            title="Playlist Tracks"
            playlistReorder={
              !activePlaylist.isSystem &&
              !activePlaylist.collabDoc &&
              !playlistSearch.trim()
                ? {
                    canMove: true,
                    onMove: (from, to) => moveTrackInPlaylist(activePlaylist.id, from, to),
                    onRemoveAt: (idx) => removeTrackAtIndexFromPlaylist(activePlaylist.id, idx),
                  }
                : undefined
            }
          />
        </div>
      ) : allPlaylists.length === 0 ? (
        <div className="py-16 px-6 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-center space-y-2">
          <ListMusic className="w-8 h-8 text-white/25 mx-auto" />
          <p className="font-display font-bold text-sm text-white/80">
            No playlists in your vault yet
          </p>
          <p className="font-mono text-xs text-white/40 max-w-md mx-auto">
            Create a custom playlist, save tracks from Discover, or import any YouTube / YouTube Music playlist.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {allPlaylists.map((pl) => {
            const streamTracks = pl.tracks.filter((t) => Boolean(t.streamUrl));
            const cachedCount = streamTracks.filter((t) =>
              offlineTrackIds.includes(t.id)
            ).length;
            const allCached = streamTracks.length > 0 && cachedCount === streamTracks.length;
            const prog = playlistDownloadProgress[pl.id];
            const notice = playlistDownloadNotice[pl.id];

            return (
              <motion.div
                key={pl.id}
                whileHover={{ y: -4 }}
                onClick={() => {
                  setPlaylistSearch('');
                  setSelectedPlaylistId(pl.id);
                }}
                className="group flex flex-col justify-between p-5 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-all shadow-xl relative"
              >
                <div className="space-y-4">
                  <div className="relative aspect-square w-full rounded-[var(--radius-md)] overflow-hidden">
                    <CoverArt
                      seed={pl.seed}
                      coverUrl={pl.coverUrl}
                      size={300}
                      className="w-full h-full"
                    />
                    <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handlePlayPlaylist(pl.tracks);
                        }}
                        className="w-12 h-12 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shadow-[var(--glow-shadow)] hover:scale-110 transition-transform"
                      >
                        <Play className="w-5 h-5 fill-current ml-0.5" />
                      </button>
                    </div>

                    {!pl.isSystem && !pl.collabDoc && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          deletePlaylist(pl.id);
                        }}
                        className="absolute top-2.5 right-2.5 p-2 rounded-[var(--radius-sm)] bg-black/70 hover:bg-black text-white/50 hover:text-white transition-colors z-20"
                        title="Delete Playlist"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}

                    {pl.collabDoc && (
                      <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] font-mono text-[9px] font-bold shadow-[var(--glow-shadow)] z-20">
                        COLLAB · {pl.collabDoc.memberUids.length}
                      </span>
                    )}
                  </div>

                  <div>
                    <h3 className="font-display font-bold text-sm text-white group-hover:underline truncate">
                      {pl.name}
                    </h3>
                    <p className="text-[11px] text-white/50 line-clamp-2 mt-1">
                      {pl.description}
                    </p>
                  </div>
                </div>

                <div className="pt-3 mt-3 border-t border-white/[0.06] space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-mono text-white/40">
                    <span>{pl.tracks.length} tracks</span>
                    <span
                      className={`uppercase text-[9px] px-1.5 py-0.5 rounded ${
                        pl.collabDoc
                          ? 'bg-[var(--accent)]/20 text-[var(--accent)] font-bold'
                          : 'bg-white/[0.04]'
                      }`}
                    >
                      {pl.collabDoc ? 'COLLAB' : pl.isSystem ? 'System' : 'Vault'}
                    </span>
                  </div>

                  {/* Card-Level Batch Offline Download / Cancel / Remove */}
                  {streamTracks.length > 0 && (
                    <div
                      className="flex items-center gap-1.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {prog ? (
                        <>
                          <div className="flex-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-[10px] font-mono text-[var(--accent)] flex items-center gap-1.5 truncate">
                            <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                            <span className="truncate">
                              {prog.completed}/{prog.total}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => cancelPlaylistDownload(pl.id)}
                            className="px-2 py-1.5 rounded-[var(--radius-sm)] bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-[10px] font-mono text-rose-200 shrink-0"
                          >
                            Cancel
                          </button>
                        </>
                      ) : allCached ? (
                        <button
                          type="button"
                          onClick={() => removePlaylistOffline(pl.id, pl.tracks)}
                          className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)]/15 hover:bg-rose-500/15 border border-[var(--border-active)] hover:border-rose-400/40 text-[10px] font-mono text-[var(--accent)] hover:text-rose-200 transition-colors"
                        >
                          <CheckCircle2 className="w-3 h-3" />
                          <span>Offline Saved • Remove</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => downloadPlaylistOffline(pl.id, pl.tracks)}
                          className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--surface-2)] hover:bg-white/[0.1] border border-[var(--border-subtle)] text-[10px] font-mono text-white/80 hover:text-white transition-colors"
                        >
                          <Download className="w-3 h-3 text-[var(--accent)]" />
                          <span>
                            Download Offline ({cachedCount}/{streamTracks.length})
                          </span>
                        </button>
                      )}
                    </div>
                  )}

                  {notice && (
                    <div className="text-[10px] font-mono text-[var(--accent)] truncate">
                      {notice.message}
                    </div>
                  )}
                </div>
              </motion.div>
            );
          })}
        </div>
      )}

      {/* Modal: Create New Playlist */}
      <AnimatePresence>
        {showCreateModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="w-full max-w-md p-6 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-[var(--glow-shadow)] space-y-5"
            >
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
                <div className="flex items-center gap-2">
                  <ListMusic className="w-4 h-4 text-[var(--accent)]" />
                  <h3 className="font-display font-bold text-base text-white">
                    Create New Playlist
                  </h3>
                </div>
                <button
                  onClick={() => setShowCreateModal(false)}
                  className="p-1 rounded-lg text-white/50 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleCreateSubmit} className="space-y-4">
                <div>
                  <label className="block text-xs font-mono uppercase tracking-wider text-white/60 mb-1.5">
                    Playlist Title
                  </label>
                  <input
                    type="text"
                    value={newPlaylistName}
                    onChange={(e) => setNewPlaylistName(e.target.value)}
                    placeholder="e.g. Midnight Drift // Session 01"
                    autoFocus
                    className="w-full px-3.5 py-2.5 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-sm text-white placeholder-white/30 focus:outline-none transition-colors"
                  />
                </div>

                <div className="p-3 rounded-[var(--radius-md)] bg-white/[0.02] border border-[var(--border-subtle)]">
                  <label className="flex items-center gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={createFromLiked}
                      onChange={(e) => setCreateFromLiked(e.target.checked)}
                      className="accent-[var(--accent)] w-4 h-4 rounded cursor-pointer"
                    />
                    <div className="text-xs">
                      <div className="font-semibold text-white flex items-center gap-1.5">
                        <Heart className="w-3.5 h-3.5 fill-current text-[var(--accent)]" />
                        <span>Populate from Liked Vault</span>
                      </div>
                      <div className="text-[11px] text-white/50 font-mono mt-0.5">
                        Imports all {likedCount} currently liked tracks
                      </div>
                    </div>
                  </label>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowCreateModal(false)}
                    className="px-4 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)]"
                  >
                    Create Playlist
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Modal: Edit Playlist Meta (Name, Description, Custom Cover) */}
      <AnimatePresence>
        {editingPlaylistId && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="w-full max-w-lg p-6 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-[var(--glow-shadow)] space-y-5 max-h-[88dvh] overflow-y-auto"
            >
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
                <div className="flex items-center gap-2">
                  <Pencil className="w-4 h-4 text-[var(--accent)]" />
                  <h3 className="font-display font-bold text-base text-white">
                    Edit Playlist Details
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingPlaylistId(null)}
                  className="p-1 rounded-lg text-white/50 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleSaveEdit} className="space-y-4">
                <div>
                  <label className="block text-[10px] font-mono uppercase tracking-wider text-white/60 mb-1">
                    Playlist Title
                  </label>
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    required
                    className="w-full px-3.5 py-2 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-sm text-white focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-mono uppercase tracking-wider text-white/60 mb-1">
                    Description
                  </label>
                  <textarea
                    rows={2}
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                    placeholder="Notes, mood, BPM range, or session info..."
                    className="w-full px-3.5 py-2 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white placeholder-white/30 focus:outline-none resize-none"
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-[10px] font-mono uppercase tracking-wider text-white/60 flex items-center gap-1.5">
                      <ImageIcon className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>Custom Cover URL</span>
                    </label>
                    {editCoverUrl && (
                      <button
                        type="button"
                        onClick={() => setEditCoverUrl('')}
                        className="text-[10px] font-mono text-white/45 hover:text-white underline"
                      >
                        Reset to Procedural
                      </button>
                    )}
                  </div>
                  <input
                    type="url"
                    value={editCoverUrl}
                    onChange={(e) => setEditCoverUrl(e.target.value)}
                    placeholder="https://... (or pick track artwork below)"
                    className="w-full px-3.5 py-2 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white placeholder-white/30 focus:outline-none font-mono"
                  />

                  {editCandidateCovers.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      <div className="text-[10px] font-mono text-white/40">
                        Or choose artwork from tracks inside this playlist:
                      </div>
                      <div className="grid grid-cols-6 gap-2">
                        {editCandidateCovers.map((c) => {
                          const selected = editCoverUrl === c.url;
                          return (
                            <button
                              key={c.url}
                              type="button"
                              onClick={() => setEditCoverUrl(c.url)}
                              title={c.title}
                              className={`relative aspect-square rounded-[var(--radius-sm)] overflow-hidden border transition-all ${
                                selected
                                  ? 'border-[var(--accent)] ring-2 ring-[var(--accent)] scale-95'
                                  : 'border-[var(--border-subtle)] opacity-75 hover:opacity-100'
                              }`}
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={c.url}
                                alt={c.title}
                                className="w-full h-full object-cover"
                              />
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
                  <button
                    type="button"
                    onClick={() => setEditingPlaylistId(null)}
                    className="px-4 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs hover:opacity-90 shadow-[var(--glow-shadow)]"
                  >
                    Save Changes
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Incoming Shared Playlist Banner Card */}
      <AnimatePresence>
        {incomingSharedPlaylist && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            className="p-5 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-[var(--glow-shadow)] space-y-4"
          >
            {(() => {
              const hydrated = hydrateSnapshotTracks(incomingSharedPlaylist);
              return (
                <>
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-widest text-[var(--accent)]">
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>Shared Playlist Snapshot</span>
                      </div>
                      <h3 className="font-display font-black text-lg text-white">
                        {incomingSharedPlaylist.name}
                      </h3>
                      <p className="text-xs font-mono text-white/45">
                        {hydrated.length} playable tracks included
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handlePlayPlaylist(hydrated)}
                        disabled={hydrated.length === 0}
                        className="flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)]"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>Play All</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          const newId = addImportedPlaylist(incomingSharedPlaylist.name, hydrated);
                          setIncomingSharedPlaylist(null);
                          setSelectedPlaylistId(newId);
                        }}
                        className="flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] hover:bg-white/[0.12] border border-[var(--border-active)] text-white font-semibold text-xs"
                      >
                        <Plus className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>Save to My Playlists</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setIncomingSharedPlaylist(null)}
                        className="p-2 rounded-[var(--radius-sm)] text-white/45 hover:text-white hover:bg-white/[0.06]"
                        aria-label="Dismiss shared playlist"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <div className="max-h-56 overflow-y-auto space-y-1 pr-1">
                    {hydrated.map((t, idx) => (
                      <div
                        key={`shared-${t.id}-${idx}`}
                        className="flex items-center justify-between px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-black/30 border border-[var(--border-subtle)] text-xs"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="font-mono text-[10px] text-[var(--accent)] w-5 shrink-0">
                            {idx + 1}
                          </span>
                          <span className="font-semibold text-white truncate">{t.title}</span>
                          <span className="text-white/45 truncate">— {t.artist}</span>
                        </div>
                        {t.duration > 0 && (
                          <span className="font-mono text-[10px] text-white/40 shrink-0 ml-2">
                            {formatTime(t.duration)}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              );
            })()}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Modal: Import YouTube / Spotify Playlist & Album */}
      <AnimatePresence>
        {showImportModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="w-full max-w-lg p-6 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-[var(--glow-shadow)] space-y-5 max-h-[86dvh] flex flex-col"
            >
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3 shrink-0">
                <div className="flex items-center gap-2">
                  {importTab === 'spotify' ? (
                    <Disc3 className="w-4 h-4 text-[var(--accent)]" />
                  ) : (
                    <Download className="w-4 h-4 text-[var(--accent)]" />
                  )}
                  <h3 className="font-display font-bold text-base text-white">
                    {importTab === 'spotify'
                      ? spotifyPreview
                        ? 'Preview Spotify Import'
                        : 'Import from Spotify'
                      : importPreview
                      ? 'Preview Imported Playlist'
                      : 'Import YouTube Playlist'}
                  </h3>
                </div>
                <button
                  onClick={() => {
                    if (!isImporting && !isLoadingSpotify && !isMatchingSpotify) {
                      setShowImportModal(false);
                      setImportPreview(null);
                      setSpotifyPreview(null);
                    }
                  }}
                  disabled={isImporting || isLoadingSpotify || isMatchingSpotify}
                  className="p-1 rounded-lg text-white/50 hover:text-white disabled:opacity-30"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Source Tabs: YouTube Playlist vs Spotify Playlist / Album */}
              <div className="flex p-1 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] shrink-0">
                <button
                  type="button"
                  disabled={isImporting || isLoadingSpotify || isMatchingSpotify}
                  onClick={() => {
                    setImportTab('youtube');
                    setImportError(null);
                    setSpotifyError(null);
                  }}
                  className={`flex-1 py-1.5 rounded-[var(--radius-sm)] text-xs font-mono transition-colors disabled:opacity-50 ${
                    importTab === 'youtube'
                      ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                      : 'text-white/55 hover:text-white'
                  }`}
                >
                  YouTube Playlist
                </button>
                <button
                  type="button"
                  disabled={isImporting || isLoadingSpotify || isMatchingSpotify}
                  onClick={() => {
                    setImportTab('spotify');
                    setImportError(null);
                    setSpotifyError(null);
                  }}
                  className={`flex-1 py-1.5 rounded-[var(--radius-sm)] text-xs font-mono transition-colors disabled:opacity-50 ${
                    importTab === 'spotify'
                      ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                      : 'text-white/55 hover:text-white'
                  }`}
                >
                  Spotify Playlist / Album
                </button>
              </div>

              {importTab === 'youtube' ? (
                !importPreview ? (
                  <form onSubmit={handleImportPreview} className="space-y-4">
                    <div>
                      <label className="block text-xs font-mono uppercase tracking-wider text-white/60 mb-1.5">
                        Playlist URL or List ID
                      </label>
                      <input
                        type="text"
                        value={importUrl}
                        onChange={(e) => setImportUrl(e.target.value)}
                        placeholder="https://music.youtube.com/playlist?list=..."
                        autoFocus
                        disabled={isImporting}
                        className="w-full px-3.5 py-2.5 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-sm text-white placeholder-white/30 focus:outline-none transition-colors disabled:opacity-50"
                      />
                      <p className="text-[10px] text-white/40 font-mono mt-1.5">
                        Fetches tracklist preview first so you can review &amp; rename before saving.
                      </p>
                    </div>

                    {importError && (
                      <div className="p-3 rounded-[var(--radius-md)] bg-rose-500/10 border border-rose-500/30 flex items-start gap-2.5 text-xs text-rose-300">
                        <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                        <span>{importError}</span>
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => setShowImportModal(false)}
                        disabled={isImporting}
                        className="px-4 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white transition-colors disabled:opacity-40"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={isImporting || !importUrl.trim()}
                        className="flex items-center gap-2 px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)] disabled:opacity-50 disabled:pointer-events-none"
                      >
                        {isImporting ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Fetching Tracklist...</span>
                          </>
                        ) : (
                          <>
                            <Download className="w-3.5 h-3.5" />
                            <span>Fetch Preview</span>
                          </>
                        )}
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="flex flex-col flex-1 min-h-0 space-y-4">
                    <div>
                      <label className="block text-[10px] font-mono uppercase tracking-wider text-white/55 mb-1">
                        Playlist Title ({importPreview.tracks.length} tracks)
                      </label>
                      <input
                        type="text"
                        value={previewEditableName}
                        onChange={(e) => setPreviewEditableName(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-sm text-white focus:outline-none"
                      />
                    </div>

                    <div className="flex-1 min-h-0 max-h-64 overflow-y-auto space-y-1.5 pr-1">
                      {importPreview.tracks.map((t, idx) => (
                        <div
                          key={`prev-${t.id}-${idx}`}
                          className="flex items-center gap-2.5 p-2 rounded-[var(--radius-sm)] bg-[var(--surface-2)] border border-[var(--border-subtle)]"
                        >
                          <span className="font-mono text-[10px] text-[var(--accent)] w-5 shrink-0">
                            {idx + 1}
                          </span>
                          <CoverArt
                            seed={t.coverSeed}
                            coverUrl={t.coverUrl}
                            size={30}
                            className="rounded-[var(--radius-sm)] shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-semibold text-white truncate">{t.title}</div>
                            <div className="text-[10px] text-white/45 truncate">{t.artist}</div>
                          </div>
                          {t.duration > 0 && (
                            <span className="font-mono text-[10px] text-white/40 shrink-0">
                              {formatTime(t.duration)}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)] shrink-0">
                      <button
                        type="button"
                        onClick={() => setImportPreview(null)}
                        className="px-3.5 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white transition-colors"
                      >
                        ← Back
                      </button>
                      <button
                        type="button"
                        onClick={handleConfirmSavePreview}
                        className="flex items-center gap-2 px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)]"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Save Playlist ({importPreview.tracks.length} Tracks)</span>
                      </button>
                    </div>
                  </div>
                )
              ) : !spotifyPreview ? (
                <form onSubmit={handleLoadSpotifyPreview} className="space-y-4">
                  <div>
                    <label className="block text-xs font-mono uppercase tracking-wider text-white/60 mb-1.5">
                      Public Spotify Playlist or Album Link
                    </label>
                    <input
                      type="text"
                      value={spotifyUrl}
                      onChange={(e) => setSpotifyUrl(e.target.value)}
                      placeholder="https://open.spotify.com/playlist/..."
                      autoFocus
                      disabled={isLoadingSpotify}
                      className="w-full px-3.5 py-2.5 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-sm text-white placeholder-white/30 focus:outline-none transition-colors disabled:opacity-50"
                    />
                    <p className="text-[10px] text-white/40 font-mono mt-1.5">
                      No Spotify API keys required. Parses up to 100 tracks cleanly and matches YouTube Audio automatically.
                    </p>
                  </div>

                  {spotifyError && (
                    <div className="p-3 rounded-[var(--radius-md)] bg-rose-500/10 border border-rose-500/30 flex items-start gap-2.5 text-xs text-rose-300">
                      <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                      <span>{spotifyError}</span>
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setShowImportModal(false)}
                      disabled={isLoadingSpotify}
                      className="px-4 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white transition-colors disabled:opacity-40"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={isLoadingSpotify || !spotifyUrl.trim()}
                      className="flex items-center gap-2 px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)] disabled:opacity-50 disabled:pointer-events-none"
                    >
                      {isLoadingSpotify ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Loading Spotify...</span>
                        </>
                      ) : (
                        <>
                          <Disc3 className="w-3.5 h-3.5" />
                          <span>Load Spotify Tracks</span>
                        </>
                      )}
                    </button>
                  </div>
                </form>
              ) : (
                <div className="flex flex-col flex-1 min-h-0 space-y-4">
                  {/* Spotify Header Summary & Editable Title */}
                  <div className="flex items-center gap-3">
                    <CoverArt
                      seed={hashString(spotifyPreview.spotifyId || spotifyPreview.title)}
                      coverUrl={spotifyPreview.coverUrl}
                      size={56}
                      className="rounded-[var(--radius-md)] shrink-0"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <input
                        type="text"
                        value={spotifyEditableName}
                        onChange={(e) => setSpotifyEditableName(e.target.value)}
                        disabled={isMatchingSpotify}
                        className="w-full px-3 py-1.5 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-sm font-bold text-white focus:outline-none disabled:opacity-60"
                      />
                      <div className="text-[10px] font-mono text-white/45 truncate">
                        Spotify {spotifyPreview.kind} • {spotifyPreview.ownerOrArtist} •{' '}
                        {spotifyPreview.tracks.length} tracks
                      </div>
                    </div>
                  </div>

                  {/* Live Match Progress Bar */}
                  {isMatchingSpotify && (
                    <div className="p-3 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-active)] space-y-2">
                      <div className="flex items-center justify-between text-xs font-mono">
                        <span className="text-white flex items-center gap-1.5">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                          <span>
                            Matched {spotifyMatchProgress.matched} / {spotifyMatchProgress.total} (scanned{' '}
                            {spotifyMatchProgress.done})...
                          </span>
                        </span>
                        <span className="text-[var(--accent)] font-bold">
                          {spotifyMatchProgress.total > 0
                            ? Math.round((spotifyMatchProgress.done / spotifyMatchProgress.total) * 100)
                            : 0}
                          %
                        </span>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                        <div
                          className="h-full bg-[var(--accent)] transition-all duration-300"
                          style={{
                            width: `${
                              spotifyMatchProgress.total > 0
                                ? Math.round(
                                    (spotifyMatchProgress.done / spotifyMatchProgress.total) * 100
                                  )
                                : 0
                            }%`,
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {spotifyError && (
                    <div className="p-2.5 rounded-[var(--radius-md)] bg-rose-500/10 border border-rose-500/30 flex items-start gap-2 text-xs text-rose-300 shrink-0">
                      <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                      <span>{spotifyError}</span>
                    </div>
                  )}

                  {/* Spotify Tracklist Preview */}
                  <div className="flex-1 min-h-0 max-h-56 overflow-y-auto space-y-1.5 pr-1">
                    {spotifyPreview.tracks.map((st, idx) => (
                      <div
                        key={`sp-${idx}-${st.title}`}
                        className="flex items-center justify-between gap-2.5 p-2 rounded-[var(--radius-sm)] bg-[var(--surface-2)] border border-[var(--border-subtle)]"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <span className="font-mono text-[10px] text-[var(--accent)] w-5 shrink-0">
                            {idx + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-semibold text-white truncate">{st.title}</div>
                            <div className="text-[10px] text-white/45 truncate">{st.artist}</div>
                          </div>
                        </div>
                        {st.durationSec > 0 && (
                          <span className="font-mono text-[10px] text-white/40 shrink-0">
                            {formatTime(st.durationSec)}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Footer Actions */}
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)] shrink-0">
                    {isMatchingSpotify ? (
                      <button
                        type="button"
                        onClick={handleCancelSpotifyMatch}
                        className="w-full flex items-center justify-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-xs font-mono font-bold text-rose-200 transition-colors"
                      >
                        <StopCircle className="w-4 h-4" />
                        <span>Cancel Import</span>
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setSpotifyPreview(null);
                            setSpotifyError(null);
                          }}
                          className="px-3.5 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white transition-colors"
                        >
                          ← Back
                        </button>
                        <button
                          type="button"
                          onClick={handleMatchAndImportSpotify}
                          className="flex items-center gap-2 px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)]"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          <span>Match &amp; Import to MONOLITH</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default PlaylistsView;
