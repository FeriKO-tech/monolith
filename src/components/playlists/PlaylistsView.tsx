'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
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
  RotateCcw,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Link2Off,
  ArrowUpDown,
  Upload,
  FileText,
} from 'lucide-react';
import { useMonolithStore, TrackItem } from '@/lib/store';
import { parseUniversalTrackList } from '@/lib/universalImport';
import { CoverArt } from '@/components/ui/CoverArt';
import { TrackTable } from '@/components/discover/TrackTable';
import {
  resolveApiUrl,
  isLocalOrigin,
  fetchYoutubePlaylist,
  fetchSpotifyPlaylist,
  fetchSoundCloudPlaylist,
  SoundCloudImportPreviewData,
} from '@/lib/streamNode';
import { searchAudiusDirect } from '@/lib/directProviders';
import {
  matchImportedTracksBatch,
  SpotifyImportPreviewData,
  SpotifyTrackPreviewItem,
} from '@/lib/spotifyMatch';
import {
  buildInitialKnownSourceKeys,
  type PlaylistImportProvider,
  type PlaylistImportSource,
} from '@/lib/playlistSync';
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
import { useTranslation } from '@/lib/i18n';
import { MonolitikHelpButton } from '@/components/onboarding/MonolitikHelpButton';

function hashString(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}

