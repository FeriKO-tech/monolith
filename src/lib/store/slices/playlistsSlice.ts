// ECHOLITH - Playlists, Delta Import Sync, Tombstones & Collaborative Playlists Slice
import {
  ensureFirebaseAuthWired,
  flushCloudSyncNowLazy as flushCloudSyncNow,
  loadCollabPlaylistsModule,
  scheduleCloudSyncLazy as scheduleCloudSync,
} from '../cloudBridge';
import {
  canRemoveCollabTrackItem,
  formatFirestoreSocialError,
  getDisplayNameForUser,
  hydrateSocialTrack,
} from '../../firestoreSocialUtils';
import { t } from '../../i18n/core';
import {
  AUTO_SYNC_COOLDOWN_MS,
  AUTO_SYNC_SPOTIFY_BATCH_LIMIT,
  SYNC_MATCH_CONCURRENCY,
  buildExistingTrackSourceKeys,
  computePlaylistSyncDelta,
  isPlaylistAutoSyncDue,
  mergeKnownSourceKeys,
  normalizePlaylistImportSource,
} from '../../playlistSync';
import { isPlaylistTombstoned, normalizeDeletedPlaylistIds } from '../../playlistTombstones';
import { createSecureId } from '../../secureId';
import { matchImportedTrack, type SpotifyTrackPreviewItem } from '../../spotifyMatch';
import {
  flushPendingStorageNow,
  isLegacyDemoTrack,
  isLegacyDemoTrackId,
  loadDeletedPlaylistIdsFromStorage,
  loadOnlineTracksFromStorage,
  loadPlaylistsFromStorage,
  markGuestMigrationPending,
  saveDeletedPlaylistIdsToStorage,
  saveOnlineTracksToStorage,
  savePlaylistsToStorage,
  saveSettingsToStorage,
  type StoredOnlineTrack,
} from '../../storage';
import {
  fetchSoundCloudPlaylist,
  fetchSpotifyPlaylist,
  fetchYoutubePlaylist,
  isLocalOrigin,
} from '../../streamNode';
import { ingestMigratedTaste } from '../../tasteEngine';
import { extractTasteProfileFromTracks } from '../../tasteMigration';
import { generateSyntheticWaveform } from '../../waveformUtils';
import type {
  MonolithSliceCreator,
  MoodTag,
  Playlist,
  PlaylistsSlice,
  TrackItem,
} from '../types';
import {
  hydrateTrackWithCachedBpm,
  PENDING_COLLAB_SESSION_KEY,
  writePendingSessionKey,
} from '../helpers';
import {
  isPlaybackStartingOrRecent,
  scheduleAfterPlaybackPriority,
  storeRuntime,
} from '../shared';

