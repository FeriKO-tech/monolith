// ECHOLITH - Library Vault, Likes, Followed Artists, Offline Cache & Boot Hydration Slice
import audioEngine, { type DSPPreset, type VisualizerMode } from '../../audioEngine';
import { scheduleCloudSync } from '../../cloudSync';
import {
  applyLocaleToDocument,
  detectBrowserLocale,
  normalizeLocale,
  t,
} from '../../i18n/core';
import {
  clearAutoOfflineCache,
  clearOfflineCache as wipeOfflineCacheVault,
  downloadTrackOffline as cacheTrackOfflineBinary,
  getDetailedOfflineStats,
  promoteAutoCachedTrackToPinned,
  removeOfflineTrack as removeOfflineTrackFromVault,
} from '../../offlineCache';
import {
  cleanupLegacyDemoStorage,
  deleteLocalTrack,
  isLegacyDemoTrack,
  isLegacyDemoTrackId,
  loadCustomDSPPresetsFromStorage,
  loadFollowedArtistsFromStorage,
  loadFriendUidsFromStorage,
  loadLikedFromStorage,
  loadOnlineTracksFromStorage,
  loadPlaylistsFromStorage,
  loadSettingsFromStorage,
  markGuestMigrationPending,
  saveFollowedArtistsToStorage,
  saveLikedToStorage,
  saveOnlineTracksToStorage,
  savePlaylistsToStorage,
  saveSettingsToStorage,
  type AudioQualityMode,
  type FollowedArtist,
  type StoredOnlineTrack,
} from '../../storage';
import {
  hasReachableStreamNodeCandidate,
  isLocalOrigin,
  markStreamNodeOnline,
  resolveCatalogTrackOnNode,
  resolveStreamUrl,
} from '../../streamNode';
import { loadTasteProfile, recordLike } from '../../tasteEngine';
import { applyThemeToDocument, loadThemeFromStorage } from '../../themeEngine';
import { generateSyntheticWaveform } from '../../waveformUtils';
import type {
  LibrarySlice,
  MonolithSliceCreator,
  MoodTag,
  TrackItem,
} from '../types';
import {
  hydrateTrackWithCachedBpm,
  isCatalogTrackRequiringResolve,
  isNodeBackedStreamTrack,
} from '../helpers';
import {
  cancelErrorAutoSkip,
  cancelStandbyAndPendingRadio,
  enqueueWifiLikeAutoCache,
  storeRuntime,
} from '../shared';
import {
  wireAudioEngineCallbacks,
  wireAuthAndCloudSyncSubscriptions,
  wireStreamNodeLifecycle,
} from '../bindings';