export const PlaylistsView: React.FC = () => {
  const { t, formatTracksCount } = useTranslation();
  const {
    playlists,
    library,
    playTrack,
    createPlaylist,
    addImportedPlaylist,
    updatePlaylistMeta,
    deletePlaylist,
    hiddenSystemPlaylistIds,
    hideSystemPlaylist,
    restoreSystemPlaylists,
    reorderPlaylistTracks,
    removePlaylistDuplicates,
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
    promptAuthForAction,
    currentTrack,
    streamNodeStatus,
    collabPlaylists,
    collabError,
    incomingCollabPlaylist,
    pendingCollabId,
    makePlaylistCollaborative,
    joinIncomingCollabPlaylist,
    dismissIncomingCollabPlaylist,
    addTrackToCollab,
    removeTrackFromCollab,
    closeCollabSharing,
    leaveCollabPlaylist,
    clearCollabError,
    showPlaylistToast,
    addTrackToPlaylist,
    syncingPlaylistIds,
    syncPlaylistFromSource,
    setPlaylistAutoSync,
    unlinkPlaylistImportSource,
  } = useMonolithStore(
    useShallow((s) => ({
      playlists: s.playlists,
      library: s.library,
      playTrack: s.playTrack,
      createPlaylist: s.createPlaylist,
      addImportedPlaylist: s.addImportedPlaylist,
      addTrackToPlaylist: s.addTrackToPlaylist,
      syncingPlaylistIds: s.syncingPlaylistIds,
      syncPlaylistFromSource: s.syncPlaylistFromSource,
      setPlaylistAutoSync: s.setPlaylistAutoSync,
      unlinkPlaylistImportSource: s.unlinkPlaylistImportSource,
      updatePlaylistMeta: s.updatePlaylistMeta,
      deletePlaylist: s.deletePlaylist,
      hiddenSystemPlaylistIds: s.hiddenSystemPlaylistIds,
      hideSystemPlaylist: s.hideSystemPlaylist,
      restoreSystemPlaylists: s.restoreSystemPlaylists,
      reorderPlaylistTracks: s.reorderPlaylistTracks,
      removePlaylistDuplicates: s.removePlaylistDuplicates,
      removeTrackAtIndexFromPlaylist: s.removeTrackAtIndexFromPlaylist,
      likedIds: s.likedIds,
      offlineTrackIds: s.offlineTrackIds,
      playlistDownloadProgress: s.playlistDownloadProgress,
      playlistDownloadNotice: s.playlistDownloadNotice,
      downloadPlaylistOffline: s.downloadPlaylistOffline,
      cancelPlaylistDownload: s.cancelPlaylistDownload,
      removePlaylistOffline: s.removePlaylistOffline,
      incomingSharedPlaylist: s.incomingSharedPlaylist,
      setIncomingSharedPlaylist: s.setIncomingSharedPlaylist,
      authUser: s.authUser,
      promptAuthForAction: s.promptAuthForAction,
      currentTrack: s.currentTrack,
      streamNodeStatus: s.streamNodeStatus,
      collabPlaylists: s.collabPlaylists,
      collabError: s.collabError,
      incomingCollabPlaylist: s.incomingCollabPlaylist,
      pendingCollabId: s.pendingCollabId,
      makePlaylistCollaborative: s.makePlaylistCollaborative,
      joinIncomingCollabPlaylist: s.joinIncomingCollabPlaylist,
      dismissIncomingCollabPlaylist: s.dismissIncomingCollabPlaylist,
      addTrackToCollab: s.addTrackToCollab,
      removeTrackFromCollab: s.removeTrackFromCollab,
      closeCollabSharing: s.closeCollabSharing,
      leaveCollabPlaylist: s.leaveCollabPlaylist,
      clearCollabError: s.clearCollabError,
      showPlaylistToast: s.showPlaylistToast,
    }))
  );

  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const pendingId = sessionStorage.getItem('monolith_open_playlist_id');
      if (pendingId) {
        sessionStorage.removeItem('monolith_open_playlist_id');
        setSelectedPlaylistId(pendingId);
      }
    } catch {}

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

  // Import Playlist Modal State (YouTube Playlist, Spotify, SoundCloud, or Text/CSV)
  const [showImportModal, setShowImportModal] = useState(false);
  const [importTab, setImportTab] = useState<'youtube' | 'spotify' | 'soundcloud' | 'text'>('youtube');
  const [importAutoSync, setImportAutoSync] = useState(true);
  const [trainTasteOnImport, setTrainTasteOnImport] = useState(true);
  const [keepRareAsCatalog, setKeepRareAsCatalog] = useState(true);
  const [universalRawText, setUniversalRawText] = useState('');
  const [universalPlaylistName, setUniversalPlaylistName] = useState('');
  const [universalError, setUniversalError] = useState<string | null>(null);
  const [importUrl, setImportUrl] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importPreview, setImportPreview] = useState<{
    playlistName: string;
    tracks: TrackItem[];
    sourceUrl: string;
    skippedUnavailableCount?: number;
  } | null>(null);
  const [previewEditableName, setPreviewEditableName] = useState('');

  // Spotify & SoundCloud External Import State + Shared YouTube Batch Matcher
  const [spotifyUrl, setSpotifyUrl] = useState('');
  const [spotifyPreviewUrl, setSpotifyPreviewUrl] = useState('');
  const [isLoadingSpotify, setIsLoadingSpotify] = useState(false);
  const [spotifyError, setSpotifyError] = useState<string | null>(null);
  const [spotifyPreview, setSpotifyPreview] = useState<SpotifyImportPreviewData | null>(null);
  const [spotifyEditableName, setSpotifyEditableName] = useState('');
  const [soundcloudUrl, setSoundcloudUrl] = useState('');
  const [soundcloudPreviewUrl, setSoundcloudPreviewUrl] = useState('');
  const [isLoadingSoundcloud, setIsLoadingSoundcloud] = useState(false);
  const [soundcloudError, setSoundcloudError] = useState<string | null>(null);
  const [soundcloudPreview, setSoundcloudPreview] = useState<SoundCloudImportPreviewData | null>(
    null
  );
  const [soundcloudEditableName, setSoundcloudEditableName] = useState('');
  const [syncClockTick, setSyncClockTick] = useState(() => Date.now());
  const [isMatchingExternal, setIsMatchingExternal] = useState(false);
  const [externalMatchProgress, setExternalMatchProgress] = useState({
    done: 0,
    total: 0,
    matched: 0,
  });
  const [externalImportSummary, setExternalImportSummary] = useState<{
    playlistId: string;
    playlistName: string;
    sourceLabel: string;
    loaded: number;
    totalTracks?: number;
    truncatedBySpotifyLimit?: boolean;
    matched: number;
    matchedYoutube: number;
    matchedSoundcloud: number;
    matchedCatalog: number;
    unmatched: SpotifyTrackPreviewItem[];
  } | null>(null);
  const [showUnmatchedTracks, setShowUnmatchedTracks] = useState(false);
  const [isRetryingUnmatched, setIsRetryingUnmatched] = useState(false);
  const externalAbortRef = React.useRef<AbortController | null>(null);

  // Share link copy feedback
  const [sharedFeedbackId, setSharedFeedbackId] = useState<string | null>(null);
  const [collabFeedbackId, setCollabFeedbackId] = useState<string | null>(null);
  const [isCollabBusy, setIsCollabBusy] = useState(false);

  // Collaborative quick-search to add tracks
  const [collabSearchQuery, setCollabSearchQuery] = useState('');
  const [collabSearchResults, setCollabSearchResults] = useState<TrackItem[]>([]);
  const [isCollabSearching, setIsCollabSearching] = useState(false);
  const [collabAddedId, setCollabAddedId] = useState<string | null>(null);

  const likedCount = useMemo(
    () => Object.values(likedIds).filter(Boolean).length,
    [likedIds]
  );

  const defaultPlaylists = useMemo(
    () =>
      [
        {
          id: 'pl-dark-frequency',
          name: 'DEEP NIGHT // FREQUENCY OVERRIDE',
          description: 'Heavy 808s, Phonk, and industrial synth basslines.',
          coverUrl: undefined as string | undefined,
          tracks: library.filter((tr) => tr.tags.includes('dark') || tr.tags.includes('aggressive')),
          seed: 9482,
          isSystem: true,
        },
        {
          id: 'pl-ambient-void',
          name: 'NEO-TOKYO LIMINAL DRIFT',
          description: 'Hypnotic ambient soundscapes and atmospheric lo-fi beats.',
          coverUrl: undefined as string | undefined,
          tracks: library.filter((tr) => tr.tags.includes('atmospheric') || tr.tags.includes('chill')),
          seed: 1847,
          isSystem: true,
        },
        {
          id: 'pl-kinetic-overdrive',
          name: 'HIGH VELOCITY OVERCLOCK',
          description: '130+ BPM pure techno, breakbeat, and drum & bass.',
          coverUrl: undefined as string | undefined,
          tracks: library.filter((tr) => tr.bpm >= 130),
          seed: 5291,
          isSystem: true,
        },
      ].filter((pl) => pl.tracks.length > 0 && !hiddenSystemPlaylistIds.includes(pl.id)),
    [library, hiddenSystemPlaylistIds]
  );

  const collabById = useMemo(() => {
    const map = new Map<string, CollabPlaylistDoc>();
    collabPlaylists.forEach((docItem) => map.set(docItem.id, docItem));
    return map;
  }, [collabPlaylists]);

  const { userMappedPlaylists, externalCollabPlaylists, allPlaylists } = useMemo(() => {
    const linkedCollabIds = new Set<string>();

    const mappedUser = playlists.map((pl) => {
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
          t('playlists.userVaultDesc', {
            tracksLabel: formatTracksCount(resolvedTracks.length),
          }),
        coverUrl: collabDoc?.coverUrl || pl.coverUrl,
        tracks: resolvedTracks,
        seed: hashString(pl.id || pl.name),
        isSystem: false,
        collabDoc: collabDoc as CollabPlaylistDoc | undefined,
        importSource: pl.importSource as PlaylistImportSource | undefined,
        isJoinedCollab: false,
      };
    });

    const mappedExternal = collabPlaylists
      .filter((c) => !linkedCollabIds.has(c.id))
      .map((c) => ({
        id: c.id,
        name: c.name,
        description:
          c.description ||
          t('playlists.collabByDesc', {
            name: c.ownerName,
            tracksLabel: formatTracksCount(c.tracks.length),
          }),
        coverUrl: c.coverUrl,
        tracks: c.tracks.map((ct) => hydrateSocialTrack(ct)),
        seed: hashString(c.id || c.name),
        isSystem: false,
        collabDoc: c as CollabPlaylistDoc | undefined,
        importSource: undefined as PlaylistImportSource | undefined,
        isJoinedCollab: c.ownerUid !== authUser?.uid,
      }));

    const combined = [
      ...defaultPlaylists.map((d) => ({
        ...d,
        collabDoc: undefined as CollabPlaylistDoc | undefined,
        importSource: undefined as PlaylistImportSource | undefined,
        isJoinedCollab: false,
      })),
      ...mappedUser,
      ...mappedExternal,
    ];

    return {
      userMappedPlaylists: mappedUser,
      externalCollabPlaylists: mappedExternal,
      allPlaylists: combined,
    };
  }, [defaultPlaylists, playlists, collabById, collabPlaylists, authUser?.uid, t, formatTracksCount]);

  const activePlaylist = useMemo(
    () => allPlaylists.find((p) => p.id === selectedPlaylistId),
    [allPlaylists, selectedPlaylistId]
  );

  // Auto-trigger gentle delta sync strictly on opening a linked playlist (no re-runs on state updates)
  useEffect(() => {
    if (!selectedPlaylistId) return;
    const state = useMonolithStore.getState();
    const target = state.playlists.find((p) => p.id === selectedPlaylistId);
    if (!target?.importSource?.autoSync) return;
    void state.syncPlaylistFromSource(selectedPlaylistId, { force: false });
  }, [selectedPlaylistId]);

  // Keep relative "Updated Xm ago" label fresh while viewing a synced playlist
  useEffect(() => {
    if (!activePlaylist?.importSource) return;
    setSyncClockTick(Date.now());
    const timer = setInterval(() => setSyncClockTick(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [activePlaylist?.id, Boolean(activePlaylist?.importSource)]);

  const formatProviderLabel = (provider: PlaylistImportProvider): string => {
    if (provider === 'spotify') return 'Spotify';
    if (provider === 'soundcloud') return 'SoundCloud';
    return 'YouTube';
  };

  const formatLastSyncedLabel = (lastSyncedAt?: number): string => {
    if (!lastSyncedAt || lastSyncedAt <= 0) {
      return t('playlists.syncNotSyncedYet');
    }
    const diffMs = Math.max(0, syncClockTick - lastSyncedAt);
    const diffMin = Math.floor(diffMs / 60_000);
    if (diffMin < 1) return t('playlists.syncUpdatedJustNow');
    if (diffMin < 60) return t('playlists.syncUpdatedMinAgo', { count: diffMin });
    const diffHours = Math.floor(diffMin / 60);
    if (diffHours < 24) return t('playlists.syncUpdatedHoursAgo', { count: diffHours });
    const diffDays = Math.floor(diffHours / 24);
    return t('playlists.syncUpdatedDaysAgo', { count: diffDays });
  };

  // Auto-open deep-linked collaborative playlist (?collab=...) once it is present in user's synced playlists
  useEffect(() => {
    if (!pendingCollabId) return;
    const matched = allPlaylists.find(
      (p) => p.id === pendingCollabId || p.collabDoc?.id === pendingCollabId
    );
    if (matched) {
      setSelectedPlaylistId(matched.id);
      dismissIncomingCollabPlaylist();
    }
  }, [pendingCollabId, allPlaylists, dismissIncomingCollabPlaylist]);
  const editingPlaylist = useMemo(
    () => allPlaylists.find((p) => p.id === editingPlaylistId),
    [allPlaylists, editingPlaylistId]
  );

  const [playlistSort, setPlaylistSort] = useState<
    'manual' | 'dateAdded' | 'title' | 'artist' | 'bpm' | 'duration'
  >('manual');

  const duplicateCount = useMemo(() => {
    if (!activePlaylist || activePlaylist.isSystem) return 0;
    const seenIds = new Set<string>();
    const seenMeta = new Set<string>();
    let dups = 0;
    for (const tr of activePlaylist.tracks) {
      const a = (tr.artist || '').trim().toLowerCase().replace(/\s+/g, ' ');
      const ti = (tr.title || '').trim().toLowerCase().replace(/\s+/g, ' ');
      const metaKey = a && ti ? `${a}::${ti}` : '';
      if (seenIds.has(tr.id) || (metaKey && seenMeta.has(metaKey))) {
        dups += 1;
      } else {
        seenIds.add(tr.id);
        if (metaKey) seenMeta.add(metaKey);
      }
    }
    return dups;
  }, [activePlaylist]);

  const filteredActiveTracks = useMemo(() => {
    if (!activePlaylist) return [];
    const q = playlistSearch.trim().toLowerCase();
    const base = !q
      ? [...activePlaylist.tracks]
      : activePlaylist.tracks.filter(
          (tr) =>
            tr.title.toLowerCase().includes(q) ||
            tr.artist.toLowerCase().includes(q) ||
            (tr.album || '').toLowerCase().includes(q)
        );

    switch (playlistSort) {
      case 'dateAdded':
        return base.reverse();
      case 'title':
        return base.sort((a, b) => a.title.localeCompare(b.title));
      case 'artist':
        return base.sort((a, b) => a.artist.localeCompare(b.artist));
      case 'bpm':
        return base.sort((a, b) => (b.bpm || 0) - (a.bpm || 0));
      case 'duration':
        return base.sort((a, b) => (b.duration || 0) - (a.duration || 0));
      case 'manual':
      default:
        return base;
    }
  }, [activePlaylist, playlistSearch, playlistSort]);

  const handleCoverFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) return;
      const img = new window.Image();
      img.onload = () => {
        try {
          const size = 384;
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          if (!ctx) return;
          const minSide = Math.min(img.width, img.height);
          const sx = (img.width - minSide) / 2;
          const sy = (img.height - minSide) / 2;
          ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
          const compressed = canvas.toDataURL('image/jpeg', 0.78);
          setEditCoverUrl(compressed);
        } catch {
          setEditCoverUrl(dataUrl);
        }
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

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
    playTrack(tracks[0], 0, tracks);
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const name =
      newPlaylistName.trim() ||
      (createFromLiked
        ? t('playlists.defaultLikedVaultName')
        : t('playlists.defaultNewPlaylistName'));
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
    const trimmedName = editName.trim() || t('playlists.defaultUntitledPlaylist');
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
      setImportError(t('playlists.ytNodeOfflineError'));
      return;
    }

    setIsImporting(true);
    setImportError(null);

    try {
      const data = await fetchYoutubePlaylist(trimmed);
      const resolvedName = data.playlistName || t('playlists.ytDefaultImportedName');
      setImportPreview({
        playlistName: resolvedName,
        tracks: data.tracks,
        sourceUrl: trimmed,
        skippedUnavailableCount: data.skippedUnavailableCount,
      });
      setPreviewEditableName(resolvedName);
    } catch (err: any) {
      console.error('[IMPORT ERROR]', err);
      setImportError(err.message || t('playlists.ytFetchError'));
    } finally {
      setIsImporting(false);
    }
  };

  const handleConfirmSavePreview = () => {
    if (!importPreview || importPreview.tracks.length === 0) return;
    const finalName = previewEditableName.trim() || importPreview.playlistName;
    const createdId = addImportedPlaylist(finalName, importPreview.tracks, {
      trainTaste: trainTasteOnImport,
      importSource: {
        provider: 'youtube',
        url: importPreview.sourceUrl,
        autoSync: importAutoSync,
        lastSyncedAt: Date.now(),
        knownSourceKeys: buildInitialKnownSourceKeys('youtube', importPreview.tracks),
      },
    });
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
      setSpotifyError(t('playlists.spotifyNodeOfflineError'));
      return;
    }

    setIsLoadingSpotify(true);
    setSpotifyError(null);
    setExternalImportSummary(null);
    try {
      const payload = await fetchSpotifyPlaylist(trimmed);
      setSpotifyPreview(payload);
      setSpotifyPreviewUrl(trimmed);
      setSpotifyEditableName(payload.title);
    } catch (err) {
      setSpotifyError(err instanceof Error ? err.message : t('playlists.spotifyLoadFailed'));
    } finally {
      setIsLoadingSpotify(false);
    }
  };

  const handleLoadSoundcloudPreview = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = soundcloudUrl.trim();
    if (!trimmed) return;

    if (!isLocalOrigin() && useMonolithStore.getState().streamNodeStatus === 'offline') {
      setSoundcloudError(t('playlists.soundcloudNodeOfflineError'));
      return;
    }

    setIsLoadingSoundcloud(true);
    setSoundcloudError(null);
    setExternalImportSummary(null);
    try {
      const payload = await fetchSoundCloudPlaylist(trimmed);
      setSoundcloudPreview(payload);
      setSoundcloudPreviewUrl(trimmed);
      setSoundcloudEditableName(payload.title);
    } catch (err) {
      setSoundcloudError(err instanceof Error ? err.message : t('playlists.soundcloudLoadFailed'));
    } finally {
      setIsLoadingSoundcloud(false);
    }
  };

  const handleCancelExternalMatch = () => {
    externalAbortRef.current?.abort();
  };

  const handleMatchAndImportExternal = async (opts: {
    tracks: SpotifyTrackPreviewItem[];
    totalTracks?: number;
    truncatedBySpotifyLimit?: boolean;
    finalName: string;
    coverUrl?: string;
    descriptionPrefix: string;
    sourceLabel: string;
    importSourceMeta?: {
      provider: PlaylistImportProvider;
      url: string;
      autoSync: boolean;
    };
    setError: (msg: string | null) => void;
    onComplete: () => void;
  }) => {
    if (opts.tracks.length === 0) return;

    if (!isLocalOrigin() && useMonolithStore.getState().streamNodeStatus === 'offline') {
      opts.setError(
        t('playlists.externalNodeOfflineError', { source: opts.sourceLabel })
      );
      return;
    }

    const controller = new AbortController();
    externalAbortRef.current = controller;
    setIsMatchingExternal(true);
    opts.setError(null);
    setExternalImportSummary(null);
    setShowUnmatchedTracks(false);

    const total = opts.tracks.length;

    try {
      const resolvedSlots = await matchImportedTracksBatch(opts.tracks, {
        signal: controller.signal,
        keepUnmatchedAsCatalog: keepRareAsCatalog,
        onItemComplete: (done, batchTotal, matchedCount) => {
          setExternalMatchProgress({
            done,
            total: batchTotal,
            matched: matchedCount,
          });
        },
      });

      const matched: TrackItem[] = [];
      const unmatched: SpotifyTrackPreviewItem[] = [];
      const seenTrackIds = new Set<string>();
      let matchedYoutube = 0;
      let matchedSoundcloud = 0;
      let matchedCatalog = 0;

      for (let idx = 0; idx < total; idx++) {
        const hit = resolvedSlots[idx];
        const st = opts.tracks[idx];
        if (hit) {
          if (!seenTrackIds.has(hit.id)) {
            seenTrackIds.add(hit.id);
            matched.push(hit);
            if (hit.catalogMeta) {
              matchedCatalog += 1;
            } else if (hit.source === 'soundcloud' || hit.id.startsWith('sc-')) {
              matchedSoundcloud += 1;
            } else {
              matchedYoutube += 1;
            }
          }
        } else if (st) {
          unmatched.push(st);
        }
      }

      if (controller.signal.aborted) {
        opts.setError(
          t('playlists.importCanceledPartial', { count: matched.length })
        );
        return;
      }

      if (matched.length === 0) {
        opts.setError(
          t('playlists.noExternalMatchesFound', { source: opts.sourceLabel })
        );
        return;
      }

      const newId = addImportedPlaylist(opts.finalName, matched, {
        coverUrl: opts.coverUrl,
        trainTaste: trainTasteOnImport,
        description: t('playlists.externalMatchedDesc', {
          prefix: opts.descriptionPrefix,
          matched: matched.length,
          total,
        }),
        ...(opts.importSourceMeta && opts.importSourceMeta.url
          ? {
              importSource: {
                provider: opts.importSourceMeta.provider,
                url: opts.importSourceMeta.url,
                autoSync: opts.importSourceMeta.autoSync,
                lastSyncedAt: Date.now(),
                knownSourceKeys: buildInitialKnownSourceKeys(
                  opts.importSourceMeta.provider,
                  opts.tracks
                ),
              },
            }
          : {}),
      });

      opts.onComplete();
      setExternalMatchProgress({ done: 0, total: 0, matched: 0 });
      setPlaylistSearch('');
      setSelectedPlaylistId(newId);
      setExternalImportSummary({
        playlistId: newId,
        playlistName: opts.finalName,
        sourceLabel: opts.sourceLabel,
        loaded: total,
        totalTracks: opts.totalTracks,
        truncatedBySpotifyLimit: opts.truncatedBySpotifyLimit,
        matched: matched.length,
        matchedYoutube,
        matchedSoundcloud,
        matchedCatalog,
        unmatched,
      });
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        opts.setError(t('playlists.matchingCanceled', { source: opts.sourceLabel }));
      } else {
        opts.setError(
          err instanceof Error
            ? err.message
            : t('playlists.externalImportFailed', { source: opts.sourceLabel })
        );
      }
    } finally {
      if (externalAbortRef.current === controller) {
        externalAbortRef.current = null;
      }
      setIsMatchingExternal(false);
    }
  };

  const handleRetryUnmatchedExternal = async () => {
    if (!externalImportSummary || externalImportSummary.unmatched.length === 0 || isRetryingUnmatched) {
      return;
    }

    if (!isLocalOrigin() && useMonolithStore.getState().streamNodeStatus === 'offline') {
      setSpotifyError(
        t('playlists.externalNodeOfflineError', { source: externalImportSummary.sourceLabel })
      );
      return;
    }

    const controller = new AbortController();
    externalAbortRef.current = controller;
    setIsRetryingUnmatched(true);

    const targets = [...externalImportSummary.unmatched];
    const stillUnmatched: SpotifyTrackPreviewItem[] = [];
    let addedCount = 0;
    let addedYoutube = 0;
    let addedSoundcloud = 0;
    let addedCatalog = 0;

    try {
      const results = await matchImportedTracksBatch(targets, {
        signal: controller.signal,
        keepUnmatchedAsCatalog: keepRareAsCatalog,
      });

      for (let i = 0; i < targets.length; i++) {
        const st = targets[i];
        const hit = results[i];
        if (hit) {
          const appended = addTrackToPlaylist(externalImportSummary.playlistId, hit);
          if (appended) {
            addedCount += 1;
            if (hit.catalogMeta) {
              addedCatalog += 1;
            } else if (hit.source === 'soundcloud' || hit.id.startsWith('sc-')) {
              addedSoundcloud += 1;
            } else {
              addedYoutube += 1;
            }
          }
        } else {
          stillUnmatched.push(st);
        }
      }

      setExternalImportSummary((prev) =>
        prev
          ? {
              ...prev,
              matched: prev.matched + addedCount,
              matchedYoutube: prev.matchedYoutube + addedYoutube,
              matchedSoundcloud: prev.matchedSoundcloud + addedSoundcloud,
              matchedCatalog: prev.matchedCatalog + addedCatalog,
              unmatched: stillUnmatched,
            }
          : null
      );
    } finally {
      if (externalAbortRef.current === controller) {
        externalAbortRef.current = null;
      }
      setIsRetryingUnmatched(false);
    }
  };

  const handleMatchAndImportSpotify = () => {
    if (!spotifyPreview) return;
    return handleMatchAndImportExternal({
      tracks: spotifyPreview.tracks,
      totalTracks: spotifyPreview.totalTracks,
      truncatedBySpotifyLimit: spotifyPreview.truncatedBySpotifyLimit,
      finalName: spotifyEditableName.trim() || spotifyPreview.title,
      coverUrl: spotifyPreview.coverUrl,
      descriptionPrefix: t('playlists.importedFromSpotifyPrefix', {
        kind: spotifyPreview.kind,
        owner: spotifyPreview.ownerOrArtist,
      }),
      sourceLabel: 'Spotify',
      importSourceMeta: spotifyPreviewUrl
        ? {
            provider: 'spotify',
            url: spotifyPreviewUrl,
            autoSync: importAutoSync,
          }
        : undefined,
      setError: setSpotifyError,
      onComplete: () => {
        setSpotifyUrl('');
        setSpotifyPreviewUrl('');
        setSpotifyPreview(null);
        setSpotifyEditableName('');
      },
    });
  };

  const handleMatchAndImportSoundcloud = () => {
    if (!soundcloudPreview) return;
    return handleMatchAndImportExternal({
      tracks: soundcloudPreview.tracks,
      finalName: soundcloudEditableName.trim() || soundcloudPreview.title,
      coverUrl: soundcloudPreview.coverUrl,
      descriptionPrefix: t('playlists.importedFromSoundcloudPrefix'),
      sourceLabel: 'SoundCloud',
      importSourceMeta: soundcloudPreviewUrl
        ? {
            provider: 'soundcloud',
            url: soundcloudPreviewUrl,
            autoSync: importAutoSync,
          }
        : undefined,
      setError: setSoundcloudError,
      onComplete: () => {
        setSoundcloudUrl('');
        setSoundcloudPreviewUrl('');
        setSoundcloudPreview(null);
        setSoundcloudEditableName('');
      },
    });
  };

  const parsedUniversalTracks = useMemo(
    () => parseUniversalTrackList(universalRawText),
    [universalRawText]
  );

  const handleUniversalFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      setUniversalRawText(content);
      setUniversalError(null);
      if (!universalPlaylistName.trim()) {
        const cleanFileName = file.name.replace(/\.(csv|txt)$/i, '').trim();
        if (cleanFileName) setUniversalPlaylistName(cleanFileName);
      }
    } catch {
      setUniversalError(t('playlists.universalFileReadError'));
    }
    e.target.value = '';
  };

  const handleMatchAndImportUniversal = () => {
    if (parsedUniversalTracks.length === 0) return;
    return handleMatchAndImportExternal({
      tracks: parsedUniversalTracks.map((tr) => ({
        title: tr.title,
        artist: tr.artist,
        durationSec: tr.durationSec || 0,
      })),
      finalName: universalPlaylistName.trim() || t('playlists.universalDefaultName'),
      descriptionPrefix: t('playlists.importedFromTextCsvPrefix'),
      sourceLabel: 'Text / CSV',
      setError: setUniversalError,
      onComplete: () => {
        setUniversalRawText('');
        setUniversalPlaylistName('');
      },
    });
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

  const playlistReorderProp = useMemo(() => {
    if (!activePlaylist || activePlaylist.isSystem) return undefined;
    if (activePlaylist.collabDoc) {
      const collabDoc = activePlaylist.collabDoc;
      const tracksRef = activePlaylist.tracks;
      return {
        canMove: false,
        onMove: () => {},
        canRemoveTrack: (track: TrackItem) => {
          const origIdx = tracksRef.indexOf(track);
          if (origIdx === -1) return false;
          const ct = collabDoc.tracks[origIdx];
          return Boolean(
            authUser &&
              (collabDoc.ownerUid === authUser.uid || ct?.addedByUid === authUser.uid)
          );
        },
        onRemoveTrack: (track: TrackItem) => {
          const origIdx = tracksRef.indexOf(track);
          if (origIdx !== -1) {
            return removeTrackFromCollab(collabDoc.id, origIdx);
          }
        },
      };
    }
    const playlistId = activePlaylist.id;
    const tracksRef = activePlaylist.tracks;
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
    activePlaylist,
    authUser,
    playlistSearch,
    playlistSort,
    removeTrackFromCollab,
    reorderPlaylistTracks,
    removeTrackAtIndexFromPlaylist,
  ]);

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-8 select-none">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-[var(--border-subtle)] gap-4">
        <div>
          <h2 className="font-display font-black text-xl sm:text-2xl tracking-tight text-white flex items-center gap-2">
            <ListMusic className="w-5 h-5 text-[var(--accent)]" />
            <span>{t('playlists.title')}</span>
          </h2>
          <p className="text-xs text-white/40 font-mono">
            {t('playlists.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {hiddenSystemPlaylistIds.length > 0 && (
            <button
              type="button"
              onClick={() => restoreSystemPlaylists()}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--surface-2)] hover:bg-white/[0.12] text-white/85 hover:text-white border border-[var(--border-subtle)] hover:border-[var(--border-active)] font-mono text-xs active:scale-95 transition-all shadow-sm"
            >
              <RotateCcw className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>{t('playlists.restoreDefaultMixes')}</span>
            </button>
          )}

          <button
            onClick={() => {
              setImportError(null);
              setImportPreview(null);
              setSpotifyError(null);
              setSpotifyPreview(null);
              setSpotifyPreviewUrl('');
              setSoundcloudError(null);
              setSoundcloudPreview(null);
              setSoundcloudPreviewUrl('');
              setExternalImportSummary(null);
              setShowUnmatchedTracks(false);
              setImportAutoSync(true);
              setShowImportModal(true);
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--surface-2)] hover:bg-white/[0.12] text-white border border-[var(--border-subtle)] hover:border-[var(--border-active)] font-semibold text-xs active:scale-95 transition-all shadow-sm"
            title={t('playlists.importTooltip')}
          >
            <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>{t('playlists.importYtSpotify')}</span>
          </button>

          <button
            onClick={() => setShowCreateModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)]"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t('playlists.newPlaylist')}</span>
          </button>

          <MonolitikHelpButton topicId="playlists" size="md" />

          {selectedPlaylistId && (
            <button
              onClick={() => {
                setSelectedPlaylistId(null);
                setPlaylistSearch('');
                setCollabSearchResults([]);
              }}
              className="text-xs font-mono text-white/60 hover:text-white px-3 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.05] border border-[var(--border-subtle)] hover:bg-white/[0.1] transition-colors"
            >
              {t('playlists.backToAll')}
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
                  <span>
                    {t('playlists.collabInviteHeader', { owner: incomingCollabPlaylist.ownerName })}
                  </span>
                </div>
                <h3 className="font-display font-black text-lg text-white">
                  {incomingCollabPlaylist.name}
                </h3>
                <p className="text-xs font-mono text-white/45">
                  {formatTracksCount(incomingCollabPlaylist.tracks.length)} •{' '}
                  {t('playlists.collaboratorsCount', {
                    count: incomingCollabPlaylist.memberUids.length,
                  })}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {!authUser ? (
                  <button
                    type="button"
                    onClick={() => promptAuthForAction('auth.guestPromptCollab')}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)]"
                  >
                    <Cloud className="w-3.5 h-3.5" />
                    <span>{t('playlists.signInToJoinCollab')}</span>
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
                    <span>{t('playlists.openCollab')}</span>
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
                    <span>{t('playlists.joinCollab')}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={dismissIncomingCollabPlaylist}
                  className="p-2 rounded-[var(--radius-sm)] text-white/45 hover:text-white hover:bg-white/[0.06]"
                  aria-label={t('common.close')}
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
                      <span className="text-white/45 truncate">- {ct.artist}</span>
                    </div>
                    <span className="text-[10px] font-mono text-[var(--accent)] shrink-0 ml-2">
                      {t('playlists.addedBy', { name: ct.addedByName })}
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
                      ? t('playlists.curatedArchive')
                      : activePlaylist.collabDoc
                      ? t('playlists.collabPlaylistBadge')
                      : t('playlists.userVaultPlaylist')}
                  </span>
                  {activePlaylist.collabDoc && (
                    <span className="px-2 py-0.5 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] font-mono text-[9px] font-bold">
                      {t('playlists.collabMembersBadge', {
                        count: activePlaylist.collabDoc.memberUids.length,
                      })}
                    </span>
                  )}
                </div>
                <h3 className="font-display font-extrabold text-xl sm:text-2xl text-white break-words">
                  {activePlaylist.name}
                </h3>
                <p className="text-xs text-white/60 max-w-xl">
                  {activePlaylist.description}
                  {activePlaylist.collabDoc
                    ? ` • ${t('playlists.collabHostPrefix', { name: activePlaylist.collabDoc.ownerName })}`
                    : ''}
                </p>

                {activePlaylist.importSource && (() => {
                  const src = activePlaylist.importSource;
                  const isSyncing = syncingPlaylistIds.includes(activePlaylist.id);
                  return (
                    <div className="pt-1 flex flex-wrap items-center gap-2">
                      <div className="inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-[var(--radius-md)] bg-white/[0.04] border border-[var(--border-subtle)] text-[11px] font-mono">
                        <span className="inline-flex items-center gap-1.5 text-white font-semibold">
                          <RefreshCw
                            className={`w-3 h-3 text-[var(--accent)] shrink-0 ${
                              isSyncing ? 'animate-spin' : ''
                            }`}
                          />
                          <span>{formatProviderLabel(src.provider)}</span>
                        </span>
                        <span className="text-white/25">•</span>
                        <span
                          className={
                            src.autoSync ? 'text-emerald-300' : 'text-white/45'
                          }
                        >
                          {src.autoSync
                            ? t('playlists.syncAutoOn')
                            : t('playlists.syncAutoOff')}
                        </span>
                        <span className="text-white/25">•</span>
                        <span className="text-white/50">
                          {formatLastSyncedLabel(src.lastSyncedAt)}
                        </span>
                      </div>

                      <button
                        type="button"
                        disabled={isSyncing}
                        onClick={() =>
                          void syncPlaylistFromSource(activePlaylist.id, { force: true })
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--surface-2)] hover:bg-white/[0.12] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-[11px] font-mono font-semibold text-white transition-colors disabled:opacity-55"
                      >
                        <RefreshCw
                          className={`w-3 h-3 text-[var(--accent)] ${
                            isSyncing ? 'animate-spin' : ''
                          }`}
                        />
                        <span>
                          {isSyncing
                            ? t('playlists.syncSyncingBtn')
                            : t('playlists.syncNowBtn')}
                        </span>
                      </button>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={src.autoSync}
                        onClick={() =>
                          setPlaylistAutoSync(activePlaylist.id, !src.autoSync)
                        }
                        className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-[var(--radius-md)] border text-[11px] font-mono transition-colors ${
                          src.autoSync
                            ? 'bg-[var(--accent)]/15 border-[var(--border-active)] text-white'
                            : 'bg-white/[0.03] border-[var(--border-subtle)] text-white/60 hover:text-white'
                        }`}
                      >
                        <span>{t('playlists.syncAutoToggleLabel')}</span>
                        <span
                          className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                            src.autoSync ? 'bg-[var(--accent)]' : 'bg-white/20'
                          }`}
                        >
                          <span
                            className={`inline-block h-3 w-3 transform rounded-full bg-white transition-transform ${
                              src.autoSync ? 'translate-x-3.5' : 'translate-x-0.5'
                            }`}
                          />
                        </span>
                      </button>
                    </div>
                  );
                })()}

                <div className="pt-2 flex flex-wrap items-center gap-2 sm:gap-2.5">
                  <button
                    onClick={() => handlePlayPlaylist(activePlaylist.tracks)}
                    disabled={activePlaylist.tracks.length === 0}
                    className="flex items-center gap-2 px-4 sm:px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:scale-105 active:scale-95 transition-transform disabled:opacity-40 shadow-[var(--glow-shadow)]"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>{t('playlists.playAll', { count: activePlaylist.tracks.length })}</span>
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
                                {t('playlists.downloadingProgress', {
                                  done: prog.completed,
                                  total: prog.total,
                                })}
                                {prog.failed > 0 ? ` (${prog.failed} err)` : ''}...
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => cancelPlaylistDownload(activePlaylist.id)}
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
                            onClick={() =>
                              removePlaylistOffline(activePlaylist.id, activePlaylist.tracks)
                            }
                            className="flex items-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-white/[0.06] hover:bg-rose-500/15 text-white hover:text-rose-200 font-semibold text-xs border border-[var(--border-active)] hover:border-rose-400/40 transition-all"
                            title={t('playlists.removeOfflineTooltip')}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                            <span>{t('playlists.removeOffline', { count: cachedCount })}</span>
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
                              {t('playlists.downloadPlaylistOffline', {
                                cached: cachedCount,
                                total: streamTracks.length,
                              })}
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
                      title={t('playlists.shareTooltip')}
                    >
                      {sharedFeedbackId === activePlaylist.id ? (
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

                  {activePlaylist.isSystem ? (
                    <button
                      type="button"
                      onClick={() => {
                        hideSystemPlaylist(activePlaylist.id);
                        setSelectedPlaylistId(null);
                        setPlaylistSearch('');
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
                        disabled={isCollabBusy}
                        onClick={(e) => handleMakeOrCopyCollab(activePlaylist.id, e)}
                        className="flex items-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] hover:bg-white/[0.12] text-white border border-[var(--border-active)] font-semibold text-xs transition-all disabled:opacity-50"
                        title={
                          activePlaylist.collabDoc
                            ? t('playlists.copyCollabTooltip')
                            : t('playlists.makeCollabTooltip')
                        }
                      >
                        {collabFeedbackId === activePlaylist.id ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                            <span className="text-[var(--accent)]">{t('playlists.collabLinkCopied')}</span>
                          </>
                        ) : (
                          <>
                            <Users className="w-3.5 h-3.5 text-[var(--accent)]" />
                            <span>
                              {activePlaylist.collabDoc
                                ? t('playlists.shareCollabLink')
                                : t('playlists.makeCollab')}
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
                          title={t('playlists.editTooltip')}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>{t('common.edit')}</span>
                        </button>
                      )}

                      {activePlaylist.collabDoc ? (
                        activePlaylist.collabDoc.ownerUid === authUser?.uid ? (
                          <button
                            type="button"
                            onClick={() => closeCollabSharing(activePlaylist.collabDoc!.id)}
                            className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-rose-500/15 text-white/70 hover:text-rose-200 text-xs font-mono border border-[var(--border-subtle)] transition-colors"
                            title={t('playlists.closeCollabTooltip')}
                          >
                            <Lock className="w-3.5 h-3.5" />
                            <span>{t('playlists.closeCollab')}</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={async () => {
                              await leaveCollabPlaylist(activePlaylist.collabDoc!.id);
                              setSelectedPlaylistId(null);
                            }}
                            className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-rose-500/15 text-white/70 hover:text-rose-200 text-xs font-mono border border-[var(--border-subtle)] transition-colors"
                            title={t('playlists.leaveCollabTooltip')}
                          >
                            <LogOut className="w-3.5 h-3.5" />
                            <span>{t('playlists.leaveCollab')}</span>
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

          {/* Search, Sort & Duplicate Cleanup inside Active Playlist */}
          {activePlaylist.tracks.length > 0 && (
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5 flex-1">
                <div className="relative flex-1 min-w-[200px] max-w-md">
                  <Search className="w-3.5 h-3.5 text-white/40 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={playlistSearch}
                    onChange={(e) => setPlaylistSearch(e.target.value)}
                    placeholder={t('playlists.searchInsidePlaceholder')}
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

                <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)]">
                  <ArrowUpDown className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                  <select
                    value={playlistSort}
                    onChange={(e) =>
                      setPlaylistSort(
                        e.target.value as
                          | 'manual'
                          | 'dateAdded'
                          | 'title'
                          | 'artist'
                          | 'bpm'
                          | 'duration'
                      )
                    }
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

                {!activePlaylist.isSystem && !activePlaylist.collabDoc && duplicateCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const removed = removePlaylistDuplicates(activePlaylist.id);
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

              {!activePlaylist.isSystem && (!activePlaylist.collabDoc || playlistSearch.trim()) && (
                <div className="text-[11px] font-mono text-white/40 shrink-0">
                  {playlistSearch.trim()
                    ? t('playlists.showingOfTracks', {
                        shown: filteredActiveTracks.length,
                        tracksLabel: formatTracksCount(activePlaylist.tracks.length),
                      })
                    : t('playlists.reorderHint')}
                </div>
              )}
            </div>
          )}

          {/* Collaborative Quick Add Bar & Live Sync Tracklist */}
          {activePlaylist.collabDoc && (
            <div className="p-4 rounded-[var(--radius-md)] bg-[var(--bg-surface)] border border-[var(--border-active)] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-mono text-white/75 flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>{t('playlists.addCollabSectionTitle')}</span>
                </span>
                {currentTrack && currentTrack.streamUrl && (
                  <button
                    type="button"
                    onClick={async () => {
                      if (
                        activePlaylist.collabDoc!.tracks.some((ct) => ct.id === currentTrack.id)
                      ) {
                        showPlaylistToast(t('playlists.alreadyInPlaylistToast'));
                        return;
                      }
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
                        ? t('playlists.addedCurrentTrack')
                        : t('playlists.addPlayingTrack')}
                    </span>
                  </button>
                )}
              </div>

              <form onSubmit={handleCollabTrackSearch} className="flex gap-2">
                <input
                  type="text"
                  value={collabSearchQuery}
                  onChange={(e) => setCollabSearchQuery(e.target.value)}
                  placeholder={t('playlists.collabSearchPlaceholder')}
                  className="flex-1 px-3 py-2 rounded-[var(--radius-sm)] bg-black/55 border border-[var(--border-subtle)] focus:border-[var(--border-active)] text-xs font-mono text-white placeholder-white/35 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={isCollabSearching || !collabSearchQuery.trim()}
                  className="px-3.5 py-2 rounded-[var(--radius-sm)] bg-white/[0.08] hover:bg-white/[0.14] border border-[var(--border-subtle)] text-xs font-mono text-white disabled:opacity-50"
                >
                  {isCollabSearching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : t('common.find')}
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
                          if (activePlaylist.collabDoc!.tracks.some((ct) => ct.id === rt.id)) {
                            showPlaylistToast(t('playlists.alreadyInPlaylistToast'));
                            return;
                          }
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
                            <span>{t('common.added')}</span>
                          </>
                        ) : (
                          <>
                            <Plus className="w-3 h-3" />
                            <span>{t('common.add')}</span>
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
                    {t('playlists.collaboratorLog', {
                      tracksLabel: formatTracksCount(activePlaylist.collabDoc.tracks.length),
                    })}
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
                            playTrack(activePlaylist.tracks[idx], idx, activePlaylist.tracks);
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
                                  {t('playlists.addedBy', { name: ct.addedByName })}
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
                              title={t('table.removeFromPlaylist')}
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
            title={t('playlists.playlistTracksTitle')}
            playlistReorder={playlistReorderProp}
          />
        </div>
      ) : allPlaylists.length === 0 ? (
        <div className="py-16 px-6 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-center space-y-2">
          <ListMusic className="w-8 h-8 text-white/25 mx-auto" />
          <p className="font-display font-bold text-sm text-white/80">
            {t('playlists.noPlaylistsTitle')}
          </p>
          <p className="font-mono text-xs text-white/40 max-w-md mx-auto">
            {t('playlists.noPlaylistsDesc')}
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
                className="group flex flex-col justify-between p-5 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-colors duration-150 shadow-xl relative"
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

                    <button
                      type="button"
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (selectedPlaylistId === pl.id) {
                          setSelectedPlaylistId(null);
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
                      }}
                      className="absolute top-2.5 right-2.5 p-2 rounded-[var(--radius-sm)] bg-black/70 hover:bg-rose-500/25 border border-transparent hover:border-rose-400/40 text-white/60 hover:text-rose-200 transition-colors z-20"
                      title={
                        pl.isSystem
                          ? t('playlists.hideSystemTooltip')
                          : pl.collabDoc && pl.collabDoc.ownerUid !== authUser?.uid
                          ? t('playlists.leaveCollabTooltip')
                          : t('playlists.deleteTooltip')
                      }
                      aria-label={
                        pl.isSystem
                          ? t('playlists.hideSystemTooltip')
                          : pl.collabDoc && pl.collabDoc.ownerUid !== authUser?.uid
                          ? t('playlists.leaveCollabTooltip')
                          : t('playlists.deleteTooltip')
                      }
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>

                    {pl.collabDoc ? (
                      <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] font-mono text-[9px] font-bold shadow-[var(--glow-shadow)] z-20">
                        {t('playlists.collabCardBadge')} · {pl.collabDoc.memberUids.length}
                      </span>
                    ) : pl.importSource ? (
                      <span className="absolute top-2.5 left-2.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/75 border border-[var(--border-active)] text-white font-mono text-[9px] font-semibold z-20">
                        <RefreshCw
                          className={`w-2.5 h-2.5 text-[var(--accent)] ${
                            syncingPlaylistIds.includes(pl.id) ? 'animate-spin' : ''
                          }`}
                        />
                        <span>{formatProviderLabel(pl.importSource.provider)}</span>
                      </span>
                    ) : null}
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
                    <span>{formatTracksCount(pl.tracks.length)}</span>
                    <span
                      className={`uppercase text-[9px] px-1.5 py-0.5 rounded ${
                        pl.collabDoc
                          ? 'bg-[var(--accent)]/20 text-[var(--accent)] font-bold'
                          : 'bg-white/[0.04]'
                      }`}
                    >
                      {pl.collabDoc
                        ? t('playlists.collabCardBadge')
                        : pl.isSystem
                        ? t('playlists.systemBadge')
                        : t('playlists.vaultBadge')}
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
                            {t('common.cancel')}
                          </button>
                        </>
                      ) : allCached ? (
                        <button
                          type="button"
                          onClick={() => removePlaylistOffline(pl.id, pl.tracks)}
                          className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)]/15 hover:bg-rose-500/15 border border-[var(--border-active)] hover:border-rose-400/40 text-[10px] font-mono text-[var(--accent)] hover:text-rose-200 transition-colors"
                        >
                          <CheckCircle2 className="w-3 h-3" />
                          <span>{t('playlists.offlineSavedRemove')}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => downloadPlaylistOffline(pl.id, pl.tracks)}
                          className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--surface-2)] hover:bg-white/[0.1] border border-[var(--border-subtle)] text-[10px] font-mono text-white/80 hover:text-white transition-colors"
                        >
                          <Download className="w-3 h-3 text-[var(--accent)]" />
                          <span>
                            {t('playlists.downloadOfflineCard', {
                              cached: cachedCount,
                              total: streamTracks.length,
                            })}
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
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80">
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
                    {t('playlists.createModalTitle')}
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
                    {t('playlists.playlistTitleLabel')}
                  </label>
                  <input
                    type="text"
                    value={newPlaylistName}
                    onChange={(e) => setNewPlaylistName(e.target.value)}
                    placeholder={t('playlists.playlistTitlePlaceholder')}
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
                        <span>{t('playlists.populateLikedTitle')}</span>
                      </div>
                      <div className="text-[11px] text-white/50 font-mono mt-0.5">
                        {t('playlists.populateLikedDesc', {
                          tracksLabel: formatTracksCount(likedCount),
                        })}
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
                    {t('common.cancel')}
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)]"
                  >
                    {t('playlists.createBtn')}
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
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80">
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
                    {t('playlists.editModalTitle')}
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
                    {t('playlists.playlistTitleLabel')}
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
                    {t('playlists.descriptionLabel')}
                  </label>
                  <textarea
                    rows={2}
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                    placeholder={t('playlists.descriptionPlaceholder')}
                    className="w-full px-3.5 py-2 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white placeholder-white/30 focus:outline-none resize-none"
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-[10px] font-mono uppercase tracking-wider text-white/60 flex items-center gap-1.5">
                      <ImageIcon className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>{t('playlists.customCoverLabel')}</span>
                    </label>
                    {editCoverUrl && (
                      <button
                        type="button"
                        onClick={() => setEditCoverUrl('')}
                        className="text-[10px] font-mono text-white/45 hover:text-white underline"
                      >
                        {t('playlists.resetCover')}
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={editCoverUrl}
                      onChange={(e) => setEditCoverUrl(e.target.value)}
                      placeholder={t('playlists.customCoverPlaceholder')}
                      className="flex-1 px-3.5 py-2 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white placeholder-white/30 focus:outline-none font-mono"
                    />
                    <label className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] hover:bg-white/[0.12] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-xs font-mono text-white cursor-pointer shrink-0 transition-colors">
                      <Upload className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>{t('playlists.uploadCoverBtn')}</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleCoverFileUpload}
                        className="hidden"
                      />
                    </label>
                  </div>
                  {editCoverUrl && (
                    <div className="flex items-center gap-3 pt-1">
                      <div className="w-12 h-12 rounded-[var(--radius-sm)] overflow-hidden border border-[var(--border-active)] shrink-0 bg-black/40">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={editCoverUrl}
                          alt="Preview"
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <span className="text-[10px] font-mono text-white/45 truncate">
                        {editCoverUrl.startsWith('data:')
                          ? t('playlists.coverUploadedReady')
                          : editCoverUrl}
                      </span>
                    </div>
                  )}

                  {editCandidateCovers.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      <div className="text-[10px] font-mono text-white/40">
                        {t('playlists.pickCoverHint')}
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
                                onError={(e) => {
                                  (e.currentTarget as HTMLImageElement).style.display = 'none';
                                }}
                              />
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {editingPlaylist?.importSource && (
                  <div className="p-3 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[10px] font-mono uppercase tracking-wider text-white/55 flex items-center gap-1.5">
                          <RefreshCw className="w-3 h-3 text-[var(--accent)] shrink-0" />
                          <span>
                            {t('playlists.syncLinkedSourceLabel')} •{' '}
                            {formatProviderLabel(editingPlaylist.importSource.provider)}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-white/45 truncate mt-0.5">
                          {editingPlaylist.importSource.url}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => unlinkPlaylistImportSource(editingPlaylist.id)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-[11px] font-mono text-rose-200 shrink-0 transition-colors"
                      >
                        <Link2Off className="w-3 h-3" />
                        <span>{t('playlists.syncUnlinkBtn')}</span>
                      </button>
                    </div>
                    <p className="text-[10px] font-mono text-white/40">
                      {t('playlists.syncUnlinkHint')}
                    </p>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
                  <button
                    type="button"
                    onClick={() => setEditingPlaylistId(null)}
                    className="px-4 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white"
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs hover:opacity-90 shadow-[var(--glow-shadow)]"
                  >
                    {t('playlists.saveChanges')}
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
                        <span>{t('playlists.sharedSnapshotBadge')}</span>
                      </div>
                      <h3 className="font-display font-black text-lg text-white">
                        {incomingSharedPlaylist.name}
                      </h3>
                      <p className="text-xs font-mono text-white/45">
                        {t('playlists.playableTracksIncluded', {
                          tracksLabel: formatTracksCount(hydrated.length),
                        })}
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
                        <span>{t('playlists.playAll', { count: hydrated.length })}</span>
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
                        <span>{t('playlists.saveToMyPlaylists')}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setIncomingSharedPlaylist(null)}
                        className="p-2 rounded-[var(--radius-sm)] text-white/45 hover:text-white hover:bg-white/[0.06]"
                        aria-label={t('common.close')}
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
                          <span className="text-white/45 truncate">- {t.artist}</span>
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

      {/* Modal: Import YouTube / Spotify / SoundCloud Playlist & Album */}
      <AnimatePresence>
        {showImportModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="w-full max-w-lg p-6 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-[var(--glow-shadow)] space-y-5 max-h-[86dvh] flex flex-col"
            >
              {(() => {
                const importBusy =
                  isImporting ||
                  isLoadingSpotify ||
                  isLoadingSoundcloud ||
                  isMatchingExternal ||
                  isRetryingUnmatched;
                const isSoundcloudTab = importTab === 'soundcloud';
                const activeExternalPreview = isSoundcloudTab ? soundcloudPreview : spotifyPreview;
                const activeExternalError = isSoundcloudTab ? soundcloudError : spotifyError;
                const activeExternalLoading = isSoundcloudTab
                  ? isLoadingSoundcloud
                  : isLoadingSpotify;
                const activeExternalUrl = isSoundcloudTab ? soundcloudUrl : spotifyUrl;
                const activeExternalEditableName = isSoundcloudTab
                  ? soundcloudEditableName
                  : spotifyEditableName;

                return (
                  <>
                    <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3 shrink-0">
                      <div className="flex items-center gap-2">
                        {importTab === 'spotify' ? (
                          <Disc3 className="w-4 h-4 text-[var(--accent)]" />
                        ) : importTab === 'soundcloud' ? (
                          <Cloud className="w-4 h-4 text-[var(--accent)]" />
                        ) : importTab === 'text' ? (
                          <FileText className="w-4 h-4 text-[var(--accent)]" />
                        ) : (
                          <Download className="w-4 h-4 text-[var(--accent)]" />
                        )}
                        <h3 className="font-display font-bold text-base text-white">
                          {externalImportSummary
                            ? t('playlists.importSummaryTitle')
                            : importTab === 'text'
                            ? t('playlists.universalModalTitle')
                            : importTab === 'spotify'
                            ? spotifyPreview
                              ? t('playlists.importModalTitleSpotifyPreview')
                              : t('playlists.importModalTitleSpotify')
                            : importTab === 'soundcloud'
                            ? soundcloudPreview
                              ? t('playlists.importModalTitleSoundcloudPreview')
                              : t('playlists.importModalTitleSoundcloud')
                            : importPreview
                            ? t('playlists.importModalTitleYtPreview')
                            : t('playlists.importModalTitleYt')}
                        </h3>
                      </div>
                      <button
                        onClick={() => {
                          if (!importBusy) {
                            setShowImportModal(false);
                            setImportPreview(null);
                            setSpotifyPreview(null);
                            setSoundcloudPreview(null);
                            setExternalImportSummary(null);
                            setShowUnmatchedTracks(false);
                          }
                        }}
                        disabled={importBusy}
                        className="p-1 rounded-lg text-white/50 hover:text-white disabled:opacity-30"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    {/* Source Tabs: YouTube vs Spotify vs SoundCloud vs Text/CSV */}
                    {!externalImportSummary && (
                      <div className="grid grid-cols-2 sm:grid-cols-4 p-1 gap-1 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] shrink-0">
                        {(
                          [
                            { id: 'youtube', label: t('playlists.tabYtPlaylist') },
                            { id: 'spotify', label: t('playlists.tabSpotifyPlaylist') },
                            { id: 'soundcloud', label: t('playlists.tabSoundcloudPlaylist') },
                            { id: 'text', label: t('playlists.tabUniversalTextCsv') },
                          ] as const
                        ).map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            disabled={importBusy}
                            onClick={() => {
                              setImportTab(tab.id);
                              setImportError(null);
                              setSpotifyError(null);
                              setSoundcloudError(null);
                              setUniversalError(null);
                            }}
                            className={`py-1.5 px-2 rounded-[var(--radius-sm)] text-[11px] font-mono transition-colors disabled:opacity-50 truncate ${
                              importTab === tab.id
                                ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                                : 'text-white/55 hover:text-white'
                            }`}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>
                    )}

                    {externalImportSummary ? (
                      <div className="flex flex-col flex-1 min-h-0 space-y-4">
                        <div className="p-4 rounded-[var(--radius-md)] bg-emerald-500/10 border border-emerald-500/30 space-y-2">
                          <div className="flex items-center gap-2 text-emerald-300 font-bold text-sm">
                            <CheckCircle2 className="w-4 h-4 shrink-0" />
                            <span className="truncate">{externalImportSummary.playlistName}</span>
                          </div>
                          <div className="grid grid-cols-3 gap-2 pt-1">
                            <div className="p-2 rounded-[var(--radius-sm)] bg-black/40 border border-white/[0.06]">
                              <div className="text-[10px] font-mono text-white/45 uppercase">
                                {t('playlists.summaryLoaded')}
                              </div>
                              <div className="text-sm font-mono font-bold text-white">
                                {externalImportSummary.totalTracks &&
                                externalImportSummary.totalTracks > externalImportSummary.loaded
                                  ? `${externalImportSummary.loaded}/${externalImportSummary.totalTracks}`
                                  : externalImportSummary.loaded}
                              </div>
                            </div>
                            <div className="p-2 rounded-[var(--radius-sm)] bg-black/40 border border-white/[0.06]">
                              <div className="text-[10px] font-mono text-white/45 uppercase">
                                {t('playlists.summaryMatched')}
                              </div>
                              <div className="text-sm font-mono font-bold text-emerald-300">
                                {externalImportSummary.matched}
                              </div>
                            </div>
                            <div className="p-2 rounded-[var(--radius-sm)] bg-black/40 border border-white/[0.06]">
                              <div className="text-[10px] font-mono text-white/45 uppercase">
                                {t('playlists.summaryUnmatched')}
                              </div>
                              <div
                                className={`text-sm font-mono font-bold ${
                                  externalImportSummary.unmatched.length > 0
                                    ? 'text-amber-300'
                                    : 'text-white/50'
                                }`}
                              >
                                {externalImportSummary.unmatched.length}
                              </div>
                            </div>
                          </div>
                          {(externalImportSummary.matchedSoundcloud > 0 ||
                            externalImportSummary.matchedCatalog > 0) && (
                            <div className="pt-1 text-[11px] font-mono text-white/65">
                              {externalImportSummary.matchedCatalog > 0
                                ? t('playlists.externalMatchedBreakdownCatalog', {
                                    yt: externalImportSummary.matchedYoutube,
                                    sc: externalImportSummary.matchedSoundcloud,
                                    cat: externalImportSummary.matchedCatalog,
                                  })
                                : t('playlists.externalMatchedBreakdown', {
                                    yt: externalImportSummary.matchedYoutube,
                                    sc: externalImportSummary.matchedSoundcloud,
                                  })}
                            </div>
                          )}
                        </div>

                        {externalImportSummary.truncatedBySpotifyLimit && (
                          <div className="p-3 rounded-[var(--radius-md)] bg-amber-500/10 border border-amber-400/35 space-y-2 text-xs text-amber-200">
                            <div className="flex items-start gap-2">
                              <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                              <span>
                                {externalImportSummary.totalTracks &&
                                externalImportSummary.totalTracks > externalImportSummary.loaded
                                  ? t('playlists.spotifyTruncatedNotice', {
                                      fetched: externalImportSummary.loaded,
                                      total: externalImportSummary.totalTracks,
                                    })
                                  : t('playlists.spotifyTruncatedNoticeCap', {
                                      fetched: externalImportSummary.loaded,
                                    })}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setExternalImportSummary(null);
                                setShowUnmatchedTracks(false);
                                setSpotifyPreview(null);
                                setImportTab('text');
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-[11px] font-mono font-bold text-amber-100 transition-colors"
                            >
                              <FileText className="w-3.5 h-3.5" />
                              <span>{t('playlists.switchToCsvImportBtn')}</span>
                            </button>
                          </div>
                        )}

                        {externalImportSummary.unmatched.length > 0 && (
                          <div className="flex flex-col min-h-0 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => setShowUnmatchedTracks((v) => !v)}
                                className="flex items-center gap-1.5 text-xs font-mono text-amber-200 hover:text-white transition-colors"
                              >
                                {showUnmatchedTracks ? (
                                  <ChevronUp className="w-3.5 h-3.5" />
                                ) : (
                                  <ChevronDown className="w-3.5 h-3.5" />
                                )}
                                <span>
                                  {t('playlists.unmatchedListToggle', {
                                    count: externalImportSummary.unmatched.length,
                                  })}
                                </span>
                              </button>

                              <button
                                type="button"
                                onClick={handleRetryUnmatchedExternal}
                                disabled={isRetryingUnmatched}
                                className="flex items-center gap-1.5 px-3 py-1 rounded-[var(--radius-sm)] bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/35 text-[11px] font-mono font-bold text-amber-200 transition-colors disabled:opacity-50"
                              >
                                <RefreshCw
                                  className={`w-3 h-3 ${isRetryingUnmatched ? 'animate-spin' : ''}`}
                                />
                                <span>
                                  {isRetryingUnmatched
                                    ? t('playlists.retryingUnmatched')
                                    : t('playlists.retryUnmatchedBtn')}
                                </span>
                              </button>
                            </div>

                            {showUnmatchedTracks && (
                              <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                                {externalImportSummary.unmatched.map((ut, idx) => (
                                  <div
                                    key={`unmatched-${idx}-${ut.title}`}
                                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--surface-2)] border border-[var(--border-subtle)] text-xs"
                                  >
                                    <div className="min-w-0 flex-1">
                                      <div className="font-medium text-white truncate">{ut.title}</div>
                                      <div className="text-[10px] text-white/45 truncate">
                                        {ut.artist}
                                      </div>
                                    </div>
                                    {ut.durationSec > 0 && (
                                      <span className="font-mono text-[10px] text-white/40 shrink-0">
                                        {formatTime(ut.durationSec)}
                                      </span>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)] shrink-0">
                          <button
                            type="button"
                            disabled={isRetryingUnmatched}
                            onClick={() => {
                              setSelectedPlaylistId(externalImportSummary.playlistId);
                              setExternalImportSummary(null);
                              setShowUnmatchedTracks(false);
                              setShowImportModal(false);
                            }}
                            className="flex items-center gap-2 px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)] disabled:opacity-50"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>{t('playlists.openPlaylistBtn')}</span>
                          </button>
                        </div>
                      </div>
                    ) : importTab === 'text' ? (
                      <div className="flex flex-col flex-1 min-h-0 space-y-3.5 overflow-y-auto">
                        <div className="flex items-center justify-between gap-2">
                          <label className="text-[11px] font-mono uppercase tracking-wider text-white/60">
                            {t('playlists.universalNameLabel')}
                          </label>
                          <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--surface-2)] hover:bg-white/[0.12] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-[11px] font-mono text-white cursor-pointer transition-colors">
                            <Upload className="w-3 h-3 text-[var(--accent)]" />
                            <span>{t('playlists.universalUploadFileBtn')}</span>
                            <input
                              type="file"
                              accept=".csv,.txt,text/csv,text/plain"
                              onChange={handleUniversalFilePick}
                              disabled={isMatchingExternal}
                              className="hidden"
                            />
                          </label>
                        </div>

                        <input
                          type="text"
                          value={universalPlaylistName}
                          onChange={(e) => setUniversalPlaylistName(e.target.value)}
                          placeholder={t('playlists.universalNamePlaceholder')}
                          disabled={isMatchingExternal}
                          className="w-full px-3.5 py-2 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white placeholder-white/30 focus:outline-none disabled:opacity-50"
                        />

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-[10px] font-mono">
                            <span className="text-white/55 uppercase tracking-wider">
                              {t('playlists.universalPasteLabel')}
                            </span>
                            <span className="text-[var(--accent)] font-bold">
                              {t('playlists.universalDetectedCount', {
                                count: parsedUniversalTracks.length,
                              })}
                            </span>
                          </div>
                          <textarea
                            rows={6}
                            value={universalRawText}
                            onChange={(e) => {
                              setUniversalRawText(e.target.value);
                              setUniversalError(null);
                            }}
                            disabled={isMatchingExternal}
                            placeholder={t('playlists.universalPlaceholder')}
                            className="w-full px-3 py-2.5 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/25 focus:outline-none resize-none disabled:opacity-50"
                          />
                          <p className="text-[10px] font-mono text-white/40">
                            {t('playlists.universalHint')}
                          </p>
                        </div>

                        <label className="flex items-start gap-2.5 p-2.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-colors">
                          <input
                            type="checkbox"
                            checked={keepRareAsCatalog}
                            onChange={(e) => setKeepRareAsCatalog(e.target.checked)}
                            disabled={isMatchingExternal}
                            className="mt-0.5 accent-[var(--accent)] w-3.5 h-3.5 rounded cursor-pointer shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                              <Sparkles className="w-3 h-3 text-[var(--accent)] shrink-0" />
                              <span>{t('playlists.keepRareTracksLabel')}</span>
                            </div>
                            <div className="text-[10px] font-mono text-white/45 mt-0.5">
                              {t('playlists.keepRareTracksDesc')}
                            </div>
                          </div>
                        </label>

                        <label className="flex items-start gap-2.5 p-2.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-colors">
                          <input
                            type="checkbox"
                            checked={trainTasteOnImport}
                            onChange={(e) => setTrainTasteOnImport(e.target.checked)}
                            disabled={isMatchingExternal}
                            className="mt-0.5 accent-[var(--accent)] w-3.5 h-3.5 rounded cursor-pointer shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                              <Sparkles className="w-3 h-3 text-[var(--accent)] shrink-0" />
                              <span>{t('playlists.trainWaveCheckboxLabel')}</span>
                            </div>
                            <div className="text-[10px] font-mono text-white/45 mt-0.5">
                              {t('playlists.trainWaveCheckboxDesc')}
                            </div>
                          </div>
                        </label>

                        {isMatchingExternal && (
                          <div className="p-3 rounded-[var(--radius-md)] bg-[var(--accent)]/10 border border-[var(--border-active)] space-y-2">
                            <div className="flex items-center justify-between text-xs font-mono">
                              <span className="text-white flex items-center gap-1.5">
                                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                                <span>
                                  {t('playlists.matchingProgress', {
                                    done: externalMatchProgress.done,
                                    total: externalMatchProgress.total,
                                    matched: externalMatchProgress.matched,
                                  })}
                                </span>
                              </span>
                              <button
                                type="button"
                                onClick={() => externalAbortRef.current?.abort()}
                                className="flex items-center gap-1 text-[11px] text-rose-300 hover:text-rose-200"
                              >
                                <StopCircle className="w-3.5 h-3.5" />
                                <span>{t('common.cancel')}</span>
                              </button>
                            </div>
                            <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                              <div
                                className="h-full bg-[var(--accent)] transition-all duration-200"
                                style={{
                                  width: `${
                                    externalMatchProgress.total > 0
                                      ? Math.round(
                                          (externalMatchProgress.done /
                                            externalMatchProgress.total) *
                                            100
                                        )
                                      : 0
                                  }%`,
                                }}
                              />
                            </div>
                          </div>
                        )}

                        {universalError && (
                          <div className="p-3 rounded-[var(--radius-md)] bg-rose-500/10 border border-rose-500/30 flex items-start gap-2.5 text-xs text-rose-300">
                            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                            <span>{universalError}</span>
                          </div>
                        )}

                        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)] shrink-0">
                          <button
                            type="button"
                            onClick={() => setShowImportModal(false)}
                            disabled={isMatchingExternal}
                            className="px-4 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white disabled:opacity-40"
                          >
                            {t('common.cancel')}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleMatchAndImportUniversal()}
                            disabled={isMatchingExternal || parsedUniversalTracks.length === 0}
                            className="flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)] hover:opacity-90 disabled:opacity-40"
                          >
                            {isMatchingExternal ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Download className="w-3.5 h-3.5" />
                            )}
                            <span>{t('playlists.universalImportBtn')}</span>
                          </button>
                        </div>
                      </div>
                    ) : importTab === 'youtube' ? (
                      !importPreview ? (
                        <form onSubmit={handleImportPreview} className="space-y-4">
                          <div>
                            <label className="block text-xs font-mono uppercase tracking-wider text-white/60 mb-1.5">
                              {t('playlists.ytUrlLabel')}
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
                              {t('playlists.ytUrlHint')}
                            </p>
                          </div>

                          <label className="flex items-start gap-2.5 p-2.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-colors">
                            <input
                              type="checkbox"
                              checked={importAutoSync}
                              onChange={(e) => setImportAutoSync(e.target.checked)}
                              disabled={isImporting}
                              className="mt-0.5 accent-[var(--accent)] w-3.5 h-3.5 rounded cursor-pointer shrink-0"
                            />
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                                <RefreshCw className="w-3 h-3 text-[var(--accent)] shrink-0" />
                                <span>{t('playlists.autoSyncCheckboxLabel')}</span>
                              </div>
                              <div className="text-[10px] font-mono text-white/45 mt-0.5">
                                {t('playlists.autoSyncCheckboxDesc')}
                              </div>
                            </div>
                          </label>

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
                              {t('common.cancel')}
                            </button>
                            <button
                              type="submit"
                              disabled={isImporting || !importUrl.trim()}
                              className="flex items-center gap-2 px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)] disabled:opacity-50 disabled:pointer-events-none"
                            >
                              {isImporting ? (
                                <>
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  <span>{t('playlists.fetchingTracklist')}</span>
                                </>
                              ) : (
                                <>
                                  <Download className="w-3.5 h-3.5" />
                                  <span>{t('playlists.fetchPreview')}</span>
                                </>
                              )}
                            </button>
                          </div>
                        </form>
                      ) : (
                        <div className="flex flex-col flex-1 min-h-0 space-y-4">
                          <div>
                            <label className="block text-[10px] font-mono uppercase tracking-wider text-white/55 mb-1">
                              {t('playlists.savePlaylistTitleLabel', {
                                tracksLabel: formatTracksCount(importPreview.tracks.length),
                              })}
                            </label>
                            <input
                              type="text"
                              value={previewEditableName}
                              onChange={(e) => setPreviewEditableName(e.target.value)}
                              className="w-full px-3.5 py-2 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-sm text-white focus:outline-none"
                            />
                          </div>

                          {(importPreview.skippedUnavailableCount || 0) > 0 && (
                            <div className="p-2.5 rounded-[var(--radius-md)] bg-amber-500/10 border border-amber-400/30 flex items-start gap-2 text-xs text-amber-200 shrink-0">
                              <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                              <span>
                                {t('playlists.ytSkippedUnavailableNotice', {
                                  count: importPreview.skippedUnavailableCount || 0,
                                })}
                              </span>
                            </div>
                          )}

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
                                  <div className="text-xs font-semibold text-white truncate">
                                    {t.title}
                                  </div>
                                  <div className="text-[10px] text-white/45 truncate">
                                    {t.artist}
                                  </div>
                                </div>
                                {t.duration > 0 && (
                                  <span className="font-mono text-[10px] text-white/40 shrink-0">
                                    {formatTime(t.duration)}
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>

                          <div className="space-y-2 shrink-0">
                            <label className="flex items-start gap-2.5 p-2.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-colors">
                              <input
                                type="checkbox"
                                checked={importAutoSync}
                                onChange={(e) => setImportAutoSync(e.target.checked)}
                                className="mt-0.5 accent-[var(--accent)] w-3.5 h-3.5 rounded cursor-pointer shrink-0"
                              />
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                                  <RefreshCw className="w-3 h-3 text-[var(--accent)] shrink-0" />
                                  <span>{t('playlists.autoSyncCheckboxLabel')}</span>
                                </div>
                                <div className="text-[10px] font-mono text-white/45 mt-0.5">
                                  {t('playlists.autoSyncCheckboxDesc')}
                                </div>
                              </div>
                            </label>
                            <label className="flex items-start gap-2.5 p-2.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-colors">
                              <input
                                type="checkbox"
                                checked={trainTasteOnImport}
                                onChange={(e) => setTrainTasteOnImport(e.target.checked)}
                                className="mt-0.5 accent-[var(--accent)] w-3.5 h-3.5 rounded cursor-pointer shrink-0"
                              />
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                                  <Sparkles className="w-3 h-3 text-[var(--accent)] shrink-0" />
                                  <span>{t('playlists.trainWaveCheckboxLabel')}</span>
                                </div>
                                <div className="text-[10px] font-mono text-white/45 mt-0.5">
                                  {t('playlists.trainWaveCheckboxDesc')}
                                </div>
                              </div>
                            </label>
                          </div>

                          <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)] shrink-0">
                            <button
                              type="button"
                              onClick={() => setImportPreview(null)}
                              className="px-3.5 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white transition-colors"
                            >
                              ← {t('common.back')}
                            </button>
                            <button
                              type="button"
                              onClick={handleConfirmSavePreview}
                              className="flex items-center gap-2 px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)]"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>
                                {t('playlists.savePlaylistBtn', {
                                  tracksLabel: formatTracksCount(importPreview.tracks.length),
                                })}
                              </span>
                            </button>
                          </div>
                        </div>
                      )
                    ) : !activeExternalPreview ? (
                      <form
                        onSubmit={
                          isSoundcloudTab ? handleLoadSoundcloudPreview : handleLoadSpotifyPreview
                        }
                        className="space-y-4"
                      >
                        <div>
                          <label className="block text-xs font-mono uppercase tracking-wider text-white/60 mb-1.5">
                            {isSoundcloudTab
                              ? t('playlists.soundcloudUrlLabel')
                              : t('playlists.spotifyUrlLabel')}
                          </label>
                          <input
                            type="text"
                            value={activeExternalUrl}
                            onChange={(e) =>
                              isSoundcloudTab
                                ? setSoundcloudUrl(e.target.value)
                                : setSpotifyUrl(e.target.value)
                            }
                            placeholder={
                              isSoundcloudTab
                                ? 'https://soundcloud.com/user/sets/playlist'
                                : 'https://open.spotify.com/playlist/...'
                            }
                            autoFocus
                            disabled={activeExternalLoading}
                            className="w-full px-3.5 py-2.5 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-sm text-white placeholder-white/30 focus:outline-none transition-colors disabled:opacity-50"
                          />
                          <p className="text-[10px] text-white/40 font-mono mt-1.5">
                            {isSoundcloudTab
                              ? t('playlists.soundcloudUrlHint')
                              : t('playlists.spotifyUrlHint')}
                          </p>
                        </div>

                        <label className="flex items-start gap-2.5 p-2.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-colors">
                          <input
                            type="checkbox"
                            checked={importAutoSync}
                            onChange={(e) => setImportAutoSync(e.target.checked)}
                            disabled={activeExternalLoading}
                            className="mt-0.5 accent-[var(--accent)] w-3.5 h-3.5 rounded cursor-pointer shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                              <RefreshCw className="w-3 h-3 text-[var(--accent)] shrink-0" />
                              <span>{t('playlists.autoSyncCheckboxLabel')}</span>
                            </div>
                            <div className="text-[10px] font-mono text-white/45 mt-0.5">
                              {t('playlists.autoSyncCheckboxDesc')}
                            </div>
                          </div>
                        </label>

                        {activeExternalError && (
                          <div className="p-3 rounded-[var(--radius-md)] bg-rose-500/10 border border-rose-500/30 flex items-start gap-2.5 text-xs text-rose-300">
                            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                            <span>{activeExternalError}</span>
                          </div>
                        )}

                        <div className="flex items-center justify-end gap-2 pt-2">
                          <button
                            type="button"
                            onClick={() => setShowImportModal(false)}
                            disabled={activeExternalLoading}
                            className="px-4 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white transition-colors disabled:opacity-40"
                          >
                            {t('common.cancel')}
                          </button>
                          <button
                            type="submit"
                            disabled={activeExternalLoading || !activeExternalUrl.trim()}
                            className="flex items-center gap-2 px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)] disabled:opacity-50 disabled:pointer-events-none"
                          >
                            {activeExternalLoading ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>
                                  {isSoundcloudTab
                                    ? t('playlists.loadingSoundcloud')
                                    : t('playlists.loadingSpotify')}
                                </span>
                              </>
                            ) : (
                              <>
                                {isSoundcloudTab ? (
                                  <Cloud className="w-3.5 h-3.5" />
                                ) : (
                                  <Disc3 className="w-3.5 h-3.5" />
                                )}
                                <span>
                                  {isSoundcloudTab
                                    ? t('playlists.loadSoundcloudTracks')
                                    : t('playlists.loadSpotifyTracks')}
                                </span>
                              </>
                            )}
                          </button>
                        </div>
                      </form>
                    ) : (
                      <div className="flex flex-col flex-1 min-h-0 space-y-4">
                        {/* External Playlist Header Summary & Editable Title */}
                        <div className="flex items-center gap-3">
                          <CoverArt
                            seed={hashString(
                              !isSoundcloudTab && spotifyPreview?.spotifyId
                                ? spotifyPreview.spotifyId
                                : activeExternalPreview.title
                            )}
                            coverUrl={activeExternalPreview.coverUrl}
                            size={56}
                            className="rounded-[var(--radius-md)] shrink-0"
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <input
                              type="text"
                              value={activeExternalEditableName}
                              onChange={(e) =>
                                isSoundcloudTab
                                  ? setSoundcloudEditableName(e.target.value)
                                  : setSpotifyEditableName(e.target.value)
                              }
                              disabled={isMatchingExternal}
                              className="w-full px-3 py-1.5 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-sm font-bold text-white focus:outline-none disabled:opacity-60"
                            />
                            <div className="text-[10px] font-mono text-white/45 truncate">
                              {isSoundcloudTab
                                ? `${t('playlists.soundcloudSourceLabel')} • ${formatTracksCount(
                                    activeExternalPreview.tracks.length
                                  )}`
                                : `Spotify ${spotifyPreview?.kind || 'playlist'} • ${
                                    spotifyPreview?.ownerOrArtist || 'Spotify'
                                  } • ${formatTracksCount(activeExternalPreview.tracks.length)}`}
                            </div>
                          </div>
                        </div>

                        {/* Live Match Progress Bar */}
                        {isMatchingExternal && (
                          <div className="p-3 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-active)] space-y-2">
                            <div className="flex items-center justify-between text-xs font-mono">
                              <span className="text-white flex items-center gap-1.5">
                                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                                <span>
                                  {t('playlists.matchingProgress', {
                                    matched: externalMatchProgress.matched,
                                    total: externalMatchProgress.total,
                                    done: externalMatchProgress.done,
                                  })}
                                </span>
                              </span>
                              <span className="text-[var(--accent)] font-bold">
                                {externalMatchProgress.total > 0
                                  ? Math.round(
                                      (externalMatchProgress.done /
                                        externalMatchProgress.total) *
                                        100
                                    )
                                  : 0}
                                %
                              </span>
                            </div>
                            <div className="w-full h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                              <div
                                className="h-full bg-[var(--accent)] transition-all duration-300"
                                style={{
                                  width: `${
                                    externalMatchProgress.total > 0
                                      ? Math.round(
                                          (externalMatchProgress.done /
                                            externalMatchProgress.total) *
                                            100
                                        )
                                      : 0
                                  }%`,
                                }}
                              />
                            </div>
                          </div>
                        )}

                        {activeExternalError && (
                          <div className="p-2.5 rounded-[var(--radius-md)] bg-rose-500/10 border border-rose-500/30 flex items-start gap-2 text-xs text-rose-300 shrink-0">
                            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                            <span>{activeExternalError}</span>
                          </div>
                        )}

                        {/* External Tracklist Preview */}
                        {!isSoundcloudTab && spotifyPreview?.truncatedBySpotifyLimit && !isMatchingExternal && (
                          <div className="p-3 rounded-[var(--radius-md)] bg-amber-500/10 border border-amber-400/35 space-y-2 text-xs text-amber-200 shrink-0">
                            <div className="flex items-start gap-2">
                              <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                              <span>
                                {spotifyPreview.totalTracks &&
                                spotifyPreview.totalTracks > spotifyPreview.tracks.length
                                  ? t('playlists.spotifyTruncatedNotice', {
                                      fetched: spotifyPreview.tracks.length,
                                      total: spotifyPreview.totalTracks,
                                    })
                                  : t('playlists.spotifyTruncatedNoticeCap', {
                                      fetched: spotifyPreview.tracks.length,
                                    })}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setSpotifyPreview(null);
                                setSpotifyError(null);
                                setImportTab('text');
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-[11px] font-mono font-bold text-amber-100 transition-colors"
                            >
                              <FileText className="w-3.5 h-3.5" />
                              <span>{t('playlists.switchToCsvImportBtn')}</span>
                            </button>
                          </div>
                        )}

                        <div className="flex-1 min-h-0 max-h-56 overflow-y-auto space-y-1.5 pr-1">
                          {activeExternalPreview.tracks.map((st, idx) => (
                            <div
                              key={`${importTab}-${idx}-${st.title}`}
                              className="flex items-center justify-between gap-2.5 p-2 rounded-[var(--radius-sm)] bg-[var(--surface-2)] border border-[var(--border-subtle)]"
                            >
                              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                <span className="font-mono text-[10px] text-[var(--accent)] w-5 shrink-0">
                                  {idx + 1}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="text-xs font-semibold text-white truncate">
                                    {st.title}
                                  </div>
                                  <div className="text-[10px] text-white/45 truncate">
                                    {st.artist}
                                  </div>
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                {'nativeTrack' in st && st.nativeTrack && (
                                  <span className="px-1.5 py-0.5 rounded bg-[var(--accent)]/15 border border-[var(--border-active)] font-mono text-[9px] font-bold text-[var(--accent)]">
                                    SC
                                  </span>
                                )}
                                {'needsYoutubeMatch' in st && st.needsYoutubeMatch && (
                                  <span className="px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/15 font-mono text-[9px] text-white/55">
                                    YT
                                  </span>
                                )}
                                {st.durationSec > 0 && (
                                  <span className="font-mono text-[10px] text-white/40">
                                    {formatTime(st.durationSec)}
                                  </span>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>

                        {!isMatchingExternal && (
                          <div className="space-y-2 shrink-0">
                            <label className="flex items-start gap-2.5 p-2.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-colors">
                              <input
                                type="checkbox"
                                checked={importAutoSync}
                                onChange={(e) => setImportAutoSync(e.target.checked)}
                                className="mt-0.5 accent-[var(--accent)] w-3.5 h-3.5 rounded cursor-pointer shrink-0"
                              />
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                                  <RefreshCw className="w-3 h-3 text-[var(--accent)] shrink-0" />
                                  <span>{t('playlists.autoSyncCheckboxLabel')}</span>
                                </div>
                                <div className="text-[10px] font-mono text-white/45 mt-0.5">
                                  {t('playlists.autoSyncCheckboxDesc')}
                                </div>
                              </div>
                            </label>
                            <label className="flex items-start gap-2.5 p-2.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-colors">
                              <input
                                type="checkbox"
                                checked={keepRareAsCatalog}
                                onChange={(e) => setKeepRareAsCatalog(e.target.checked)}
                                className="mt-0.5 accent-[var(--accent)] w-3.5 h-3.5 rounded cursor-pointer shrink-0"
                              />
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                                  <Sparkles className="w-3 h-3 text-[var(--accent)] shrink-0" />
                                  <span>{t('playlists.keepRareTracksLabel')}</span>
                                </div>
                                <div className="text-[10px] font-mono text-white/45 mt-0.5">
                                  {t('playlists.keepRareTracksDesc')}
                                </div>
                              </div>
                            </label>
                            <label className="flex items-start gap-2.5 p-2.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-colors">
                              <input
                                type="checkbox"
                                checked={trainTasteOnImport}
                                onChange={(e) => setTrainTasteOnImport(e.target.checked)}
                                className="mt-0.5 accent-[var(--accent)] w-3.5 h-3.5 rounded cursor-pointer shrink-0"
                              />
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                                  <Sparkles className="w-3 h-3 text-[var(--accent)] shrink-0" />
                                  <span>{t('playlists.trainWaveCheckboxLabel')}</span>
                                </div>
                                <div className="text-[10px] font-mono text-white/45 mt-0.5">
                                  {t('playlists.trainWaveCheckboxDesc')}
                                </div>
                              </div>
                            </label>
                          </div>
                        )}

                        {/* Footer Actions */}
                        <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)] shrink-0">
                          {isMatchingExternal ? (
                            <button
                              type="button"
                              onClick={handleCancelExternalMatch}
                              className="w-full flex items-center justify-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-xs font-mono font-bold text-rose-200 transition-colors"
                            >
                              <StopCircle className="w-4 h-4" />
                              <span>{t('playlists.cancelImport')}</span>
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  if (isSoundcloudTab) {
                                    setSoundcloudPreview(null);
                                    setSoundcloudError(null);
                                  } else {
                                    setSpotifyPreview(null);
                                    setSpotifyError(null);
                                  }
                                }}
                                className="px-3.5 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white transition-colors"
                              >
                                ← {t('common.back')}
                              </button>
                              <button
                                type="button"
                                onClick={
                                  isSoundcloudTab
                                    ? handleMatchAndImportSoundcloud
                                    : handleMatchAndImportSpotify
                                }
                                className="flex items-center gap-2 px-5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)]"
                              >
                                <Sparkles className="w-3.5 h-3.5" />
                                <span>{t('playlists.spotifyMatchBtn')}</span>
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default PlaylistsView;
