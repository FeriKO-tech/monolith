// ECHOLITH - Shared Store Runtime State & Cross-Slice Coordinators (Strictly Acyclic - Never Imports Slices or index.ts)
import type { StoreApi } from 'zustand';
import { AdaptiveTrackSwitchDebouncer } from '../playbackGuard';
import { resetScrobbleSession } from '../scrobbler';
import {
  getDeviceLabel,
  getOfflineAudio,
  getOrCreateDeviceId,
  isLegacyDemoTrack,
  saveSessionSnapshotToStorage,
} from '../storage';
import {
  downloadTrackOffline as cacheTrackOfflineBinary,
  getOfflineAudioDetails,
  touchOfflineTrackPlayback,
} from '../offlineCache';
import {
  detectBpmFromBlob,
  getCachedDuration,
  getTrackMetaFromMap,
  resolveVerifiedTrackBpm,
  shouldDetectTrackBpm,
} from '../bpmDetector';
import audioEngine from '../audioEngine';
import { isIOS } from '../platform';
import {
  extractYtVideoId,
  flushTasteProfileNow,
  getRecommendationPayload,
  loadTasteProfile,
  recordListenTimeChunk,
} from '../tasteEngine';
import {
  DEFAULT_MIN_ARTIST_GAP,
  isHardNonMusicTrack,
  isJunkRecommendationTrack,
  normalizePrimaryArtistKey,
  normalizeTrackDedupeKey,
  spaceTracksByArtist,
} from '../trackFilterUtils';
import type { CloudPlaybackState } from '../cloudSync';
import {
  cancelPendingYoutubePrefetch,
  hasReachableStreamNodeCandidate,
  isDataSaverActive,
  isLocalOrigin,
  markStreamNodeOnline,
  prefetchTrackNow,
  resolveApiUrl,
  resolveStreamUrl,
  shouldSkipBackgroundPrefetch,
} from '../streamNode';
import { buildVersionAwareDedupeKey, pickBestTrackMatch } from '../trackMatchScore';
import { fetchAudiusRelatedDirect } from '../directProviders';
import {
  formatFirestoreSocialError,
  getDisplayNameForUser,
  hydrateSocialTrack,
} from '../firestoreSocialUtils';
import type { JamRoomDoc } from '../jamEngine';
import {
  clearLastActiveJamRoomIdSync,
  getLoadedJamClientId,
  loadJamEngineModule,
  writePlaybackStateNowLazy,
} from './cloudBridge';
import { logger } from '../logger';
import { t, type Locale } from '../i18n/core';
import type {
  DualGraphRadioResponse,
  MonolithState,
  RadioArtistSummary,
  TrackItem,
} from './types';
import {
  buildPreservedJamQueue,
  collectRecentSkippedArtists,
  findNearestOfflineTrackInQueue,
  formatFriendlyPlaybackError,
  hydrateTrackWithCachedBpm,
  isCatalogTrackRequiringResolve,
  isNodeBackedStreamTrack,
  isTrackLocallyAvailable,
  isWifiOrUnmeteredConnection,
  stripTrackForSession,
  toHandoffSnapshot,
} from './helpers';

type MonolithStoreApi = Pick<StoreApi<MonolithState>, 'getState' | 'setState'>;

let boundStoreApi: MonolithStoreApi | null = null;

export function bindStoreApi(api: MonolithStoreApi): void {
  boundStoreApi = api;
}

export function getStoreState(): MonolithState {
  if (!boundStoreApi) {
    throw new Error('Monolith store API has not been bound yet');
  }
  return boundStoreApi.getState();
}

export function setStoreState(
  partial:
    | Partial<MonolithState>
    | ((state: MonolithState) => Partial<MonolithState>)
): void {
  if (!boundStoreApi) {
    throw new Error('Monolith store API has not been bound yet');
  }
  boundStoreApi.setState(partial);
}

export const storeRuntime = {
  playbackErrorTimer: null as ReturnType<typeof setTimeout> | null,
  autoSkipTimer: null as ReturnType<typeof setTimeout> | null,
  consecutiveErrors: 0,
  lastHandledErrorToken: -1,
  isAutoAdvancingOnError: false,
  isAutoRadioFetching: false,
  consecutiveQuickSkips: 0,
  relatedTabRequestToken: 0,
  singleTrackRadioTimer: null as ReturnType<typeof setTimeout> | null,
  skipRebuildTimer: null as ReturnType<typeof setTimeout> | null,
  activeListenSeconds: 0,
  pendingPulseListenSeconds: 0,
  lastListenTickAt: 0,
  lastTrackAudioTime: 0,
  lastScrobbleCheckAt: 0,
  startedPlayingCurrentSession: false,
  hasRecordedPlayStart: false,
  hasRecordedCompletionForSession: false,
  hasTriggeredAutoCacheForSession: false,
  isStreamNodeLifecycleWired: false,
  isHydratedSubscriptionsWired: false,
  sleepTimerInterval: null as ReturnType<typeof setInterval> | null,
  sleepTimerFadeTriggered: false,
  sleepTimerNoticeTimer: null as ReturnType<typeof setTimeout> | null,
  playlistToastTimer: null as ReturnType<typeof setTimeout> | null,
  lastSessionSaveAt: 0,
  hasDirectShareLaunchParam: false,
  lastHandoffSyncAt: 0,
  lastLocalPlaybackStartedAt: 0,
  playlistDownloadAbortMap: new Map<string, AbortController>(),
  backgroundAutoCacheInflight: new Set<string>(),
  failedMirrorAttempts: new Set<string>(),
  activePlaylistSyncId: null as string | null,
  activePlaylistSyncAbort: null as AbortController | null,
  deferredAutoSyncIds: new Set<string>(),
  accountSessionGeneration: 0,
  nextTrackPrefetchTimer: null as ReturnType<typeof setTimeout> | null,
  lastPrefetchedForPlaybackToken: -1,
  pendingShufflePick: null as { fromIndex: number; targetIndex: number; trackId: string } | null,
  isStandbyPreloading: false,
  isApplyingRemoteJamUpdate: false,
  playbackRequestToken: 0,
  autoRadioRequestToken: 0,
  standbyPreloadToken: 0,
  pendingJamBroadcastTrackId: null as string | null,
  pendingJamBroadcastAt: 0,
  offlineSkipVisitedIds: new Set<string>(),
  lastJamAutoSeekAt: 0,
  wifiLikeAutoCacheQueue: [] as TrackItem[],
  wifiLikeAutoCacheRunning: false,
  inflightMetadataIds: new Set<string>(),
  recentMetadataSyncAt: new Map<string, number>(),
  trackSwitchDebouncer: new AdaptiveTrackSwitchDebouncer({
    rapidWindowMs: 350,
    burstDebounceMs: 260,
  }),
};

const BATCH_POLL_DELAYS_MS = [
  1500, 2500, 2500, 2500, 2500, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000,
];
const MAX_BATCH_IDS_PER_REQUEST = 30;

export function resolveMetadataBatchUrl(): string | null {
  if (typeof window === 'undefined') return null;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null;
  const s = getStoreState();
  const baseUrl = (s.streamNodeUrl || '').trim().replace(/\/+$/, '');
  if (!isLocalOrigin() && (s.streamNodeStatus !== 'online' || !baseUrl)) {
    return null;
  }
  return baseUrl
    ? `${baseUrl}/api/music/metadata/batch`
    : resolveApiUrl('/api/music/metadata/batch');
}

const PLAYBACK_START_PRIORITY_WINDOW_MS = 3_000;
const PLAYBACK_BUFFERING_PRIORITY_MAX_MS = 35_000;
const PLAYBACK_BUFFERING_RECHECK_MS = 1_500;

export function getPlaybackStartPriorityRemainingMs(): number {
  if (storeRuntime.lastLocalPlaybackStartedAt <= 0) return 0;
  const elapsed = Date.now() - storeRuntime.lastLocalPlaybackStartedAt;
  if (elapsed < 0) return 0;
  if (elapsed < PLAYBACK_START_PRIORITY_WINDOW_MS) {
    return PLAYBACK_START_PRIORITY_WINDOW_MS - elapsed;
  }
  if (elapsed < PLAYBACK_BUFFERING_PRIORITY_MAX_MS && boundStoreApi?.getState().isBuffering) {
    return Math.min(PLAYBACK_BUFFERING_RECHECK_MS, PLAYBACK_BUFFERING_PRIORITY_MAX_MS - elapsed);
  }
  return 0;
}

