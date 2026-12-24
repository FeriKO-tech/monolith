// ECHOLITH - Queue, Auto-Radio, My Wave, Related Tracks & For You Feed Slice
import audioEngine from '../../audioEngine';
import { getTrackMetaFromMap, resolveVerifiedTrackBpm } from '../../bpmDetector';
import { scheduleCloudSyncLazy as scheduleCloudSync } from '../cloudBridge';
import { fetchAudiusForYouDirect } from '../../directProviders';
import { logger } from '../../logger';
import { t } from '../../i18n/core';
import {
  markGuestMigrationPending,
  savePlaylistsToStorage,
  saveSettingsToStorage,
} from '../../storage';
import {
  awaitStreamNodeResolution,
  hasReachableStreamNodeCandidate,
  isLocalOrigin,
  markStreamNodeOnline,
  resolveApiUrl,
  resolveStreamUrl,
} from '../../streamNode';
import {
  extractYtVideoId,
  getForgottenFavoritesShelf,
  getListenAgainShelf,
  getTopSeeds,
  recordDislike,
  type ShelfTrackItem,
} from '../../tasteEngine';
import type {
  DualGraphRadioResponse,
  MonolithSliceCreator,
  Playlist,
  QueueSlice,
  RadioArtistSummary,
  TrackItem,
} from '../types';
import {
  findNearestOfflineTrackInQueue,
  hydrateTrackWithCachedBpm,
  isTrackLocallyAvailable,
  shelfTrackToTrackItem,
} from '../helpers';
import {
  buildForYouPayloadFromStore,
  cancelErrorAutoSkip,
  cancelScheduledNextTrackPrefetch,
  cancelStandbyAndPendingRadio,
  fetchDualGraphRecommendFromNode,
  filterAndSpaceRadioCandidates,
  flushPulseListenBuffer,
  persistCurrentPlaybackSessionNow,
  prefetchNextInQueue,
  resolveUpcomingQueueTarget,
  scheduleAfterPlaybackPriority,
  showSleepTimerPausedToast,
  storeRuntime,
} from '../shared';

