'use client';

import React, { useMemo, useState } from 'react';
import {
  HardDrive,
  Library,
  Trash2,
  Heart,
  CheckCircle2,
  Pin,
  Sparkles,
} from 'lucide-react';
import { useMonolithStore, TrackItem } from '@/lib/store';
import {
  AUTO_CACHE_MAX_BYTES,
  AUTO_CACHE_MAX_TRACKS,
  getOfflineTrackSnapshotMeta,
} from '@/lib/offlineCache';
import { TrackTable } from '@/components/discover/TrackTable';

export const LibraryView: React.FC = () => {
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
    libraryFilterTab: activeTab,
    setLibraryFilterTab: setActiveTab,
  } = useMonolithStore();

  const [confirmClearAll, setConfirmClearAll] = useState(false);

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
        bpm: 120,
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
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-6 select-none">
      {/* Header & Storage Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[var(--border-subtle)]">
        <div className="space-y-1">
          <h2 className="font-display font-black text-xl sm:text-2xl tracking-tight text-white flex items-center gap-2.5">
            <Library className="w-5 h-5 text-[var(--accent)]" />
            <span>VAULT LIBRARY</span>
          </h2>
          <p className="text-xs text-white/45 font-mono">
            Saved cloud streams, local audio drops, pinned Offline Vault, and smart 25s+ Auto-Cache
          </p>
        </div>

        {/* Offline Storage Pill & Wipe Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] text-xs font-mono text-white/80">
            <HardDrive className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>
              Pinned: <strong className="text-white">{pinnedTracks.length}</strong> ({pinnedMB} MB) •
              Auto: <strong className="text-[var(--accent)]">{autoTracks.length}/{AUTO_CACHE_MAX_TRACKS}</strong>{' '}
              ({autoMB} MB) • Total <strong className="text-white">{totalStorageMB} MB</strong>
            </span>
          </div>

          {totalOfflineCount > 0 && (
            <button
              type="button"
              onClick={handleClearAllOffline}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-md)] text-xs font-mono border transition-all ${
                confirmClearAll
                  ? 'bg-rose-500/20 border-rose-400 text-rose-200 font-semibold'
                  : 'bg-[var(--surface-2)] border-[var(--border-subtle)] text-white/60 hover:text-rose-300 hover:border-rose-400/40'
              }`}
              title="Remove all downloaded tracks (both Pinned and Auto-Cache) from IndexedDB"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{confirmClearAll ? 'Confirm Wipe All?' : 'Clear All Cache'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Vault View Filter Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveTab('all')}
          className={`flex items-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-md)] text-xs font-mono border transition-all ${
            activeTab === 'all'
              ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] font-bold shadow-[var(--glow-shadow)]'
              : 'bg-[var(--surface-2)] text-white/65 border-[var(--border-subtle)] hover:text-white'
          }`}
        >
          <Library className="w-3.5 h-3.5" />
          <span>All Vault ({library.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('liked')}
          className={`flex items-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-md)] text-xs font-mono border transition-all ${
            activeTab === 'liked'
              ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] font-bold shadow-[var(--glow-shadow)]'
              : 'bg-[var(--surface-2)] text-white/65 border-[var(--border-subtle)] hover:text-white'
          }`}
        >
          <Heart className="w-3.5 h-3.5" />
          <span>Liked ({likedTracks.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('offline')}
          className={`flex items-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-md)] text-xs font-mono border transition-all ${
            activeTab === 'offline'
              ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] font-bold shadow-[var(--glow-shadow)]'
              : 'bg-[var(--surface-2)] text-white/65 border-[var(--border-subtle)] hover:text-white'
          }`}
        >
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>Offline Saved ({totalOfflineCount})</span>
        </button>
      </div>

      {/* Content */}
      {activeTab === 'offline' ? (
        <div className="space-y-6">
          {/* Pinned vs Auto-Cache Breakdown & Controls */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-4 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs font-display font-bold text-white">
                  <Pin className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>Pinned Offline Vault</span>
                </div>
                <p className="text-[11px] font-mono text-white/50">
                  Manually saved tracks stay permanently protected from LRU eviction.
                </p>
              </div>
              <div className="text-right font-mono shrink-0">
                <div className="text-sm font-bold text-white">{pinnedTracks.length} tracks</div>
                <div className="text-[11px] text-[var(--accent)]">{pinnedMB} MB</div>
              </div>
            </div>

            <div className="p-4 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs font-display font-bold text-white">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>Smart Auto-Cache (25s+ playback)</span>
                </div>
                <p className="text-[11px] font-mono text-white/50">
                  {autoTracks.length}/{AUTO_CACHE_MAX_TRACKS} tracks • {autoMB} / {autoMaxMB} MB LRU cap
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setAutoCacheEnabled(!autoCacheEnabled)}
                  className={`px-2.5 py-1.5 rounded-[var(--radius-sm)] text-[11px] font-mono font-bold border transition-colors ${
                    autoCacheEnabled
                      ? 'bg-[var(--accent)]/20 border-[var(--border-active)] text-[var(--accent)]'
                      : 'bg-white/[0.04] border-[var(--border-subtle)] text-white/50'
                  }`}
                  title="Automatically cache streamed tracks after 25s of playback"
                >
                  {autoCacheEnabled ? 'AUTO: ON' : 'AUTO: OFF'}
                </button>

                <button
                  type="button"
                  disabled={autoTracks.length === 0}
                  onClick={() => clearAutoCache()}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--surface-2)] hover:bg-rose-500/15 border border-[var(--border-subtle)] hover:border-rose-400/40 text-[11px] font-mono text-white/75 hover:text-rose-200 disabled:opacity-40 transition-colors"
                  title="Clear only auto-cached tracks (never removes Pinned tracks)"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Clear Auto-Cache</span>
                </button>
              </div>
            </div>
          </div>

          {totalOfflineCount === 0 ? (
            <div className="py-16 px-6 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-center space-y-2">
              <HardDrive className="w-8 h-8 text-white/25 mx-auto" />
              <p className="font-display font-bold text-sm text-white/80">
                No offline tracks stored yet
              </p>
              <p className="font-mono text-xs text-white/40 max-w-md mx-auto">
                Click the download icon on any track or listen for 25+ seconds with Auto-Cache enabled to store audio in IndexedDB for instant zero-network playback.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {pinnedTracks.length > 0 && (
                <TrackTable
                  tracks={pinnedTracks}
                  title={`Pinned Offline Vault (${pinnedTracks.length})`}
                  showFilters={true}
                />
              )}

              {autoTracks.length > 0 && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] font-mono text-white/50">
                    <span>
                      Auto-Cached Recently Played ({autoTracks.length}/{AUTO_CACHE_MAX_TRACKS}) — Click download icon on a row to Pin permanently without re-downloading.
                    </span>
                  </div>
                  <TrackTable
                    tracks={autoTracks}
                    title={`Auto-Cached Tracks (${autoTracks.length})`}
                    showFilters={false}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <TrackTable
          tracks={activeTab === 'all' ? library : likedTracks}
          title={activeTab === 'all' ? 'Complete Vault' : 'Liked Frequencies'}
          showFilters={true}
        />
      )}
    </div>
  );
};

export default LibraryView;