export function isPlaybackStartingOrRecent(): boolean {
  return getPlaybackStartPriorityRemainingMs() > 0;
}

export function scheduleAfterPlaybackPriority(
  task: () => void,
  isStillValid?: () => boolean
): void {
  const attempt = () => {
    if (isStillValid && !isStillValid()) return;
    const deferMs = getPlaybackStartPriorityRemainingMs();
    if (deferMs > 0) {
      setTimeout(attempt, deferMs + 120);
      return;
    }
    task();
  };
  const initialDefer = getPlaybackStartPriorityRemainingMs();
  if (initialDefer > 0) {
    setTimeout(attempt, initialDefer + 120);
    return;
  }
  task();
}

export function postTrackMetaUpdatesToNode(
  updates: Array<{ id: string; bpm?: number; duration?: number; verified?: boolean }>
): void {
  if (!updates.length) return;
  scheduleAfterPlaybackPriority(() => {
    const batchUrl = resolveMetadataBatchUrl();
    if (!batchUrl) return;
    fetch(batchUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updates }),
      keepalive: true,
    }).catch(() => {});
  });
}

export function startTracksMetadataSync(tracks: TrackItem[]): () => void {
  const batchUrl = resolveMetadataBatchUrl();
  if (!batchUrl || !Array.isArray(tracks) || tracks.length === 0) {
    return () => {};
  }

  const now = Date.now();
  const metaById = getStoreState().trackMetaById;
  const missingDurationIds: string[] = [];
  const missingBpmOnlyIds: string[] = [];
  const seen = new Set<string>();

  for (const tr of tracks) {
    if (!tr?.id || tr.isLocal || tr.source === 'local') continue;
    if (seen.has(tr.id)) continue;
    seen.add(tr.id);

    const reactiveMeta = getTrackMetaFromMap(metaById, tr.id);
    const verifiedBpm =
      (reactiveMeta?.bpm && reactiveMeta.bpm > 0 ? reactiveMeta.bpm : 0) ||
      resolveVerifiedTrackBpm(tr);
    const cachedDuration =
      (reactiveMeta?.duration && reactiveMeta.duration > 0 ? reactiveMeta.duration : 0) ||
      getCachedDuration(tr.id) ||
      0;
    const verifiedDuration =
      typeof tr.duration === 'number' && Number.isFinite(tr.duration) && tr.duration > 0
        ? Math.round(tr.duration)
        : cachedDuration;

    if (verifiedBpm > 0 && verifiedDuration > 0) continue;
    if (storeRuntime.inflightMetadataIds.has(tr.id)) continue;
    const lastChecked = storeRuntime.recentMetadataSyncAt.get(tr.id) || 0;
    if (now - lastChecked < 15_000) continue;

    if (verifiedDuration <= 0) {
      missingDurationIds.push(tr.id);
      if (missingDurationIds.length >= MAX_BATCH_IDS_PER_REQUEST) break;
    } else if (missingBpmOnlyIds.length < MAX_BATCH_IDS_PER_REQUEST) {
      missingBpmOnlyIds.push(tr.id);
    }
  }

  const missingIds = [
    ...missingDurationIds,
    ...missingBpmOnlyIds.slice(
      0,
      Math.max(0, MAX_BATCH_IDS_PER_REQUEST - missingDurationIds.length)
    ),
  ];

  if (missingIds.length === 0) {
    return () => {};
  }

  const claimedIds = new Set<string>(missingIds);
  for (const id of missingIds) {
    storeRuntime.inflightMetadataIds.add(id);
  }

  let cancelled = false;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let activeController: AbortController | null = null;

  const releaseIds = (ids: Iterable<string>, stampCooldown: boolean) => {
    const doneAt = Date.now();
    for (const id of ids) {
      storeRuntime.inflightMetadataIds.delete(id);
      claimedIds.delete(id);
      if (stampCooldown) {
        storeRuntime.recentMetadataSyncAt.set(id, doneAt);
      }
    }
  };

  const runBatchAttempt = async (idsToQuery: string[], pollIdx: number) => {
    if (cancelled || idsToQuery.length === 0) {
      releaseIds(idsToQuery, false);
      return;
    }

    // Never compete for VPS CPU with track startup during the first 3000ms after clicking play
    const priorityDeferMs = getPlaybackStartPriorityRemainingMs();
    if (priorityDeferMs > 0) {
      pollTimer = setTimeout(() => {
        pollTimer = null;
        void runBatchAttempt(idsToQuery, pollIdx);
      }, priorityDeferMs + 150);
      return;
    }

    const activeUrl = resolveMetadataBatchUrl();
    if (!activeUrl) {
      releaseIds(claimedIds, false);
      return;
    }

    const controller = new AbortController();
    activeController = controller;

    try {
      const res = await fetch(activeUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: idsToQuery.slice(0, MAX_BATCH_IDS_PER_REQUEST) }),
        signal: controller.signal,
      });

      if (!res.ok) {
        releaseIds(claimedIds, true);
        return;
      }

      const data = (await res.json().catch(() => null)) as {
        items?: Record<string, { bpm?: number; duration?: number }>;
        pending?: unknown;
      } | null;

      if (cancelled) {
        releaseIds(claimedIds, false);
        return;
      }

      if (data?.items && typeof data.items === 'object' && Object.keys(data.items).length > 0) {
        getStoreState().mergeTrackMetaBatch(data.items);
      }

      const pendingSet = new Set<string>(
        Array.isArray(data?.pending)
          ? data.pending.filter((id): id is string => typeof id === 'string')
          : []
      );

      const completedNow: string[] = [];
      const remainingPending: string[] = [];
      for (const id of idsToQuery) {
        if (!claimedIds.has(id)) continue;
        if (pendingSet.has(id)) {
          remainingPending.push(id);
        } else {
          completedNow.push(id);
        }
      }
      if (completedNow.length > 0) {
        releaseIds(completedNow, true);
      }

      if (remainingPending.length === 0 || pollIdx >= BATCH_POLL_DELAYS_MS.length) {
        releaseIds(claimedIds, true);
        return;
      }

      const delayMs = BATCH_POLL_DELAYS_MS[pollIdx];
      pollTimer = setTimeout(() => {
        pollTimer = null;
        void runBatchAttempt(remainingPending, pollIdx + 1);
      }, delayMs);
    } catch {
      releaseIds(claimedIds, !cancelled);
    } finally {
      if (activeController === controller) {
        activeController = null;
      }
    }
  };

  void runBatchAttempt(missingIds, 0);

  return () => {
    cancelled = true;
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (activeController) {
      try {
        activeController.abort();
      } catch {}
      activeController = null;
    }
    releaseIds(claimedIds, false);
  };
}

export function scheduleOfflineBpmAnalysis(
  track: TrackItem,
  reqId: number,
  get: () => MonolithState
): void {
  if (!shouldDetectTrackBpm(track)) {
    audioEngine.setBpmDetectionActive(false, false);
    return;
  }
  audioEngine.setBpmDetectionActive(true, true);
  void getOfflineAudio(track.id)
    .then((rec) => (rec?.blob ? detectBpmFromBlob(rec.blob) : null))
    .then((bpm) => {
      if (
        bpm &&
        reqId === storeRuntime.playbackRequestToken &&
        get().currentTrack?.id === track.id
      ) {
        audioEngine.setBpmDetectionActive(false, false);
        get().updateCurrentTrackBpm(bpm, track.id);
      }
    })
    .catch(() => {});
}

