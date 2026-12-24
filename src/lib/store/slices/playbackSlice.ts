// ECHOLITH - Playback, Dual-Deck Crossfade, Session Restore, Track Meta & Sleep Timer Slice
import audioEngine from '../../audioEngine';
import { isIOS } from '../../platform';
import { processPlaybackForScrobble } from '../../scrobbler';
import {
  getLocalTrackBlob,
  isLegacyDemoTrack,
  loadOnlineTracksFromStorage,
  loadSessionSnapshotFromStorage,
  patchLocalTrackMetadata,
  saveOnlineTracksToStorage,
  savePlaylistsToStorage,
  saveSettingsToStorage,
  type PersistedPlaybackSession,
} from '../../storage';
import {
  getOfflineAudioDetails,
  patchOfflineTrackMeta,
  revokeActiveOfflineAudioUrl,
} from '../../offlineCache';
import {
  cacheTrackMetaEntriesBatch,
  detectBpmFromAudioBuffer,
  getTrackMetaKeyCandidates,
  loadInitialTrackMetaMap,
  normalizeMusicalBpm,
  setCachedBpm,
  setCachedDuration,
  shouldDetectTrackBpm,
} from '../../bpmDetector';
import { generateSyntheticWaveform } from '../../waveformUtils';
import {
  recordCompletedListen,
  recordPlayStart,
  recordPulsePlayStart,
  recordQuickSkip,
} from '../../tasteEngine';
import {
  loadJamEngineModule,
  scheduleCloudSyncLazy as scheduleCloudSync,
} from '../cloudBridge';
import {
  hasReachableStreamNodeCandidate,
  isDataSaverActive,
  isLocalOrigin,
  markStreamNodeOnline,
  resolveCatalogTrackOnNode,
  resolveStreamUrl,
  shouldSkipBackgroundPrefetch,
} from '../../streamNode';
import { formatFirestoreSocialError } from '../../firestoreSocialUtils';
import { logger } from '../../logger';
import { t } from '../../i18n/core';
import type {
  ActiveAudioMeta,
  MonolithSliceCreator,
  MoodTag,
  PlaybackSlice,
  TrackItem,
} from '../types';
import {
  formatAutoplayBlockedToast,
  hydrateTrackWithCachedBpm,
  inferStreamSourceType,
  isAnomalousDurationInflation,
  isAutoplayBlockedError,
  isCatalogTrackRequiringResolve,
  isNodeBackedStreamTrack,
  resolveAuthoritativeExpectedDuration,
  resolvePlaybackQueueUpdate,
} from '../helpers';
import {
  broadcastJamTrackChange,
  cancelErrorAutoSkip,
  cancelScheduledNextTrackPrefetch,
  cancelStandbyAndPendingRadio,
  checkSleepTimer,
  flushHandoffPlaybackNow,
  flushPulseListenBuffer,
  handleAudioPlaybackFailure,
  handleOfflineUncachedFallback,
  maybeAutoCacheCurrentTrack,
  persistCurrentPlaybackSessionNow,
  postTrackMetaUpdatesToNode,
  prefetchNextInQueue,
  resetSessionListenTracking,
  scheduleAfterPlaybackPriority,
  scheduleOfflineBpmAnalysis,
  storeRuntime,
} from '../shared';

