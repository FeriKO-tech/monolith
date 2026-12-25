'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  HardDrive,
  Library,
  Trash2,
  Heart,
  CheckCircle2,
  Pin,
  Sparkles,
  Users,
  UserMinus,
} from 'lucide-react';
import { useMonolithStore, TrackItem } from '@/lib/store';
import { CoverArt } from '@/components/ui/CoverArt';
import {
  AUTO_CACHE_MAX_BYTES,
  AUTO_CACHE_MAX_TRACKS,
  getOfflineTrackSnapshotMeta,
} from '@/lib/offlineCache';
import { TrackTable } from '@/components/discover/TrackTable';
import { useTranslation } from '@/lib/i18n';

export const LibraryView: React.FC = () => {
  const { t, formatTracksCount } = useTranslation();
  const {
    library,
    playlists,
    queue,
    currentTrack,
    likedIds,
    pinnedOfflineIds,
    autoOfflineIds,
    pinnedStorageBytes,
    autoStorageBytes,
    offlineStorageBytes,
    autoCacheEnabled,
    setAutoCacheEnabled,
    clearAutoCache,
    clearAllOfflineCache,
    removeTrackFromVault,
    removeOfflineTrack,
    activeTab,
    setActiveTab,
    followedArtists,
    toggleFollowArtist,
    openArtistPage,
  } = useMonolithStore(
    useShallow((s) => ({
      library: s.library,
      playlists: s.playlists,
      queue: s.queue,
      currentTrack: s.currentTrack,
      likedIds: s.likedIds,
      pinnedOfflineIds: s.pinnedOfflineIds,
      autoOfflineIds: s.autoOfflineIds,
      pinnedStorageBytes: s.pinnedStorageBytes,
      autoStorageBytes: s.autoStorageBytes,
      offlineStorageBytes: s.offlineStorageBytes,
      autoCacheEnabled: s.autoCacheEnabled,
      setAutoCacheEnabled: s.setAutoCacheEnabled,
      clearAutoCache: s.clearAutoCache,
      clearAllOfflineCache: s.clearAllOfflineCache,
      removeTrackFromVault: s.removeTrackFromVault,
      removeOfflineTrack: s.removeOfflineTrack,
      activeTab: s.libraryFilterTab,
      setActiveTab: s.setLibraryFilterTab,
      followedArtists: s.followedArtists,
      toggleFollowArtist: s.toggleFollowArtist,
      openArtistPage: s.openArtistPage,
    }))
  );

  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [vaultToast, setVaultToast] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setVaultToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setVaultToast(null);
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const handleRemoveFromVault = useCallback(
    async (track: TrackItem) => {
      await removeTrackFromVault(track.id);
      showToast(t('library.removedFromVaultToast', { title: track.title }));
    },
    [removeTrackFromVault, showToast, t]
  );

  const handleRemoveFromOffline = useCallback(
    async (track: TrackItem) => {
      await removeOfflineTrack(track.id);
      showToast(t('library.removedFromOfflineToast', { title: track.title }));
    },
    [removeOfflineTrack, showToast, t]
  );

  const removeFromOfflineTooltip = t('library.removeFromOfflineTooltip');
  const removeFromVaultTooltip = t('library.removeFromVaultTooltip');

  const removeFromOfflineRow = useMemo(
    () => ({
      tooltip: removeFromOfflineTooltip,
      onRemove: handleRemoveFromOffline,
    }),
    [removeFromOfflineTooltip, handleRemoveFromOffline]
  );

  const removeFromVaultRow = useMemo(
    () => ({
      tooltip: removeFromVaultTooltip,
      onRemove: handleRemoveFromVault,
    }),
    [removeFromVaultTooltip, handleRemoveFromVault]
  );

  const totalStorageMB = (offlineStorageBytes / (1024 * 1024)).toFixed(1);
  const pinnedMB = (pinnedStorageBytes / (1024 * 1024)).toFixed(1);
  const autoMB = (autoStorageBytes / (1024 * 1024)).toFixed(1);
  const autoMaxMB = Math.round(AUTO_CACHE_MAX_BYTES / (1024 * 1024));

  const trackLookup = useMemo(() => {
    const map = new Map<string, TrackItem>();
    for (const t of library) map.set(t.id, t);
    for (const pl of playlists) {
      for (const t of pl.tracks) {
        if (!map.has(t.id)) map.set(t.id, t);
      }
    }
    for (const t of queue) {
      if (!map.has(t.id)) map.set(t.id, t);
    }
    if (currentTrack && !map.has(currentTrack.id)) {
      map.set(currentTrack.id, currentTrack);
    }
    return map;
  }, [library, playlists, queue, currentTrack]);

  const hydrateOfflineList = (ids: string[], label: string): TrackItem[] => {
    return ids.map((id) => {
      const found = trackLookup.get(id) || getOfflineTrackSnapshotMeta(id);
      if (found) return found;
      return {
        id,
        title: `Cached Track (${id})`,
        artist: label,
        album: 'IndexedDB Storage',
        genre: 'Cached',
        bpm: 0,
        duration: 0,
        mood: { x: 0.5, y: 0.5 },
        tags: ['atmospheric'],
        coverSeed: 77,
      } as TrackItem;
    });
  };

  const likedTracks = useMemo(() => {
    return Object.entries(likedIds)
      .filter(([, liked]) => Boolean(liked))
      .map(([id]) => trackLookup.get(id))
      .filter((t): t is TrackItem => Boolean(t));
  }, [likedIds, trackLookup]);

  const pinnedTracks = useMemo(
    () => hydrateOfflineList(pinnedOfflineIds, 'Pinned Vault'),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pinnedOfflineIds, trackLookup]
  );

  const autoTracks = useMemo(
    () => hydrateOfflineList(autoOfflineIds, 'Auto-Cache'),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [autoOfflineIds, trackLookup]
  );

  const totalOfflineCount = pinnedTracks.length + autoTracks.length;

  const handleClearAllOffline = async () => {
    if (!confirmClearAll) {
      setConfirmClearAll(true);
      setTimeout(() => setConfirmClearAll(false), 3500);
      return;
    }
    setConfirmClearAll(false);
    await clearAllOfflineCache();
  };

  return (
    <div
      data-library-view="true"
      className="py-2 sm:p-6 max-w-6xl mx-auto space-y-6 select-none"
    >
      {/* Header & Storage Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[var(--border-subtle)]">
        <div className="space-y-1">
          <h1 className="font-display font-black text-xl sm:text-2xl tracking-tight text-white flex items-center gap-2.5">
            <Library className="w-5 h-5 text-[var(--accent)] shrink-0" />
            <span>{t('library.title')}</span>
          </h1>
          <p className="text-xs text-white/75 font-mono">
            {t('library.subtitle')}
          </p>
        </div>

        {/* Offline Storage Pill & Wipe Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 px-3 py-2 sm:py-1.5 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] text-xs font-mono text-white/85">
            <HardDrive className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span>
              {t('library.pinnedStat')}: <strong className="text-white">{pinnedTracks.length}</strong> ({pinnedMB} MB) •{' '}
              {t('library.autoStat')}: <strong className="text-[var(--accent)]">{autoTracks.length}/{AUTO_CACHE_MAX_TRACKS}</strong>{' '}
              ({autoMB} MB) • {t('library.totalStat')} <strong className="text-white">{totalStorageMB} MB</strong>
            </span>
          </div>

          {totalOfflineCount > 0 && (
            <button
              type="button"
              onClick={handleClearAllOffline}
              className={`min-h-[44px] sm:min-h-[36px] flex items-center gap-1.5 px-3 py-2 sm:py-1.5 rounded-[var(--radius-md)] text-xs font-mono border transition-all ${
                confirmClearAll
                  ? 'bg-rose-500/20 border-rose-400 text-rose-200 font-semibold'
                  : 'bg-[var(--surface-2)] border-[var(--border-subtle)] text-white/75 hover:text-rose-300 hover:border-rose-400/40'
              }`}
              title={t('library.clearAllTooltip')}
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{confirmClearAll ? t('library.confirmWipeAll') : t('library.clearAllCache')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Vault View Filter Tabs */}
      <div data-library-tabs="true" className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveTab('all')}
          className={`min-h-[44px] sm:min-h-[36px] flex items-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-md)] text-xs font-mono border transition-all ${
            activeTab === 'all'
              ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] font-bold shadow-[var(--glow-shadow)]'
              : 'bg-[var(--surface-2)] text-white/75 border-[var(--border-subtle)] hover:text-white'
          }`}
        >
          <Library className="w-3.5 h-3.5 shrink-0" />
          <span>{t('library.tabAllVault', { count: library.length })}</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('liked')}
          className={`min-h-[44px] sm:min-h-[36px] flex items-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-md)] text-xs font-mono border transition-all ${
            activeTab === 'liked'
              ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] font-bold shadow-[var(--glow-shadow)]'
              : 'bg-[var(--surface-2)] text-white/75 border-[var(--border-subtle)] hover:text-white'
          }`}
        >
          <Heart className="w-3.5 h-3.5 shrink-0" />
          <span>{t('library.tabLiked', { count: likedTracks.length })}</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('offline')}
          className={`min-h-[44px] sm:min-h-[36px] flex items-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-md)] text-xs font-mono border transition-all ${
            activeTab === 'offline'
              ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] font-bold shadow-[var(--glow-shadow)]'
              : 'bg-[var(--surface-2)] text-white/75 border-[var(--border-subtle)] hover:text-white'
          }`}
        >
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>{t('library.tabOfflineSaved', { count: totalOfflineCount })}</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('artists')}
          className={`min-h-[44px] sm:min-h-[36px] flex items-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-md)] text-xs font-mono border transition-all ${
            activeTab === 'artists'
              ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] font-bold shadow-[var(--glow-shadow)]'
              : 'bg-[var(--surface-2)] text-white/75 border-[var(--border-subtle)] hover:text-white'
          }`}
        >
          <Users className="w-3.5 h-3.5 shrink-0" />
          <span>{t('library.tabArtists', { count: followedArtists.length })}</span>
        </button>
      </div>

      {/* Content */}
      {activeTab === 'artists' ? (
        followedArtists.length === 0 ? (
          <div className="py-16 px-6 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-center space-y-2">
            <Users className="w-8 h-8 text-white/25 mx-auto" />
            <p className="font-display font-bold text-sm text-white/80">
              {t('library.noFollowedArtistsTitle')}
            </p>
            <p className="font-mono text-xs text-white/65 max-w-md mx-auto">
              {t('library.noFollowedArtistsDesc')}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
            {followedArtists.map((artist) => (
              <div
                key={artist.name.toLowerCase()}
                onClick={() =>
                  openArtistPage({
                    id: artist.id,
                    name: artist.name,
                    source: artist.source === 'soundcloud' ? 'soundcloud' : 'auto',
                    artistUrl: artist.artistUrl,
                  })
                }
                className="group relative flex flex-col items-center gap-3 p-4 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-all"
              >
                <CoverArt
                  seed={artist.name.length * 41}
                  coverUrl={artist.thumbnail}
                  size={104}
                  className="rounded-full border border-[var(--border-subtle)] group-hover:border-[var(--border-active)] transition-colors"
                  alt={artist.name}
                />
                <div className="text-center min-w-0 w-full">
                  <div className="font-display font-bold text-sm text-white truncate">
                    {artist.name}
                  </div>
                  <div className="text-xs font-mono text-white/65 uppercase tracking-wider mt-0.5">
                    {t('library.artistCardLabel')}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleFollowArtist(artist);
                  }}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-white/[0.05] hover:bg-rose-500/20 border border-[var(--border-subtle)] hover:border-rose-400/40 text-xs font-mono text-white/60 hover:text-rose-200 transition-colors"
                  title={t('library.unfollowArtistBtn')}
                >
                  <UserMinus className="w-3 h-3" />
                  <span>{t('library.unfollowArtistBtn')}</span>
                </button>
              </div>
            ))}
          </div>
        )
      ) : activeTab === 'offline' ? (
        <div className="space-y-6">
          {/* Pinned vs Auto-Cache Breakdown & Controls */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-4 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs font-display font-bold text-white">
                  <Pin className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>{t('library.pinnedVaultTitle')}</span>
                </div>
                <p className="text-xs font-mono text-white/70">
                  {t('library.pinnedVaultDesc')}
                </p>
              </div>
              <div className="text-right font-mono shrink-0">
                <div className="text-sm font-bold text-white">{formatTracksCount(pinnedTracks.length)}</div>
                <div className="text-xs text-[var(--accent)]">{pinnedMB} MB</div>
              </div>
            </div>

            <div className="p-4 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs font-display font-bold text-white">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>{t('library.smartAutoCacheTitle')}</span>
                </div>
                <p className="text-xs font-mono text-white/70">
                  {t('library.autoCacheCap', {
                    tracksLabel: `${autoTracks.length}/${formatTracksCount(AUTO_CACHE_MAX_TRACKS)}`,
                    used: autoMB,
                    max: autoMaxMB,
                  })}
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setAutoCacheEnabled(!autoCacheEnabled)}
                  className={`px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs font-mono font-bold border transition-colors ${
                    autoCacheEnabled
                      ? 'bg-[var(--accent)]/20 border-[var(--border-active)] text-[var(--accent)]'
                      : 'bg-white/[0.04] border-[var(--border-subtle)] text-white/70'
                  }`}
                  title={t('library.autoToggleTooltip')}
                >
                  {autoCacheEnabled ? t('library.autoOn') : t('library.autoOff')}
                </button>

                <button
                  type="button"
                  disabled={autoTracks.length === 0}
                  onClick={() => clearAutoCache()}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--surface-2)] hover:bg-rose-500/15 border border-[var(--border-subtle)] hover:border-rose-400/40 text-xs font-mono text-white/75 hover:text-rose-200 disabled:opacity-40 transition-colors"
                  title={t('library.clearAutoTooltip')}
                >
                  <Trash2 className="w-3 h-3" />
                  <span>{t('library.clearAutoCache')}</span>
                </button>
              </div>
            </div>
          </div>

          {totalOfflineCount === 0 ? (
            <div className="py-16 px-6 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-center space-y-2">
              <HardDrive className="w-8 h-8 text-white/25 mx-auto" />
              <p className="font-display font-bold text-sm text-white/80">
                {t('library.noOfflineTracksTitle')}
              </p>
              <p className="font-mono text-xs text-white/65 max-w-md mx-auto">
                {t('library.noOfflineTracksDesc')}
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {pinnedTracks.length > 0 && (
                <TrackTable
                  tracks={pinnedTracks}
                  title={`${t('library.pinnedVaultTableTitle')} (${pinnedTracks.length})`}
                  showFilters={true}
                  onRemoveRow={removeFromOfflineRow}
                />
              )}

              {autoTracks.length > 0 && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs font-mono text-white/70">
                    <span>
                      {t('library.autoCachedHint', {
                        count: autoTracks.length,
                        max: AUTO_CACHE_MAX_TRACKS,
                      })}
                    </span>
                  </div>
                  <TrackTable
                    tracks={autoTracks}
                    title={`${t('library.autoCachedTableTitle')} (${autoTracks.length})`}
                    showFilters={false}
                    onRemoveRow={removeFromOfflineRow}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <TrackTable
          tracks={activeTab === 'all' ? library : likedTracks}
          title={activeTab === 'all' ? t('library.completeVault') : t('library.likedFrequencies')}
          showFilters={true}
          onRemoveRow={activeTab === 'all' ? removeFromVaultRow : undefined}
        />
      )}

      {/* Removal Confirmation Toast */}
      <AnimatePresence>
        {vaultToast && (
          <motion.div
            initial={{ opacity: 0, y: 12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.96 }}
            className="fixed bottom-28 md:bottom-24 right-4 sm:right-6 z-50 flex items-center gap-2 px-4 py-2.5 rounded-full bg-[var(--bg-surface)]/95 border border-[var(--border-active)] text-xs font-mono text-white shadow-[var(--glow-shadow)] backdrop-blur-xl max-w-[90vw]"
          >
            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span className="truncate">{vaultToast}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default LibraryView;