export function persistCurrentPlaybackSessionNow(): void {
  if (typeof window === 'undefined') return;
  const s = getStoreState();
  const track = s.currentTrack;
  if (!track || isLegacyDemoTrack(track)) return;

  const cleanQueue = s.queue.filter((tr) => !isLegacyDemoTrack(tr));
  let idx = cleanQueue.findIndex((tr) => tr.id === track.id);
  if (idx === -1 && s.queueIndex >= 0 && s.queueIndex < cleanQueue.length) {
    idx = s.queueIndex;
  }

  let sliceStart = 0;
  if (cleanQueue.length > 40 && idx >= 0) {
    sliceStart = Math.max(0, Math.min(cleanQueue.length - 40, idx - 10));
  }
  const sliced = cleanQueue.slice(sliceStart, sliceStart + 40);
  const slicedIdx =
    idx >= 0 ? Math.max(0, Math.min(sliced.length - 1, idx - sliceStart)) : 0;

  const livePos =
    s.isPlaying && audioEngine.isPlaying
      ? Math.max(0, audioEngine.getCurrentTime())
      : Math.max(0, s.currentTime || 0);

  saveSessionSnapshotToStorage(s.authUser?.uid, {
    track: stripTrackForSession(track),
    queue: (sliced.length > 0 ? sliced : [track]).map(stripTrackForSession),
    queueIds: (sliced.length > 0 ? sliced : [track]).map((tr) => tr.id),
    queueIndex: sliced.length > 0 ? slicedIdx : 0,
    currentTime: Number(livePos.toFixed(2)),
    savedAt: Date.now(),
  });
}

export function showSleepTimerPausedToast(locale: Locale): void {
  if (storeRuntime.sleepTimerNoticeTimer) {
    clearTimeout(storeRuntime.sleepTimerNoticeTimer);
    storeRuntime.sleepTimerNoticeTimer = null;
  }
  setStoreState({
    sleepTimerNotice: t(locale, 'player.sleepTimerTriggeredToast'),
  });
  storeRuntime.sleepTimerNoticeTimer = setTimeout(() => {
    storeRuntime.sleepTimerNoticeTimer = null;
    setStoreState({ sleepTimerNotice: null });
  }, 4500);
}

export function buildHandoffPayload(): CloudPlaybackState | null {
  const s = getStoreState();
  const track = s.currentTrack;
  if (!track || track.isLocal || track.source === 'local' || !track.streamUrl) {
    return null;
  }

  const cleanQueue = s.queue.filter(
    (tr) => !tr.isLocal && tr.source !== 'local' && Boolean(tr.streamUrl)
  );
  const idx = cleanQueue.findIndex((tr) => tr.id === track.id);
  let sliceStart = 0;
  if (cleanQueue.length > 20 && idx >= 0) {
    sliceStart = Math.max(0, Math.min(cleanQueue.length - 20, idx - 5));
  }
  const sliced = cleanQueue.slice(sliceStart, sliceStart + 20);
  const slicedIdx = Math.max(0, sliced.findIndex((tr) => tr.id === track.id));

  return {
    track: toHandoffSnapshot(track),
    positionSec: Math.max(0, Math.round(s.currentTime || 0)),
    queueSnapshot: (sliced.length > 0 ? sliced : [track]).map(toHandoffSnapshot),
    queueIndex: sliced.length > 0 ? slicedIdx : 0,
    updatedAt: Date.now(),
    deviceLabel: getDeviceLabel(),
    deviceId: getOrCreateDeviceId(),
  };
}

export function flushHandoffPlaybackNow(): void {
  const s = getStoreState();
  if (!s.authUser?.uid) return;
  const payload = buildHandoffPayload();
  if (!payload) return;
  storeRuntime.lastHandoffSyncAt = Date.now();
  writePlaybackStateNowLazy(payload);
}

export function flushPulseListenBuffer(track: TrackItem | null, persistToDisk = true): void {
  if (track && storeRuntime.pendingPulseListenSeconds >= 0.5) {
    recordListenTimeChunk(track, storeRuntime.pendingPulseListenSeconds, persistToDisk);
  }
  storeRuntime.pendingPulseListenSeconds = 0;
  if (persistToDisk) {
    flushTasteProfileNow();
  }
}

export function checkSleepTimer(): void {
  const state = getStoreState();
  if (state.sleepTimerMode === 'off') {
    return;
  }

  if (state.sleepTimerMode === 'end-of-track') {
    if (state.isPlaying && state.currentTrack && !storeRuntime.sleepTimerFadeTriggered) {
      const dur = audioEngine.duration || state.currentTrack.duration || 0;
      const cur = audioEngine.isPlaying ? audioEngine.getCurrentTime() : state.currentTime || 0;
      const rate = Math.max(0.25, state.playbackRate || 1);
      const remainingTrackMs = ((dur - cur) / rate) * 1000;
      if (dur > 15 && remainingTrackMs <= 10000 && remainingTrackMs > 0) {
        storeRuntime.sleepTimerFadeTriggered = true;
        audioEngine.rampMasterGain(0, remainingTrackMs / 1000);
      }
    }
    return;
  }

  if (!state.sleepTimerEndsAt) {
    return;
  }

  const remainingMs = state.sleepTimerEndsAt - Date.now();
  if (
    remainingMs <= 10000 &&
    remainingMs > 0 &&
    !storeRuntime.sleepTimerFadeTriggered &&
    state.isPlaying
  ) {
    storeRuntime.sleepTimerFadeTriggered = true;
    audioEngine.rampMasterGain(0, remainingMs / 1000);
  }

  if (remainingMs <= 0) {
    if (storeRuntime.sleepTimerInterval) {
      clearInterval(storeRuntime.sleepTimerInterval);
      storeRuntime.sleepTimerInterval = null;
    }
    storeRuntime.sleepTimerFadeTriggered = false;
    flushPulseListenBuffer(state.currentTrack);
    audioEngine.pause();
    setStoreState({
      isPlaying: false,
      sleepTimerMode: 'off',
      sleepTimerEndsAt: null,
      sleepTimerRemainingSec: null,
    });
    persistCurrentPlaybackSessionNow();
    flushHandoffPlaybackNow();
    showSleepTimerPausedToast(state.locale);
    setTimeout(() => {
      audioEngine.rampMasterGain(1, 0.25);
    }, 180);
    return;
  }

  const nextSec = Math.max(1, Math.ceil(remainingMs / 1000));
  if (nextSec !== state.sleepTimerRemainingSec) {
    setStoreState({ sleepTimerRemainingSec: nextSec });
  }
}

export function resetSessionListenTracking(startedPlaying = false): void {
  storeRuntime.activeListenSeconds = 0;
  storeRuntime.pendingPulseListenSeconds = 0;
  storeRuntime.lastListenTickAt = 0;
  storeRuntime.lastTrackAudioTime = 0;
  storeRuntime.lastScrobbleCheckAt = 0;
  storeRuntime.startedPlayingCurrentSession = startedPlaying;
  storeRuntime.hasRecordedPlayStart = false;
  storeRuntime.hasRecordedCompletionForSession = false;
  storeRuntime.hasTriggeredAutoCacheForSession = false;
  resetScrobbleSession();
  audioEngine.clearAbLoop();
}

export async function maybeAutoCacheCurrentTrack(track: TrackItem): Promise<void> {
  if (typeof window === 'undefined' || !track?.id || !track.streamUrl) return;
  if (track.isLocal || track.source === 'local') return;
  if (isCatalogTrackRequiringResolve(track)) return;

  const state = getStoreState();
  if (!state.autoCacheEnabled) return;
  if (!state.isPlaying || state.isBuffering) return;
  if (state.audioQuality === 'saver' || isDataSaverActive()) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  if (shouldSkipBackgroundPrefetch()) return;

  // Strictly at most 1 background auto-cache download in flight at a time
  if (storeRuntime.backgroundAutoCacheInflight.size > 0) {
    return;
  }

  if (
    state.offlineTrackIds.includes(track.id) ||
    state.downloadingTrackIds.includes(track.id)
  ) {
    return;
  }

  if (state.autoOfflineIds.includes(track.id)) {
    touchOfflineTrackPlayback(track.id);
    return;
  }

  const downloadUrl = resolveStreamUrl(track.streamUrl, {
    download: true,
    title: track.title,
    artist: track.artist,
  });
  const isNodeBacked = isNodeBackedStreamTrack(track);
  if (!downloadUrl || (isNodeBacked && !isLocalOrigin() && !hasReachableStreamNodeCandidate())) {
    return;
  }

  storeRuntime.backgroundAutoCacheInflight.add(track.id);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 90_000);

  try {
    await cacheTrackOfflineBinary(track, downloadUrl, undefined, controller.signal, {
      sourceType: 'auto',
    });
    if (isNodeBacked && !isLocalOrigin()) {
      markStreamNodeOnline();
    }
    await getStoreState().refreshOfflineStatus();
  } catch {
    // Background auto-cache fails silently without disturbing active playback UI
  } finally {
    clearTimeout(timeoutId);
    storeRuntime.backgroundAutoCacheInflight.delete(track.id);
  }
}