export const createPlaybackSlice: MonolithSliceCreator<PlaybackSlice> = (set, get) => ({
  currentTrack: null,
  isPlaying: false,
  isBuffering: false,
  playbackError: null,
  sleepTimerNotice: null,
  standbyReady: false,
  audioSampleRate: 48000,
  currentTime: 0,
  volume: 0.8,
  isMuted: false,
  isShuffled: false,
  repeatMode: 'off',
  isTheaterMode: false,
  activeAudioMeta: null,
  sleepTimerMode: 'off',
  sleepTimerEndsAt: null,
  sleepTimerRemainingSec: null,
  trackMetaById: loadInitialTrackMetaMap(),
  trackMetaRevision: 0,

  restoreLastSession: () => {
    if (typeof window === 'undefined' || storeRuntime.hasDirectShareLaunchParam) return false;
    const s = get();
    if (s.isPlaying || audioEngine.hasActiveSource()) return false;
    if (s.currentTrack) return false;

    const snap = loadSessionSnapshotFromStorage(s.authUser?.uid);
    if (!snap?.track?.id || isLegacyDemoTrack(snap.track)) return false;

    const hydrateSnap = (item: PersistedPlaybackSession['track']): TrackItem => {
      const existing =
        s.library.find((t) => t.id === item.id) ||
        s.playlists.flatMap((p) => p.tracks).find((t) => t.id === item.id);
      if (existing && !isLegacyDemoTrack(existing)) {
        return hydrateTrackWithCachedBpm(existing);
      }
      return hydrateTrackWithCachedBpm({
        ...item,
        tags: (item.tags || ['stream']) as MoodTag[],
        waveform: generateSyntheticWaveform(item.id, 100),
      });
    };

    const restoredQueue = (Array.isArray(snap.queue) ? snap.queue : [])
      .filter((t) => t?.id && !isLegacyDemoTrack(t))
      .map(hydrateSnap);

    const restoredTrack = hydrateSnap(snap.track);
    let targetIdx = restoredQueue.findIndex((t) => t.id === restoredTrack.id);
    const finalQueue = targetIdx >= 0 ? restoredQueue : [restoredTrack, ...restoredQueue];
    if (targetIdx < 0) targetIdx = 0;

    const maxDur = restoredTrack.duration > 0 ? restoredTrack.duration : Number.MAX_SAFE_INTEGER;
    const restoredSec = Math.max(0, Math.min(maxDur, snap.currentTime || 0));
    const isOffline = s.offlineTrackIds.includes(restoredTrack.id);
    const sourceType = inferStreamSourceType(restoredTrack, isOffline);
    audioEngine.setSourceType(sourceType);
    const tel = audioEngine.getStreamTelemetry();

    set({
      queue: finalQueue,
      queueIndex: targetIdx,
      currentTrack: restoredTrack,
      currentTime: restoredSec,
      isPlaying: false,
      isBuffering: false,
      playbackError: null,
      audioSampleRate: tel.sampleRate,
      standbyReady: tel.standbyReady,
    });
    return true;
  },

  playTrack: async (track, index, contextQueue, options) => {
    const reqId = ++storeRuntime.playbackRequestToken;
    const isRapidBurst = storeRuntime.trackSwitchDebouncer.wouldDebounce();
    const activeTrack = hydrateTrackWithCachedBpm(track);
    const startAtSec = Math.max(0, options?.startAtSec || 0);
    const autoAdvancing = storeRuntime.isAutoAdvancingOnError;
    storeRuntime.isAutoAdvancingOnError = false;
    // Synchronously capture user-gesture audio unlock (AudioContext + idle decks / iOS deckA)
    // whenever an async step (catalog resolve, IndexedDB offline lookup, or burst debounce) precedes playURL().
    {
      const sNow = get();
      const willAwaitBeforePlay =
        isRapidBurst ||
        isCatalogTrackRequiringResolve(activeTrack) ||
        sNow.offlineTrackIds.includes(activeTrack.id) ||
        sNow.autoOfflineIds.includes(activeTrack.id) ||
        (typeof navigator !== 'undefined' && !navigator.onLine);
      if (willAwaitBeforePlay) {
        if (typeof audioEngine.primeForUserGesture === 'function') {
          audioEngine.primeForUserGesture();
        } else if (isIOS()) {
          audioEngine.unlockIosAudioElement();
        }
      }
    }
    if (!autoAdvancing) {
      cancelErrorAutoSkip(true);
      storeRuntime.offlineSkipVisitedIds.clear();
    }
    storeRuntime.pendingShufflePick = null;
    cancelStandbyAndPendingRadio();

    if (isRapidBurst) {
      // Rapid skip burst (< 350ms): silently halt old audio immediately (0ms) with zero error events
      audioEngine.prepareForTrackSwitch();
    } else {
      const expectedStandbyUrl =
        activeTrack.streamUrl && !activeTrack.isLocal && activeTrack.source !== 'local'
          ? resolveStreamUrl(activeTrack.streamUrl, {
              title: activeTrack.title,
              artist: activeTrack.artist,
            })
          : '';
      const keepMatchingStandby = Boolean(
        expectedStandbyUrl && audioEngine.hasStandbyForUrl(expectedStandbyUrl)
      );
      audioEngine.cancelActiveTransition(!keepMatchingStandby);
      if (!keepMatchingStandby) {
        audioEngine.clearStandbyDeck();
      }
    }

    const { queue, currentTrack, jamRoom, authUser } = get();
    const { queue: resolvedQueue, targetIndex } = resolvePlaybackQueueUpdate(
      queue,
      activeTrack,
      index,
      contextQueue
    );

    if (
      !storeRuntime.isApplyingRemoteJamUpdate &&
      jamRoom &&
      authUser &&
      (jamRoom.hostUid === authUser.uid || jamRoom.allowGuestControl)
    ) {
      storeRuntime.pendingJamBroadcastTrackId = activeTrack.id;
      storeRuntime.pendingJamBroadcastAt = Date.now();
    }

    if (currentTrack && currentTrack.id !== activeTrack.id) {
      audioEngine.clearAbLoop();
      set({ loopA: null, loopB: null, isAbLoopActive: false });
      flushPulseListenBuffer(currentTrack);
      if (
        !storeRuntime.hasRecordedCompletionForSession &&
        storeRuntime.startedPlayingCurrentSession &&
        storeRuntime.activeListenSeconds >= 1 &&
        storeRuntime.activeListenSeconds < 15 &&
        !get().playbackError
      ) {
        recordQuickSkip(currentTrack);
        const nowTs = Date.now();
        const nextSessionSkips = [
          ...get().sessionSkips.filter((e) => nowTs - e.ts < 30 * 60 * 1000),
          { trackId: currentTrack.id, artist: currentTrack.artist, ts: nowTs },
        ].slice(-20);
        set({ sessionSkips: nextSessionSkips });
        storeRuntime.consecutiveQuickSkips += 1;
        scheduleCloudSync();
      } else if (
        storeRuntime.activeListenSeconds >= 15 ||
        storeRuntime.hasRecordedCompletionForSession
      ) {
        storeRuntime.consecutiveQuickSkips = 0;
      }
      get().addToHistory(currentTrack);
    }
    resetSessionListenTracking(true);

    const isExplicitMultiTrackQueue =
      Array.isArray(contextQueue) && contextQueue.length > 1 && !options?.preserveRadioContext;
    const isSingleTrackAutoRadioTrigger =
      get().autoRadio &&
      (!Array.isArray(contextQueue) || contextQueue.length <= 1) &&
      resolvedQueue.length - (targetIndex + 1) <= 3 &&
      !options?.preserveRadioContext;

    // Update UI immediately (0ms) on every click, even during rapid skipping
    storeRuntime.lastLocalPlaybackStartedAt = Date.now();
    set({
      queue: resolvedQueue,
      queueIndex: targetIndex,
      currentTrack: activeTrack,
      currentTime: startAtSec,
      ...(isExplicitMultiTrackQueue ? { radioContext: null } : {}),
      ...(isSingleTrackAutoRadioTrigger
        ? {
            radioContext: {
              seedTrack: activeTrack,
              title:
                activeTrack.artist && activeTrack.title
                  ? `${activeTrack.artist} - ${activeTrack.title}`
                  : activeTrack.title,
              filter: get().radioFilter,
              isActive: true,
              isLoading: true,
              similarArtists: [],
            },
          }
        : {}),
      ...(isRapidBurst ? { isPlaying: true, isBuffering: true } : {}),
      ...(autoAdvancing ? {} : { playbackError: null }),
      ...(get().handoffCandidate ? { handoffCandidate: null } : {}),
    });

    // If user quick-skipped 2+ tracks in a row during active Auto-Radio, softly rebuild ONLY
    // the upcoming radio tail passing skippedArtists without interrupting current playback.
    if (
      storeRuntime.consecutiveQuickSkips >= 2 &&
      get().autoRadio &&
      get().radioContext?.isActive &&
      !isExplicitMultiTrackQueue &&
      (typeof navigator === 'undefined' || navigator.onLine)
    ) {
      storeRuntime.consecutiveQuickSkips = 0;
      const capturedSkipReqId = reqId;
      storeRuntime.skipRebuildTimer = setTimeout(() => {
        storeRuntime.skipRebuildTimer = null;
        if (capturedSkipReqId !== storeRuntime.playbackRequestToken) return;
        const latest = get();
        if (!latest.autoRadio || !latest.radioContext?.isActive || !latest.currentTrack) return;
        void latest.setRadioFilter(latest.radioFilter);
      }, 750);
    }

    const applyStreamStartSeek = () => {
      if (startAtSec <= 0.5 || reqId !== storeRuntime.playbackRequestToken) return;
      const el = audioEngine.activeAudioElement;
      const seekNow = () => {
        if (reqId !== storeRuntime.playbackRequestToken) return;
        const maxDur =
          el && Number.isFinite(el.duration) && el.duration > 0
            ? Math.max(0, el.duration - 0.5)
            : startAtSec;
        const safeSeek = Math.min(startAtSec, maxDur);
        audioEngine.seek(safeSeek, undefined, true);
        set({ currentTime: safeSeek });
        storeRuntime.lastSessionSaveAt = Date.now();
        persistCurrentPlaybackSessionNow();
      };
      if (el && el.readyState < 1) {
        el.addEventListener('loadedmetadata', seekNow, { once: true });
      } else {
        seekNow();
      }
    };

    const executeTrackLoad = async () => {
      if (reqId !== storeRuntime.playbackRequestToken) return;

      let effectiveTrack = activeTrack;

      // Cross-provider catalog resolution (Spotify / Deezer / iTunes -> YT Music -> YouTube -> SoundCloud -> Audius)
      if (isCatalogTrackRequiringResolve(effectiveTrack)) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          if (storeRuntime.pendingJamBroadcastTrackId === effectiveTrack.id) {
            storeRuntime.pendingJamBroadcastTrackId = null;
          }
          handleOfflineUncachedFallback(effectiveTrack, resolvedQueue, targetIndex, autoAdvancing);
          return;
        }
        if (!isLocalOrigin() && !hasReachableStreamNodeCandidate()) {
          if (storeRuntime.pendingJamBroadcastTrackId === effectiveTrack.id) {
            storeRuntime.pendingJamBroadcastTrackId = null;
          }
          audioEngine.stop();
          set({
            currentTrack: effectiveTrack,
            queueIndex: targetIndex,
            isPlaying: false,
            isBuffering: false,
          });
          get().setPlaybackError(t(get().locale, 'player.nodeOfflineError'));
          return;
        }

        set({
          currentTrack: effectiveTrack,
          queueIndex: targetIndex,
          isPlaying: true,
          isBuffering: true,
          ...(autoAdvancing ? {} : { playbackError: null }),
        });

        const resolvedCatalog = await resolveCatalogTrackOnNode(effectiveTrack);
        if (reqId !== storeRuntime.playbackRequestToken) return;
        if (!resolvedCatalog || !resolvedCatalog.streamUrl) {
          if (storeRuntime.pendingJamBroadcastTrackId === effectiveTrack.id) {
            storeRuntime.pendingJamBroadcastTrackId = null;
          }
          audioEngine.stop();
          set({
            currentTrack: effectiveTrack,
            queueIndex: targetIndex,
            isPlaying: false,
            isBuffering: false,
          });
          get().setPlaybackError(t(get().locale, 'player.trackUnavailableYt'));
          return;
        }

        const originalCatalogId = effectiveTrack.id;
        effectiveTrack = hydrateTrackWithCachedBpm({
          ...resolvedCatalog,
          title: effectiveTrack.title || resolvedCatalog.title,
          artist: effectiveTrack.artist || resolvedCatalog.artist,
          album: effectiveTrack.album || resolvedCatalog.album,
          coverUrl: effectiveTrack.coverUrl || resolvedCatalog.coverUrl,
          externalUrl: effectiveTrack.externalUrl || resolvedCatalog.externalUrl,
          catalogMeta: false,
        });

        const latestQueue = [...get().queue];
        const replaceIdx =
          latestQueue[targetIndex]?.id === originalCatalogId
            ? targetIndex
            : latestQueue.findIndex((qt) => qt.id === originalCatalogId);
        if (replaceIdx >= 0) {
          latestQueue[replaceIdx] = effectiveTrack;
        }
        set({
          queue: latestQueue,
          currentTrack: effectiveTrack,
        });
      }

      // Populate Auto-Radio Up Next (single-track click: fast 700ms defer; near tail of queue: <= 3 remaining)
      if (
        get().autoRadio &&
        resolvedQueue.length - (targetIndex + 1) <= 3 &&
        !storeRuntime.isAutoRadioFetching &&
        (typeof navigator === 'undefined' || navigator.onLine)
      ) {
        if (isSingleTrackAutoRadioTrigger) {
          storeRuntime.singleTrackRadioTimer = setTimeout(() => {
            storeRuntime.singleTrackRadioTimer = null;
            if (reqId !== storeRuntime.playbackRequestToken) return;
            const latest = get();
            if (
              latest.autoRadio &&
              latest.queue.length - (latest.queueIndex + 1) <= 3 &&
              !storeRuntime.isAutoRadioFetching
            ) {
              void latest.autoFillRadioQueue(effectiveTrack);
            }
          }, 700);
        } else {
          scheduleAfterPlaybackPriority(
            () => {
              const latest = get();
              if (
                latest.autoRadio &&
                latest.queue.length - (latest.queueIndex + 1) <= 3 &&
                !storeRuntime.isAutoRadioFetching
              ) {
                void latest.autoFillRadioQueue(effectiveTrack);
              }
            },
            () => reqId === storeRuntime.playbackRequestToken
          );
        }
      }

      // Check IndexedDB offline cache first for zero-network, low-RAM streaming.
      // Consult in-memory offlineTrackIds / autoOfflineIds first so online track taps on iOS never stall on IndexedDB.
      const { offlineTrackIds: cachedPinnedIds, autoOfflineIds: cachedAutoIds } = get();
      const shouldProbeOfflineVault =
        cachedPinnedIds.includes(effectiveTrack.id) ||
        cachedAutoIds.includes(effectiveTrack.id) ||
        (typeof navigator !== 'undefined' && !navigator.onLine);
      if (shouldProbeOfflineVault) {
        try {
          const offlineDetails = await getOfflineAudioDetails(effectiveTrack.id);
          if (reqId !== storeRuntime.playbackRequestToken) return;
          if (offlineDetails?.url) {
            audioEngine.setSourceType('OFFLINE VAULT');
            set({
              currentTrack: effectiveTrack,
              queueIndex: targetIndex,
              currentTime: startAtSec,
              isPlaying: true,
              isBuffering: false,
              ...(autoAdvancing ? {} : { playbackError: null }),
              activeAudioMeta: {
                mimeType: offlineDetails.mimeType,
                sizeBytes: offlineDetails.sizeBytes,
                sampleRateHz: audioEngine.getStreamTelemetry().sampleRateHz,
              },
            });

            try {
              audioEngine.setExpectedDuration(
                resolveAuthoritativeExpectedDuration(effectiveTrack, get().trackMetaById)
              );
              scheduleOfflineBpmAnalysis(effectiveTrack, reqId, get);
              await audioEngine.playURL(offlineDetails.url, false);
              if (reqId !== storeRuntime.playbackRequestToken || !audioEngine.isPlaying) return;
              storeRuntime.offlineSkipVisitedIds.clear();
              applyStreamStartSeek();
              storeRuntime.lastSessionSaveAt = Date.now();
              persistCurrentPlaybackSessionNow();
              flushHandoffPlaybackNow();
              broadcastJamTrackChange(effectiveTrack, get().queue);
              prefetchNextInQueue();
              return;
            } catch (err) {
              if (reqId !== storeRuntime.playbackRequestToken) return;
              if (isAutoplayBlockedError(err)) {
                set({
                  currentTrack: effectiveTrack,
                  queueIndex: targetIndex,
                  isPlaying: false,
                  isBuffering: false,
                  playbackError: null,
                });
                get().showPlaylistToast(
                  formatAutoplayBlockedToast(get().locale, effectiveTrack.title)
                );
                return;
              }
              logger.debug('[OFFLINE PLAYBACK FALLBACK]', err);
              revokeActiveOfflineAudioUrl();
            }
          }
        } catch (err) {
          if (reqId !== storeRuntime.playbackRequestToken) return;
          logger.debug('[OFFLINE CACHE CHECK ERROR]', err);
        }
      }

      if (reqId !== storeRuntime.playbackRequestToken) return;

      // Online stream playback
      if (effectiveTrack.streamUrl) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          if (storeRuntime.pendingJamBroadcastTrackId === effectiveTrack.id) {
            storeRuntime.pendingJamBroadcastTrackId = null;
          }
          handleOfflineUncachedFallback(effectiveTrack, resolvedQueue, targetIndex, autoAdvancing);
          return;
        }

        const resolvedUrl = resolveStreamUrl(effectiveTrack.streamUrl, {
          title: effectiveTrack.title,
          artist: effectiveTrack.artist,
        });
        const isYoutubeTrack =
          effectiveTrack.source === 'youtube' || effectiveTrack.id.startsWith('yt-');
        const isSoundcloudTrack =
          effectiveTrack.source === 'soundcloud' || effectiveTrack.id.startsWith('sc-');
        const isNodeBackedTrack = isNodeBackedStreamTrack(effectiveTrack);
        const streamMimeLabel = isYoutubeTrack
          ? 'OPUS / AAC'
          : isSoundcloudTrack
          ? 'MP3 • SC'
          : 'MP3';

        if (
          !resolvedUrl ||
          (isNodeBackedTrack && !isLocalOrigin() && !hasReachableStreamNodeCandidate())
        ) {
          if (storeRuntime.pendingJamBroadcastTrackId === effectiveTrack.id) {
            storeRuntime.pendingJamBroadcastTrackId = null;
          }
          audioEngine.stop();
          set({
            currentTrack: effectiveTrack,
            queueIndex: targetIndex,
            isPlaying: false,
            isBuffering: false,
          });
          get().setPlaybackError(t(get().locale, 'player.nodeOfflineError'));
          return;
        }

        audioEngine.setSourceType(inferStreamSourceType(effectiveTrack, false));
        set({
          currentTrack: effectiveTrack,
          queueIndex: targetIndex,
          currentTime: startAtSec,
          isPlaying: true,
          isBuffering: true,
          ...(autoAdvancing ? {} : { playbackError: null }),
          activeAudioMeta: {
            mimeType: streamMimeLabel,
            sampleRateHz: audioEngine.getStreamTelemetry().sampleRateHz,
          },
        });

        try {
          audioEngine.setExpectedDuration(
            resolveAuthoritativeExpectedDuration(effectiveTrack, get().trackMetaById)
          );
          audioEngine.setBpmDetectionActive(shouldDetectTrackBpm(effectiveTrack), true);
          await audioEngine.playURL(resolvedUrl, false);
          if (reqId !== storeRuntime.playbackRequestToken || !audioEngine.isPlaying) return;
          if (isNodeBackedTrack && !isLocalOrigin()) {
            markStreamNodeOnline();
          }
          applyStreamStartSeek();
          set({
            isBuffering: false,
            activeAudioMeta: {
              mimeType: streamMimeLabel,
              sampleRateHz: audioEngine.getStreamTelemetry().sampleRateHz,
            },
          });
          storeRuntime.lastSessionSaveAt = Date.now();
          persistCurrentPlaybackSessionNow();
          flushHandoffPlaybackNow();
          broadcastJamTrackChange(effectiveTrack, get().queue);
          prefetchNextInQueue();
        } catch (err: unknown) {
          if (reqId !== storeRuntime.playbackRequestToken) return;
          if (storeRuntime.pendingJamBroadcastTrackId === effectiveTrack.id) {
            storeRuntime.pendingJamBroadcastTrackId = null;
          }
          if (isAutoplayBlockedError(err)) {
            set({
              currentTrack: effectiveTrack,
              queueIndex: targetIndex,
              isPlaying: false,
              isBuffering: false,
              playbackError: null,
            });
            get().showPlaylistToast(
              formatAutoplayBlockedToast(get().locale, effectiveTrack.title)
            );
            return;
          }
          logger.warn('Streaming playback error:', err);
          const msg = err instanceof Error ? err.message : String((err as { message?: string })?.message || '');
          handleAudioPlaybackFailure(msg, reqId);
        }
        return;
      }

      // Local AudioBuffer playback
      let activeBuffer = activeTrack.buffer;
      const localMeta: ActiveAudioMeta = {
        mimeType: activeTrack.localFile?.type || 'AUDIO',
        sizeBytes: activeTrack.localFile?.size,
        fileExt: activeTrack.localFile?.name?.split('.').pop()?.toUpperCase(),
        sampleRateHz: activeBuffer?.sampleRate || audioEngine.getStreamTelemetry().sampleRateHz,
      };

      if (!activeBuffer && activeTrack.hasStoredAudio) {
        set({ isBuffering: true });
        try {
          const fileBlob = await getLocalTrackBlob(activeTrack.id);
          if (reqId !== storeRuntime.playbackRequestToken) return;
          if (fileBlob) {
            localMeta.mimeType = fileBlob.type || localMeta.mimeType;
            localMeta.sizeBytes = fileBlob.size;
            activeBuffer = await audioEngine.decodeFile(fileBlob);
            if (reqId !== storeRuntime.playbackRequestToken) return;
            localMeta.sampleRateHz = activeBuffer.sampleRate;
            activeTrack.buffer = activeBuffer;
          }
        } catch (err) {
          if (reqId !== storeRuntime.playbackRequestToken) return;
          logger.error('Error lazily decoding audio on demand:', err);
        } finally {
          if (reqId === storeRuntime.playbackRequestToken) {
            set({ isBuffering: false });
          }
        }
      } else if (activeTrack.hasStoredAudio && (!localMeta.sizeBytes || !localMeta.mimeType)) {
        getLocalTrackBlob(activeTrack.id)
          .then((b) => {
            if (
              b &&
              reqId === storeRuntime.playbackRequestToken &&
              get().currentTrack?.id === activeTrack.id
            ) {
              set({
                activeAudioMeta: {
                  ...localMeta,
                  mimeType: b.type || localMeta.mimeType,
                  sizeBytes: b.size,
                },
              });
            }
          })
          .catch(() => {});
      }

      if (reqId !== storeRuntime.playbackRequestToken) return;

      const safeStart =
        activeBuffer && startAtSec > 0
          ? Math.min(startAtSec, Math.max(0, activeBuffer.duration - 0.25))
          : 0;

      set({
        currentTrack: { ...activeTrack, buffer: activeBuffer },
        queueIndex: targetIndex,
        currentTime: safeStart,
        isPlaying: true,
        isBuffering: false,
        activeAudioMeta: localMeta,
      });

      if (activeBuffer) {
        cancelErrorAutoSkip(true);
        audioEngine.setSourceType('LOCAL FILE');
        audioEngine.setBpmDetectionActive(false, false);
        if (shouldDetectTrackBpm(activeTrack)) {
          void detectBpmFromAudioBuffer(activeBuffer)
            .then((bpm) => {
              if (
                bpm &&
                reqId === storeRuntime.playbackRequestToken &&
                get().currentTrack?.id === activeTrack.id
              ) {
                get().updateCurrentTrackBpm(bpm, activeTrack.id);
              }
            })
            .catch(() => {});
        }
        await audioEngine.playBuffer(activeBuffer, safeStart);
        storeRuntime.lastSessionSaveAt = Date.now();
        persistCurrentPlaybackSessionNow();
        broadcastJamTrackChange(activeTrack, get().queue);
      } else {
        audioEngine.stop();
        handleAudioPlaybackFailure('NO_AUDIO_SOURCE', reqId);
      }
    };

    let immediatePromise: Promise<void> | null = null;
    storeRuntime.trackSwitchDebouncer.schedule(() => {
      immediatePromise = executeTrackLoad();
    });
    if (immediatePromise) {
      await immediatePromise;
    }
  },

  // Seamless Dual-Deck Transition Action (Equal-Power Crossfade or 0ms Gapless; IndexedDB first)
  crossfadeToTrack: async (track, index, transitionMode = 'crossfade', contextQueue) => {
    const reqId = ++storeRuntime.playbackRequestToken;
    storeRuntime.trackSwitchDebouncer.markSwitch();
    let transitionCommitted = false;
    try {
      const activeTrack = hydrateTrackWithCachedBpm(track);
      const autoAdvancing = storeRuntime.isAutoAdvancingOnError;
      storeRuntime.isAutoAdvancingOnError = false;
      if (!autoAdvancing) {
        cancelErrorAutoSkip(true);
        storeRuntime.offlineSkipVisitedIds.clear();
      }
      storeRuntime.pendingShufflePick = null;
      storeRuntime.standbyPreloadToken++;
      storeRuntime.isStandbyPreloading = false;
      cancelScheduledNextTrackPrefetch();

      const { queue, currentTrack, jamRoom, authUser } = get();
      const {
        queue: resolvedQueue,
        targetIndex,
        didReplaceQueue,
      } = resolvePlaybackQueueUpdate(queue, activeTrack, index, contextQueue);

      if (didReplaceQueue) {
        storeRuntime.autoRadioRequestToken++;
        storeRuntime.isAutoRadioFetching = false;
      }

      if (
        !storeRuntime.isApplyingRemoteJamUpdate &&
        jamRoom &&
        authUser &&
        (jamRoom.hostUid === authUser.uid || jamRoom.allowGuestControl)
      ) {
        storeRuntime.pendingJamBroadcastTrackId = activeTrack.id;
        storeRuntime.pendingJamBroadcastAt = Date.now();
      }

      if (currentTrack && currentTrack.id !== activeTrack.id) {
        audioEngine.clearAbLoop();
        set({ loopA: null, loopB: null, isAbLoopActive: false });
        flushPulseListenBuffer(currentTrack);
        if (
          !storeRuntime.hasRecordedCompletionForSession &&
          storeRuntime.startedPlayingCurrentSession &&
          storeRuntime.activeListenSeconds >= 1 &&
          storeRuntime.activeListenSeconds < 15 &&
          !get().playbackError
        ) {
          recordQuickSkip(currentTrack);
          const nowTs = Date.now();
          const nextSessionSkips = [
            ...get().sessionSkips.filter((e) => nowTs - e.ts < 30 * 60 * 1000),
            { trackId: currentTrack.id, artist: currentTrack.artist, ts: nowTs },
          ].slice(-20);
          set({ sessionSkips: nextSessionSkips });
          storeRuntime.consecutiveQuickSkips += 1;
          scheduleCloudSync();
        } else if (
          storeRuntime.activeListenSeconds >= 15 ||
          storeRuntime.hasRecordedCompletionForSession
        ) {
          storeRuntime.consecutiveQuickSkips = 0;
        }
        get().addToHistory(currentTrack);
      }
      resetSessionListenTracking(true);

      storeRuntime.lastLocalPlaybackStartedAt = Date.now();
      set({
        queue: resolvedQueue,
        queueIndex: targetIndex,
        currentTrack: activeTrack,
        currentTime: 0,
        playbackError: null,
        ...(get().handoffCandidate ? { handoffCandidate: null } : {}),
      });

      let effectiveTrack = activeTrack;

      if (isCatalogTrackRequiringResolve(effectiveTrack)) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          if (storeRuntime.pendingJamBroadcastTrackId === effectiveTrack.id) {
            storeRuntime.pendingJamBroadcastTrackId = null;
          }
          handleOfflineUncachedFallback(effectiveTrack, resolvedQueue, targetIndex, true);
          return;
        }
        if (!isLocalOrigin() && !hasReachableStreamNodeCandidate()) {
          if (storeRuntime.pendingJamBroadcastTrackId === effectiveTrack.id) {
            storeRuntime.pendingJamBroadcastTrackId = null;
          }
          audioEngine.stop();
          set({
            currentTrack: effectiveTrack,
            queueIndex: targetIndex,
            isPlaying: false,
            isBuffering: false,
          });
          get().setPlaybackError(t(get().locale, 'player.nodeOfflineError'));
          return;
        }
        set({
          currentTrack: effectiveTrack,
          queueIndex: targetIndex,
          isPlaying: true,
          isBuffering: true,
          playbackError: null,
        });
        const resolvedCatalog = await resolveCatalogTrackOnNode(effectiveTrack);
        if (reqId !== storeRuntime.playbackRequestToken) return;
        if (!resolvedCatalog || !resolvedCatalog.streamUrl) {
          if (storeRuntime.pendingJamBroadcastTrackId === effectiveTrack.id) {
            storeRuntime.pendingJamBroadcastTrackId = null;
          }
          audioEngine.stop();
          set({
            currentTrack: effectiveTrack,
            queueIndex: targetIndex,
            isPlaying: false,
            isBuffering: false,
          });
          get().setPlaybackError(t(get().locale, 'player.trackUnavailableYt'));
          return;
        }
        const originalCatalogId = effectiveTrack.id;
        effectiveTrack = hydrateTrackWithCachedBpm({
          ...resolvedCatalog,
          title: effectiveTrack.title || resolvedCatalog.title,
          artist: effectiveTrack.artist || resolvedCatalog.artist,
          album: effectiveTrack.album || resolvedCatalog.album,
          coverUrl: effectiveTrack.coverUrl || resolvedCatalog.coverUrl,
          externalUrl: effectiveTrack.externalUrl || resolvedCatalog.externalUrl,
          catalogMeta: false,
        });
        const latestQueue = [...get().queue];
        const replaceIdx =
          latestQueue[targetIndex]?.id === originalCatalogId
            ? targetIndex
            : latestQueue.findIndex((qt) => qt.id === originalCatalogId);
        if (replaceIdx >= 0) {
          latestQueue[replaceIdx] = effectiveTrack;
        }
        set({ queue: latestQueue, currentTrack: effectiveTrack });
      }

      // Prefer offline vault copy before streaming over network
      try {
        const offlineDetails = await getOfflineAudioDetails(effectiveTrack.id);
        if (reqId !== storeRuntime.playbackRequestToken) return;
        if (offlineDetails?.url) {
          audioEngine.setSourceType('OFFLINE VAULT');
          set({
            currentTrack: effectiveTrack,
            queueIndex: targetIndex,
            currentTime: 0,
            isPlaying: true,
            isBuffering: false,
            playbackError: null,
            activeAudioMeta: {
              mimeType: offlineDetails.mimeType,
              sizeBytes: offlineDetails.sizeBytes,
              sampleRateHz: audioEngine.getStreamTelemetry().sampleRateHz,
            },
          });
          audioEngine.setExpectedDuration(
            resolveAuthoritativeExpectedDuration(effectiveTrack, get().trackMetaById)
          );
          scheduleOfflineBpmAnalysis(effectiveTrack, reqId, get);
          transitionCommitted = true;
          await audioEngine.playURL(offlineDetails.url, transitionMode, {
            currentBpm: currentTrack?.bpm,
            nextBpm: effectiveTrack.bpm,
          });
          if (reqId !== storeRuntime.playbackRequestToken) return;
          storeRuntime.lastSessionSaveAt = Date.now();
          persistCurrentPlaybackSessionNow();
          flushHandoffPlaybackNow();
          broadcastJamTrackChange(effectiveTrack, get().queue);
          prefetchNextInQueue();
          return;
        }
      } catch {
        if (reqId !== storeRuntime.playbackRequestToken) return;
      }

      if (reqId !== storeRuntime.playbackRequestToken) return;

      if (effectiveTrack.streamUrl) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          if (storeRuntime.pendingJamBroadcastTrackId === effectiveTrack.id) {
            storeRuntime.pendingJamBroadcastTrackId = null;
          }
          handleOfflineUncachedFallback(effectiveTrack, resolvedQueue, targetIndex, true);
          return;
        }

        const resolvedUrl = resolveStreamUrl(effectiveTrack.streamUrl, {
          title: effectiveTrack.title,
          artist: effectiveTrack.artist,
        });
        const isYoutubeTrack =
          effectiveTrack.source === 'youtube' || effectiveTrack.id.startsWith('yt-');
        const isSoundcloudTrack =
          effectiveTrack.source === 'soundcloud' || effectiveTrack.id.startsWith('sc-');
        const isNodeBackedTrack = isNodeBackedStreamTrack(effectiveTrack);
        const streamMimeLabel = isYoutubeTrack
          ? 'OPUS / AAC'
          : isSoundcloudTrack
          ? 'MP3 • SC'
          : 'MP3';
        if (
          !resolvedUrl ||
          (isNodeBackedTrack && !isLocalOrigin() && !hasReachableStreamNodeCandidate())
        ) {
          if (storeRuntime.pendingJamBroadcastTrackId === effectiveTrack.id) {
            storeRuntime.pendingJamBroadcastTrackId = null;
          }
          audioEngine.stop();
          set({
            currentTrack: effectiveTrack,
            queueIndex: targetIndex,
            isPlaying: false,
            isBuffering: false,
          });
          get().setPlaybackError(t(get().locale, 'player.nodeOfflineError'));
          return;
        }

        audioEngine.setSourceType(inferStreamSourceType(effectiveTrack, false));
        set({
          currentTrack: effectiveTrack,
          queueIndex: targetIndex,
          currentTime: 0,
          isPlaying: true,
          isBuffering: !audioEngine.isStandbyReady(resolvedUrl),
          playbackError: null,
          activeAudioMeta: {
            mimeType: streamMimeLabel,
            sampleRateHz: audioEngine.getStreamTelemetry().sampleRateHz,
          },
        });

        try {
          audioEngine.setExpectedDuration(
            resolveAuthoritativeExpectedDuration(effectiveTrack, get().trackMetaById)
          );
          audioEngine.setBpmDetectionActive(shouldDetectTrackBpm(effectiveTrack), true);
          transitionCommitted = true;
          await audioEngine.playURL(resolvedUrl, transitionMode, {
            currentBpm: currentTrack?.bpm,
            nextBpm: effectiveTrack.bpm,
          });
          if (reqId !== storeRuntime.playbackRequestToken || !audioEngine.isPlaying) return;
          if (isNodeBackedTrack && !isLocalOrigin()) {
            markStreamNodeOnline();
          }
          set({
            isBuffering: false,
            activeAudioMeta: {
              mimeType: streamMimeLabel,
              sampleRateHz: audioEngine.getStreamTelemetry().sampleRateHz,
            },
          });
          storeRuntime.lastSessionSaveAt = Date.now();
          persistCurrentPlaybackSessionNow();
          flushHandoffPlaybackNow();
          broadcastJamTrackChange(effectiveTrack, get().queue);
          prefetchNextInQueue();
        } catch (err: unknown) {
          if (reqId !== storeRuntime.playbackRequestToken) return;
          if (storeRuntime.pendingJamBroadcastTrackId === effectiveTrack.id) {
            storeRuntime.pendingJamBroadcastTrackId = null;
          }
          logger.warn('Dual-Deck transition playback error:', err);
          const msg = err instanceof Error ? err.message : String((err as { message?: string })?.message || '');
          handleAudioPlaybackFailure(msg, reqId);
        }
      } else if (activeTrack.buffer || activeTrack.hasStoredAudio) {
        let localBuffer = activeTrack.buffer;
        if (!localBuffer && activeTrack.hasStoredAudio) {
          set({ isBuffering: true });
          try {
            const fileBlob = await getLocalTrackBlob(activeTrack.id);
            if (reqId !== storeRuntime.playbackRequestToken) return;
            if (fileBlob) {
              localBuffer = await audioEngine.decodeFile(fileBlob);
              if (reqId !== storeRuntime.playbackRequestToken) return;
              activeTrack.buffer = localBuffer;
            }
          } catch (err) {
            if (reqId !== storeRuntime.playbackRequestToken) return;
            logger.error('Error lazily decoding local track on transition:', err);
          } finally {
            if (reqId === storeRuntime.playbackRequestToken) {
              set({ isBuffering: false });
            }
          }
        }
        if (!localBuffer) {
          if (reqId === storeRuntime.playbackRequestToken) {
            audioEngine.stop();
            handleAudioPlaybackFailure('Local audio source unavailable', reqId);
          }
          return;
        }
        audioEngine.setSourceType('LOCAL FILE');
        set({
          currentTrack: activeTrack,
          queueIndex: targetIndex,
          currentTime: 0,
          isPlaying: true,
          isBuffering: false,
        });
        audioEngine.setBpmDetectionActive(false, false);
        if (shouldDetectTrackBpm(activeTrack)) {
          void detectBpmFromAudioBuffer(localBuffer)
            .then((bpm) => {
              if (
                bpm &&
                reqId === storeRuntime.playbackRequestToken &&
                get().currentTrack?.id === activeTrack.id
              ) {
                get().updateCurrentTrackBpm(bpm, activeTrack.id);
              }
            })
            .catch(() => {});
        }
        transitionCommitted = true;
        await audioEngine.playBuffer(localBuffer, 0);
        if (reqId !== storeRuntime.playbackRequestToken) return;
        storeRuntime.offlineSkipVisitedIds.clear();
        storeRuntime.lastSessionSaveAt = Date.now();
        persistCurrentPlaybackSessionNow();
        broadcastJamTrackChange(activeTrack, get().queue);
      } else {
        audioEngine.stop();
        handleAudioPlaybackFailure('NO_AUDIO_SOURCE', reqId);
        return;
      }

      if (reqId !== storeRuntime.playbackRequestToken) return;

      // Proactive background expansion if approaching end of queue (<= 3 remaining)
      const { autoRadio, queue: latestQueue } = get();
      if (
        autoRadio &&
        latestQueue.length - (targetIndex + 1) <= 3 &&
        !storeRuntime.isAutoRadioFetching &&
        (typeof navigator === 'undefined' || navigator.onLine)
      ) {
        void get().autoFillRadioQueue(effectiveTrack);
      }
    } finally {
      if (!transitionCommitted && reqId === storeRuntime.playbackRequestToken) {
        audioEngine.resetTransitionTriggers();
      }
    }
  },

  togglePlay: async () => {
    const {
      currentTrack,
      isPlaying,
      currentTime,
      queue,
      queueIndex,
      setIsPlaying,
      playTrack,
    } = get();
    if (!currentTrack) return;
    cancelErrorAutoSkip(true);
    if (isPlaying) {
      storeRuntime.trackSwitchDebouncer.cancel();
      audioEngine.pause();
      set({ isBuffering: false });
      setIsPlaying(false);
    } else {
      // Synchronously prime AudioContext / idle decks before any async lookup (IndexedDB,
      // catalog resolve, or init) so WebKit / Safari preserves user activation.
      if (typeof audioEngine.primeForUserGesture === 'function') {
        audioEngine.primeForUserGesture();
      } else if (isIOS()) {
        audioEngine.unlockIosAudioElement();
      }
      if (!audioEngine.isInitialized) await audioEngine.init();
      if (!audioEngine.hasActiveSource()) {
        const trackDur = currentTrack.duration || 0;
        const nearEnd = trackDur > 0 && currentTime >= Math.max(0, trackDur - 1.5);
        const resumeStartSec = nearEnd ? 0 : currentTime;
        await playTrack(
          currentTrack,
          queueIndex >= 0 ? queueIndex : undefined,
          queue.length > 0 ? queue : undefined,
          { startAtSec: resumeStartSec }
        );
        return;
      }
      await audioEngine.resume(currentTrack.buffer, currentTime);
      if (audioEngine.isPlaying) {
        setIsPlaying(true);
      }
    }
  },

  setCurrentTrack: (track) => {
    set({ currentTrack: track });
  },

  setIsPlaying: (playing) => {
    if (!playing) {
      storeRuntime.trackSwitchDebouncer.cancel();
      cancelScheduledNextTrackPrefetch();
      flushPulseListenBuffer(get().currentTrack);
      storeRuntime.lastListenTickAt = 0;
      set({ isPlaying: false });
      storeRuntime.lastSessionSaveAt = Date.now();
      persistCurrentPlaybackSessionNow();
      flushHandoffPlaybackNow();
    } else {
      storeRuntime.lastLocalPlaybackStartedAt = Date.now();
      set({ isPlaying: true, handoffCandidate: null, jamAutoplayBlocked: false });
    }

    if (!storeRuntime.isApplyingRemoteJamUpdate) {
      const s = get();
      if (s.jamRoom && s.authUser) {
        const isHost = s.jamRoom.hostUid === s.authUser.uid;
        if (isHost || s.jamRoom.allowGuestControl) {
          const roomId = s.jamRoom.roomId;
          const posSec = Math.max(0, audioEngine.getCurrentTime() || s.currentTime || 0);
          void loadJamEngineModule()
            .then((jam) =>
              jam.pushJamPlaybackState(roomId, {
                isPlaying: playing,
                positionSec: posSec,
              })
            )
            .catch((err) => {
              set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
            });
        }
      }
    }
  },

  setIsBuffering: (buffering) => set({ isBuffering: buffering }),

  setPlaybackError: (error) => {
    if (storeRuntime.playbackErrorTimer) clearTimeout(storeRuntime.playbackErrorTimer);
    set({ playbackError: error });
    if (error) {
      storeRuntime.playbackErrorTimer = setTimeout(() => {
        set({ playbackError: null });
      }, 4500);
    }
  },

  setCurrentTime: (time) => {
    if (!Number.isFinite(time) || time < 0) return;
    checkSleepTimer();
    const { isPlaying, currentTrack, forYouSignalsSinceFetch, currentTime: prevTime } = get();
    if (isPlaying && currentTrack) {
      const now = Date.now();
      if (now - storeRuntime.lastSessionSaveAt >= 30000) {
        storeRuntime.lastSessionSaveAt = now;
        persistCurrentPlaybackSessionNow();
      }
      if (storeRuntime.lastListenTickAt === 0) {
        storeRuntime.lastListenTickAt = now;
        storeRuntime.lastTrackAudioTime = time;
      } else {
        const wallDelta = Math.max(0, (now - storeRuntime.lastListenTickAt) / 1000);
        const audioDelta = time - storeRuntime.lastTrackAudioTime;
        storeRuntime.lastListenTickAt = now;
        storeRuntime.lastTrackAudioTime = time;

        // Count listen time when audio is actually advancing (ignore stalled 0:00 buffering & manual seeks),
        // while allowing throttled iOS background timeupdate ticks (up to 60s when audioDelta matches wallDelta).
        const rate = Math.max(0.25, Math.min(4, get().playbackRate || 1));
        const expectedAudioDelta = wallDelta * rate;
        const isNormalTick = audioDelta > 0.01 && audioDelta <= 10 && wallDelta > 0;
        const isBackgroundIosTick =
          audioDelta > 10 &&
          audioDelta <= 60 &&
          wallDelta > 5 &&
          Math.abs(audioDelta - expectedAudioDelta) <= Math.max(3.5, expectedAudioDelta * 0.25);
        if (isNormalTick || isBackgroundIosTick) {
          const delta = Math.min(wallDelta, 60);
          storeRuntime.activeListenSeconds += delta;
          storeRuntime.pendingPulseListenSeconds += delta;
        }
      }

      if (now - storeRuntime.lastScrobbleCheckAt >= 2000) {
        storeRuntime.lastScrobbleCheckAt = now;
        processPlaybackForScrobble({
          track: currentTrack,
          activeListenSec: storeRuntime.activeListenSeconds,
          durationSec: currentTrack.duration || audioEngine.duration || 0,
        });
      }

      if (storeRuntime.pendingPulseListenSeconds >= 15) {
        flushPulseListenBuffer(currentTrack, false);
      }

      if (
        !storeRuntime.hasRecordedPlayStart &&
        (time >= 0.25 || storeRuntime.activeListenSeconds >= 0.25)
      ) {
        storeRuntime.hasRecordedPlayStart = true;
        storeRuntime.consecutiveErrors = 0;
        recordPlayStart(currentTrack);
        recordPulsePlayStart(currentTrack);
        scheduleCloudSync();
      }

      // Quietly auto-cache the current track into bounded IndexedDB LRU (8 tracks / 60 MB)
      // ONLY after 18s of stable playback (playing, not buffering, online, Data Saver off),
      // strictly 1 background download at a time, guaranteeing 0ms replay on iOS/PWA.
      if (
        !storeRuntime.hasTriggeredAutoCacheForSession &&
        storeRuntime.activeListenSeconds >= 18 &&
        get().isPlaying &&
        !get().isBuffering &&
        get().autoCacheEnabled &&
        get().audioQuality !== 'saver' &&
        !isDataSaverActive() &&
        !shouldSkipBackgroundPrefetch() &&
        currentTrack.streamUrl &&
        !currentTrack.isLocal &&
        currentTrack.source !== 'local'
      ) {
        storeRuntime.hasTriggeredAutoCacheForSession = true;
        void maybeAutoCacheCurrentTrack(currentTrack);
      }

      const dur = currentTrack.duration || 0;
      const reachedCompletion =
        storeRuntime.activeListenSeconds >= 20 ||
        (dur > 0 && storeRuntime.activeListenSeconds >= dur * 0.5);
      if (!storeRuntime.hasRecordedCompletionForSession && reachedCompletion) {
        storeRuntime.hasRecordedCompletionForSession = true;
        storeRuntime.consecutiveQuickSkips = 0;
        recordCompletedListen(currentTrack);
        const nextSignals = forYouSignalsSinceFetch + 1;
        set({
          forYouSignalsSinceFetch: nextSignals,
          ...(nextSignals >= 1 ? { forYouStale: true } : {}),
        });
        scheduleCloudSync();
      }
    } else {
      storeRuntime.lastListenTickAt = 0;
    }
    if (Math.abs(time - prevTime) >= 0.04) {
      set({ currentTime: time });
    }
  },

  updateCurrentTrackDuration: (durationSec) => {
    if (!Number.isFinite(durationSec) || durationSec <= 0) return;
    const rounded = Math.round(durationSec);
    if (rounded <= 0) return;

    const s = get();
    const cur = s.currentTrack;
    if (!cur) return;

    const isRemoteTrack = !cur.isLocal && cur.source !== 'local';
    const knownDuration = resolveAuthoritativeExpectedDuration(cur, s.trackMetaById);
    if (
      isRemoteTrack &&
      knownDuration >= 20 &&
      isAnomalousDurationInflation(knownDuration, rounded)
    ) {
      // Never overwrite valid YouTube track metadata or pollute library/playlists/cloud with iOS Safari ~2x MP4 duration
      return;
    }

    setCachedDuration(cur.id, rounded);

    const needsUpdate = !cur.duration || cur.duration <= 0 || Math.abs(cur.duration - rounded) >= 2;
    if (!needsUpdate) {
      if (isRemoteTrack) {
        postTrackMetaUpdatesToNode([{ id: cur.id, duration: rounded }]);
      }
      return;
    }

    const patchDuration = (tr: TrackItem): TrackItem => {
      if (tr.id !== cur.id) return tr;
      if (tr.duration > 0 && Math.abs(tr.duration - rounded) < 2) return tr;
      return { ...tr, duration: rounded };
    };

    const patchList = (list: TrackItem[]) => {
      let touched = false;
      const mapped = list.map((tr) => {
        const next = patchDuration(tr);
        if (next !== tr) touched = true;
        return next;
      });
      return touched ? mapped : list;
    };

    const nextQueue = patchList(s.queue);
    const nextLibrary = patchList(s.library);
    const nextHistory = patchList(s.history);
    const nextForYou = patchList(s.forYouTracks);
    const nextDiscoverFeed = patchList(s.discoverFeedTracks);

    let playlistsChanged = false;
    const nextPlaylists = s.playlists.map((pl) => {
      const patchedTracks = patchList(pl.tracks);
      if (patchedTracks === pl.tracks) return pl;
      playlistsChanged = true;
      return { ...pl, tracks: patchedTracks };
    });

    const prevMeta = s.trackMetaById[cur.id];
    const nextTrackMetaById =
      prevMeta?.duration === rounded
        ? s.trackMetaById
        : {
            ...s.trackMetaById,
            [cur.id]: { ...(prevMeta || {}), duration: rounded },
          };

    set({
      currentTrack: { ...cur, duration: rounded },
      trackMetaById: nextTrackMetaById,
      trackMetaRevision: s.trackMetaRevision + 1,
      ...(nextQueue !== s.queue ? { queue: nextQueue } : {}),
      ...(nextLibrary !== s.library ? { library: nextLibrary } : {}),
      ...(nextHistory !== s.history ? { history: nextHistory } : {}),
      ...(nextForYou !== s.forYouTracks ? { forYouTracks: nextForYou } : {}),
      ...(nextDiscoverFeed !== s.discoverFeedTracks
        ? { discoverFeedTracks: nextDiscoverFeed }
        : {}),
      ...(playlistsChanged ? { playlists: nextPlaylists } : {}),
    });

    if (nextLibrary !== s.library) {
      const savedOnline = loadOnlineTracksFromStorage();
      let onlineChanged = false;
      const nextSavedOnline = savedOnline.map((item) => {
        if (item.id !== cur.id) return item;
        if (item.duration > 0 && Math.abs(item.duration - rounded) < 2) return item;
        onlineChanged = true;
        return { ...item, duration: rounded };
      });
      if (onlineChanged) saveOnlineTracksToStorage(nextSavedOnline);
      if (cur.isLocal) void patchLocalTrackMetadata(cur.id, { duration: rounded });
    }

    patchOfflineTrackMeta(cur.id, { duration: rounded });
    if (!cur.isLocal && cur.source !== 'local') {
      postTrackMetaUpdatesToNode([{ id: cur.id, duration: rounded }]);
    }
    if (playlistsChanged) {
      savePlaylistsToStorage(nextPlaylists);
    }
    if (nextLibrary !== s.library || playlistsChanged) {
      scheduleCloudSync();
    }
    persistCurrentPlaybackSessionNow();
  },

  updateCurrentTrackBpm: (rawBpm, targetTrackId) => {
    const normalizedBpm = normalizeMusicalBpm(rawBpm);
    if (normalizedBpm === null) return;

    const s = get();
    const targetId = targetTrackId || s.currentTrack?.id;
    if (!targetId) return;

    setCachedBpm(targetId, normalizedBpm);

    const patchBpm = (tr: TrackItem): TrackItem =>
      tr.id === targetId && tr.bpm !== normalizedBpm ? { ...tr, bpm: normalizedBpm } : tr;

    const patchList = (list: TrackItem[]) => {
      let touched = false;
      const mapped = list.map((tr) => {
        const next = patchBpm(tr);
        if (next !== tr) touched = true;
        return next;
      });
      return touched ? mapped : list;
    };

    const nextCurrent = s.currentTrack ? patchBpm(s.currentTrack) : null;
    const nextQueue = patchList(s.queue);
    const nextLibrary = patchList(s.library);
    const nextHistory = patchList(s.history);
    const nextForYou = patchList(s.forYouTracks);
    const nextDiscoverFeed = patchList(s.discoverFeedTracks);

    let playlistsChanged = false;
    const nextPlaylists = s.playlists.map((pl) => {
      const patchedTracks = patchList(pl.tracks);
      if (patchedTracks === pl.tracks) return pl;
      playlistsChanged = true;
      return { ...pl, tracks: patchedTracks };
    });

    const prevMeta = s.trackMetaById[targetId];
    const nextTrackMetaById =
      prevMeta?.bpm === normalizedBpm
        ? s.trackMetaById
        : {
            ...s.trackMetaById,
            [targetId]: { ...(prevMeta || {}), bpm: normalizedBpm },
          };

    if (
      nextCurrent !== s.currentTrack ||
      nextQueue !== s.queue ||
      nextLibrary !== s.library ||
      nextHistory !== s.history ||
      nextForYou !== s.forYouTracks ||
      nextDiscoverFeed !== s.discoverFeedTracks ||
      playlistsChanged ||
      nextTrackMetaById !== s.trackMetaById
    ) {
      set({
        trackMetaById: nextTrackMetaById,
        trackMetaRevision: s.trackMetaRevision + 1,
        ...(nextCurrent !== s.currentTrack ? { currentTrack: nextCurrent } : {}),
        ...(nextQueue !== s.queue ? { queue: nextQueue } : {}),
        ...(nextLibrary !== s.library ? { library: nextLibrary } : {}),
        ...(nextHistory !== s.history ? { history: nextHistory } : {}),
        ...(nextForYou !== s.forYouTracks ? { forYouTracks: nextForYou } : {}),
        ...(nextDiscoverFeed !== s.discoverFeedTracks
          ? { discoverFeedTracks: nextDiscoverFeed }
          : {}),
        ...(playlistsChanged ? { playlists: nextPlaylists } : {}),
      });
    } else {
      set({ trackMetaRevision: s.trackMetaRevision + 1 });
    }

    const savedOnline = loadOnlineTracksFromStorage();
    let onlineChanged = false;
    const nextSavedOnline = savedOnline.map((item) => {
      if (item.id !== targetId || item.bpm === normalizedBpm) return item;
      onlineChanged = true;
      return { ...item, bpm: normalizedBpm };
    });
    if (onlineChanged) {
      saveOnlineTracksToStorage(nextSavedOnline);
    }

    patchOfflineTrackMeta(targetId, { bpm: normalizedBpm });
    const targetTrack =
      (s.currentTrack?.id === targetId ? s.currentTrack : undefined) ||
      s.library.find((t) => t.id === targetId) ||
      s.queue.find((t) => t.id === targetId);
    const isTargetLocal = targetTrack
      ? Boolean(targetTrack.isLocal || targetTrack.source === 'local')
      : targetId.startsWith('local-');
    if (s.library.some((t) => t.id === targetId && t.isLocal)) {
      void patchLocalTrackMetadata(targetId, { bpm: normalizedBpm });
    } else if (!isTargetLocal) {
      postTrackMetaUpdatesToNode([{ id: targetId, bpm: normalizedBpm, verified: true }]);
    }
    if (playlistsChanged) {
      savePlaylistsToStorage(nextPlaylists);
    }
    if (onlineChanged || playlistsChanged) {
      scheduleCloudSync();
    }
    if (s.currentTrack?.id === targetId) {
      persistCurrentPlaybackSessionNow();
    }
  },

  mergeTrackMetaBatch: (items) => {
    if (!items || typeof items !== 'object') return;
    cacheTrackMetaEntriesBatch(items);

    const metaMap = new Map<string, { bpm: number; duration: number }>();
    for (const [rawId, rawMeta] of Object.entries(items)) {
      const keys = getTrackMetaKeyCandidates(rawId);
      if (keys.length === 0 || !rawMeta || typeof rawMeta !== 'object') continue;
      const bpm =
        typeof rawMeta.bpm === 'number' && rawMeta.bpm > 0
          ? normalizeMusicalBpm(rawMeta.bpm) ?? 0
          : 0;
      const dur =
        typeof rawMeta.duration === 'number' &&
        Number.isFinite(rawMeta.duration) &&
        rawMeta.duration > 0 &&
        rawMeta.duration <= 36000
          ? Math.round(rawMeta.duration)
          : 0;
      if (bpm > 0 || dur > 0) {
        for (const k of keys) {
          const prev = metaMap.get(k);
          metaMap.set(k, {
            bpm: bpm > 0 ? bpm : prev?.bpm || 0,
            duration: dur > 0 ? dur : prev?.duration || 0,
          });
        }
      }
    }

    if (metaMap.size === 0) return;

    const s = get();
    let metaByIdChanged = false;
    const nextTrackMetaById: Record<string, { bpm?: number; duration?: number }> = {
      ...s.trackMetaById,
    };
    for (const [k, patch] of metaMap.entries()) {
      const prev = nextTrackMetaById[k];
      const nextBpm = patch.bpm > 0 ? patch.bpm : prev?.bpm;
      const prevDur = prev?.duration && prev.duration > 0 ? prev.duration : 0;
      const nextDur =
        patch.duration > 0 &&
        !(prevDur >= 20 && isAnomalousDurationInflation(prevDur, patch.duration))
          ? patch.duration
          : prev?.duration;
      if (prev?.bpm !== nextBpm || prev?.duration !== nextDur) {
        nextTrackMetaById[k] = {
          ...(nextBpm && nextBpm > 0 ? { bpm: nextBpm } : {}),
          ...(nextDur && nextDur > 0 ? { duration: nextDur } : {}),
        };
        metaByIdChanged = true;
      }
    }

    const patchTrack = (tr: TrackItem): TrackItem => {
      const patch = metaMap.get(tr.id);
      if (!patch) return tr;
      const nextBpm = patch.bpm > 0 ? patch.bpm : tr.bpm;
      const shouldAcceptDuration =
        patch.duration > 0 &&
        (!tr.duration ||
          tr.duration <= 0 ||
          (Math.abs(tr.duration - patch.duration) >= 2 &&
            !isAnomalousDurationInflation(tr.duration, patch.duration)));
      const nextDuration = shouldAcceptDuration ? patch.duration : tr.duration;
      if (nextBpm === tr.bpm && nextDuration === tr.duration) return tr;
      return { ...tr, bpm: nextBpm, duration: nextDuration };
    };

    const patchList = (list: TrackItem[]) => {
      let touched = false;
      const mapped = list.map((tr) => {
        const next = patchTrack(tr);
        if (next !== tr) touched = true;
        return next;
      });
      return touched ? mapped : list;
    };

    const nextCurrent = s.currentTrack ? patchTrack(s.currentTrack) : null;
    const nextQueue = patchList(s.queue);
    const nextLibrary = patchList(s.library);
    const nextHistory = patchList(s.history);
    const nextForYou = patchList(s.forYouTracks);
    const nextDiscoverFeed = patchList(s.discoverFeedTracks);

    let playlistsChanged = false;
    const nextPlaylists = s.playlists.map((pl) => {
      const patchedTracks = patchList(pl.tracks);
      if (patchedTracks === pl.tracks) return pl;
      playlistsChanged = true;
      return { ...pl, tracks: patchedTracks };
    });

    set({
      ...(metaByIdChanged ? { trackMetaById: nextTrackMetaById } : {}),
      trackMetaRevision: s.trackMetaRevision + 1,
      ...(nextCurrent !== s.currentTrack ? { currentTrack: nextCurrent } : {}),
      ...(nextQueue !== s.queue ? { queue: nextQueue } : {}),
      ...(nextLibrary !== s.library ? { library: nextLibrary } : {}),
      ...(nextHistory !== s.history ? { history: nextHistory } : {}),
      ...(nextForYou !== s.forYouTracks ? { forYouTracks: nextForYou } : {}),
      ...(nextDiscoverFeed !== s.discoverFeedTracks
        ? { discoverFeedTracks: nextDiscoverFeed }
        : {}),
      ...(playlistsChanged ? { playlists: nextPlaylists } : {}),
    });

    if (nextLibrary !== s.library) {
      const savedOnline = loadOnlineTracksFromStorage();
      let onlineChanged = false;
      const nextSavedOnline = savedOnline.map((item) => {
        const patch = metaMap.get(item.id);
        if (!patch) return item;
        const nextBpm = patch.bpm > 0 ? patch.bpm : item.bpm;
        const shouldAcceptDuration =
          patch.duration > 0 &&
          (!item.duration ||
            item.duration <= 0 ||
            (Math.abs(item.duration - patch.duration) >= 2 &&
              !isAnomalousDurationInflation(item.duration, patch.duration)));
        const nextDuration = shouldAcceptDuration ? patch.duration : item.duration;
        if (nextBpm === item.bpm && nextDuration === item.duration) return item;
        onlineChanged = true;
        return { ...item, bpm: nextBpm, duration: nextDuration };
      });
      if (onlineChanged) {
        saveOnlineTracksToStorage(nextSavedOnline);
      }
    }

    const offlineSet = new Set(s.offlineTrackIds);
    for (const [id, patch] of metaMap.entries()) {
      if (offlineSet.has(id)) {
        patchOfflineTrackMeta(id, {
          ...(patch.bpm > 0 ? { bpm: patch.bpm } : {}),
          ...(patch.duration > 0 ? { duration: patch.duration } : {}),
        });
      }
    }

    if (playlistsChanged) {
      savePlaylistsToStorage(nextPlaylists);
    }
    if (nextCurrent !== s.currentTrack) {
      persistCurrentPlaybackSessionNow();
    }
  },

  applyServerTrackMetadataBatch: (items) => {
    get().mergeTrackMetaBatch(items);
  },

  setVolume: (volume) => {
    set({ volume });
    saveSettingsToStorage({ volume });
  },

  toggleMute: () => set((s) => ({ isMuted: !s.isMuted })),

  toggleShuffle: () => {
    storeRuntime.pendingShufflePick = null;
    audioEngine.clearStandbyDeck();
    set((s) => ({ isShuffled: !s.isShuffled }));
  },

  cycleRepeat: () => {
    storeRuntime.pendingShufflePick = null;
    set((s) => {
      const nextMode = s.repeatMode === 'off' ? 'all' : s.repeatMode === 'all' ? 'one' : 'off';
      if (nextMode === 'one') audioEngine.clearStandbyDeck();
      return { repeatMode: nextMode };
    });
  },

  setTheaterMode: (open) => set({ isTheaterMode: open }),

  setSleepTimer: (mode) => {
    if (storeRuntime.sleepTimerInterval) {
      clearInterval(storeRuntime.sleepTimerInterval);
      storeRuntime.sleepTimerInterval = null;
    }
    storeRuntime.sleepTimerFadeTriggered = false;
    audioEngine.rampMasterGain(1, 0.25);

    if (mode === 'off') {
      set({ sleepTimerMode: 'off', sleepTimerEndsAt: null, sleepTimerRemainingSec: null });
      return;
    }

    if (mode === 'end-of-track') {
      set({
        sleepTimerMode: 'end-of-track',
        sleepTimerEndsAt: null,
        sleepTimerRemainingSec: null,
      });
      return;
    }

    const minutesMap: Record<'15m' | '30m' | '45m' | '60m', number> = {
      '15m': 15 * 60,
      '30m': 30 * 60,
      '45m': 45 * 60,
      '60m': 60 * 60,
    };
    const totalSec = minutesMap[mode];
    const endsAt = Date.now() + totalSec * 1000;
    set({ sleepTimerMode: mode, sleepTimerEndsAt: endsAt, sleepTimerRemainingSec: totalSec });

    storeRuntime.sleepTimerInterval = setInterval(() => {
      checkSleepTimer();
    }, 1000);
  },

  cancelSleepTimer: () => {
    if (storeRuntime.sleepTimerInterval) {
      clearInterval(storeRuntime.sleepTimerInterval);
      storeRuntime.sleepTimerInterval = null;
    }
    storeRuntime.sleepTimerFadeTriggered = false;
    audioEngine.rampMasterGain(1, 0.25);
    set({ sleepTimerMode: 'off', sleepTimerEndsAt: null, sleepTimerRemainingSec: null });
  },
});