export const createPlaylistsSlice: MonolithSliceCreator<PlaylistsSlice> = (set, get) => ({
  playlists: [],
  deletedPlaylistIds: {},
  syncingPlaylistIds: [],
  hiddenSystemPlaylistIds: [],
  playlistToast: null,
  incomingSharedPlaylist: null,
  collabPlaylists: [],
  collabError: null,
  incomingCollabPlaylist: null,
  pendingCollabId: null,

  showPlaylistToast: (msg) => {
    if (storeRuntime.playlistToastTimer) {
      clearTimeout(storeRuntime.playlistToastTimer);
      storeRuntime.playlistToastTimer = null;
    }
    set({ playlistToast: msg || null });
    if (msg) {
      storeRuntime.playlistToastTimer = setTimeout(() => {
        storeRuntime.playlistToastTimer = null;
        set({ playlistToast: null });
      }, 3200);
    }
  },

  setIncomingSharedPlaylist: (snapshot) => set({ incomingSharedPlaylist: snapshot }),

  createPlaylist: (name, fromLiked = false) => {
    const { library, likedIds, playlists, authUser } = get();
    const tracks = fromLiked ? library.filter((tr) => likedIds[tr.id]) : [];
    const now = Date.now();
    const newId = createSecureId(`playlist-${now}-`, 6);
    const newPl: Playlist = {
      id: newId,
      name: name.trim() || 'Untitled Playlist',
      createdAt: now,
      updatedAt: now,
      tracks,
    };
    const updated = [...playlists, newPl];
    set({ playlists: updated });
    savePlaylistsToStorage(updated);

    if (!authUser) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
    return newId;
  },

  addImportedPlaylist: (name, tracks, meta) => {
    const { playlists, library, authUser } = get();
    const now = Date.now();
    const newId = createSecureId(`playlist-${now}-`, 6);
    const cleanImportSource = normalizePlaylistImportSource(meta?.importSource);
    const newPl: Playlist = {
      id: newId,
      name: name.trim() || 'Imported Playlist',
      ...(meta?.description ? { description: meta.description.trim() } : {}),
      ...(meta?.coverUrl ? { coverUrl: meta.coverUrl.trim() } : {}),
      ...(cleanImportSource ? { importSource: cleanImportSource } : {}),
      createdAt: now,
      updatedAt: now,
      tracks,
    };
    const updatedPlaylists = [...playlists, newPl];

    const existingIds = new Set(library.map((tr) => tr.id));
    const newToLibrary = tracks.filter((tr) => !existingIds.has(tr.id));
    const updatedLibrary = [...newToLibrary, ...library];

    set({
      playlists: updatedPlaylists,
      library: updatedLibrary,
      forYouStale: true,
      forYouSignalsSinceFetch: get().forYouSignalsSinceFetch + 1,
    });
    savePlaylistsToStorage(updatedPlaylists);

    const currentSaved = loadOnlineTracksFromStorage();
    const toSave: StoredOnlineTrack[] = newToLibrary.map((tr) => ({
      id: tr.id,
      title: tr.title,
      artist: tr.artist,
      album: tr.album,
      genre: tr.genre,
      bpm: tr.bpm,
      duration: tr.duration,
      mood: tr.mood,
      tags: tr.tags as string[],
      coverSeed: tr.coverSeed,
      coverUrl: tr.coverUrl,
      coverFallbacks: tr.coverFallbacks,
      streamUrl: tr.streamUrl,
      source: tr.source,
      ...(tr.catalogMeta ? { catalogMeta: true } : {}),
      ...(tr.externalUrl ? { externalUrl: tr.externalUrl } : {}),
      bitrate: tr.bitrate || '320 kbps',
      sampleRate: tr.sampleRate || '48.0 kHz',
      savedAt: now,
    }));
    saveOnlineTracksToStorage([...toSave, ...currentSaved]);
    if (meta?.trainTaste && tracks.length > 0) {
      const extracted = extractTasteProfileFromTracks(
        tracks.map((tr) => ({
          id: tr.id,
          title: tr.title,
          artist: tr.artist,
          durationSec: tr.duration,
          source: tr.source,
          coverUrl: tr.coverUrl,
          streamUrl: tr.streamUrl,
        })),
        { maxArtists: 20, maxTracks: 12 }
      );
      const seedTracks = extracted.representativeTracks
        .filter((tr): tr is typeof tr & { id: string } => Boolean(tr.id))
        .slice(0, 8)
        .map((tr) => ({
          id: tr.id,
          title: tr.title,
          artist: tr.artist,
          source: tr.source,
          coverUrl: tr.coverUrl,
          streamUrl: tr.streamUrl,
          duration: tr.durationSec,
        }));
      ingestMigratedTaste({
        topArtists: extracted.topArtists.map((a) => ({ name: a.name, weight: a.weight })),
        seedTracks,
      });
    }

    if (!authUser) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
    return newId;
  },

  setPlaylistAutoSync: (playlistId, enabled) => {
    const now = Date.now();
    const updated = get().playlists.map((pl) => {
      if (pl.id !== playlistId || !pl.importSource) return pl;
      return {
        ...pl,
        updatedAt: now,
        importSource: {
          ...pl.importSource,
          autoSync: Boolean(enabled),
        },
      };
    });
    set({ playlists: updated });
    savePlaylistsToStorage(updated);
    if (!get().authUser) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
  },

  unlinkPlaylistImportSource: (playlistId) => {
    const target = get().playlists.find((pl) => pl.id === playlistId);
    if (!target?.importSource) return;
    const now = Date.now();
    const updated = get().playlists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      const rest = { ...pl };
      delete rest.importSource;
      return {
        ...rest,
        updatedAt: now,
      };
    });
    storeRuntime.deferredAutoSyncIds.delete(playlistId);
    set({ playlists: updated });
    savePlaylistsToStorage(updated);
    if (!get().authUser) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
    get().showPlaylistToast(t(get().locale, 'playlists.syncUnlinkedToast'));
  },

  syncPlaylistFromSource: async (playlistId, options) => {
    const force = Boolean(options?.force);
    const stateAtStart = get();
    const locale = stateAtStart.locale;
    const playlist = stateAtStart.playlists.find((pl) => pl.id === playlistId);

    if (!playlist?.importSource?.url) {
      return { status: 'skipped', addedCount: 0 };
    }
    const source = playlist.importSource;

    if (!force && !source.autoSync) {
      return { status: 'skipped', addedCount: 0 };
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      if (force) {
        get().showPlaylistToast(t(locale, 'playlists.syncOfflineError'));
        return { status: 'error', addedCount: 0, error: 'offline' };
      }
      return { status: 'skipped', addedCount: 0 };
    }

    if (!isLocalOrigin() && stateAtStart.streamNodeStatus === 'offline') {
      if (force) {
        get().showPlaylistToast(t(locale, 'playlists.syncNodeOfflineError'));
        return { status: 'error', addedCount: 0, error: 'node_offline' };
      }
      return { status: 'skipped', addedCount: 0 };
    }

    if (!force && !isPlaylistAutoSyncDue(source, Date.now(), AUTO_SYNC_COOLDOWN_MS)) {
      return { status: 'skipped', addedCount: 0 };
    }

    const sessionGenAtStart = storeRuntime.accountSessionGeneration;

    // Defer quiet background auto-sync while audio playback is starting / buffering
    if (!force && isPlaybackStartingOrRecent()) {
      if (!storeRuntime.deferredAutoSyncIds.has(playlistId)) {
        storeRuntime.deferredAutoSyncIds.add(playlistId);
        scheduleAfterPlaybackPriority(
          () => {
            storeRuntime.deferredAutoSyncIds.delete(playlistId);
            if (storeRuntime.accountSessionGeneration !== sessionGenAtStart) return;
            void get().syncPlaylistFromSource(playlistId, { force: false });
          },
          () => storeRuntime.accountSessionGeneration === sessionGenAtStart
        );
      }
      return { status: 'deferred', addedCount: 0 };
    }

    // Strict global singleflight lock: max 1 playlist sync running at any time
    if (storeRuntime.activePlaylistSyncId !== null) {
      if (force && storeRuntime.activePlaylistSyncId !== playlistId) {
        get().showPlaylistToast(t(locale, 'playlists.syncAlreadyRunningToast'));
      }
      return { status: 'skipped', addedCount: 0 };
    }

    const controller = new AbortController();
    storeRuntime.activePlaylistSyncId = playlistId;
    storeRuntime.activePlaylistSyncAbort = controller;
    storeRuntime.deferredAutoSyncIds.delete(playlistId);
    set((s) => ({
      syncingPlaylistIds: s.syncingPlaylistIds.includes(playlistId)
        ? s.syncingPlaylistIds
        : [...s.syncingPlaylistIds, playlistId],
    }));

    try {
      const collabAtStart = playlist.collabPlaylistId
        ? get().collabPlaylists.find((c) => c.id === playlist.collabPlaylistId)
        : undefined;
      const existingTracksForDelta: TrackItem[] = collabAtStart
        ? [...playlist.tracks, ...collabAtStart.tracks.map(hydrateSocialTrack)]
        : playlist.tracks;

      let resolvedNewTracks: TrackItem[] = [];
      let nextKnownKeys: string[] = source.knownSourceKeys || [];
      let remainingDelta = 0;

      if (source.provider === 'youtube') {
        const ytData = await fetchYoutubePlaylist(source.url, controller.signal);
        const delta = computePlaylistSyncDelta({
          provider: 'youtube',
          existingTracks: existingTracksForDelta,
          knownSourceKeys: source.knownSourceKeys,
          incomingItems: ytData.tracks,
        });
        resolvedNewTracks = delta.newItems;
        nextKnownKeys = delta.allSourceKeys;
      } else if (source.provider === 'soundcloud') {
        const scData = await fetchSoundCloudPlaylist(source.url, controller.signal);
        const delta = computePlaylistSyncDelta({
          provider: 'soundcloud',
          existingTracks: existingTracksForDelta,
          knownSourceKeys: source.knownSourceKeys,
          incomingItems: scData.tracks,
        });

        const processedKeys: string[] = [];
        const snipItemsToMatch: Array<{ item: SpotifyTrackPreviewItem; key: string }> = [];

        for (let i = 0; i < delta.newItems.length; i++) {
          const item = delta.newItems[i];
          const itemKey = delta.newItemPrimaryKeys[i];
          if (item.nativeTrack) {
            resolvedNewTracks.push(item.nativeTrack);
            if (itemKey) processedKeys.push(itemKey);
          } else {
            snipItemsToMatch.push({ item, key: itemKey });
          }
        }

        const snipLimit = force ? snipItemsToMatch.length : AUTO_SYNC_SPOTIFY_BATCH_LIMIT;
        const snipBatch = snipItemsToMatch.slice(0, snipLimit);
        remainingDelta = Math.max(0, snipItemsToMatch.length - snipBatch.length);

        for (let i = 0; i < snipBatch.length; i += SYNC_MATCH_CONCURRENCY) {
          if (
            controller.signal.aborted ||
            storeRuntime.accountSessionGeneration !== sessionGenAtStart
          ) {
            break;
          }
          const chunk = snipBatch.slice(i, i + SYNC_MATCH_CONCURRENCY);
          const hits = await Promise.all(
            chunk.map(async (entry) => {
              const hit = await matchImportedTrack(entry.item, controller.signal);
              return { hit, key: entry.key };
            })
          );
          for (const { hit, key } of hits) {
            if (hit) resolvedNewTracks.push(hit);
            if (key) processedKeys.push(key);
          }
        }

        nextKnownKeys = mergeKnownSourceKeys(delta.baseKnownKeys, processedKeys);
      } else {
        // Spotify: fetch playlist metadata in 1 request, then match ONLY the delta in batches of 2
        const spData = await fetchSpotifyPlaylist(source.url, controller.signal);
        const delta = computePlaylistSyncDelta({
          provider: 'spotify',
          existingTracks: existingTracksForDelta,
          knownSourceKeys: source.knownSourceKeys,
          incomingItems: spData.tracks,
        });

        const targetLimit = force ? delta.newItems.length : AUTO_SYNC_SPOTIFY_BATCH_LIMIT;
        const itemsToProcess = delta.newItems.slice(0, targetLimit);
        const keysToProcess = delta.newItemPrimaryKeys.slice(0, targetLimit);
        remainingDelta = Math.max(0, delta.newItems.length - itemsToProcess.length);

        const processedKeys: string[] = [];

        for (let i = 0; i < itemsToProcess.length; i += SYNC_MATCH_CONCURRENCY) {
          if (
            controller.signal.aborted ||
            storeRuntime.accountSessionGeneration !== sessionGenAtStart
          ) {
            break;
          }
          const chunkItems = itemsToProcess.slice(i, i + SYNC_MATCH_CONCURRENCY);
          const chunkKeys = keysToProcess.slice(i, i + SYNC_MATCH_CONCURRENCY);
          const hits = await Promise.all(
            chunkItems.map(async (item, idx) => {
              const hit = await matchImportedTrack(item, controller.signal);
              return { hit, key: chunkKeys[idx] };
            })
          );
          for (const { hit, key } of hits) {
            if (hit) resolvedNewTracks.push(hit);
            if (key) processedKeys.push(key);
          }
        }

        nextKnownKeys = mergeKnownSourceKeys(delta.baseKnownKeys, processedKeys);
      }

      // Abort safely if account switched or user logged out while syncing
      if (
        controller.signal.aborted ||
        storeRuntime.accountSessionGeneration !== sessionGenAtStart
      ) {
        return { status: 'skipped', addedCount: 0 };
      }

      const freshState = get();
      const freshPl = freshState.playlists.find((pl) => pl.id === playlistId);
      if (!freshPl?.importSource || freshPl.importSource.url !== source.url) {
        return { status: 'skipped', addedCount: 0 };
      }

      const freshExistingIds = new Set(freshPl.tracks.map((tr) => tr.id));
      const uniqueNewTracks: TrackItem[] = [];
      for (const tr of resolvedNewTracks) {
        if (!tr?.id || freshExistingIds.has(tr.id)) continue;
        freshExistingIds.add(tr.id);
        uniqueNewTracks.push(tr);
      }

      const syncedAt = Date.now();
      const finalKnownKeys = mergeKnownSourceKeys(
        freshPl.importSource.knownSourceKeys,
        nextKnownKeys
      );

      const updatedPlaylists = freshState.playlists.map((pl) => {
        if (pl.id !== playlistId || !pl.importSource) return pl;
        return {
          ...pl,
          updatedAt:
            uniqueNewTracks.length > 0 ? syncedAt : pl.updatedAt || pl.createdAt || syncedAt,
          tracks: uniqueNewTracks.length > 0 ? [...pl.tracks, ...uniqueNewTracks] : pl.tracks,
          importSource: {
            ...pl.importSource,
            lastSyncedAt: syncedAt,
            knownSourceKeys: finalKnownKeys,
          },
        };
      });

      let updatedLibrary = freshState.library;
      let newToLibrary: TrackItem[] = [];
      if (uniqueNewTracks.length > 0) {
        const libIds = new Set(freshState.library.map((tr) => tr.id));
        newToLibrary = uniqueNewTracks.filter((tr) => !libIds.has(tr.id));
        if (newToLibrary.length > 0) {
          updatedLibrary = [...newToLibrary, ...freshState.library];
        }
      }

      set((s) => ({
        playlists: updatedPlaylists,
        ...(newToLibrary.length > 0
          ? {
              library: updatedLibrary,
              forYouStale: true,
              forYouSignalsSinceFetch: s.forYouSignalsSinceFetch + 1,
            }
          : {}),
      }));

      savePlaylistsToStorage(updatedPlaylists);

      if (newToLibrary.length > 0) {
        const currentSaved = loadOnlineTracksFromStorage();
        const savedIds = new Set(currentSaved.map((st) => st.id));
        const toSave: StoredOnlineTrack[] = newToLibrary
          .filter((tr) => !savedIds.has(tr.id))
          .map((tr) => ({
            id: tr.id,
            title: tr.title,
            artist: tr.artist,
            album: tr.album,
            genre: tr.genre,
            bpm: tr.bpm,
            duration: tr.duration,
            mood: tr.mood,
            tags: tr.tags as string[],
            coverSeed: tr.coverSeed,
            coverUrl: tr.coverUrl,
            coverFallbacks: tr.coverFallbacks,
            streamUrl: tr.streamUrl,
            source: tr.source,
            ...(tr.catalogMeta ? { catalogMeta: true } : {}),
            ...(tr.externalUrl ? { externalUrl: tr.externalUrl } : {}),
            bitrate: tr.bitrate || '320 kbps',
            sampleRate: tr.sampleRate || '48.0 kHz',
            savedAt: syncedAt,
          }));
        if (toSave.length > 0) {
          saveOnlineTracksToStorage([...toSave, ...currentSaved]);
        }
      }

      // If this is a collaborative playlist and the current user is a member, push new tracks to Firestore collab doc too
      if (uniqueNewTracks.length > 0 && freshPl.collabPlaylistId && freshState.authUser) {
        const collabDoc = freshState.collabPlaylists.find(
          (c) => c.id === freshPl.collabPlaylistId
        );
        if (collabDoc && collabDoc.memberUids.includes(freshState.authUser.uid)) {
          const collab = await loadCollabPlaylistsModule();
          await collab
            .addTracksToCollabPlaylist(collabDoc, uniqueNewTracks, {
              uid: freshState.authUser.uid,
              name: getDisplayNameForUser(freshState.authUser),
            })
            .catch(() => {});
        }
      }

      if (!freshState.authUser && uniqueNewTracks.length > 0) {
        markGuestMigrationPending();
      }
      scheduleCloudSync();

      const addedCount = uniqueNewTracks.length;
      if (addedCount > 0) {
        get().showPlaylistToast(
          t(
            get().locale,
            force ? 'playlists.manualSyncAddedToast' : 'playlists.autoSyncAddedToast',
            { count: addedCount }
          )
        );
        return {
          status: 'synced',
          addedCount,
          ...(remainingDelta > 0 ? { remainingDelta } : {}),
        };
      }

      if (force) {
        get().showPlaylistToast(t(get().locale, 'playlists.manualSyncUpToDateToast'));
      }
      return {
        status: 'up_to_date',
        addedCount: 0,
        ...(remainingDelta > 0 ? { remainingDelta } : {}),
      };
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        return { status: 'skipped', addedCount: 0 };
      }
      const message = err instanceof Error ? err.message : '';
      if (force) {
        get().showPlaylistToast(
          t(get().locale, 'playlists.syncFailedToast', {
            reason: message || t(get().locale, 'playlists.syncUnavailableFallback'),
          })
        );
      }
      return { status: 'error', addedCount: 0, error: message || 'sync_failed' };
    } finally {
      if (storeRuntime.activePlaylistSyncId === playlistId) {
        storeRuntime.activePlaylistSyncId = null;
      }
      if (storeRuntime.activePlaylistSyncAbort === controller) {
        storeRuntime.activePlaylistSyncAbort = null;
      }
      set((s) => ({
        syncingPlaylistIds: s.syncingPlaylistIds.filter((id) => id !== playlistId),
      }));
    }
  },

  updatePlaylistMeta: (playlistId, patch) => {
    const now = Date.now();
    const updated = get().playlists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      return {
        ...pl,
        ...(patch.name !== undefined ? { name: patch.name.trim() || pl.name } : {}),
        ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
        ...(patch.coverUrl !== undefined
          ? { coverUrl: patch.coverUrl.trim() || undefined }
          : {}),
        updatedAt: now,
      };
    });
    set({ playlists: updated });
    savePlaylistsToStorage(updated);
    if (!get().authUser) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
  },

  deletePlaylist: (id) => {
    const { playlists, deletedPlaylistIds, collabPlaylists, authUser } = get();
    const target = playlists.find((p) => p.id === id);
    if (target?.collabPlaylistId && authUser) {
      const collabIdToUpdate = target.collabPlaylistId;
      const collabDoc = collabPlaylists.find((c) => c.id === collabIdToUpdate);
      if (collabDoc && collabDoc.ownerUid === authUser.uid) {
        void loadCollabPlaylistsModule()
          .then((collab) => collab.closeCollaborativePlaylist(collabIdToUpdate))
          .catch(() => {});
      } else {
        void loadCollabPlaylistsModule()
          .then((collab) => collab.leaveCollaborativePlaylist(collabIdToUpdate, authUser.uid))
          .catch(() => {});
      }
    }
    const deletedAt = Date.now();
    const updated = playlists.filter((p) => p.id !== id);
    const nextDeleted = normalizeDeletedPlaylistIds(
      { ...deletedPlaylistIds, [id]: deletedAt },
      deletedAt
    );
    set({ playlists: updated, deletedPlaylistIds: nextDeleted });
    savePlaylistsToStorage(updated, { immediate: true });
    saveDeletedPlaylistIdsToStorage(nextDeleted);
    flushPendingStorageNow();
    void flushCloudSyncNow();
  },

  hideSystemPlaylist: (id) => {
    const cleanId = id.trim();
    if (!cleanId) return;
    const current = get().hiddenSystemPlaylistIds;
    if (current.includes(cleanId)) return;
    const next = [...current, cleanId];
    set({ hiddenSystemPlaylistIds: next });
    saveSettingsToStorage({ hiddenSystemPlaylistIds: next });
    scheduleCloudSync();
  },

  restoreSystemPlaylists: () => {
    set({ hiddenSystemPlaylistIds: [] });
    saveSettingsToStorage({ hiddenSystemPlaylistIds: [] });
    scheduleCloudSync();
  },

  addTrackToPlaylist: (playlistId, track, forceDuplicate = false) => {
    const targetPlaylist = get().playlists.find((pl) => pl.id === playlistId);
    if (!targetPlaylist) return false;
    if (!forceDuplicate && targetPlaylist.tracks.some((tr) => tr.id === track.id)) {
      get().showPlaylistToast(t(get().locale, 'playlists.alreadyInPlaylistToast'));
      return false;
    }

    // Ensure online track is preserved in Saved Online Tracks for local persistence and cloud sync
    if (track.streamUrl && !get().isOnlineTrackSaved(track.id)) {
      get().saveOnlineTrackToLibrary(track);
    }

    const now = Date.now();
    const updated = get().playlists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      return { ...pl, updatedAt: now, tracks: [...pl.tracks, track] };
    });
    set({
      playlists: updated,
      forYouStale: true,
      forYouSignalsSinceFetch: get().forYouSignalsSinceFetch + 1,
    });
    savePlaylistsToStorage(updated);
    if (!get().authUser) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
    return true;
  },

  removeTrackFromPlaylist: (playlistId, trackId) => {
    const now = Date.now();
    const updated = get().playlists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      const removedTrack = pl.tracks.find((tr) => tr.id === trackId);
      let nextImportSource = pl.importSource;
      if (nextImportSource && removedTrack) {
        const tombstones = buildExistingTrackSourceKeys(
          nextImportSource.provider,
          removedTrack
        );
        nextImportSource = {
          ...nextImportSource,
          knownSourceKeys: mergeKnownSourceKeys(nextImportSource.knownSourceKeys, tombstones),
        };
      }
      return {
        ...pl,
        updatedAt: now,
        ...(nextImportSource ? { importSource: nextImportSource } : {}),
        tracks: pl.tracks.filter((tr) => tr.id !== trackId),
      };
    });
    set({ playlists: updated });
    savePlaylistsToStorage(updated);
    scheduleCloudSync();
  },

  removeTrackAtIndexFromPlaylist: (playlistId, index) => {
    const now = Date.now();
    const updated = get().playlists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      const removedTrack = pl.tracks[index];
      let nextImportSource = pl.importSource;
      if (nextImportSource && removedTrack) {
        const tombstones = buildExistingTrackSourceKeys(
          nextImportSource.provider,
          removedTrack
        );
        nextImportSource = {
          ...nextImportSource,
          knownSourceKeys: mergeKnownSourceKeys(nextImportSource.knownSourceKeys, tombstones),
        };
      }
      return {
        ...pl,
        updatedAt: now,
        ...(nextImportSource ? { importSource: nextImportSource } : {}),
        tracks: pl.tracks.filter((_, i) => i !== index),
      };
    });
    set({ playlists: updated });
    savePlaylistsToStorage(updated);
    scheduleCloudSync();
  },

  moveTrackInPlaylist: (playlistId, fromIndex, toIndex) => {
    get().reorderPlaylistTracks(playlistId, fromIndex, toIndex);
  },

  reorderPlaylistTracks: (playlistId, fromIndex, toIndex) => {
    if (fromIndex === toIndex) return;
    const collabDoc = get().collabPlaylists.find(
      (c) => `collab:${c.id}` === playlistId || c.id === playlistId
    );
    if (collabDoc) {
      if (collabDoc.ownerUid !== get().authUser?.uid) {
        return;
      }
      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= collabDoc.tracks.length ||
        toIndex >= collabDoc.tracks.length
      ) {
        return;
      }
      void loadCollabPlaylistsModule()
        .then((collab) => collab.reorderCollabPlaylistTracks(collabDoc, fromIndex, toIndex))
        .catch((err) => {
          set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
        });
      return;
    }

    const updated = get().playlists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= pl.tracks.length ||
        toIndex >= pl.tracks.length
      ) {
        return pl;
      }
      const next = [...pl.tracks];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return { ...pl, updatedAt: Date.now(), tracks: next };
    });
    set({ playlists: updated });
    savePlaylistsToStorage(updated);
    scheduleCloudSync();
  },

  removePlaylistDuplicates: (playlistId) => {
    const normalizeKey = (artist?: string, title?: string) => {
      const a = (artist || '').trim().toLowerCase().replace(/\s+/g, ' ');
      const ti = (title || '').trim().toLowerCase().replace(/\s+/g, ' ');
      return a && ti ? `${a}::${ti}` : '';
    };

    const collabDoc = get().collabPlaylists.find(
      (c) => `collab:${c.id}` === playlistId || c.id === playlistId
    );
    if (collabDoc) {
      if (collabDoc.ownerUid !== get().authUser?.uid) {
        return 0;
      }
      const seenIds = new Set<string>();
      const seenMeta = new Set<string>();
      const deduped = collabDoc.tracks.filter((tr) => {
        if (seenIds.has(tr.id)) return false;
        const metaKey = normalizeKey(tr.artist, tr.title);
        if (metaKey && seenMeta.has(metaKey)) return false;
        seenIds.add(tr.id);
        if (metaKey) seenMeta.add(metaKey);
        return true;
      });
      const removed = collabDoc.tracks.length - deduped.length;
      if (removed > 0) {
        void loadCollabPlaylistsModule()
          .then((collab) => collab.replaceCollabPlaylistTracks(collabDoc.id, deduped))
          .catch((err) => {
            set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
          });
      }
      return removed;
    }

    let removedCount = 0;
    const updated = get().playlists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      const seenIds = new Set<string>();
      const seenMeta = new Set<string>();
      const deduped = pl.tracks.filter((tr) => {
        if (seenIds.has(tr.id)) return false;
        const metaKey = normalizeKey(tr.artist, tr.title);
        if (metaKey && seenMeta.has(metaKey)) return false;
        seenIds.add(tr.id);
        if (metaKey) seenMeta.add(metaKey);
        return true;
      });
      removedCount = pl.tracks.length - deduped.length;
      return removedCount > 0 ? { ...pl, updatedAt: Date.now(), tracks: deduped } : pl;
    });

    if (removedCount > 0) {
      set({ playlists: updated });
      savePlaylistsToStorage(updated);
      scheduleCloudSync();
    }
    return removedCount;
  },

  saveQueueAsPlaylist: (name) => {
    const queue = get().queue;
    queue.forEach((tr) => {
      if (tr.streamUrl && !get().isOnlineTrackSaved(tr.id)) {
        get().saveOnlineTrackToLibrary(tr);
      }
    });
    const now = Date.now();
    const newPl: Playlist = {
      id: `playlist-${now}`,
      name,
      createdAt: now,
      updatedAt: now,
      tracks: [...queue],
    };
    const updated = [...get().playlists, newPl];
    set({ playlists: updated });
    savePlaylistsToStorage(updated);
    if (!get().authUser) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
  },

  rebuildPlaylistsFromLibrary: () => {
    const serialized = loadPlaylistsFromStorage();
    const deletedIds = normalizeDeletedPlaylistIds({
      ...loadDeletedPlaylistIdsFromStorage(),
      ...get().deletedPlaylistIds,
    });
    const { library } = get();
    if (serialized.length === 0) {
      set({ deletedPlaylistIds: deletedIds });
      return;
    }

    const rebuilt: Playlist[] = serialized
      .filter((sp) => !isPlaylistTombstoned(sp, deletedIds))
      .map((sp) => {
        const cleanImportSource = normalizePlaylistImportSource(sp.importSource);
        return {
          id: sp.id,
          name: sp.name,
          ...(sp.description ? { description: sp.description } : {}),
          ...(sp.coverUrl ? { coverUrl: sp.coverUrl } : {}),
          ...(sp.collabPlaylistId ? { collabPlaylistId: sp.collabPlaylistId } : {}),
          ...(cleanImportSource ? { importSource: cleanImportSource } : {}),
          ...(sp.createdAt ? { createdAt: sp.createdAt } : {}),
          ...(sp.updatedAt
            ? { updatedAt: sp.updatedAt }
            : sp.createdAt
            ? { updatedAt: sp.createdAt }
            : {}),
          tracks: (sp.trackIds || [])
            .filter((id) => !isLegacyDemoTrackId(id))
            .map((id) => {
              const inLib = library.find((tr) => tr.id === id && !isLegacyDemoTrack(tr));
              if (inLib) return inLib;
              const cached = sp.cachedTracks?.find(
                (ct) => ct.id === id && !isLegacyDemoTrack(ct)
              );
              if (cached) {
                return hydrateTrackWithCachedBpm({
                  ...cached,
                  tags: cached.tags as MoodTag[],
                  waveform: generateSyntheticWaveform(cached.id, 100),
                });
              }
              return null;
            })
            .filter((tr): tr is TrackItem => Boolean(tr)),
        };
      });
    set({ playlists: rebuilt, deletedPlaylistIds: deletedIds });
  },

  clearCollabError: () => set({ collabError: null }),

  makePlaylistCollaborative: async (playlistId) => {
    ensureFirebaseAuthWired();
    const { authUser, playlists, collabPlaylists } = get();
    if (!authUser) {
      const msg = t(get().locale, 'auth.guestPromptCollab');
      set({
        isAuthModalOpen: true,
        authPromptReason: msg,
        collabError: msg,
      });
      return null;
    }

    const targetPl = playlists.find((p) => p.id === playlistId);
    if (!targetPl) return null;

    const collab = await loadCollabPlaylistsModule();

    // If already linked and active in Firestore, return existing invite URL immediately
    if (
      targetPl.collabPlaylistId &&
      collabPlaylists.some((c) => c.id === targetPl.collabPlaylistId)
    ) {
      return collab.buildCollabInviteUrl(targetPl.collabPlaylistId);
    }

    set({ collabError: null });
    try {
      const created = await collab.createCollaborativePlaylist({
        owner: {
          uid: authUser.uid,
          name: getDisplayNameForUser(authUser),
        },
        playlist: targetPl,
      });

      const updatedPlaylists = playlists.map((p) =>
        p.id === playlistId ? { ...p, collabPlaylistId: created.id, updatedAt: Date.now() } : p
      );
      set({ playlists: updatedPlaylists });
      savePlaylistsToStorage(updatedPlaylists);
      scheduleCloudSync();

      return collab.buildCollabInviteUrl(created.id);
    } catch (err) {
      set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
      return null;
    }
  },

  joinIncomingCollabPlaylist: async () => {
    ensureFirebaseAuthWired();
    const { authUser, incomingCollabPlaylist } = get();
    if (!incomingCollabPlaylist) return;
    if (!authUser) {
      const msg = t(get().locale, 'auth.guestPromptCollab');
      set({
        isAuthModalOpen: true,
        authPromptReason: msg,
        collabError: msg,
      });
      return;
    }

    try {
      const collab = await loadCollabPlaylistsModule();
      await collab.joinCollaborativePlaylist(incomingCollabPlaylist.id, {
        uid: authUser.uid,
        name: getDisplayNameForUser(authUser),
      });
      writePendingSessionKey(PENDING_COLLAB_SESSION_KEY, null);
      set({ incomingCollabPlaylist: null, pendingCollabId: null, collabError: null });
    } catch (err) {
      set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
    }
  },

  dismissIncomingCollabPlaylist: () => {
    writePendingSessionKey(PENDING_COLLAB_SESSION_KEY, null);
    set({ incomingCollabPlaylist: null, pendingCollabId: null });
  },

  addTrackToCollab: async (collabId, track) => {
    ensureFirebaseAuthWired();
    const { authUser, collabPlaylists } = get();
    if (!authUser) {
      get().promptAuthForAction(t(get().locale, 'auth.guestPromptCollab'));
      return false;
    }
    const targetDoc = collabPlaylists.find((c) => c.id === collabId);
    if (!targetDoc) return false;
    try {
      const collab = await loadCollabPlaylistsModule();
      const added = await collab.addTrackToCollabPlaylist(targetDoc, track, {
        uid: authUser.uid,
        name: getDisplayNameForUser(authUser),
      });
      set({ collabError: null });
      return added;
    } catch (err) {
      set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
      return false;
    }
  },

  removeTrackFromCollab: async (collabId, index) => {
    const { authUser, collabPlaylists } = get();
    if (!authUser) return;
    const targetDoc = collabPlaylists.find((c) => c.id === collabId);
    if (!targetDoc || !canRemoveCollabTrackItem(targetDoc, index, authUser.uid)) {
      return;
    }
    const item = targetDoc.tracks[index];
    try {
      const collab = await loadCollabPlaylistsModule();
      await collab.removeTrackAtCollabPlaylist(targetDoc, index);
      // Preserve deleted track key in knownSourceKeys if this collab playlist has a linked importSource
      if (item) {
        const linkedLocal = get().playlists.find((p) => p.collabPlaylistId === collabId);
        if (linkedLocal?.importSource) {
          const tombstones = buildExistingTrackSourceKeys(
            linkedLocal.importSource.provider,
            item
          );
          const updatedLocal = get().playlists.map((p) =>
            p.id === linkedLocal.id && p.importSource
              ? {
                  ...p,
                  updatedAt: Date.now(),
                  importSource: {
                    ...p.importSource,
                    knownSourceKeys: mergeKnownSourceKeys(
                      p.importSource.knownSourceKeys,
                      tombstones
                    ),
                  },
                }
              : p
          );
          set({ playlists: updatedLocal, collabError: null });
          savePlaylistsToStorage(updatedLocal);
          scheduleCloudSync();
          return;
        }
      }
      set({ collabError: null });
    } catch (err) {
      set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
    }
  },

  closeCollabSharing: async (collabId) => {
    const { authUser, collabPlaylists, playlists } = get();
    if (!authUser) return;
    const targetDoc = collabPlaylists.find((c) => c.id === collabId);
    if (!targetDoc || targetDoc.ownerUid !== authUser.uid) return;
    try {
      const collab = await loadCollabPlaylistsModule();
      await collab.closeCollaborativePlaylist(collabId);
      const updated = playlists.map((pl) => {
        if (pl.collabPlaylistId !== collabId) return pl;
        const rest = { ...pl };
        delete rest.collabPlaylistId;
        return {
          ...rest,
          updatedAt: Date.now(),
          tracks: targetDoc.tracks.map(hydrateSocialTrack),
        };
      });
      set({ playlists: updated, collabError: null });
      savePlaylistsToStorage(updated);
      scheduleCloudSync();
    } catch (err) {
      set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
    }
  },

  leaveCollabPlaylist: async (collabId) => {
    const { authUser } = get();
    if (!authUser) return;
    try {
      const collab = await loadCollabPlaylistsModule();
      await collab.leaveCollaborativePlaylist(collabId, authUser.uid);
      set({ collabError: null });
    } catch (err) {
      set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
    }
  },
});