async function processWifiLikeAutoCacheQueue(): Promise<void> {
  if (storeRuntime.wifiLikeAutoCacheRunning) return;
  storeRuntime.wifiLikeAutoCacheRunning = true;
  try {
    while (storeRuntime.wifiLikeAutoCacheQueue.length > 0) {
      const nextTrack = storeRuntime.wifiLikeAutoCacheQueue.shift();
      if (!nextTrack?.id || !nextTrack.streamUrl) continue;
      const state = getStoreState();
      if (!state.autoCacheLikesWifi) break;
      if (!isWifiOrUnmeteredConnection()) break;
      if (state.offlineTrackIds.length >= 100) break;
      if (
        state.offlineTrackIds.includes(nextTrack.id) ||
        state.downloadingTrackIds.includes(nextTrack.id)
      ) {
        continue;
      }
      try {
        await state.downloadTrackOffline(nextTrack);
      } catch {
        // Silent background download
      }
    }
  } finally {
    storeRuntime.wifiLikeAutoCacheRunning = false;
  }
}

export function enqueueWifiLikeAutoCache(track: TrackItem): void {
  if (typeof window === 'undefined' || !track?.id || !track.streamUrl) return;
  if (track.isLocal || track.source === 'local') return;
  const state = getStoreState();
  if (!state.autoCacheLikesWifi) return;
  if (!isWifiOrUnmeteredConnection()) return;
  if (state.offlineTrackIds.length >= 100) return;
  if (
    state.offlineTrackIds.includes(track.id) ||
    state.downloadingTrackIds.includes(track.id) ||
    storeRuntime.wifiLikeAutoCacheQueue.some((q) => q.id === track.id)
  ) {
    return;
  }
  storeRuntime.wifiLikeAutoCacheQueue.push(track);
  void processWifiLikeAutoCacheQueue();
}

export function buildForYouPayloadFromStore() {
  const s = getStoreState();
  return getRecommendationPayload(s.likedIds, {
    playlists: s.playlists,
    history: s.history,
    currentTrack: s.currentTrack,
    library: s.library,
    followedArtists: s.followedArtists,
  });
}

export async function fetchDualGraphRecommendFromNode(
  seedTrack: TrackItem,
  options: {
    mode: 'radio' | 'related';
    filter?: MonolithState['radioFilter'];
    limit?: number;
    excludeQueue?: TrackItem[];
    skippedArtists?: string[];
  }
): Promise<DualGraphRadioResponse> {
  const s = getStoreState();
  const filter = options.filter ?? s.radioFilter ?? 'all';
  const limit = options.limit ?? (options.mode === 'related' ? 12 : 20);

  if (s.streamNodeStatus === 'offline') {
    const direct = await fetchAudiusRelatedDirect(
      seedTrack.artist || seedTrack.genre,
      seedTrack.id,
      limit
    );
    return {
      tracks: direct,
      similarArtists: [],
      radioTitle:
        seedTrack.artist && seedTrack.title
          ? `${seedTrack.artist} - ${seedTrack.title}`
          : seedTrack.title,
      filter,
      sourceMix: { youtube: 0, soundcloud: 0 },
    };
  }

  const profile = loadTasteProfile();
  const taste = getRecommendationPayload(s.likedIds, {
    history: s.history,
    currentTrack: s.currentTrack,
    library: s.library,
    followedArtists: s.followedArtists,
  });

  const familiarIdSet = new Set<string>();
  for (const [id, liked] of Object.entries(s.likedIds)) {
    if (liked) familiarIdSet.add(id);
    if (familiarIdSet.size >= 25) break;
  }
  for (const h of profile.listeningHistory || []) {
    if (h.completedCount > 0 || h.playCount >= 2) {
      familiarIdSet.add(h.id);
    }
    if (familiarIdSet.size >= 40) break;
  }

  const familiarArtistSet = new Set<string>(taste.favoriteArtists.slice(0, 10));
  for (const fa of s.followedArtists || []) {
    if (fa?.name) familiarArtistSet.add(fa.name);
    if (familiarArtistSet.size >= 15) break;
  }

  const excludeIdSet = new Set<string>(taste.excludeIds.slice(0, 20));
  const excludeKeySet = new Set<string>(taste.excludeKeys.slice(0, 20));
  const baseExcludeQueue = options.excludeQueue ?? s.queue;
  for (const qt of baseExcludeQueue.slice(-25)) {
    if (qt?.id) excludeIdSet.add(qt.id);
    const key = normalizeTrackDedupeKey(qt.artist, qt.title);
    if (key) excludeKeySet.add(key);
  }

  const skippedArtists =
    options.skippedArtists ?? collectRecentSkippedArtists(s.sessionSkips);

  const provider =
    seedTrack.source ||
    (seedTrack.id.startsWith('sc-')
      ? 'soundcloud'
      : seedTrack.id.startsWith('yt-')
      ? 'youtube'
      : seedTrack.id.startsWith('audius-')
      ? 'audius'
      : 'auto');

  const res = await fetch(resolveApiUrl('/api/music/recommend'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: options.mode,
      seedId: seedTrack.id,
      provider,
      title: seedTrack.title,
      artist: seedTrack.artist,
      genre: seedTrack.genre,
      filter,
      limit,
      familiarIds: Array.from(familiarIdSet).slice(0, 40),
      familiarArtists: Array.from(familiarArtistSet).slice(0, 15),
      excludeIds: Array.from(excludeIdSet).slice(0, 50),
      excludeKeys: Array.from(excludeKeySet).slice(0, 40),
      dislikedIds: taste.dislikedIds.slice(0, 60),
      dislikedArtists: taste.dislikedArtists.slice(0, 35),
      skippedArtists: skippedArtists.slice(0, 15),
    }),
  });

  if (!res.ok) {
    throw new Error(`Recommend HTTP ${res.status}`);
  }
  const data = await res.json();
  return {
    tracks: Array.isArray(data?.tracks) ? (data.tracks as TrackItem[]) : [],
    similarArtists: Array.isArray(data?.similarArtists)
      ? (data.similarArtists as RadioArtistSummary[])
      : [],
    radioTitle: typeof data?.radioTitle === 'string' ? data.radioTitle : undefined,
    filter: data?.filter,
    sourceMix: data?.sourceMix,
  };
}