export const createQueueSlice: MonolithSliceCreator<QueueSlice> = (set, get) => ({
  queue: [],
  queueIndex: -1,
  history: [],
  autoRadio: true,
  radioContext: null,
  radioFilter: 'all',
  sessionSkips: [],
  relatedTabTracks: [],
  relatedTabArtists: [],
  relatedTabLoading: false,
  relatedTabTrackId: null,
  forYouTracks: [],
  forYouBasedOn: [],
  forYouColdStart: true,
  forYouStale: true,
  forYouSignalsSinceFetch: 0,
  discoverFeedTracks: [],
  isLaunchingMyWave: false,

  setDiscoverFeedTracks: (tracks) =>
    set({ discoverFeedTracks: tracks.map((tr) => hydrateTrackWithCachedBpm(tr)) }),

  setForYouFeed: ({ tracks, basedOn, coldStart, preserveStale }) =>
    set((s) => ({
      forYouTracks: tracks.map((tr) => hydrateTrackWithCachedBpm(tr)),
      forYouBasedOn: basedOn,
      forYouColdStart: coldStart,
      forYouStale: preserveStale ? s.forYouStale : false,
      forYouSignalsSinceFetch: preserveStale ? s.forYouSignalsSinceFetch : 0,
    })),

  markForYouStale: () => set({ forYouStale: true }),

  removeFromForYou: (trackId) =>
    set((s) => {
      const targetClean = extractYtVideoId(trackId) || trackId;
      return {
        forYouTracks: s.forYouTracks.filter((tr) => {
          const tClean = extractYtVideoId(tr.id) || tr.id;
          return tr.id !== trackId && tClean !== targetClean;
        }),
      };
    }),

  setQueue: (queue) => {
    storeRuntime.pendingShufflePick = null;
    cancelStandbyAndPendingRadio();
    audioEngine.clearStandbyDeck();
    set({ queue });
  },

  addToQueue: (track) => set((s) => ({ queue: [...s.queue, track] })),

  playNextInQueue: (track) => {
    storeRuntime.pendingShufflePick = null;
    storeRuntime.standbyPreloadToken++;
    storeRuntime.isStandbyPreloading = false;
    cancelScheduledNextTrackPrefetch();
    audioEngine.clearStandbyDeck();
    set((s) => {
      const q = [...s.queue];
      let nextIdx = s.queueIndex;
      const existingIdx = q.findIndex((tr, i) => tr.id === track.id && i !== s.queueIndex);
      if (existingIdx !== -1) {
        q.splice(existingIdx, 1);
        if (existingIdx < nextIdx) nextIdx--;
      }
      const insertAt = nextIdx >= 0 ? Math.min(q.length, nextIdx + 1) : 0;
      q.splice(insertAt, 0, track);
      return { queue: q, queueIndex: nextIdx };
    });
  },

  clearQueue: () => {
    cancelErrorAutoSkip(true);
    storeRuntime.playbackRequestToken++;
    storeRuntime.pendingShufflePick = null;
    cancelStandbyAndPendingRadio();
    audioEngine.cancelActiveTransition(true);
    audioEngine.clearStandbyDeck();
    set((s) => {
      if (s.currentTrack) {
        return { queue: [s.currentTrack], queueIndex: 0, radioContext: null };
      }
      return { queue: [], queueIndex: -1, radioContext: null };
    });
  },

  removeFromQueue: (index) => {
    storeRuntime.pendingShufflePick = null;
    storeRuntime.standbyPreloadToken++;
    storeRuntime.isStandbyPreloading = false;
    cancelScheduledNextTrackPrefetch();
    audioEngine.clearStandbyDeck();
    set((s) => {
      const nextQueue = s.queue.filter((_, i) => i !== index);
      let nextIndex = index <= s.queueIndex ? s.queueIndex - 1 : s.queueIndex;
      if (nextQueue.length === 0) {
        nextIndex = -1;
      } else if (nextIndex >= nextQueue.length) {
        nextIndex = nextQueue.length - 1;
      }
      return { queue: nextQueue, queueIndex: nextIndex };
    });
  },

  moveInQueue: (from, to) => {
    storeRuntime.pendingShufflePick = null;
    storeRuntime.standbyPreloadToken++;
    storeRuntime.isStandbyPreloading = false;
    cancelScheduledNextTrackPrefetch();
    audioEngine.clearStandbyDeck();
    set((s) => {
      const q = [...s.queue];
      const [item] = q.splice(from, 1);
      q.splice(to, 0, item);
      let newIndex = s.queueIndex;
      if (s.queueIndex === from) newIndex = to;
      else if (from < s.queueIndex && to >= s.queueIndex) newIndex--;
      else if (from > s.queueIndex && to <= s.queueIndex) newIndex++;
      return { queue: q, queueIndex: newIndex };
    });
  },

  arrangeQueueByBpmFlow: () => {
    const s = get();
    if (s.queue.length === 0) return 0;

    const anchorIdx =
      s.queueIndex >= 0 && s.queueIndex < s.queue.length ? s.queueIndex : -1;
    const prefix = anchorIdx >= 0 ? s.queue.slice(0, anchorIdx + 1) : [];
    const upcoming = anchorIdx >= 0 ? s.queue.slice(anchorIdx + 1) : [...s.queue];

    if (upcoming.length < 2) return 0;

    const getEffectiveBpm = (tr: TrackItem | null | undefined): number => {
      if (!tr) return 0;
      const meta = getTrackMetaFromMap(s.trackMetaById, tr.id);
      if (meta?.bpm && Number.isFinite(meta.bpm) && meta.bpm > 0) return meta.bpm;
      const verified = resolveVerifiedTrackBpm(tr);
      if (verified > 0) return verified;
      return typeof tr.bpm === 'number' && Number.isFinite(tr.bpm) && tr.bpm > 0 ? tr.bpm : 0;
    };

    const withBpm: Array<{ track: TrackItem; bpm: number }> = [];
    const withoutBpm: TrackItem[] = [];

    for (const track of upcoming) {
      const bpm = getEffectiveBpm(track);
      if (bpm > 0) {
        withBpm.push({ track, bpm });
      } else {
        withoutBpm.push(track);
      }
    }

    if (withBpm.length < 2) {
      return 0;
    }

    const sorted = [...withBpm].sort((a, b) => a.bpm - b.bpm);
    const anchorTrack = anchorIdx >= 0 ? s.queue[anchorIdx] : s.currentTrack;
    const anchorBpm = getEffectiveBpm(anchorTrack);

    // Pick first track closest to current track's BPM (or calmest if anchor BPM unknown)
    let startIdx = 0;
    if (anchorBpm > 0) {
      let bestDiff = Infinity;
      for (let i = 0; i < sorted.length; i++) {
        const diff = Math.abs(sorted[i].bpm - anchorBpm);
        if (diff < bestDiff) {
          bestDiff = diff;
          startIdx = i;
        }
      }
    }

    const [startEntry] = sorted.splice(startIdx, 1);

    let arrangedWithBpm: TrackItem[];
    if (sorted.length === 1) {
      arrangedWithBpm = [startEntry.track, sorted[0].track];
    } else {
      // Highest BPM sits at the ~70% energy peak of the upcoming set
      const peakEntry = sorted.pop()!;
      const totalWithBpm = sorted.length + 2;
      const peakPos = Math.max(
        1,
        Math.min(totalWithBpm - 1, Math.round((totalWithBpm - 1) * 0.7))
      );
      const coolCount = Math.max(0, totalWithBpm - 1 - peakPos);

      const coolIndices = new Set<number>();
      if (coolCount > 0 && sorted.length > 0) {
        const step = sorted.length / coolCount;
        for (let k = 0; k < coolCount; k++) {
          const idx = Math.min(sorted.length - 1, Math.floor((k + 0.5) * step));
          coolIndices.add(idx);
        }
        // Guarantee exact coolCount picks even on small arrays
        for (let i = sorted.length - 1; i >= 0 && coolIndices.size < coolCount; i--) {
          coolIndices.add(i);
        }
      }

      const riseEntries: Array<{ track: TrackItem; bpm: number }> = [];
      const coolEntries: Array<{ track: TrackItem; bpm: number }> = [];
      for (let i = 0; i < sorted.length; i++) {
        if (coolIndices.has(i)) {
          coolEntries.push(sorted[i]);
        } else {
          riseEntries.push(sorted[i]);
        }
      }

      // Smooth climb from start -> peak, then smooth cool-down descending
      riseEntries.sort((a, b) => a.bpm - b.bpm);
      coolEntries.sort((a, b) => b.bpm - a.bpm);

      arrangedWithBpm = [
        startEntry.track,
        ...riseEntries.map((e) => e.track),
        peakEntry.track,
        ...coolEntries.map((e) => e.track),
      ];
    }

    const nextQueue = [...prefix, ...arrangedWithBpm, ...withoutBpm];

    storeRuntime.pendingShufflePick = null;
    storeRuntime.standbyPreloadToken++;
    storeRuntime.isStandbyPreloading = false;
    cancelScheduledNextTrackPrefetch();
    audioEngine.clearStandbyDeck();

    set({ queue: nextQueue });
    return arrangedWithBpm.length;
  },

  setQueueIndex: (index) => set({ queueIndex: index }),

  playNext: (fromNaturalEnd = false) => {
    cancelErrorAutoSkip(true);
    const {
      queue,
      queueIndex,
      repeatMode,
      isShuffled,
      currentTrack,
      autoRadio,
      crossfadeDuration,
      sleepTimerMode,
    } = get();

    if (fromNaturalEnd === true && sleepTimerMode === 'end-of-track') {
      flushPulseListenBuffer(currentTrack);
      audioEngine.pause();
      set({
        isPlaying: false,
        sleepTimerMode: 'off',
        sleepTimerEndsAt: null,
        sleepTimerRemainingSec: null,
      });
      storeRuntime.sleepTimerFadeTriggered = false;
      persistCurrentPlaybackSessionNow();
      showSleepTimerPausedToast(get().locale);
      setTimeout(() => {
        audioEngine.rampMasterGain(1, 0.25);
      }, 180);
      return;
    }

    if (queue.length === 0) return;
    if (repeatMode === 'one' && currentTrack) {
      set({ currentTime: 0 });
      void get().playTrack(currentTrack, queueIndex);
      return;
    }
    let nextIndex: number;
    if (isShuffled) {
      const picked = resolveUpcomingQueueTarget();
      nextIndex = picked ? picked.index : Math.floor(Math.random() * queue.length);
      storeRuntime.pendingShufflePick = null;
    } else {
      nextIndex = queueIndex + 1;
      if (nextIndex >= queue.length) {
        if (repeatMode === 'all') {
          nextIndex = 0;
        } else if (
          repeatMode === 'off' &&
          autoRadio &&
          !storeRuntime.isAutoRadioFetching &&
          (typeof navigator === 'undefined' || navigator.onLine)
        ) {
          const radioGen = ++storeRuntime.autoRadioRequestToken;
          storeRuntime.isAutoRadioFetching = true;
          const radioPromise = currentTrack
            ? fetchDualGraphRecommendFromNode(currentTrack, {
                mode: 'radio',
                filter: get().radioFilter,
                limit: 16,
              })
            : fetch(
                resolveApiUrl(
                  `/api/music/search?q=${encodeURIComponent('phonk dark synthwave')}&provider=all`
                )
              )
                .then((r) => r.json())
                .then((d) => ({
                  tracks: d?.tracks || [],
                  similarArtists: [] as RadioArtistSummary[],
                }));

          radioPromise
            .then((data) => {
              if (radioGen !== storeRuntime.autoRadioRequestToken) return;
              if (data?.tracks && Array.isArray(data.tracks)) {
                const currentQ = get().queue;
                const newTracks = filterAndSpaceRadioCandidates(data.tracks, currentTrack, 12, {
                  baseQueue: currentQ,
                });

                if (newTracks.length > 0) {
                  const updatedQueue = [...currentQ, ...newTracks];
                  const newIdx = currentQ.length;
                  const nextTrack = newTracks[0];
                  const prevRadio = get().radioContext;
                  set({
                    queue: updatedQueue,
                    queueIndex: newIdx,
                    ...(currentTrack
                      ? {
                          radioContext: {
                            seedTrack: prevRadio?.seedTrack || currentTrack,
                            title:
                              prevRadio?.title ||
                              (currentTrack.artist && currentTrack.title
                                ? `${currentTrack.artist} - ${currentTrack.title}`
                                : currentTrack.title),
                            filter: get().radioFilter,
                            isActive: true,
                            isLoading: false,
                            similarArtists: data.similarArtists?.length
                              ? data.similarArtists
                              : prevRadio?.similarArtists || [],
                            sourceMix:
                              (data as DualGraphRadioResponse).sourceMix || prevRadio?.sourceMix,
                          },
                        }
                      : {}),
                  });
                  if (crossfadeDuration > 0) {
                    void get().crossfadeToTrack(nextTrack, newIdx, 'crossfade');
                  } else if (fromNaturalEnd) {
                    void get().crossfadeToTrack(nextTrack, newIdx, 'gapless');
                  } else {
                    void get().playTrack(nextTrack, newIdx);
                  }
                  return;
                }
              }
              audioEngine.pause();
              set({ isPlaying: false });
            })
            .catch((err) => {
              if (radioGen !== storeRuntime.autoRadioRequestToken) return;
              logger.debug('[AUTO-RADIO] Failed to fetch next radio tracks:', err);
              audioEngine.pause();
              set({ isPlaying: false });
            })
            .finally(() => {
              if (radioGen === storeRuntime.autoRadioRequestToken) {
                storeRuntime.isAutoRadioFetching = false;
              }
            });
          return;
        } else {
          audioEngine.pause();
          set({ isPlaying: false });
          return;
        }
      }
    }
    const nextTrack = queue[nextIndex];
    if (
      typeof navigator !== 'undefined' &&
      !navigator.onLine &&
      nextTrack &&
      !isTrackLocallyAvailable(nextTrack, get().offlineTrackIds, get().autoOfflineIds)
    ) {
      const visited = new Set<string>([nextTrack.id]);
      if (currentTrack?.id) visited.add(currentTrack.id);
      const nearestOffline = findNearestOfflineTrackInQueue(
        queue,
        nextIndex,
        get().offlineTrackIds,
        visited,
        get().autoOfflineIds
      );
      if (nearestOffline) {
        get().setPlaybackError(
          t(get().locale, 'player.offlineJumpingToSaved', { title: nearestOffline.track.title })
        );
        void get().playTrack(nearestOffline.track, nearestOffline.index);
      } else {
        audioEngine.pause();
        set({ isPlaying: false, isBuffering: false });
        get().setPlaybackError(t(get().locale, 'player.offlineNoSavedInQueue'));
      }
      return;
    }
    const nextResolvedUrl =
      nextTrack.streamUrl && !nextTrack.isLocal && nextTrack.source !== 'local'
        ? resolveStreamUrl(nextTrack.streamUrl, {
            title: nextTrack.title,
            artist: nextTrack.artist,
          })
        : '';
    if (
      crossfadeDuration > 0 &&
      (fromNaturalEnd || !storeRuntime.trackSwitchDebouncer.wouldDebounce())
    ) {
      void get().crossfadeToTrack(nextTrack, nextIndex, 'crossfade');
    } else if (
      fromNaturalEnd &&
      (audioEngine.isStandbyReady(nextResolvedUrl || undefined) ||
        Boolean(nextResolvedUrl && audioEngine.hasStandbyForUrl(nextResolvedUrl)))
    ) {
      void get().crossfadeToTrack(nextTrack, nextIndex, 'gapless');
    } else {
      void get().playTrack(nextTrack, nextIndex);
    }

    // Defer proactive background radio expansion until track startup buffering finishes (<= 3 remaining)
    if (
      autoRadio &&
      queue.length - (nextIndex + 1) <= 3 &&
      !storeRuntime.isAutoRadioFetching &&
      (typeof navigator === 'undefined' || navigator.onLine)
    ) {
      const capturedNextToken = storeRuntime.playbackRequestToken;
      scheduleAfterPlaybackPriority(
        () => {
          const latest = get();
          if (
            latest.autoRadio &&
            latest.queue.length - (latest.queueIndex + 1) <= 3 &&
            !storeRuntime.isAutoRadioFetching
          ) {
            void latest.autoFillRadioQueue(nextTrack);
          }
        },
        () => storeRuntime.playbackRequestToken === capturedNextToken
      );
    }
  },

  playPrevious: () => {
    cancelErrorAutoSkip(true);
    const { queue, queueIndex, currentTime, currentTrack } = get();
    if (currentTime > 3 && currentTrack) {
      set({ currentTime: 0 });
      void get().playTrack(currentTrack, queueIndex);
      return;
    }
    if (queue.length === 0) return;
    const prevIndex = queueIndex - 1 >= 0 ? queueIndex - 1 : queue.length - 1;
    const prevTrack = queue[prevIndex];
    void get().playTrack(prevTrack, prevIndex);
  },

  addToHistory: (track) =>
    set((s) => ({
      history: [track, ...s.history.filter((tr) => tr.id !== track.id)].slice(0, 50),
    })),

  toggleAutoRadio: () =>
    set((s) => {
      const next = !s.autoRadio;
      saveSettingsToStorage({ autoRadio: next });
      scheduleCloudSync();
      return { autoRadio: next };
    }),

  setAutoRadio: (enabled) => {
    set({ autoRadio: enabled });
    saveSettingsToStorage({ autoRadio: enabled });
    scheduleCloudSync();
  },

  startRadioForTrack: async (track, filter) => {
    const activeFilter = filter ?? get().radioFilter ?? 'all';
    const radioTitle =
      track.artist && track.title ? `${track.artist} - ${track.title}` : track.title;

    set({
      autoRadio: true,
      radioFilter: activeFilter,
      radioContext: {
        seedTrack: track,
        title: radioTitle,
        filter: activeFilter,
        isActive: true,
        isLoading: true,
        similarArtists: [],
      },
    });

    // Start playing immediately (0ms delay), then populate Up Next with 15-20 YT+SC tracks
    await get().playTrack(track, 0, [track], { preserveRadioContext: true });
    const startReqToken = storeRuntime.playbackRequestToken;
    const radioGen = ++storeRuntime.autoRadioRequestToken;
    storeRuntime.isAutoRadioFetching = true;

    try {
      const data = await fetchDualGraphRecommendFromNode(track, {
        mode: 'radio',
        filter: activeFilter,
        limit: 20,
        excludeQueue: [track],
      });
      if (
        storeRuntime.playbackRequestToken !== startReqToken ||
        radioGen !== storeRuntime.autoRadioRequestToken
      ) {
        return;
      }

      const cleanedRelated = filterAndSpaceRadioCandidates(data.tracks, track, 18, {
        baseQueue: [track],
        includeHistory: activeFilter !== 'familiar',
      });
      const latestQueue = get().queue;
      const latestIdx = Math.max(0, get().queueIndex);
      const prefix = latestQueue.slice(0, latestIdx + 1);
      const updatedQueue = [...prefix, ...cleanedRelated];

      set({
        queue: updatedQueue,
        radioContext: {
          seedTrack: track,
          title: data.radioTitle || radioTitle,
          filter: activeFilter,
          isActive: true,
          isLoading: false,
          similarArtists: data.similarArtists || [],
          sourceMix: data.sourceMix,
        },
      });
      prefetchNextInQueue();
    } catch (err) {
      if (storeRuntime.playbackRequestToken !== startReqToken) return;
      logger.debug('[RADIO FOR TRACK ERROR]', err);
      const curRadio = get().radioContext;
      if (curRadio) {
        set({ radioContext: { ...curRadio, isLoading: false } });
      }
    } finally {
      if (radioGen === storeRuntime.autoRadioRequestToken) {
        storeRuntime.isAutoRadioFetching = false;
      }
    }
  },

  setRadioFilter: async (filter) => {
    const { currentTrack, radioContext, queue, queueIndex } = get();
    const seedTrack = radioContext?.seedTrack || currentTrack;
    set({
      radioFilter: filter,
      ...(seedTrack
        ? {
            radioContext: {
              seedTrack,
              title:
                radioContext?.title ||
                (seedTrack.artist && seedTrack.title
                  ? `${seedTrack.artist} - ${seedTrack.title}`
                  : seedTrack.title),
              filter,
              isActive: true,
              isLoading: true,
              similarArtists: radioContext?.similarArtists || [],
              sourceMix: radioContext?.sourceMix,
            },
          }
        : {}),
    });

    if (!seedTrack || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      const cur = get().radioContext;
      if (cur) set({ radioContext: { ...cur, isLoading: false } });
      return;
    }

    const radioGen = ++storeRuntime.autoRadioRequestToken;
    storeRuntime.isAutoRadioFetching = true;
    try {
      const playedPrefix = queue.slice(0, Math.max(0, queueIndex + 1));
      const data = await fetchDualGraphRecommendFromNode(seedTrack, {
        mode: 'radio',
        filter,
        limit: 20,
        excludeQueue: playedPrefix,
      });
      if (radioGen !== storeRuntime.autoRadioRequestToken) return;

      const latest = get();
      const latestPrefix = latest.queue.slice(0, Math.max(0, latest.queueIndex + 1));
      const freshUpcoming = filterAndSpaceRadioCandidates(data.tracks, seedTrack, 18, {
        baseQueue: latestPrefix,
        includeHistory: filter !== 'familiar',
      });
      const rebuiltQueue = [...latestPrefix, ...freshUpcoming];

      set({
        queue: rebuiltQueue,
        radioContext: {
          seedTrack,
          title:
            data.radioTitle ||
            latest.radioContext?.title ||
            `${seedTrack.artist} - ${seedTrack.title}`,
          filter,
          isActive: true,
          isLoading: false,
          similarArtists:
            data.similarArtists?.length > 0
              ? data.similarArtists
              : latest.radioContext?.similarArtists || [],
          sourceMix: data.sourceMix,
        },
      });
      prefetchNextInQueue();
    } catch (err) {
      if (radioGen !== storeRuntime.autoRadioRequestToken) return;
      logger.debug('[RADIO FILTER ERROR]', err);
      const cur = get().radioContext;
      if (cur) set({ radioContext: { ...cur, isLoading: false } });
    } finally {
      if (radioGen === storeRuntime.autoRadioRequestToken) {
        storeRuntime.isAutoRadioFetching = false;
      }
    }
  },

  saveCurrentRadioAsPlaylist: () => {
    const { queue, queueIndex, currentTrack, radioContext, locale } = get();
    if (queue.length === 0) return null;
    const startIdx = Math.max(0, queueIndex);
    const radioTracks = queue.slice(startIdx);
    const finalTracks = radioTracks.length >= 2 ? radioTracks : [...queue];
    if (finalTracks.length === 0) return null;

    finalTracks.forEach((tr) => {
      if (tr.streamUrl && !get().isOnlineTrackSaved(tr.id)) {
        get().saveOnlineTrackToLibrary(tr);
      }
    });

    const seed = radioContext?.seedTrack || currentTrack || finalTracks[0];
    const baseLabel =
      radioContext?.title ||
      (seed?.artist && seed?.title ? `${seed.artist} - ${seed.title}` : seed?.title || 'ECHOLITH');
    const name = t(locale, 'queue.savedRadioPlaylistName', { title: baseLabel });
    const now = Date.now();
    const newId = `playlist-${now}`;
    const newPl: Playlist = {
      id: newId,
      name,
      ...(seed?.coverUrl ? { coverUrl: seed.coverUrl } : {}),
      createdAt: now,
      updatedAt: now,
      tracks: finalTracks,
    };

    const updated = [...get().playlists, newPl];
    set({ playlists: updated });
    savePlaylistsToStorage(updated);
    if (!get().authUser) {
      markGuestMigrationPending();
    }
    scheduleCloudSync();
    get().showPlaylistToast(t(locale, 'queue.savedRadioToast', { name }));
    return newId;
  },

  playAutoMix: async (kind) => {
    const s = get();
    const input = {
      likedIds: s.likedIds,
      library: s.library as unknown as ShelfTrackItem[],
      history: s.history as unknown as ShelfTrackItem[],
      playlists: s.playlists as unknown as Array<{ tracks?: ShelfTrackItem[] }>,
    };
    const shelf =
      kind === 'replay' ? getListenAgainShelf(input) : getForgottenFavoritesShelf(input);
    const rawTracks = shelf?.mix?.tracks || [];
    if (rawTracks.length === 0) return;

    const mixQueue = rawTracks.map((tr) => hydrateTrackWithCachedBpm(shelfTrackToTrackItem(tr)));
    const mixTitle =
      kind === 'replay'
        ? t(s.locale, 'discover.replayMixCardTitle')
        : t(s.locale, 'discover.archiveMixCardTitle');

    set({
      autoRadio: true,
      radioContext: {
        seedTrack: mixQueue[0],
        title: mixTitle,
        filter: s.radioFilter,
        isActive: true,
        isLoading: false,
        similarArtists: [],
      },
    });
    await get().playTrack(mixQueue[0], 0, mixQueue, { preserveRadioContext: true });
  },

  launchMyWave: async (options) => {
    if (get().isLaunchingMyWave) return;
    const forceRefresh = Boolean(options?.forceRefresh);
    set({ autoRadio: true });

    const s = get();
    if (!forceRefresh && s.forYouTracks.length > 0) {
      const waveQueue = [...s.forYouTracks];
      set({
        radioContext: {
          seedTrack: waveQueue[0],
          title: t(s.locale, 'discover.mobileWaveTitle'),
          filter: s.radioFilter,
          isActive: true,
          isLoading: false,
          similarArtists: [],
        },
      });
      await get().playTrack(waveQueue[0], 0, waveQueue, { preserveRadioContext: true });
      return;
    }

    set({ isLaunchingMyWave: true });
    try {
      const payload = buildForYouPayloadFromStore();
      if (!isLocalOrigin() && get().streamNodeStatus === 'checking') {
        await awaitStreamNodeResolution(4500);
      }

      if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        if (hasReachableStreamNodeCandidate()) {
          try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 7000);
            try {
              const res = await fetch(resolveApiUrl('/api/music/for-you'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  ...payload,
                  limit: 20,
                  refresh: forceRefresh,
                }),
                signal: controller.signal,
              });
              if (res.ok) {
                markStreamNodeOnline();
                const data = await res.json();
                if (Array.isArray(data?.tracks) && data.tracks.length > 0) {
                  const tracks = (data.tracks as TrackItem[]).map((tr) =>
                    hydrateTrackWithCachedBpm(tr)
                  );
                  const basedOn = Array.isArray(data.basedOn) ? data.basedOn : [];
                  const coldStart = Boolean(data.coldStart);
                  get().setForYouFeed({ tracks, basedOn, coldStart });
                  set({
                    radioContext: {
                      seedTrack: tracks[0],
                      title: t(get().locale, 'discover.mobileWaveTitle'),
                      filter: get().radioFilter,
                      isActive: true,
                      isLoading: false,
                      similarArtists: [],
                    },
                  });
                  await get().playTrack(tracks[0], 0, tracks, { preserveRadioContext: true });
                  return;
                }
              }
            } finally {
              clearTimeout(timer);
            }
          } catch {
            // Fall through to Audius direct wave
          }
        }

        try {
          const { seeds, excludeIds } = getTopSeeds();
          const directWave = await fetchAudiusForYouDirect(seeds, excludeIds);
          if (directWave.length > 0) {
            get().setForYouFeed({ tracks: directWave, basedOn: [], coldStart: true });
            set({
              radioContext: {
                seedTrack: directWave[0],
                title: t(get().locale, 'discover.mobileWaveTitle'),
                filter: get().radioFilter,
                isActive: true,
                isLoading: false,
                similarArtists: [],
              },
            });
            await get().playTrack(directWave[0], 0, directWave, { preserveRadioContext: true });
            return;
          }
        } catch {}
      }

      const fallback = get().forYouTracks.length > 0 ? get().forYouTracks : get().library;
      if (fallback.length > 0) {
        await get().playTrack(fallback[0], 0, fallback);
      }
    } catch (err) {
      logger.debug('[MY WAVE LAUNCH ERROR]', err);
    } finally {
      set({ isLaunchingMyWave: false });
    }
  },

  toggleMyWave: async () => {
    const s = get();
    const isWavePlaying = Boolean(
      s.currentTrack &&
        (s.radioContext?.isActive ||
          s.forYouTracks.some((tr) => tr.id === s.currentTrack?.id))
    );
    if (isWavePlaying) {
      await get().togglePlay();
      return;
    }
    await get().launchMyWave();
  },

  fetchRelatedForCurrentTrack: async (force = false) => {
    const { currentTrack, relatedTabTrackId, relatedTabTracks, relatedTabLoading } = get();
    if (!currentTrack) {
      set({
        relatedTabTracks: [],
        relatedTabArtists: [],
        relatedTabLoading: false,
        relatedTabTrackId: null,
      });
      return;
    }
    if (
      !force &&
      relatedTabTrackId === currentTrack.id &&
      (relatedTabTracks.length > 0 || relatedTabLoading)
    ) {
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      set({ relatedTabLoading: false });
      return;
    }

    const reqToken = ++storeRuntime.relatedTabRequestToken;
    set({
      relatedTabLoading: true,
      relatedTabTrackId: currentTrack.id,
    });

    try {
      const data = await fetchDualGraphRecommendFromNode(currentTrack, {
        mode: 'related',
        filter: 'all',
        limit: 12,
        excludeQueue: [currentTrack],
      });
      if (reqToken !== storeRuntime.relatedTabRequestToken) return;
      const hydrated = data.tracks.map((tr) => hydrateTrackWithCachedBpm(tr));
      set({
        relatedTabTracks: hydrated,
        relatedTabArtists: data.similarArtists || [],
        relatedTabLoading: false,
        relatedTabTrackId: currentTrack.id,
      });
    } catch (err) {
      if (reqToken !== storeRuntime.relatedTabRequestToken) return;
      logger.debug('[RELATED TAB FETCH ERROR]', err);
      set({ relatedTabLoading: false });
    }
  },

  dislikeTrack: (track) => {
    recordDislike(track);
    const { queue, queueIndex, currentTrack, forYouTracks } = get();
    const isCurrent = currentTrack?.id === track.id;
    const targetClean = extractYtVideoId(track.id, track.source) || track.id;
    const removedIdx = queue.findIndex((tr) => tr.id === track.id);

    const newQueue = queue.filter((tr) => {
      const tClean = extractYtVideoId(tr.id, tr.source) || tr.id;
      return tr.id !== track.id && tClean !== targetClean;
    });
    const nextForYou = forYouTracks.filter((tr) => {
      const tClean = extractYtVideoId(tr.id, tr.source) || tr.id;
      return tr.id !== track.id && tClean !== targetClean;
    });

    let newIndex = queueIndex;
    if (newQueue.length === 0) {
      newIndex = -1;
    } else if (removedIdx !== -1 && removedIdx < queueIndex) {
      newIndex = queueIndex - 1;
    } else {
      newIndex = Math.min(queueIndex, newQueue.length - 1);
    }

    set({
      queue: newQueue,
      queueIndex: newIndex,
      forYouTracks: nextForYou,
    });
    scheduleCloudSync();

    if (isCurrent) {
      if (newQueue.length > 0) {
        const nextIdx =
          removedIdx !== -1 && removedIdx < newQueue.length ? removedIdx : 0;
        const candidate = newQueue[nextIdx];
        if (get().crossfadeDuration > 0) {
          void get().crossfadeToTrack(candidate, nextIdx);
        } else {
          void get().playTrack(candidate, nextIdx);
        }
      } else if (nextForYou.length > 0) {
        const fallbackTrack = nextForYou[0];
        void get().playTrack(fallbackTrack, 0, [fallbackTrack]);
      } else {
        storeRuntime.playbackRequestToken++;
        storeRuntime.pendingShufflePick = null;
        cancelStandbyAndPendingRadio();
        audioEngine.cancelActiveTransition(true);
        audioEngine.clearStandbyDeck();
        audioEngine.stop();
        set({
          currentTrack: null,
          isPlaying: false,
          currentTime: 0,
          loopA: null,
          loopB: null,
          isAbLoopActive: false,
        });
      }
    }
  },

  autoFillRadioQueue: async (track) => {
    if (!get().autoRadio || storeRuntime.isAutoRadioFetching) return;
    const radioGen = ++storeRuntime.autoRadioRequestToken;
    storeRuntime.isAutoRadioFetching = true;
    const activeFilter = get().radioFilter ?? 'all';
    const prevRadio = get().radioContext;
    if (prevRadio?.isActive) {
      set({ radioContext: { ...prevRadio, isLoading: true } });
    }
    try {
      const data = await fetchDualGraphRecommendFromNode(track, {
        mode: 'radio',
        filter: activeFilter,
        limit: 20,
      });
      if (radioGen !== storeRuntime.autoRadioRequestToken) return;
      const candidateTracks = data.tracks || [];
      if (Array.isArray(candidateTracks) && candidateTracks.length > 0) {
        const { queue, currentTrack } = get();
        if (
          currentTrack &&
          currentTrack.id !== track.id &&
          !queue.some((tr) => tr.id === track.id)
        ) {
          return;
        }
        const targetFill = queue.length <= 2 ? 16 : 12;
        const additional = filterAndSpaceRadioCandidates(candidateTracks, track, targetFill, {
          baseQueue: queue,
          includeHistory: activeFilter !== 'familiar',
        });
        const curRadio = get().radioContext;
        if (additional.length > 0) {
          const updatedQueue = [...queue, ...additional];
          const seedForHeader = curRadio?.seedTrack || track;
          set({
            queue: updatedQueue,
            radioContext: {
              seedTrack: seedForHeader,
              title:
                curRadio?.title ||
                data.radioTitle ||
                (seedForHeader.artist && seedForHeader.title
                  ? `${seedForHeader.artist} - ${seedForHeader.title}`
                  : seedForHeader.title),
              filter: activeFilter,
              isActive: true,
              isLoading: false,
              similarArtists:
                data.similarArtists?.length > 0
                  ? data.similarArtists
                  : curRadio?.similarArtists || [],
              sourceMix: data.sourceMix || curRadio?.sourceMix,
            },
          });
          prefetchNextInQueue();
        } else if (curRadio) {
          set({ radioContext: { ...curRadio, isLoading: false } });
        }
      } else {
        const curRadio = get().radioContext;
        if (curRadio) {
          set({ radioContext: { ...curRadio, isLoading: false } });
        }
      }
    } catch (err) {
      logger.debug('[AUTOFILL RADIO ERROR]', err);
      const curRadio = get().radioContext;
      if (curRadio && radioGen === storeRuntime.autoRadioRequestToken) {
        set({ radioContext: { ...curRadio, isLoading: false } });
      }
    } finally {
      if (radioGen === storeRuntime.autoRadioRequestToken) {
        storeRuntime.isAutoRadioFetching = false;
      }
    }
  },

  launchRadarStream: async (tracks, startIndex = 0, options) => {
    if (!Array.isArray(tracks) || tracks.length === 0) return;
    const safeIdx = Math.max(0, Math.min(tracks.length - 1, startIndex));
    const seedTrack = tracks[safeIdx];
    const nextFilter = options?.radioFilter ?? 'all';
    set({
      autoRadio: true,
      radioFilter: nextFilter,
      radioContext: {
        seedTrack,
        title: options?.title || `${seedTrack.artist} - ${seedTrack.title}`,
        filter: nextFilter,
        isActive: true,
        isLoading: false,
        similarArtists: [],
      },
    });
    await get().playTrack(seedTrack, safeIdx, tracks, { preserveRadioContext: true });
  },
});