export const createLibrarySlice: MonolithSliceCreator<LibrarySlice> = (set, get) => ({
  library: [],
  likedIds: {},
  followedArtists: [],
  audioQuality: 'high',
  autoCacheLikesWifi: false,
  tasteOnboardingDone: true, // Will be computed cleanly in hydrateStorage so it doesn't flash before hydration
  isOnline: true,
  offlineTrackIds: [],
  pinnedOfflineIds: [],
  autoOfflineIds: [],
  downloadingTrackIds: [],
  downloadProgress: {},
  offlineStorageBytes: 0,
  pinnedStorageBytes: 0,
  autoStorageBytes: 0,
  autoCacheEnabled: true,
  playlistDownloadProgress: {},
  playlistDownloadNotice: {},

  setIsOnline: (online) => set({ isOnline: online }),

  setAutoCacheEnabled: (enabled) => {
    set({ autoCacheEnabled: enabled });
    saveSettingsToStorage({ autoCacheEnabled: enabled });
  },

  setAudioQuality: (quality) => {
    const safe: AudioQualityMode = quality === 'saver' ? 'saver' : 'high';
    set({ audioQuality: safe });
    saveSettingsToStorage({ audioQuality: safe });
    scheduleCloudSync();
  },

  setAutoCacheLikesWifi: (enabled) => {
    set({ autoCacheLikesWifi: Boolean(enabled) });
    saveSettingsToStorage({ autoCacheLikesWifi: Boolean(enabled) });
    scheduleCloudSync();
  },

  setTasteOnboardingDone: (done) => {
    set({ tasteOnboardingDone: Boolean(done) });
    saveSettingsToStorage({ tasteOnboardingDone: Boolean(done) });
    scheduleCloudSync();
  },

  toggleFollowArtist: (artist) => {
    const cleanName = (artist?.name || '').trim();
    if (!cleanName) return false;
    const key = cleanName.toLowerCase();
    const current = get().followedArtists;
    const exists = current.some((a) => a.name.trim().toLowerCase() === key);
    let next: FollowedArtist[];
    if (exists) {
      next = current.filter((a) => a.name.trim().toLowerCase() !== key);
    } else {
      next = [
        {
          ...(artist.id ? { id: artist.id } : {}),
          name: cleanName,
          ...(artist.thumbnail ? { thumbnail: artist.thumbnail } : {}),
          ...(artist.source ? { source: artist.source } : {}),
          ...(artist.artistUrl ? { artistUrl: artist.artistUrl } : {}),
          followedAt: Date.now(),
        },
        ...current,
      ].slice(0, 120);
    }
    set({ followedArtists: next });
    saveFollowedArtistsToStorage(next);
    if (!get().authUser && !exists) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
    return !exists;
  },

  refreshOfflineStatus: async () => {
    try {
      const stats = await getDetailedOfflineStats();
      set({
        offlineTrackIds: stats.pinnedIds,
        pinnedOfflineIds: stats.pinnedIds,
        autoOfflineIds: stats.autoIds,
        offlineStorageBytes: stats.totalBytes,
        pinnedStorageBytes: stats.pinnedBytes,
        autoStorageBytes: stats.autoBytes,
      });
    } catch (err) {
      console.warn('[OFFLINE STATUS REFRESH ERROR]', err);
    }
  },

  downloadTrackOffline: async (track, externalSignal) => {
    const { offlineTrackIds, autoOfflineIds, downloadingTrackIds } = get();
    if (offlineTrackIds.includes(track.id)) return true;

    // Instant promote to 'pinned' when already cached by auto-cache (zero server download)
    if (autoOfflineIds.includes(track.id)) {
      const promoted = await promoteAutoCachedTrackToPinned(track);
      if (promoted) {
        get().saveOnlineTrackToLibrary(track);
        await get().refreshOfflineStatus();
        return true;
      }
    }

    if (downloadingTrackIds.includes(track.id)) return false;
    if (!track.streamUrl) return false;
    if (externalSignal?.aborted) return false;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      get().setPlaybackError('No internet connection');
      return false;
    }

    let targetTrack = track;
    if (isCatalogTrackRequiringResolve(targetTrack)) {
      const resolved = await resolveCatalogTrackOnNode(targetTrack, externalSignal);
      if (!resolved || !resolved.streamUrl) {
        get().setPlaybackError(t(get().locale, 'player.trackUnavailableYt'));
        return false;
      }
      targetTrack = {
        ...resolved,
        title: targetTrack.title || resolved.title,
        artist: targetTrack.artist || resolved.artist,
        album: targetTrack.album || resolved.album,
        coverUrl: targetTrack.coverUrl || resolved.coverUrl,
        catalogMeta: false,
      };
    }

    const downloadUrl = resolveStreamUrl(targetTrack.streamUrl || '', {
      download: true,
      title: targetTrack.title,
      artist: targetTrack.artist,
    });
    const isNodeBackedTrack = isNodeBackedStreamTrack(targetTrack);
    if (
      !downloadUrl ||
      (isNodeBackedTrack && !isLocalOrigin() && !hasReachableStreamNodeCandidate())
    ) {
      get().setPlaybackError(t(get().locale, 'player.nodeOfflineError'));
      return false;
    }

    set((s) => ({
      downloadingTrackIds: [...s.downloadingTrackIds, targetTrack.id],
      downloadProgress: { ...s.downloadProgress, [targetTrack.id]: 0 },
    }));

    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timeoutId = setTimeout(() => controller.abort(), 90000);

    try {
      // Ensure metadata persists in Vault even offline
      get().saveOnlineTrackToLibrary(targetTrack);

      await cacheTrackOfflineBinary(
        targetTrack,
        downloadUrl,
        (ratio) => {
          const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
          set((s) => {
            if (s.downloadProgress[targetTrack.id] === pct) return s;
            return {
              downloadProgress: { ...s.downloadProgress, [targetTrack.id]: pct },
            };
          });
        },
        controller.signal,
        { sourceType: 'pinned' }
      );

      if (isNodeBackedTrack && !isLocalOrigin()) {
        markStreamNodeOnline();
      }
      await get().refreshOfflineStatus();
      return true;
    } catch (err: unknown) {
      if (!externalSignal?.aborted) {
        console.warn('[OFFLINE DOWNLOAD ERROR]', track.title, err);
        const isAbort = (err as { name?: string })?.name === 'AbortError';
        const msg = isAbort
          ? `Download timed out for "${track.title}"`
          : `Failed to cache "${track.title}" offline`;
        get().setPlaybackError(msg);
      }
      return false;
    } finally {
      clearTimeout(timeoutId);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
      set((s) => {
        const nextProgress = { ...s.downloadProgress };
        delete nextProgress[track.id];
        delete nextProgress[targetTrack.id];
        return {
          downloadingTrackIds: s.downloadingTrackIds.filter(
            (id) => id !== track.id && id !== targetTrack.id
          ),
          downloadProgress: nextProgress,
        };
      });
    }
  },

  downloadPlaylistOffline: async (playlistId, overrideTracks) => {
    if (storeRuntime.playlistDownloadAbortMap.has(playlistId)) return;

    const pl = get().playlists.find((p) => p.id === playlistId);
    const sourceTracks = overrideTracks || pl?.tracks || [];
    const { offlineTrackIds } = get();
    const candidates = sourceTracks.filter(
      (tr) => Boolean(tr.streamUrl) && !offlineTrackIds.includes(tr.id)
    );

    if (candidates.length === 0) return;

    const controller = new AbortController();
    storeRuntime.playlistDownloadAbortMap.set(playlistId, controller);

    set((s) => {
      const nextNotice = { ...s.playlistDownloadNotice };
      delete nextNotice[playlistId];
      return {
        playlistDownloadProgress: {
          ...s.playlistDownloadProgress,
          [playlistId]: { completed: 0, total: candidates.length, failed: 0 },
        },
        playlistDownloadNotice: nextNotice,
      };
    });

    let completedCount = 0;
    let failedCount = 0;
    let successCount = 0;
    const CONCURRENCY = 2;

    try {
      for (let i = 0; i < candidates.length; i += CONCURRENCY) {
        if (controller.signal.aborted) break;
        const batch = candidates.slice(i, i + CONCURRENCY);
        await Promise.all(
          batch.map(async (tr) => {
            if (controller.signal.aborted) return;
            const ok = await get().downloadTrackOffline(tr, controller.signal);
            completedCount++;
            if (ok) successCount++;
            else if (!controller.signal.aborted) failedCount++;
            set((s) => ({
              playlistDownloadProgress: {
                ...s.playlistDownloadProgress,
                [playlistId]: {
                  completed: completedCount,
                  total: candidates.length,
                  failed: failedCount,
                },
              },
            }));
          })
        );
      }
    } finally {
      storeRuntime.playlistDownloadAbortMap.delete(playlistId);
      const wasCancelled = controller.signal.aborted;
      const loc = get().locale;
      const summary = wasCancelled
        ? t(loc, 'playlists.batchCancelled', { saved: successCount })
        : failedCount > 0
        ? t(loc, 'playlists.batchPartial', {
            saved: successCount,
            total: candidates.length,
            failed: failedCount,
          })
        : t(loc, 'playlists.batchDone', { saved: successCount });

      set((s) => {
        const nextProg = { ...s.playlistDownloadProgress };
        delete nextProg[playlistId];
        return {
          playlistDownloadProgress: nextProg,
          playlistDownloadNotice: {
            ...s.playlistDownloadNotice,
            [playlistId]: { message: summary, isError: failedCount > 0 },
          },
        };
      });

      setTimeout(() => {
        set((s) => {
          const next = { ...s.playlistDownloadNotice };
          delete next[playlistId];
          return { playlistDownloadNotice: next };
        });
      }, 5000);
    }
  },

  cancelPlaylistDownload: (playlistId) => {
    const controller = storeRuntime.playlistDownloadAbortMap.get(playlistId);
    if (controller) {
      controller.abort();
      storeRuntime.playlistDownloadAbortMap.delete(playlistId);
    }
    set((s) => {
      const nextProg = { ...s.playlistDownloadProgress };
      delete nextProg[playlistId];
      return { playlistDownloadProgress: nextProg };
    });
  },

  removePlaylistOffline: async (playlistId, overrideTracks) => {
    const pl = get().playlists.find((p) => p.id === playlistId);
    const tracks = overrideTracks || pl?.tracks || [];
    const { offlineTrackIds } = get();
    const targets = tracks.filter((tr) => offlineTrackIds.includes(tr.id));
    if (targets.length === 0) return;

    await Promise.all(targets.map((tr) => removeOfflineTrackFromVault(tr.id)));
    await get().refreshOfflineStatus();
    set((s) => ({
      playlistDownloadNotice: {
        ...s.playlistDownloadNotice,
        [playlistId]: {
          message: t(s.locale, 'playlists.batchRemovedOffline', { count: targets.length }),
        },
      },
    }));

    setTimeout(() => {
      set((s) => {
        const next = { ...s.playlistDownloadNotice };
        delete next[playlistId];
        return { playlistDownloadNotice: next };
      });
    }, 4000);
  },

  removeOfflineTrack: async (trackId) => {
    try {
      await removeOfflineTrackFromVault(trackId);
      await get().refreshOfflineStatus();
    } catch (err) {
      console.warn('[OFFLINE REMOVE ERROR]', err);
    }
  },

  clearAutoCache: async () => {
    try {
      await clearAutoOfflineCache();
      await get().refreshOfflineStatus();
    } catch (err) {
      console.warn('[OFFLINE CLEAR AUTO ERROR]', err);
    }
  },

  clearAllOfflineCache: async () => {
    try {
      await wipeOfflineCacheVault();
      set({
        offlineTrackIds: [],
        pinnedOfflineIds: [],
        autoOfflineIds: [],
        offlineStorageBytes: 0,
        pinnedStorageBytes: 0,
        autoStorageBytes: 0,
      });
    } catch (err) {
      console.warn('[OFFLINE CLEAR ALL ERROR]', err);
    }
  },

  setLibrary: (tracks) => set({ library: tracks }),

  addToLibrary: (track) => set((s) => ({ library: [...s.library, track] })),

  saveOnlineTrackToLibrary: (track) => {
    const { library } = get();
    const savedList = loadOnlineTracksFromStorage();

    if (!library.some((tr) => tr.id === track.id)) {
      const updated = [track, ...library];
      set({ library: updated });
    }

    if (!savedList.some((s) => s.id === track.id)) {
      const storedItem: StoredOnlineTrack = {
        id: track.id,
        title: track.title,
        artist: track.artist,
        album: track.album,
        genre: track.genre,
        bpm: track.bpm,
        duration: track.duration,
        mood: track.mood,
        tags: track.tags as string[],
        coverSeed: track.coverSeed,
        coverUrl: track.coverUrl,
        coverFallbacks: track.coverFallbacks,
        streamUrl: track.streamUrl,
        source: track.source,
        ...(track.externalUrl ? { externalUrl: track.externalUrl } : {}),
        bitrate: track.bitrate || '320 kbps',
        sampleRate: track.sampleRate || '48.0 kHz',
        savedAt: Date.now(),
      };
      saveOnlineTracksToStorage([storedItem, ...savedList.filter((s) => s.id !== track.id)]);
      if (!get().authUser) {
        markGuestMigrationPending();
      }
      scheduleCloudSync();
    }
  },

  isOnlineTrackSaved: (id) => {
    return get().library.some((tr) => tr.id === id);
  },

  removeTrackFromVault: async (trackId) => {
    try {
      await deleteLocalTrack(trackId);
      await removeOfflineTrackFromVault(trackId);
    } catch (err) {
      console.warn('Failed to delete track from IndexedDB:', err);
    }

    const currentOnlineSaved = loadOnlineTracksFromStorage();
    if (currentOnlineSaved.some((tr) => tr.id === trackId)) {
      saveOnlineTracksToStorage(currentOnlineSaved.filter((tr) => tr.id !== trackId));
    }

    const {
      library,
      queue,
      queueIndex,
      history,
      playlists,
      likedIds,
      currentTrack,
      forYouTracks,
    } = get();

    const removedIdx = queue.findIndex((tr) => tr.id === trackId);
    const newQueue = queue.filter((tr) => tr.id !== trackId);
    let newQueueIndex = queueIndex;
    if (newQueue.length === 0) {
      newQueueIndex = -1;
    } else if (removedIdx !== -1 && removedIdx < queueIndex) {
      newQueueIndex = queueIndex - 1;
    } else {
      newQueueIndex = Math.min(queueIndex, newQueue.length - 1);
    }

    const isRemovingCurrent = currentTrack?.id === trackId;
    if (isRemovingCurrent) {
      cancelErrorAutoSkip(true);
      storeRuntime.playbackRequestToken++;
      storeRuntime.pendingShufflePick = null;
      cancelStandbyAndPendingRadio();
      audioEngine.cancelActiveTransition(true);
      audioEngine.clearStandbyDeck();
      audioEngine.stop();
    }

    const newLib = library.filter((tr) => tr.id !== trackId);
    const newHistory = history.filter((tr) => tr.id !== trackId);
    const newForYou = forYouTracks.filter((tr) => tr.id !== trackId);
    const newPlaylists = playlists.map((pl) => {
      const nextTracks = pl.tracks.filter((tr) => tr.id !== trackId);
      return nextTracks.length !== pl.tracks.length
        ? { ...pl, updatedAt: Date.now(), tracks: nextTracks }
        : pl;
    });
    const hadLike = Boolean(likedIds[trackId]);
    const newLiked = { ...likedIds };
    if (hadLike) delete newLiked[trackId];

    set({
      library: newLib,
      queue: newQueue,
      queueIndex: newQueueIndex,
      history: newHistory,
      forYouTracks: newForYou,
      playlists: newPlaylists,
      likedIds: newLiked,
      ...(isRemovingCurrent
        ? {
            currentTrack: null,
            isPlaying: false,
            isBuffering: false,
            isTheaterMode: false,
            currentTime: 0,
            activeAudioMeta: null,
            loopA: null,
            loopB: null,
            isAbLoopActive: false,
          }
        : {}),
    });

    if (hadLike) {
      saveLikedToStorage(newLiked);
    }
    savePlaylistsToStorage(newPlaylists);
    await get().refreshOfflineStatus();
    scheduleCloudSync();
  },

  deleteTrack: async (trackId) => {
    await get().removeTrackFromVault(trackId);
  },

  toggleLike: (id, trackMeta) => {
    const state = get();
    const next = { ...state.likedIds, [id]: !state.likedIds[id] };

    if (next[id]) {
      const resolvedTrack =
        trackMeta ||
        (state.currentTrack?.id === id ? state.currentTrack : undefined) ||
        state.forYouTracks.find((tr) => tr.id === id) ||
        state.queue.find((tr) => tr.id === id) ||
        state.library.find((tr) => tr.id === id) ||
        state.playlists.flatMap((pl) => pl.tracks).find((tr) => tr.id === id);

      if (resolvedTrack) {
        if (resolvedTrack.streamUrl && !get().isOnlineTrackSaved(resolvedTrack.id)) {
          get().saveOnlineTrackToLibrary(resolvedTrack);
        }
        recordLike(resolvedTrack);
        if (state.autoCacheLikesWifi && resolvedTrack.streamUrl) {
          enqueueWifiLikeAutoCache(resolvedTrack);
        }
      }

      const nextSignals = state.forYouSignalsSinceFetch + 1;
      set({
        likedIds: next,
        forYouSignalsSinceFetch: nextSignals,
        ...(nextSignals >= 1 ? { forYouStale: true } : {}),
      });
      if (!state.authUser) {
        markGuestMigrationPending();
      }
    } else {
      set({ likedIds: next });
    }

    saveLikedToStorage(next);
    scheduleCloudSync();
  },

  hydrateStorage: async () => {
    if (typeof window === 'undefined') return;

    // 0a. Wire Stream Node Router & self-recovery listeners synchronously at boot (t = 0ms)
    // before any async IndexedDB hydration, so UI boot timeouts never delay or cancel /api/health checks.
    const isOnlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
    set({ isOnline: isOnlineNow });

    wireStreamNodeLifecycle(set, get);
    wireAudioEngineCallbacks(set, get);

    // One-time purge of legacy synthetic demo tracks across localStorage, IndexedDB, and store
    await cleanupLegacyDemoStorage();
    {
      const state = get();
      const cleanedQueue = state.queue.filter((tr) => !isLegacyDemoTrack(tr));
      const cleanedHistory = state.history.filter((tr) => !isLegacyDemoTrack(tr));
      const cleanedLibrary = state.library.filter((tr) => !isLegacyDemoTrack(tr));
      const cleanedPlaylists = state.playlists.map((pl) => ({
        ...pl,
        tracks: pl.tracks.filter((tr) => !isLegacyDemoTrack(tr)),
      }));
      const cleanedLiked: Record<string, boolean> = {};
      for (const [id, val] of Object.entries(state.likedIds)) {
        if (val && !isLegacyDemoTrackId(id)) cleanedLiked[id] = true;
      }
      const isCurrentLegacy = isLegacyDemoTrack(state.currentTrack);
      if (isCurrentLegacy) {
        audioEngine.stop();
      }
      set({
        library: cleanedLibrary,
        queue: cleanedQueue,
        history: cleanedHistory,
        playlists: cleanedPlaylists,
        likedIds: cleanedLiked,
        ...(isCurrentLegacy
          ? {
              currentTrack: null,
              isPlaying: false,
              currentTime: 0,
              queueIndex: -1,
              loopA: null,
              loopB: null,
              isAbLoopActive: false,
            }
          : {}),
      });
    }

    // Hydrate initial connectivity immediately before any async IndexedDB / network tasks
    set({ isOnline: typeof navigator === 'undefined' || navigator.onLine !== false });

    // Hydrate Offline Audio Cache status with protective 2000ms timeout so boot never hangs
    await Promise.race([
      get().refreshOfflineStatus(),
      new Promise<void>((resolve) => setTimeout(resolve, 2000)),
    ]);

    // 0. Hydrate saved online tracks into library
    const savedOnline = loadOnlineTracksFromStorage().filter((so) => !isLegacyDemoTrack(so));
    if (savedOnline.length > 0) {
      const { library } = get();
      const existingIds = new Set(library.map((tr) => tr.id));
      const newItems: TrackItem[] = savedOnline
        .filter((so) => !existingIds.has(so.id))
        .map((so) =>
          hydrateTrackWithCachedBpm({
            ...so,
            tags: so.tags as MoodTag[],
            waveform: so.waveform || generateSyntheticWaveform(so.id, 100),
          })
        );
      if (newItems.length > 0) {
        set({ library: [...newItems, ...library] });
      }
    }

    // Hydrate local playlists synchronously before auth listeners so guest/redirect merges never see empty playlists
    get().rebuildPlaylistsFromLibrary();

    // 1. Hydrate liked IDs, followed artists & friends
    const liked = loadLikedFromStorage();
    if (Object.keys(liked).length > 0) {
      set({ likedIds: liked });
    }
    const storedFollowedArtists = loadFollowedArtistsFromStorage();
    if (storedFollowedArtists.length > 0) {
      set({ followedArtists: storedFollowedArtists });
    }
    const storedFriendUids = loadFriendUidsFromStorage();
    if (storedFriendUids.length > 0) {
      set({ friendUids: storedFriendUids });
    }

    // 2. Hydrate custom DSP presets
    const customPresets = loadCustomDSPPresetsFromStorage();
    if (customPresets.length > 0) {
      set({ customDSPPresets: customPresets });
    }

    // 3. Hydrate DSP, Theme and UI settings
    const savedTheme = loadThemeFromStorage();
    set({ themeConfig: savedTheme });
    applyThemeToDocument(savedTheme, null);

    const settings = loadSettingsFromStorage();
    const initialLocale = settings.locale
      ? normalizeLocale(settings.locale)
      : detectBrowserLocale();
    const initialHiddenSystem = Array.isArray(settings.hiddenSystemPlaylistIds)
      ? Array.from(
          new Set(
            settings.hiddenSystemPlaylistIds.filter(
              (id): id is string => typeof id === 'string' && id.trim().length > 0
            )
          )
        )
      : [];
    set({ locale: initialLocale, hiddenSystemPlaylistIds: initialHiddenSystem });
    applyLocaleToDocument(initialLocale);

    if (settings.volume !== undefined) {
      set({ volume: settings.volume });
      audioEngine.setVolume(settings.volume);
    }
    if (settings.autoCacheEnabled !== undefined) {
      set({ autoCacheEnabled: settings.autoCacheEnabled });
    }
    const resolvedMono =
      settings.isMonochromeCover !== undefined ? settings.isMonochromeCover : true;
    if (settings.isMonochromeCover !== undefined) {
      set({ isMonochromeCover: settings.isMonochromeCover });
    }
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('monochrome-covers', resolvedMono);
    }
    if (settings.visualizerMode) {
      set({ visualizerMode: settings.visualizerMode as VisualizerMode });
    }
    if (
      settings.edgeColorMode === 'accent' ||
      settings.edgeColorMode === 'cover' ||
      settings.edgeColorMode === 'custom'
    ) {
      set({ edgeColorMode: settings.edgeColorMode });
    }
    if (
      typeof settings.edgeCustomColor === 'string' &&
      /^#[0-9a-fA-F]{6}$/.test(settings.edgeCustomColor.trim())
    ) {
      set({ edgeCustomColor: settings.edgeCustomColor.trim().toLowerCase() });
    }
    if (
      settings.edgeStyle === 'aurora' ||
      settings.edgeStyle === 'bars' ||
      settings.edgeStyle === 'wave'
    ) {
      set({ edgeStyle: settings.edgeStyle });
    } else if ((settings.edgeStyle as string | undefined) === 'pulse') {
      set({ edgeStyle: 'aurora' });
      saveSettingsToStorage({ edgeStyle: 'aurora' });
    }
    if (typeof settings.edgeThickness === 'number' && Number.isFinite(settings.edgeThickness)) {
      const clamped = Math.round(Math.max(1, Math.min(3, settings.edgeThickness)) * 10) / 10;
      set({ edgeThickness: clamped });
    }
    if (typeof settings.edgeAndroidLockscreen === 'boolean') {
      set({ edgeAndroidLockscreen: settings.edgeAndroidLockscreen });
    }
    if (settings.playbackRate !== undefined) {
      set({ playbackRate: settings.playbackRate });
      audioEngine.setPlaybackRate(settings.playbackRate);
    }
    if (settings.reverbWet !== undefined) {
      set({ reverbWet: settings.reverbWet });
      audioEngine.setReverbWet(settings.reverbWet);
    }
    if (settings.is8D !== undefined) {
      set({ is8D: settings.is8D });
      audioEngine.toggle8D(settings.is8D);
    }
    if (settings.dspPreset) {
      set({ dspPreset: settings.dspPreset as DSPPreset });
      audioEngine.applyDSPPreset(settings.dspPreset as DSPPreset);
    }
    if (settings.eqGains && settings.eqGains.length === 10) {
      set({ eqGains: settings.eqGains });
      settings.eqGains.forEach((g, i) => audioEngine.setEQBand(i, g));
    }
    if (settings.autoRadio !== undefined) {
      set({ autoRadio: settings.autoRadio });
    }
    if (settings.autoGain !== undefined) {
      set({ autoGain: settings.autoGain });
      audioEngine.setAutoGain(settings.autoGain);
    }
    if (settings.preservesPitch !== undefined) {
      set({ preservesPitch: settings.preservesPitch });
      audioEngine.setPreservesPitch(settings.preservesPitch);
    }
    if (settings.crossfadeDuration !== undefined) {
      const clampedXfade = Math.max(0, Math.min(8, settings.crossfadeDuration));
      set({ crossfadeDuration: clampedXfade });
      audioEngine.setCrossfadeDuration(clampedXfade);
    }
    if (settings.autoDjEnabled !== undefined) {
      const enabled = Boolean(settings.autoDjEnabled);
      set({ autoDjEnabled: enabled });
      audioEngine.setAutoDjEnabled(enabled);
    }
    if (settings.vocalCutEnabled !== undefined) {
      const enabled = Boolean(settings.vocalCutEnabled);
      set({ vocalCutEnabled: enabled });
      audioEngine.setVocalCut(enabled);
    }
    if (settings.audioQuality === 'saver' || settings.audioQuality === 'high') {
      set({ audioQuality: settings.audioQuality });
    }
    if (settings.autoCacheLikesWifi !== undefined) {
      set({ autoCacheLikesWifi: Boolean(settings.autoCacheLikesWifi) });
    }
    if (settings.shareActivityPublicly !== undefined) {
      set({ shareActivityPublicly: Boolean(settings.shareActivityPublicly) });
    }

    // Compute onboarding eligibility: auto-complete for existing users with any likes/playlists/history/followedArtists
    const existingTaste = loadTasteProfile();
    const existingPlaylists = loadPlaylistsFromStorage();
    const hasExistingUserActivity =
      Object.values(liked).some(Boolean) ||
      existingPlaylists.length > 0 ||
      storedFollowedArtists.length > 0 ||
      existingTaste.recentPlays.length > 0 ||
      existingTaste.pulseStats.tracksPlayedCount > 0;

    if (settings.tasteOnboardingDone || hasExistingUserActivity) {
      set({ tasteOnboardingDone: true });
      if (!settings.tasteOnboardingDone && hasExistingUserActivity) {
        saveSettingsToStorage({ tasteOnboardingDone: true });
      }
    } else {
      set({ tasteOnboardingDone: false });
    }

    // 4. Wire Firebase Auth & Firestore Cloud Sync Subscriptions (once)
    wireAuthAndCloudSyncSubscriptions(set, get);
  },

  filteredLibrary: (filters) => {
    const { library } = get();
    return library.filter((track) => {
      if (
        filters.bpmRange &&
        (track.bpm < filters.bpmRange[0] || track.bpm > filters.bpmRange[1])
      ) {
        return false;
      }
      if (
        filters.durationRange &&
        (track.duration < filters.durationRange[0] || track.duration > filters.durationRange[1])
      ) {
        return false;
      }
      if (filters.moods && filters.moods.length > 0) {
        const hasMood = filters.moods.some((m) => track.tags.includes(m));
        if (!hasMood) return false;
      }
      if (filters.genre && track.genre.toLowerCase() !== filters.genre.toLowerCase()) {
        return false;
      }
      if (filters.search) {
        const query = filters.search.toLowerCase();
        const matchTitle = track.title.toLowerCase().includes(query);
        const matchArtist = track.artist.toLowerCase().includes(query);
        const matchAlbum = track.album.toLowerCase().includes(query);
        if (!matchTitle && !matchArtist && !matchAlbum) return false;
      }
      return true;
    });
  },
});