export function filterAndSpaceRadioCandidates(
  incoming: TrackItem[],
  seedTrack: TrackItem | null,
  limit: number,
  options?: { baseQueue?: TrackItem[]; includeHistory?: boolean }
): TrackItem[] {
  if (!Array.isArray(incoming) || incoming.length === 0) return [];
  const s = getStoreState();
  const profile = loadTasteProfile();
  const baseQueue = options?.baseQueue ?? s.queue;
  const includeHistory = options?.includeHistory ?? true;

  const excludedIds = new Set<string>();
  const excludedKeys = new Set<string>();
  const addExcludedTrack = (
    tr?: { id?: string; artist?: string; title?: string; source?: string } | null
  ) => {
    if (!tr) return;
    if (tr.id) {
      excludedIds.add(tr.id);
      const vid = extractYtVideoId(tr.id, tr.source);
      if (vid) {
        excludedIds.add(vid);
        excludedIds.add(`yt-${vid}`);
      }
    }
    const key = buildVersionAwareDedupeKey(tr.artist || '', tr.title || '');
    if (key) excludedKeys.add(key);
  };

  for (const qt of baseQueue) addExcludedTrack(qt);
  if (includeHistory) {
    for (const ht of s.history.slice(0, 30)) addExcludedTrack(ht);
    for (const rp of profile.recentPlays.slice(0, 25)) {
      excludedIds.add(rp.videoId);
      excludedIds.add(`yt-${rp.videoId}`);
      const k = buildVersionAwareDedupeKey(rp.artist || '', rp.title || '');
      if (k) excludedKeys.add(k);
    }
  }
  addExcludedTrack(s.currentTrack);
  addExcludedTrack(seedTrack);

  const dislikedIdSet = new Set<string>();
  for (const id of profile.dislikedIds) {
    dislikedIdSet.add(id);
    dislikedIdSet.add(`yt-${id}`);
  }
  const dislikedArtistSet = new Set<string>();
  for (const a of profile.dislikedArtists) {
    const low = a.trim().toLowerCase();
    if (low) dislikedArtistSet.add(low);
    const prim = normalizePrimaryArtistKey(a);
    if (prim) dislikedArtistSet.add(prim);
  }

  const seedTitles = [seedTrack?.title, s.currentTrack?.title].filter((v): v is string =>
    Boolean(v)
  );

  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  const cleanPool: TrackItem[] = [];

  for (const raw of incoming) {
    if (!raw?.id) continue;
    const vid = extractYtVideoId(raw.id, raw.source);
    if (
      dislikedIdSet.has(raw.id) ||
      (vid && dislikedIdSet.has(vid)) ||
      excludedIds.has(raw.id) ||
      (vid && excludedIds.has(vid)) ||
      seenIds.has(raw.id)
    ) {
      continue;
    }
    const aLower = (raw.artist || '').trim().toLowerCase();
    const aPrim = normalizePrimaryArtistKey(raw.artist);
    if ((aLower && dislikedArtistSet.has(aLower)) || (aPrim && dislikedArtistSet.has(aPrim))) {
      continue;
    }
    const isSc = raw.source === 'soundcloud' || raw.id.startsWith('sc-');
    const allowStyleEdits =
      isSc ||
      s.radioFilter === 'chill' ||
      s.radioFilter === 'energy' ||
      s.radioFilter === 'underground';
    if (
      allowStyleEdits
        ? isHardNonMusicTrack(raw.title, raw.duration)
        : isJunkRecommendationTrack(raw.title, raw.duration, seedTitles)
    ) {
      continue;
    }
    const dedupeKey = buildVersionAwareDedupeKey(raw.artist || '', raw.title || '');
    if (dedupeKey && (excludedKeys.has(dedupeKey) || seenKeys.has(dedupeKey))) {
      continue;
    }
    seenIds.add(raw.id);
    if (dedupeKey) seenKeys.add(dedupeKey);
    cleanPool.push(hydrateTrackWithCachedBpm(raw));
  }

  const recentTailArtists = baseQueue
    .slice(-DEFAULT_MIN_ARTIST_GAP)
    .map((tr) => tr.artist)
    .filter(Boolean);
  if (recentTailArtists.length === 0 && seedTrack?.artist) {
    recentTailArtists.push(seedTrack.artist);
  }

  return spaceTracksByArtist(cleanPool, {
    minGap: DEFAULT_MIN_ARTIST_GAP,
    maxPerArtist: 2,
    recentTailArtists,
    limit,
  });
}

const NEXT_TRACK_PREFETCH_STABLE_DELAY_MS = 2_000;
const IOS_NEXT_TRACK_PREFETCH_DELAY_MS = 1_000;

export function cancelScheduledNextTrackPrefetch(): void {
  if (storeRuntime.nextTrackPrefetchTimer) {
    clearTimeout(storeRuntime.nextTrackPrefetchTimer);
    storeRuntime.nextTrackPrefetchTimer = null;
  }
  cancelPendingYoutubePrefetch();
}

export function resolveUpcomingQueueTarget(): { track: TrackItem; index: number } | null {
  const s = getStoreState();
  const { queue, queueIndex, repeatMode, isShuffled, sleepTimerMode } = s;
  if (!queue.length || repeatMode === 'one' || sleepTimerMode === 'end-of-track') {
    return null;
  }

  if (isShuffled) {
    if (
      storeRuntime.pendingShufflePick &&
      storeRuntime.pendingShufflePick.fromIndex === queueIndex &&
      queue[storeRuntime.pendingShufflePick.targetIndex]?.id ===
        storeRuntime.pendingShufflePick.trackId
    ) {
      return {
        track: queue[storeRuntime.pendingShufflePick.targetIndex],
        index: storeRuntime.pendingShufflePick.targetIndex,
      };
    }

    let targetIndex = Math.floor(Math.random() * queue.length);
    if (queue.length > 1 && targetIndex === queueIndex) {
      targetIndex =
        (queueIndex + 1 + Math.floor(Math.random() * (queue.length - 1))) % queue.length;
    }
    const track = queue[targetIndex];
    if (!track) return null;
    storeRuntime.pendingShufflePick = {
      fromIndex: queueIndex,
      targetIndex,
      trackId: track.id,
    };
    return { track, index: targetIndex };
  }

  const nextIdx = queueIndex + 1;
  if (nextIdx >= 0 && nextIdx < queue.length) {
    return { track: queue[nextIdx], index: nextIdx };
  }
  if (repeatMode === 'all' && queue.length > 0) {
    return { track: queue[0], index: 0 };
  }
  return null;
}

/**
 * Gently warm ONLY the single next track in the active queue after the current track is
 * stably playing (1.0s on iOS to keep the 512 KB head chunk hot across quick skips, 2.0s elsewhere).
 */
export function prefetchNextInQueue(): void {
  const activeToken = storeRuntime.playbackRequestToken;
  if (storeRuntime.lastPrefetchedForPlaybackToken === activeToken) {
    return;
  }
  if (storeRuntime.nextTrackPrefetchTimer) {
    clearTimeout(storeRuntime.nextTrackPrefetchTimer);
    storeRuntime.nextTrackPrefetchTimer = null;
  }

  const delayMs = isIOS() ? IOS_NEXT_TRACK_PREFETCH_DELAY_MS : NEXT_TRACK_PREFETCH_STABLE_DELAY_MS;
  storeRuntime.nextTrackPrefetchTimer = setTimeout(() => {
    storeRuntime.nextTrackPrefetchTimer = null;
    if (activeToken !== storeRuntime.playbackRequestToken) return;
    if (storeRuntime.lastPrefetchedForPlaybackToken === activeToken) return;

    const s = getStoreState();
    if (!s.isPlaying || s.isBuffering || !audioEngine.isPlaying) return;
    if (!Array.isArray(s.queue) || s.queue.length === 0) return;

    const upcoming = resolveUpcomingQueueTarget();
    const nextTrack = upcoming?.track;
    if (!nextTrack || nextTrack.id === s.currentTrack?.id) return;

    storeRuntime.lastPrefetchedForPlaybackToken = activeToken;
    void prefetchTrackNow(nextTrack).then((warmed) => {
      if (!warmed && storeRuntime.lastPrefetchedForPlaybackToken === activeToken) {
        storeRuntime.lastPrefetchedForPlaybackToken = -1;
      }
    });
  }, delayMs);
}

export function handleOfflineUncachedFallback(
  activeTrack: TrackItem | null,
  resolvedQueue: TrackItem[],
  targetIndex: number,
  allowAutoJump: boolean
): void {
  const s = getStoreState();
  const locale = s.locale;
  setStoreState({
    ...(activeTrack ? { currentTrack: activeTrack } : {}),
    ...(targetIndex >= 0 ? { queueIndex: targetIndex } : {}),
    isPlaying: false,
    isBuffering: false,
  });

  if (
    allowAutoJump &&
    activeTrack &&
    !storeRuntime.isApplyingRemoteJamUpdate &&
    resolvedQueue.length > 1 &&
    storeRuntime.offlineSkipVisitedIds.size < resolvedQueue.length
  ) {
    storeRuntime.offlineSkipVisitedIds.add(activeTrack.id);
    const nextOffline = findNearestOfflineTrackInQueue(
      resolvedQueue,
      targetIndex,
      s.offlineTrackIds,
      storeRuntime.offlineSkipVisitedIds,
      s.autoOfflineIds
    );
    if (nextOffline) {
      s.setPlaybackError(
        t(locale, 'player.offlineJumpingToSaved', { title: nextOffline.track.title })
      );
      storeRuntime.isAutoAdvancingOnError = true;
      void s.playTrack(nextOffline.track, nextOffline.index);
      return;
    }
    storeRuntime.offlineSkipVisitedIds.clear();
    s.setPlaybackError(t(locale, 'player.offlineNoSavedInQueue'));
    return;
  }

  storeRuntime.offlineSkipVisitedIds.clear();
  s.setPlaybackError(t(locale, 'player.offlineNotCachedError'));
}

