'use client';

import React, { useMemo, useState } from 'react';
import { HardDrive, Library, Trash2, Heart, CheckCircle2 } from 'lucide-react';
import { useMonolithStore, TrackItem } from '@/lib/store';
import { TrackTable } from '@/components/discover/TrackTable';

export const LibraryView: React.FC = () => {
  const {
    library,
    playlists,
    queue,
    currentTrack,
    likedIds,
    offlineTrackIds,
    offlineStorageBytes,
    clearAllOfflineCache,
    libraryFilterTab: activeTab,
    setLibraryFilterTab: setActiveTab,
  } = useMonolithStore();

  const [confirmClear, setConfirmClear] = useState(false);

  const storageMB = (offlineStorageBytes / (1024 * 1024)).toFixed(1);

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

  const likedTracks = useMemo(() => {
    return Object.entries(likedIds)
      .filter(([, liked]) => Boolean(liked))
      .map(([id]) => trackLookup.get(id))
      .filter((t): t is TrackItem => Boolean(t));
  }, [likedIds, trackLookup]);

  const offlineTracks = useMemo(() => {
    return offlineTrackIds.map((id) => {
      const found = trackLookup.get(id);
      if (found) return found;
      return {
        id,
        title: `Cached Track (${id})`,
        artist: 'Offline Vault',
        album: 'IndexedDB Storage',
        genre: 'Cached',
        bpm: 120,
        duration: 0,
        mood: { x: 0.5, y: 0.5 },
        tags: ['atmospheric'],
        coverSeed: 77,
      } as TrackItem;
    });
  }, [offlineTrackIds, trackLookup]);

  const handleClearOffline = async () => {
    if (!confirmClear) {
      setConfirmClear(true);
      setTimeout(() => setConfirmClear(false), 3500);
      return;
    }
    setConfirmClear(false);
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
            Saved cloud streams, local audio drops, and device-resident IndexedDB tracks
          </p>
        </div>

        {/* Offline Storage Pill & Purge Button */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] text-xs font-mono text-white/80">
            <HardDrive className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>
              Offline: <strong className="text-white">{offlineTrackIds.length}</strong> tracks •{' '}
              <strong className="text-[var(--accent)]">{storageMB} MB</strong>
            </span>
          </div>

          {offlineTrackIds.length > 0 && (
            <button
              type="button"
              onClick={handleClearOffline}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-md)] text-xs font-mono border transition-all ${
                confirmClear
                  ? 'bg-rose-500/20 border-rose-400 text-rose-200 font-semibold'
                  : 'bg-[var(--surface-2)] border-[var(--border-subtle)] text-white/60 hover:text-rose-300 hover:border-rose-400/40'
              }`}
              title="Remove all downloaded tracks from IndexedDB storage"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{confirmClear ? 'Confirm Wipe Cache?' : 'Clear Offline Cache'}</span>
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
          <span>Offline Saved ({offlineTracks.length})</span>
        </button>
      </div>

      {/* Content */}
      {activeTab === 'offline' && offlineTracks.length === 0 ? (
        <div className="py-16 px-6 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-center space-y-2">
          <HardDrive className="w-8 h-8 text-white/25 mx-auto" />
          <p className="font-display font-bold text-sm text-white/80">No offline tracks stored yet</p>
          <p className="font-mono text-xs text-white/40 max-w-md mx-auto">
            Click the download icon on any track or playlist to cache audio directly in browser IndexedDB for zero-network playback.
          </p>
        </div>
      ) : (
        <TrackTable
          tracks={
            activeTab === 'all'
              ? library
              : activeTab === 'liked'
              ? likedTracks
              : offlineTracks
          }
          title={
            activeTab === 'all'
              ? 'Complete Vault'
              : activeTab === 'liked'
              ? 'Liked Frequencies'
              : 'Offline Cached Tracks'
          }
          showFilters={true}
        />
      )}
    </div>
  );
};

export default LibraryView;