export function cancelStandbyAndPendingRadio(): void {
  cancelScheduledNextTrackPrefetch();
  if (storeRuntime.singleTrackRadioTimer) {
    clearTimeout(storeRuntime.singleTrackRadioTimer);
    storeRuntime.singleTrackRadioTimer = null;
  }
  if (storeRuntime.skipRebuildTimer) {
    clearTimeout(storeRuntime.skipRebuildTimer);
    storeRuntime.skipRebuildTimer = null;
  }
  storeRuntime.standbyPreloadToken++;
  storeRuntime.isStandbyPreloading = false;
  storeRuntime.autoRadioRequestToken++;
  storeRuntime.isAutoRadioFetching = false;
}

export function cancelErrorAutoSkip(resetCounter = true): void {
  if (storeRuntime.autoSkipTimer) {
    clearTimeout(storeRuntime.autoSkipTimer);
    storeRuntime.autoSkipTimer = null;
  }
  if (resetCounter) {
    storeRuntime.consecutiveErrors = 0;
  }
}

export function broadcastJamTrackChange(track: TrackItem, updatedQueue: TrackItem[]): void {
  if (storeRuntime.isApplyingRemoteJamUpdate) return;
  const s = getStoreState();
  if (!s.jamRoom || !s.authUser) return;
  const isHost = s.jamRoom.hostUid === s.authUser.uid;
  if (!isHost && !s.jamRoom.allowGuestControl) return;

  const roomId = s.jamRoom.roomId;
  const currentJamQueue = s.jamRoom.queue;
  const actor = {
    uid: s.authUser.uid,
    name: getDisplayNameForUser(s.authUser),
  };
  void loadJamEngineModule()
    .then((jam) => {
      const existingMatch = currentJamQueue.find((jt) => jt.id === track.id);
      const jamTrack = existingMatch || jam.toJamTrackItem(track, actor);
      if (!jamTrack) return;

      const nextQueue = buildPreservedJamQueue(
        updatedQueue,
        currentJamQueue,
        actor,
        jam.toJamTrackItem
      );
      return jam.pushJamPlaybackState(roomId, {
        currentTrack: jamTrack,
        isPlaying: true,
        positionSec: 0,
        queue: nextQueue,
      });
    })
    .catch((err) => {
      setStoreState({
        jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam'),
      });
    });
}

const JAM_DRIFT_SEEK_THRESHOLD_SEC = 2.5;
const JAM_AUTO_SEEK_COOLDOWN_MS = 3000;

export function computeJamTargetPositionSec(
  room: JamRoomDoc,
  fallbackDurationSec = 0
): number {
  const basePos = Math.max(0, Number(room.positionSec) || 0);
  const rawTarget = room.isPlaying
    ? basePos + Math.max(0, Date.now() - (room.positionUpdatedAt || Date.now())) / 1000
    : basePos;
  const knownDuration =
    (room.currentTrack?.duration &&
    Number.isFinite(room.currentTrack.duration) &&
    room.currentTrack.duration > 0
      ? room.currentTrack.duration
      : 0) ||
    (Number.isFinite(fallbackDurationSec) && fallbackDurationSec > 0
      ? fallbackDurationSec
      : 0) ||
    (Number.isFinite(audioEngine.duration) && audioEngine.duration > 0 ? audioEngine.duration : 0);

  if (knownDuration > 0) {
    return Math.max(0, Math.min(rawTarget, Math.max(0, knownDuration - 0.25)));
  }
  return Math.max(0, rawTarget);
}

export function applyJamAutoSeekIfAllowed(
  targetSec: number,
  buffer?: AudioBuffer,
  force = false
): boolean {
  const now = Date.now();
  if (!force && now - storeRuntime.lastJamAutoSeekAt < JAM_AUTO_SEEK_COOLDOWN_MS) {
    return false;
  }
  storeRuntime.lastJamAutoSeekAt = now;
  audioEngine.seek(targetSec, buffer, true);
  setStoreState({ currentTime: targetSec });
  return true;
}

export function resyncActiveJamOnForeground(): void {
  const s = getStoreState();
  const room = s.jamRoom;
  if (!room || !room.currentTrack || storeRuntime.isApplyingRemoteJamUpdate) return;
  if (s.currentTrack?.id !== room.currentTrack.id) {
    void applyRemoteJamRoomUpdate(room);
    return;
  }
  const targetSec = computeJamTargetPositionSec(room, s.currentTrack?.duration || 0);
  const localPos = audioEngine.isPlaying
    ? audioEngine.getCurrentTime()
    : s.currentTime || 0;
  const drift = Math.abs(localPos - targetSec);
  if (drift > JAM_DRIFT_SEEK_THRESHOLD_SEC) {
    storeRuntime.isApplyingRemoteJamUpdate = true;
    try {
      applyJamAutoSeekIfAllowed(targetSec, s.currentTrack?.buffer, true);
    } finally {
      storeRuntime.isApplyingRemoteJamUpdate = false;
    }
  }
}

export async function applyRemoteJamRoomUpdate(
  room: JamRoomDoc | null,
  closedMessage?: string
): Promise<void> {
  if (!room) {
    storeRuntime.pendingJamBroadcastTrackId = null;
    storeRuntime.lastJamAutoSeekAt = 0;
    clearLastActiveJamRoomIdSync();
    setStoreState({
      jamRoom: null,
      jamAutoplayBlocked: false,
      pendingJamRoomId: null,
      rejoinableJamRoom: null,
      ...(closedMessage ? { jamError: closedMessage } : {}),
    });
    return;
  }

  const stateBefore = getStoreState();
  const prevRoom = stateBefore.jamRoom;
  setStoreState({ jamRoom: room, jamError: null });

  const localTrackId = stateBefore.currentTrack?.id || null;
  const remoteTrackId = room.currentTrack?.id || null;

  // Skip audio resync when only social fields changed (chat messages, reactions, skip votes, heartbeat)
  const isSocialOnlyUpdate =
    Boolean(prevRoom) &&
    prevRoom!.roomId === room.roomId &&
    (prevRoom!.currentTrack?.id || null) === remoteTrackId &&
    Boolean(prevRoom!.isPlaying) === Boolean(room.isPlaying) &&
    (prevRoom!.positionUpdatedAt || 0) === (room.positionUpdatedAt || 0) &&
    (prevRoom!.queue?.map((q) => q.id).join(',') || '') ===
      (room.queue?.map((q) => q.id).join(',') || '');

  if (isSocialOnlyUpdate) {
    return;
  }

  const localJamClientId = getLoadedJamClientId();
  // Avoid re-applying our own write echo unless track drifted
  if (localJamClientId && room.updatedByClientId === localJamClientId && localTrackId === remoteTrackId) {
    if (storeRuntime.pendingJamBroadcastTrackId === remoteTrackId) {
      storeRuntime.pendingJamBroadcastTrackId = null;
    }
    return;
  }

  // Protect freshly initiated local context/track switches from stale echoes or older snapshots
  if (
    storeRuntime.pendingJamBroadcastTrackId !== null &&
    Date.now() - storeRuntime.pendingJamBroadcastAt < 8000 &&
    remoteTrackId !== storeRuntime.pendingJamBroadcastTrackId &&
    ((localJamClientId && room.updatedByClientId === localJamClientId) ||
      (room.positionUpdatedAt || 0) < storeRuntime.pendingJamBroadcastAt)
  ) {
    return;
  }
  if (remoteTrackId && remoteTrackId === storeRuntime.pendingJamBroadcastTrackId) {
    storeRuntime.pendingJamBroadcastTrackId = null;
  }

  const hydratedQueue = (room.queue || []).map(hydrateSocialTrack);
  const targetSec = computeJamTargetPositionSec(room, stateBefore.currentTrack?.duration || 0);

  storeRuntime.isApplyingRemoteJamUpdate = true;
  try {
    if (!room.currentTrack) {
      setStoreState({
        queue: hydratedQueue,
        queueIndex: -1,
        isPlaying: false,
      });
      audioEngine.pause();
      return;
    }

    const remoteTrack = hydrateSocialTrack(room.currentTrack);
    const matchingIdx = hydratedQueue.findIndex((tr) => tr.id === remoteTrack.id);
    const queueWithTrack =
      matchingIdx >= 0 ? hydratedQueue : [remoteTrack, ...hydratedQueue];
    const resolvedIdx = matchingIdx >= 0 ? matchingIdx : 0;

    if (localTrackId !== remoteTrack.id) {
      storeRuntime.pendingJamBroadcastTrackId = null;
      await getStoreState().playTrack(remoteTrack, resolvedIdx, queueWithTrack);

      const postStart = getStoreState();
      if (!room.isPlaying) {
        audioEngine.pause();
        setStoreState({ isPlaying: false });
      }

      if (targetSec > 1.2) {
        const el = audioEngine.activeAudioElement;
        if (el && el.readyState < 1) {
          el.addEventListener(
            'loadedmetadata',
            () => {
              const latestRoom = getStoreState().jamRoom;
              if (!latestRoom || latestRoom.currentTrack?.id !== remoteTrack.id) return;
              const liveTarget = computeJamTargetPositionSec(
                latestRoom,
                el.duration || postStart.currentTrack?.duration || 0
              );
              storeRuntime.isApplyingRemoteJamUpdate = true;
              try {
                applyJamAutoSeekIfAllowed(liveTarget, postStart.currentTrack?.buffer, true);
              } finally {
                storeRuntime.isApplyingRemoteJamUpdate = false;
              }
            },
            { once: true }
          );
        } else {
          applyJamAutoSeekIfAllowed(targetSec, postStart.currentTrack?.buffer, true);
        }
      }
      return;
    }

    // Same track: update shared queue cleanly and synchronize play/pause & >2.5s drift with 3s cooldown
    setStoreState({
      queue: queueWithTrack,
      queueIndex: resolvedIdx,
    });

    const curAudioTime = audioEngine.getCurrentTime() || stateBefore.currentTime || 0;
    const drift = Math.abs(curAudioTime - targetSec);

    if (room.isPlaying && !stateBefore.isPlaying) {
      if (drift > JAM_DRIFT_SEEK_THRESHOLD_SEC) {
        applyJamAutoSeekIfAllowed(targetSec, stateBefore.currentTrack?.buffer, true);
      }
      await audioEngine.resume(stateBefore.currentTrack?.buffer, targetSec);
      if (audioEngine.isPlaying) {
        setStoreState({ isPlaying: true, jamAutoplayBlocked: false });
      }
    } else if (!room.isPlaying && stateBefore.isPlaying) {
      audioEngine.pause();
      setStoreState({ isPlaying: false });
      if (drift > JAM_DRIFT_SEEK_THRESHOLD_SEC) {
        applyJamAutoSeekIfAllowed(targetSec, stateBefore.currentTrack?.buffer, false);
      }
    } else if (room.isPlaying && drift > JAM_DRIFT_SEEK_THRESHOLD_SEC) {
      applyJamAutoSeekIfAllowed(targetSec, stateBefore.currentTrack?.buffer, false);
    }
  } finally {
    storeRuntime.isApplyingRemoteJamUpdate = false;
  }
}

function finalizeAudioPlaybackFailure(
  rawMessage: string,
  capturedToken: number,
  failedTrack: TrackItem | null,
  suppressAutoSkip = false
): void {
  if (capturedToken !== storeRuntime.playbackRequestToken) {
    return;
  }

  if (storeRuntime.autoSkipTimer) {
    clearTimeout(storeRuntime.autoSkipTimer);
    storeRuntime.autoSkipTimer = null;
  }

  const state = getStoreState();
  const locale = state.locale;
  const atPlaybackStart = storeRuntime.activeListenSeconds < 3 && (state.currentTime || 0) < 3;
  const nextTarget =
    !suppressAutoSkip && !storeRuntime.isApplyingRemoteJamUpdate && atPlaybackStart
      ? resolveUpcomingQueueTarget()
      : null;
  const hasDistinctNext = Boolean(
    nextTarget && failedTrack && nextTarget.track.id !== failedTrack.id
  );

  setStoreState({ isPlaying: false, isBuffering: false });

  if (hasDistinctNext) {
    storeRuntime.consecutiveErrors += 1;
    if (storeRuntime.consecutiveErrors >= 3) {
      state.setPlaybackError(
        formatFriendlyPlaybackError(rawMessage, failedTrack, locale, 'stopped_fuse')
      );
      return;
    }

    state.setPlaybackError(
      formatFriendlyPlaybackError(rawMessage, failedTrack, locale, 'skipping')
    );
    const failedTrackId = failedTrack!.id;

    storeRuntime.autoSkipTimer = setTimeout(() => {
      storeRuntime.autoSkipTimer = null;
      const latest = getStoreState();
      if (storeRuntime.playbackRequestToken !== capturedToken) return;
      if (latest.isPlaying || latest.currentTrack?.id !== failedTrackId) return;

      storeRuntime.isAutoAdvancingOnError = true;
      void latest.playTrack(nextTarget!.track, nextTarget!.index);
    }, 1100);
    return;
  }

  state.setPlaybackError(
    formatFriendlyPlaybackError(rawMessage, failedTrack, locale, 'single')
  );
}

async function tryAutomaticYouTubeMirrorFallback(
  failedTrack: TrackItem,
  capturedToken: number
): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return false;
  const state = getStoreState();
  if (!isLocalOrigin() && state.streamNodeStatus === 'offline') return false;

  const query = `${failedTrack.artist || ''} - ${failedTrack.title || ''}`.trim();
  if (!query || query === '-') return false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7500);

  const failedIsSoundcloud =
    failedTrack.source === 'soundcloud' || failedTrack.id.startsWith('sc-');
  const providerOrder: Array<'youtube' | 'soundcloud'> = failedIsSoundcloud
    ? ['youtube']
    : ['youtube', 'soundcloud'];

  try {
    let candidate: TrackItem | null = null;

    for (const targetProvider of providerOrder) {
      if (controller.signal.aborted) break;
      try {
        const searchUrl = resolveApiUrl(
          `/api/music/search?source=${targetProvider}&q=${encodeURIComponent(query)}`
        );
        const res = await fetch(searchUrl, { signal: controller.signal });
        if (!res.ok) continue;
        const data = await res.json().catch(() => null);
        const rawCandidates: TrackItem[] = Array.isArray(data?.tracks) ? data.tracks : [];
        const eligible = rawCandidates.filter(
          (c) =>
            c?.id &&
            typeof c.id === 'string' &&
            c.id !== failedTrack.id &&
            !storeRuntime.failedMirrorAttempts.has(c.id) &&
            Boolean(c.streamUrl)
        );
        if (eligible.length === 0) continue;

        const bestMatch = pickBestTrackMatch(
          {
            title: failedTrack.title,
            artist: failedTrack.artist,
            durationSec: failedTrack.duration > 0 ? failedTrack.duration : undefined,
          },
          eligible,
          {
            provider: targetProvider,
            relaxed: true,
          }
        );
        if (bestMatch) {
          candidate = bestMatch;
          break;
        }
      } catch {
        continue;
      }
    }

    if (!candidate) return false;

    const latest = getStoreState();
    if (
      storeRuntime.playbackRequestToken !== capturedToken ||
      latest.currentTrack?.id !== failedTrack.id
    ) {
      return false;
    }

    storeRuntime.failedMirrorAttempts.add(candidate.id);

    const mirrorTrack: TrackItem = hydrateTrackWithCachedBpm({
      ...candidate,
      title: failedTrack.title || candidate.title,
      artist: failedTrack.artist || candidate.artist,
      coverUrl: failedTrack.coverUrl || candidate.coverUrl,
      album: failedTrack.album || candidate.album,
    });

    const queueIdx = latest.queue.findIndex((qt) => qt.id === failedTrack.id);
    if (queueIdx >= 0) {
      const updatedQueue = [...latest.queue];
      updatedQueue[queueIdx] = mirrorTrack;
      setStoreState({ queue: updatedQueue });
    }

    await getStoreState().playTrack(mirrorTrack, queueIdx >= 0 ? queueIdx : undefined);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function handleAudioPlaybackFailure(
  rawMessage: string,
  sourceReqToken?: number
): void {
  if (sourceReqToken !== undefined && sourceReqToken !== storeRuntime.playbackRequestToken) {
    return;
  }

  const normalizedRaw = (rawMessage || '').trim().toLowerCase();
  if (normalizedRaw === 'media_err_aborted') {
    return;
  }

  if (storeRuntime.trackSwitchDebouncer.isPending()) {
    return;
  }

  if (storeRuntime.lastHandledErrorToken === storeRuntime.playbackRequestToken) {
    setStoreState({ isPlaying: false, isBuffering: false });
    return;
  }
  storeRuntime.lastHandledErrorToken = storeRuntime.playbackRequestToken;

  if (storeRuntime.autoSkipTimer) {
    clearTimeout(storeRuntime.autoSkipTimer);
    storeRuntime.autoSkipTimer = null;
  }

  const state = getStoreState();
  const failedTrack = state.currentTrack;
  const capturedToken = storeRuntime.playbackRequestToken;
  const activeEl = audioEngine.activeAudioElement;
  const mediaErr = activeEl?.error;
  logger.warn('[PLAYER ERROR] Audio playback failed:', {
    trackId: failedTrack?.id || null,
    source: failedTrack?.source || null,
    rawMessage,
    mediaErrorCode: mediaErr?.code ?? null,
    mediaErrorMessage: mediaErr?.message || '',
    readyState: activeEl?.readyState ?? null,
    networkState: activeEl?.networkState ?? null,
    directMode: audioEngine.isDirectElementMode,
  });

  const isOfflineNow =
    (typeof navigator !== 'undefined' && !navigator.onLine) ||
    !state.isOnline ||
    (rawMessage || '').toLowerCase().includes('network_offline');
  const lowerMsg = (rawMessage || '').toLowerCase();
  const isNetworkOrTimeoutFailure =
    isOfflineNow ||
    lowerMsg.includes('offline') ||
    lowerMsg.includes('timeout') ||
    lowerMsg.includes('timed out') ||
    lowerMsg.includes('http_429') ||
    lowerMsg.includes('rate_limit') ||
    lowerMsg.includes('rate limit') ||
    lowerMsg.includes('429') ||
    lowerMsg.includes('http_503') ||
    lowerMsg.includes('server_overloaded') ||
    lowerMsg.includes('503') ||
    lowerMsg.includes('504') ||
    lowerMsg.includes('server busy') ||
    lowerMsg.includes('service unavailable') ||
    lowerMsg.includes('recovery exhausted') ||
    lowerMsg.includes('reconnect') ||
    lowerMsg.includes('network');

  // Instant offline fallback: never hang spinner or attempt online mirror search when offline
  if (isOfflineNow) {
    handleOfflineUncachedFallback(failedTrack, state.queue, state.queueIndex, true);
    return;
  }

  // On network timeout or 503 busy, do NOT trigger /api/music/search mirror fallback
  // or cascade auto-skip onto an already busy single-worker yt-dlp queue.
  if (isNetworkOrTimeoutFailure) {
    finalizeAudioPlaybackFailure(rawMessage, capturedToken, failedTrack, true);
    return;
  }

  const isEligibleForMirror = Boolean(
    failedTrack &&
      !isOfflineNow &&
      !isNetworkOrTimeoutFailure &&
      !failedTrack.isLocal &&
      failedTrack.source !== 'local' &&
      !failedTrack.hasStoredAudio &&
      !storeRuntime.isApplyingRemoteJamUpdate &&
      storeRuntime.consecutiveErrors < 3 &&
      !storeRuntime.failedMirrorAttempts.has(failedTrack.id) &&
      (failedTrack.artist || failedTrack.title)
  );

  if (isEligibleForMirror && failedTrack) {
    storeRuntime.failedMirrorAttempts.add(failedTrack.id);
    setStoreState({ isPlaying: false, isBuffering: true });
    void tryAutomaticYouTubeMirrorFallback(failedTrack, capturedToken).then((switched) => {
      if (!switched) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          const latest = getStoreState();
          handleOfflineUncachedFallback(failedTrack, latest.queue, latest.queueIndex, true);
          return;
        }
        finalizeAudioPlaybackFailure(rawMessage, capturedToken, failedTrack, false);
      }
    });
    return;
  }

  finalizeAudioPlaybackFailure(rawMessage, capturedToken, failedTrack, false);
}

async function resolvePlayableUrlForPreload(track: TrackItem): Promise<string | null> {
  try {
    const offlineDetails = await getOfflineAudioDetails(track.id);
    if (offlineDetails?.url) {
      return offlineDetails.url;
    }
  } catch {}

  if (!track.streamUrl) return null;
  if (isCatalogTrackRequiringResolve(track)) return null;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null;

  const isNodeBacked = isNodeBackedStreamTrack(track);
  const nodeStatus = getStoreState().streamNodeStatus;
  if (isNodeBacked && !isLocalOrigin() && nodeStatus === 'offline') {
    return null;
  }

  const resolved = resolveStreamUrl(track.streamUrl, {
    title: track.title,
    artist: track.artist,
  });
  return resolved || null;
}

export async function preloadStandbyDeckForNextTrack(): Promise<void> {
  if (storeRuntime.isStandbyPreloading) return;
  if (shouldSkipBackgroundPrefetch()) return;
  storeRuntime.isStandbyPreloading = true;
  const preloadGen = ++storeRuntime.standbyPreloadToken;
  try {
    const s = getStoreState();
    if (!s.isPlaying || s.repeatMode === 'one' || s.sleepTimerMode === 'end-of-track') {
      return;
    }

    let target = resolveUpcomingQueueTarget();
    if (
      !target &&
      s.autoRadio &&
      s.repeatMode === 'off' &&
      s.currentTrack &&
      s.queueIndex === s.queue.length - 1 &&
      !storeRuntime.isAutoRadioFetching &&
      (typeof navigator === 'undefined' || navigator.onLine)
    ) {
      await s.autoFillRadioQueue(s.currentTrack);
      if (preloadGen !== storeRuntime.standbyPreloadToken) return;
      target = resolveUpcomingQueueTarget();
    }

    if (!target || preloadGen !== storeRuntime.standbyPreloadToken) return;

    // On iOS Direct Playback (single <audio> element), standby deckB is disabled;
    // warm the upcoming track's YouTube stream URL on the server ~30s before track end
    // so TVHTML5 resolves and finishes its 3.5s edge activation before auto-advance.
    if (audioEngine.isDirectElementMode) {
      if (!isTrackLocallyAvailable(target.track, s.offlineTrackIds, s.autoOfflineIds)) {
        void prefetchTrackNow(target.track);
      }
      return;
    }

    const url = await resolvePlayableUrlForPreload(target.track);
    if (preloadGen !== storeRuntime.standbyPreloadToken) return;
    if (url) {
      await audioEngine.preloadNextURL(url);
      if (preloadGen !== storeRuntime.standbyPreloadToken) {
        audioEngine.clearStandbyDeck();
      }
    }
  } catch (err) {
    logger.debug('[PRELOAD STANDBY ERROR]', err);
  } finally {
    if (preloadGen === storeRuntime.standbyPreloadToken) {
      storeRuntime.isStandbyPreloading = false;
    }
  }
}
