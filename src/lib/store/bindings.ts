// ECHOLITH - Store Side-Effect Lifecycle Bindings (StreamNode, AudioEngine, CloudSync, Firebase Auth)
import type { StoreApi } from 'zustand';
import { clearScrobbleConfig } from '../scrobbler';
import {
  clearAccountSessionStorage,
  flushPendingStorageNow,
  getLastSignedInUid,
  getOrCreateDeviceId,
  hasGuestMigrationPending,
  isLegacyDemoTrack,
  isLegacyDemoTrackId,
  loadDeletedPlaylistIdsFromStorage,
  loadOnlineTracksFromStorage,
  loadPlaylistsFromStorage,
  loadSessionSnapshotFromStorage,
  saveDeletedPlaylistIdsToStorage,
  savePlaylistsToStorage,
  setLastSignedInUid,
} from '../storage';
import audioEngine, { type DSPPreset } from '../audioEngine';
import { generateSyntheticWaveform } from '../waveformUtils';
import { extractYtVideoId, loadTasteProfile, resetTasteProfile } from '../tasteEngine';
import {
  applyThemeToDocument,
  clearThemeFromStorage,
  DEFAULT_THEME_CONFIG,
  loadThemeFromStorage,
  normalizeThemeConfig,
} from '../themeEngine';
import {
  isFirebaseConfigured,
  markAuthRedirectPending,
  markAuthSessionHint,
} from '../firebaseConfig';
import {
  getPendingInviteCode,
  redeemInviteWithNode,
  setPendingInviteCode,
} from '../accessClient';
import type { CloudProfileData } from '../cloudSync';
import { isPlaylistTombstoned, normalizeDeletedPlaylistIds } from '../playlistTombstones';
import {
  initStreamNodeRouter,
  maybeRecheckStreamNodeOnResume,
  notifyBrowserOffline,
  subscribeStreamNode,
} from '../streamNode';
import { normalizePlaylistImportSource } from '../playlistSync';
import { formatFirestoreSocialError } from '../firestoreSocialUtils';
import {
  getLastActiveJamRoomIdSync,
  hasFirebaseAuthBootSignal,
  hasUrgentFirebaseBootSignal,
  loadCollabPlaylistsModule,
  loadFirebaseModule,
  loadJamEngineModule,
  registerCloudSyncHooksLazy,
  registerFirebaseAuthTrigger,
  resetConnectPermissionStateLazy,
  scheduleCloudSyncLazy,
  setCloudSyncStatusListenerLazy,
  setHandoffCandidateListenerLazy,
  startCloudSyncLazy,
  stopCloudSyncLazy,
  stopCollabPlaylistsSubscriptionLazy,
  stopJamRoomListenersLazy,
} from './cloudBridge';
import {
  applyLocaleToDocument,
  detectBrowserLocale,
  ensureLocaleLoaded,
  normalizeLocale,
  t,
} from '../i18n/core';
import type { MonolithState, MoodTag, Playlist, TrackItem } from './types';
import {
  formatAutoplayBlockedToast,
  hydrateTrackWithCachedBpm,
  PENDING_COLLAB_SESSION_KEY,
  PENDING_JAM_SESSION_KEY,
  readPendingSessionKey,
  writePendingSessionKey,
} from './helpers';
import {
  cancelErrorAutoSkip,
  checkSleepTimer,
  flushHandoffPlaybackNow,
  flushPulseListenBuffer,
  handleAudioPlaybackFailure,
  persistCurrentPlaybackSessionNow,
  preloadStandbyDeckForNextTrack,
  resolveUpcomingQueueTarget,
  storeRuntime,
} from './shared';

type SetStateFn = StoreApi<MonolithState>['setState'];
type GetStateFn = StoreApi<MonolithState>['getState'];

export function wireStreamNodeLifecycle(set: SetStateFn, get: GetStateFn): void {
  if (storeRuntime.isStreamNodeLifecycleWired) return;
  storeRuntime.isStreamNodeLifecycleWired = true;

  subscribeStreamNode((nodeState) => {
    const prevStatus = get().streamNodeStatus;
    const recoveredOnline = prevStatus === 'offline' && nodeState.status === 'online';
    const staleOfflineErr =
      recoveredOnline &&
      get().playbackError === t(get().locale, 'player.nodeOfflineError');

    set({
      streamNodeStatus: nodeState.status,
      streamNodeUrl: nodeState.activeUrl,
      firestoreNodeUrl: nodeState.firestoreUrl,
      customNodeUrl: nodeState.customUrl,
      ...(staleOfflineErr ? { playbackError: null } : {}),
    });

    if (recoveredOnline && !get().supportConfig) {
      void get().loadSupportConfig();
    }
  });

  initStreamNodeRouter();

  window.addEventListener('online', () => {
    set({ isOnline: true });
    void maybeRecheckStreamNodeOnResume('online');
  });

  window.addEventListener('offline', () => {
    set({ isOnline: false });
    notifyBrowserOffline();
  });

  window.addEventListener('focus', () => {
    if (typeof navigator === 'undefined' || navigator.onLine) {
      void maybeRecheckStreamNodeOnResume('focus');
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (
      document.visibilityState === 'visible' &&
      (typeof navigator === 'undefined' || navigator.onLine)
    ) {
      void maybeRecheckStreamNodeOnResume('visible');
    }
  });
}

export function wireAudioEngineCallbacks(set: SetStateFn, get: GetStateFn): void {
  const initialTelemetry = audioEngine.getStreamTelemetry();
  set({
    audioSampleRate: initialTelemetry.sampleRate,
    standbyReady: initialTelemetry.standbyReady,
  });

  audioEngine.setOnTelemetryChange(() => {
    const tel = audioEngine.getStreamTelemetry();
    set({
      audioSampleRate: tel.sampleRate,
      standbyReady: tel.standbyReady,
    });
  });

  audioEngine.setOnBufferingChange((buffering) => {
    set({ isBuffering: buffering });
  });

  audioEngine.setOnDurationChange((durationSec) => {
    get().updateCurrentTrackDuration(durationSec);
  });

  audioEngine.setOnBpmDetected((bpm) => {
    get().updateCurrentTrackBpm(bpm);
  });

  audioEngine.setOnError((msg) => {
    handleAudioPlaybackFailure(msg);
  });

  audioEngine.setOnAutoplayBlocked(() => {
    const s = get();
    set({
      isPlaying: false,
      isBuffering: false,
      ...(s.jamRoom ? { jamAutoplayBlocked: true } : {}),
    });
    if (!s.jamRoom && s.currentTrack?.title) {
      s.showPlaylistToast(formatAutoplayBlockedToast(s.locale, s.currentTrack.title));
    }
  });

  audioEngine.setOnUserSeek((timeSec) => {
    storeRuntime.lastSessionSaveAt = Date.now();
    persistCurrentPlaybackSessionNow();
    if (storeRuntime.isApplyingRemoteJamUpdate) return;
    const s = get();
    if (!s.jamRoom || !s.authUser) return;
    const isHost = s.jamRoom.hostUid === s.authUser.uid;
    if (!isHost && !s.jamRoom.allowGuestControl) return;
    const roomId = s.jamRoom.roomId;
    const targetSec = Math.max(0, timeSec);
    const playing = s.isPlaying;
    void loadJamEngineModule().then((jam) => {
      jam.scheduleJamSeekBroadcast(
        roomId,
        targetSec,
        playing,
        (err) => {
          set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
        }
      );
    });
  });

  audioEngine.setOnPreloadTrigger(() => {
    preloadStandbyDeckForNextTrack();
  });

  audioEngine.setOnGaplessTrigger(() => {
    const s = get();
    if (
      !s.isPlaying ||
      s.crossfadeDuration !== 0 ||
      s.repeatMode === 'one' ||
      s.sleepTimerMode === 'end-of-track'
    ) {
      audioEngine.resetTransitionTriggers();
      return;
    }
    const target = resolveUpcomingQueueTarget();
    if (target) {
      storeRuntime.pendingShufflePick = null;
      s.crossfadeToTrack(target.track, target.index, 'gapless');
    } else {
      audioEngine.resetTransitionTriggers();
    }
  });

  audioEngine.setOnCrossfadeTrigger(() => {
    const s = get();
    if (
      !s.isPlaying ||
      s.crossfadeDuration <= 0 ||
      s.repeatMode === 'one' ||
      s.sleepTimerMode === 'end-of-track'
    ) {
      audioEngine.resetTransitionTriggers();
      return;
    }
    const target = resolveUpcomingQueueTarget();
    if (target) {
      storeRuntime.pendingShufflePick = null;
      s.crossfadeToTrack(target.track, target.index, 'crossfade');
    } else {
      audioEngine.resetTransitionTriggers();
    }
  });
}

export function wireAuthAndCloudSyncSubscriptions(set: SetStateFn, get: GetStateFn): void {
  if (storeRuntime.isHydratedSubscriptionsWired) return;
  storeRuntime.isHydratedSubscriptionsWired = true;

  const isOnlineAtBoot = typeof navigator === 'undefined' || navigator.onLine !== false;
  set({ isOnline: isOnlineAtBoot });

  // Defer non-critical background probes after initial paint to protect FCP/LCP/TBT.
  // Audius host discovery runs lazily on demand inside directProviders when Audius fallback is actually used.
  if (isOnlineAtBoot) {
    setTimeout(() => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const runSupportProbe = () => {
        if (!get().supportConfig) {
          void get().loadSupportConfig();
        }
      };
      if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(runSupportProbe, { timeout: 1000 });
      } else {
        runSupportProbe();
      }
    }, 2000);
  }

  window.addEventListener('monolith-taste-updated', () => {
    scheduleCloudSyncLazy();
  });

  window.addEventListener('online', () => {
    set({ isOnline: true });
    void get().loadSupportConfig();
    const signedUid = get().authUser?.uid;
    if (signedUid) {
      startCloudSyncLazy(signedUid, {
        expectGuestMigration: hasGuestMigrationPending(),
        onGuestMigrationSynced: () => {
          get().showPlaylistToast(t(get().locale, 'auth.guestMergedToast'));
        },
      });
      void loadCollabPlaylistsModule().then((collab) => {
        if (get().authUser?.uid !== signedUid) return;
        collab.subscribeUserCollabPlaylists(
          signedUid,
          (docs) => set({ collabPlaylists: docs, collabError: null }),
          (errMsg) => set({ collabError: errMsg })
        );
      });
    }
  });

  window.addEventListener('beforeunload', () => {
    flushPulseListenBuffer(get().currentTrack);
    persistCurrentPlaybackSessionNow();
    flushHandoffPlaybackNow();
  });

  window.addEventListener('pagehide', () => {
    flushPulseListenBuffer(get().currentTrack);
    persistCurrentPlaybackSessionNow();
    flushHandoffPlaybackNow();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushPulseListenBuffer(get().currentTrack);
      persistCurrentPlaybackSessionNow();
      flushHandoffPlaybackNow();
    } else if (document.visibilityState === 'visible') {
      checkSleepTimer();
    }
  });

  setHandoffCandidateListenerLazy((remotePlayback) => {
    if (!remotePlayback?.track?.id) return;
    if (isLegacyDemoTrack(remotePlayback.track)) return;
    if (remotePlayback.deviceId === getOrCreateDeviceId()) return;
    const s = get();
    if (s.isPlaying) return;
    if (Date.now() - remotePlayback.updatedAt > 24 * 60 * 60 * 1000) return;
    if (remotePlayback.updatedAt <= s.handoffDismissedAt) return;
    if (remotePlayback.updatedAt <= storeRuntime.lastLocalPlaybackStartedAt) return;
    set({ handoffCandidate: remotePlayback });
  });

  setCloudSyncStatusListenerLazy((status) => {
    set({ cloudSyncStatus: status });
  });

  registerCloudSyncHooksLazy({
    collectLocalState: (): CloudProfileData => {
      const s = get();
      const mergedDeleted = normalizeDeletedPlaylistIds({
        ...loadDeletedPlaylistIdsFromStorage(),
        ...s.deletedPlaylistIds,
      });
      const sourcePlaylists = (
        s.playlists.length > 0
          ? s.playlists.map((pl) => {
              const cleanSource = normalizePlaylistImportSource(pl.importSource);
              return {
                id: pl.id,
                name: pl.name,
                ...(pl.description ? { description: pl.description } : {}),
                ...(pl.coverUrl ? { coverUrl: pl.coverUrl } : {}),
                ...(pl.collabPlaylistId ? { collabPlaylistId: pl.collabPlaylistId } : {}),
                ...(cleanSource ? { importSource: cleanSource } : {}),
                ...(pl.createdAt ? { createdAt: pl.createdAt } : {}),
                ...(pl.updatedAt
                  ? { updatedAt: pl.updatedAt }
                  : pl.createdAt
                  ? { updatedAt: pl.createdAt }
                  : {}),
                trackIds: pl.tracks.map((tr) => tr.id),
              };
            })
          : loadPlaylistsFromStorage().map((pl) => {
              const cleanSource = normalizePlaylistImportSource(pl.importSource);
              return {
                id: pl.id,
                name: pl.name,
                ...(pl.description ? { description: pl.description } : {}),
                ...(pl.coverUrl ? { coverUrl: pl.coverUrl } : {}),
                ...(pl.collabPlaylistId ? { collabPlaylistId: pl.collabPlaylistId } : {}),
                ...(cleanSource ? { importSource: cleanSource } : {}),
                ...(pl.createdAt ? { createdAt: pl.createdAt } : {}),
                ...(pl.updatedAt
                  ? { updatedAt: pl.updatedAt }
                  : pl.createdAt
                  ? { updatedAt: pl.createdAt }
                  : {}),
                trackIds: pl.trackIds || [],
              };
            })
      ).filter((pl) => !isPlaylistTombstoned(pl, mergedDeleted));
      return {
        likedIds: s.likedIds,
        playlists: sourcePlaylists,
        deletedPlaylistIds: mergedDeleted,
        savedOnlineTracks: loadOnlineTracksFromStorage().map((item) => {
          const copy = { ...item };
          delete copy.waveform;
          return copy;
        }),
        customDspPresets: s.customDSPPresets,
        followedArtists: s.followedArtists,
        friendUids: s.friendUids,
        tasteProfile: loadTasteProfile(),
        dspPreset: s.dspPreset,
        eqGains: s.eqGains,
        crossfadeDuration: s.crossfadeDuration,
        autoRadio: s.autoRadio,
        autoGain: s.autoGain,
        preservesPitch: s.preservesPitch,
        audioQuality: s.audioQuality,
        autoCacheLikesWifi: s.autoCacheLikesWifi,
        tasteOnboardingDone: s.tasteOnboardingDone,
        shareActivityPublicly: s.shareActivityPublicly,
        themeConfig: s.themeConfig,
        locale: s.locale,
        hiddenSystemPlaylistIds: s.hiddenSystemPlaylistIds,
      };
    },
    applyCloudState: (cloudData: CloudProfileData) => {
      const currentLib = get().library.filter((tr) => !isLegacyDemoTrack(tr));
      const libMap = new Map<string, TrackItem>();
      currentLib.forEach((tr) => libMap.set(tr.id, tr));

      for (const so of cloudData.savedOnlineTracks || []) {
        if (so?.id && !isLegacyDemoTrack(so) && !libMap.has(so.id)) {
          libMap.set(
            so.id,
            hydrateTrackWithCachedBpm({
              ...so,
              tags: (so.tags || ['online']) as MoodTag[],
              waveform: generateSyntheticWaveform(so.id, 100),
            })
          );
        }
      }

      const updatedLibrary = Array.from(libMap.values());
      const existingPlaylistsMap = new Map<string, Playlist>();
      get().playlists.forEach((p) => existingPlaylistsMap.set(p.id, p));
      const mergedDeleted = normalizeDeletedPlaylistIds(cloudData.deletedPlaylistIds);

      const rebuiltPlaylists: Playlist[] = (cloudData.playlists || [])
        .filter((cp) => cp?.id && !isPlaylistTombstoned(cp, mergedDeleted))
        .map((cp) => {
          const oldPl = existingPlaylistsMap.get(cp.id);
          const resolvedTracks = (cp.trackIds || [])
            .filter((tid) => !isLegacyDemoTrackId(tid))
            .map(
              (tid) =>
                libMap.get(tid) || oldPl?.tracks.find((ot) => ot.id === tid) || null
            )
            .filter((tr): tr is TrackItem => Boolean(tr));
          const cleanImportSource = normalizePlaylistImportSource(cp.importSource);
          return {
            id: cp.id,
            name: cp.name,
            ...(cp.description !== undefined
              ? { description: cp.description }
              : oldPl?.description
              ? { description: oldPl.description }
              : {}),
            ...(cp.coverUrl !== undefined
              ? { coverUrl: cp.coverUrl }
              : oldPl?.coverUrl
              ? { coverUrl: oldPl.coverUrl }
              : {}),
            ...(cp.collabPlaylistId !== undefined
              ? { collabPlaylistId: cp.collabPlaylistId }
              : oldPl?.collabPlaylistId
              ? { collabPlaylistId: oldPl.collabPlaylistId }
              : {}),
            ...(cleanImportSource ? { importSource: cleanImportSource } : {}),
            ...(cp.createdAt
              ? { createdAt: cp.createdAt }
              : oldPl?.createdAt
              ? { createdAt: oldPl.createdAt }
              : {}),
            ...(cp.updatedAt
              ? { updatedAt: cp.updatedAt }
              : cp.createdAt
              ? { updatedAt: cp.createdAt }
              : oldPl?.updatedAt
              ? { updatedAt: oldPl.updatedAt }
              : {}),
            tracks: resolvedTracks,
          };
        });

      const cleanLikedIds: Record<string, boolean> = {};
      for (const [id, liked] of Object.entries(cloudData.likedIds || {})) {
        if (liked && !isLegacyDemoTrackId(id)) cleanLikedIds[id] = true;
      }

      savePlaylistsToStorage(rebuiltPlaylists, { immediate: true });
      saveDeletedPlaylistIdsToStorage(mergedDeleted);
      flushPendingStorageNow();

      const cloudDislikedSet = new Set(
        Array.isArray(cloudData.tasteProfile?.dislikedIds)
          ? cloudData.tasteProfile.dislikedIds
          : Object.keys(cloudData.tasteProfile?.dislikedIds || {})
      );

      const resolvedTheme = normalizeThemeConfig(
        cloudData.themeConfig || loadThemeFromStorage()
      );
      const resolvedLocale = normalizeLocale(
        cloudData.locale || get().locale || detectBrowserLocale()
      );
      const resolvedHiddenSystem = Array.isArray(cloudData.hiddenSystemPlaylistIds)
        ? Array.from(
            new Set(
              cloudData.hiddenSystemPlaylistIds.filter(
                (id): id is string => typeof id === 'string' && id.trim().length > 0
              )
            )
          )
        : [];

      set((s) => ({
        likedIds: cleanLikedIds,
        library: updatedLibrary,
        playlists: rebuiltPlaylists,
        deletedPlaylistIds: mergedDeleted,
        followedArtists: Array.isArray(cloudData.followedArtists)
          ? cloudData.followedArtists
          : s.followedArtists,
        friendUids: Array.isArray(cloudData.friendUids)
          ? cloudData.friendUids
          : s.friendUids,
        hiddenSystemPlaylistIds: resolvedHiddenSystem,
        customDSPPresets: cloudData.customDspPresets || [],
        dspPreset: (cloudData.dspPreset as DSPPreset) || 'original',
        eqGains: cloudData.eqGains || [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        crossfadeDuration: Math.max(0, Math.min(8, cloudData.crossfadeDuration ?? 0)),
        autoRadio: cloudData.autoRadio ?? true,
        autoGain: cloudData.autoGain ?? false,
        preservesPitch: cloudData.preservesPitch ?? true,
        audioQuality: cloudData.audioQuality === 'saver' ? 'saver' : 'high',
        autoCacheLikesWifi: Boolean(cloudData.autoCacheLikesWifi),
        tasteOnboardingDone: Boolean(
          cloudData.tasteOnboardingDone ||
            Object.values(cleanLikedIds).some(Boolean) ||
            rebuiltPlaylists.length > 0 ||
            (cloudData.followedArtists?.length || 0) > 0 ||
            s.tasteOnboardingDone
        ),
        shareActivityPublicly: cloudData.shareActivityPublicly ?? true,
        themeConfig: resolvedTheme,
        locale: resolvedLocale,
        forYouStale: true,
        forYouTracks: s.forYouTracks.filter((tr) => {
          const cid = extractYtVideoId(tr.id, tr.source) || tr.id;
          return !cloudDislikedSet.has(cid) && !cloudDislikedSet.has(tr.id);
        }),
      }));

      applyThemeToDocument(
        resolvedTheme,
        resolvedTheme.adaptiveCover ? get().dynamicCoverColors : null
      );
      applyLocaleToDocument(resolvedLocale);
      if (resolvedLocale !== 'en') {
        void ensureLocaleLoaded(resolvedLocale);
      }

      audioEngine.setCrossfadeDuration(Math.max(0, Math.min(8, cloudData.crossfadeDuration ?? 0)));
      audioEngine.setAutoGain(cloudData.autoGain ?? false);
      audioEngine.setPreservesPitch(cloudData.preservesPitch ?? true);
      if (cloudData.dspPreset) {
        audioEngine.applyDSPPreset(cloudData.dspPreset as DSPPreset);
      }
      if (cloudData.eqGains && cloudData.eqGains.length === 10) {
        cloudData.eqGains.forEach((g, i) => audioEngine.setEQBand(i, g));
      }
    },
  });

  const resetAccountSessionInStore = () => {
    storeRuntime.accountSessionGeneration += 1;
    storeRuntime.activePlaylistSyncAbort?.abort();
    storeRuntime.activePlaylistSyncAbort = null;
    storeRuntime.activePlaylistSyncId = null;
    storeRuntime.deferredAutoSyncIds.clear();
    cancelErrorAutoSkip(true);
    const activeJam = get().jamRoom;
    const activeUid = get().authUser?.uid;
    if (activeJam && activeUid) {
      void loadJamEngineModule()
        .then((jam) => jam.leaveJamRoomSession(activeJam.roomId, activeUid))
        .catch(() => {});
    } else {
      stopJamRoomListenersLazy();
    }
    stopCollabPlaylistsSubscriptionLazy();
    get().cancelSleepTimer();
    clearAccountSessionStorage();
    clearScrobbleConfig();
    resetConnectPermissionStateLazy();
    clearThemeFromStorage();
    resetTasteProfile(true);
    const defaultTheme = { ...DEFAULT_THEME_CONFIG };
    applyThemeToDocument(defaultTheme, null);
    audioEngine.applyDSPPreset('original');
    audioEngine.setAutoGain(false);
    audioEngine.setPreservesPitch(true);
    audioEngine.setCrossfadeDuration(0);
    audioEngine.setAutoDjEnabled(false);
    audioEngine.setVocalCut(false);
    audioEngine.clearAbLoop();
    set((s) => ({
      likedIds: {},
      playlists: [],
      deletedPlaylistIds: {},
      syncingPlaylistIds: [],
      followedArtists: [],
      friendUids: [],
      incomingFriendRequests: [],
      pendingFriendCode: null,
      audioQuality: 'high',
      autoCacheLikesWifi: false,
      tasteOnboardingDone: true,
      shareActivityPublicly: true,
      isFriendsModalOpen: false,
      activeFriendUid: null,
      supporterTier: 'none',
      isSupportModalOpen: false,
      isScrobbleModalOpen: false,
      connectDevices: [],
      remoteTargetDeviceId: null,
      hiddenSystemPlaylistIds: [],
      library: s.library.filter((tr) => tr.isLocal || tr.source === 'local'),
      history: [],
      customDSPPresets: [],
      dspPreset: 'original',
      eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      playbackRate: 1,
      reverbWet: 0,
      is8D: false,
      autoGain: false,
      preservesPitch: true,
      crossfadeDuration: 0,
      autoDjEnabled: false,
      vocalCutEnabled: false,
      loopA: null,
      loopB: null,
      isAbLoopActive: false,
      isCarModeOpen: false,
      edgeModeOpen: false,
      themeConfig: defaultTheme,
      dynamicCoverColors: null,
      isThemeStudioOpen: false,
      isPulseModalOpen: false,
      isShortcutsModalOpen: false,
      isGuideModalOpen: false,
      guideTopicId: null,
      isAdminModalOpen: false,
      isShareCardModalOpen: false,
      shareCardLinesSnapshot: null,
      incomingSharedPlaylist: null,
      isJamModalOpen: Boolean(readPendingSessionKey(PENDING_JAM_SESSION_KEY)),
      jamRoom: null,
      jamError: null,
      jamAutoplayBlocked: false,
      pendingJamRoomId: readPendingSessionKey(PENDING_JAM_SESSION_KEY),
      rejoinableJamRoom: null,
      collabPlaylists: [],
      collabError: null,
      incomingCollabPlaylist: s.incomingCollabPlaylist,
      pendingCollabId: readPendingSessionKey(PENDING_COLLAB_SESSION_KEY),
      artistTarget: null,
      albumTargetId: null,
      entityHistory: [],
      activePage: readPendingSessionKey(PENDING_COLLAB_SESSION_KEY)
        ? 'playlists'
        : s.activePage === 'artist' || s.activePage === 'album'
        ? 'discover'
        : s.activePage,
      handoffCandidate: null,
      handoffDismissedAt: 0,
      activeAudioMeta: null,
      forYouTracks: [],
      forYouBasedOn: [],
      forYouColdStart: true,
      forYouStale: true,
      forYouSignalsSinceFetch: 0,
    }));
  };

  const detectedPendingInvite = getPendingInviteCode();
  if (detectedPendingInvite) {
    set({ pendingInviteCode: detectedPendingInvite });
  }

  if (isFirebaseConfigured) {
    let deferredCollabTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelDeferredCollabSub = () => {
      if (deferredCollabTimer !== null) {
        clearTimeout(deferredCollabTimer);
        deferredCollabTimer = null;
      }
    };

    const applyAuthenticatedUserToStore = (user: {
      uid: string;
      email: string | null;
      displayName: string | null;
      photoURL: string | null;
    }) => {
      if (get().authUser?.uid === user.uid) return;
      const previousUid = get().authUser?.uid || getLastSignedInUid();
      const wasGuestSession = !previousUid;
      const isExistingSessionRestore = Boolean(previousUid && previousUid === user.uid);

      flushPendingStorageNow();
      cancelDeferredCollabSub();

      // Isolate accounts strictly on direct user switch before loading new user's Firestore doc
      if (previousUid && previousUid !== user.uid) {
        stopCloudSyncLazy();
        resetAccountSessionInStore();
      } else {
        resetConnectPermissionStateLazy();
      }

      const preSignIn = get();
      const hasLocalGuestData =
        hasGuestMigrationPending() ||
        Object.values(preSignIn.likedIds).some(Boolean) ||
        preSignIn.playlists.length > 0 ||
        loadPlaylistsFromStorage().length > 0 ||
        preSignIn.followedArtists.length > 0 ||
        loadOnlineTracksFromStorage().length > 0 ||
        preSignIn.customDSPPresets.length > 0;
      const expectGuestMigration = wasGuestSession && hasLocalGuestData;

      setLastSignedInUid(user.uid);
      markAuthSessionHint(true);
      markAuthRedirectPending(false);
      set({
        authUser: {
          uid: user.uid,
          email: user.email,
          displayName: user.displayName,
          photoURL: user.photoURL,
        },
        authRestrictedError: null,
        isAuthModalOpen: false,
        pendingInviteCode: getPendingInviteCode(),
      });
      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (onlineNow) {
        // Defer heavy Firestore Listen/channel subscriptions on returning-session cold start
        // so cached local library renders first without blocking FCP/LCP/TBT.
        const cloudDeferMs = isExistingSessionRestore && !expectGuestMigration ? 1000 : 0;
        startCloudSyncLazy(user.uid, {
          expectGuestMigration,
          deferMs: cloudDeferMs,
          onGuestMigrationSynced: () => {
            get().showPlaylistToast(t(get().locale, 'auth.guestMergedToast'));
          },
        });
        void get().loadSupportConfig();
        const startCollabSub = () => {
          if (get().authUser?.uid !== user.uid) return;
          void loadCollabPlaylistsModule().then((collab) => {
            if (get().authUser?.uid !== user.uid) return;
            collab.subscribeUserCollabPlaylists(
              user.uid,
              (docs) => set({ collabPlaylists: docs, collabError: null }),
              (errMsg) => set({ collabError: errMsg })
            );
          });
        };
        if (cloudDeferMs > 0) {
          deferredCollabTimer = setTimeout(() => {
            deferredCollabTimer = null;
            startCollabSub();
          }, cloudDeferMs);
        } else {
          startCollabSub();
        }
      }

      if (
        !storeRuntime.hasDirectShareLaunchParam &&
        !get().isPlaying &&
        !audioEngine.hasActiveSource() &&
        (!get().currentTrack || storeRuntime.lastLocalPlaybackStartedAt === 0) &&
        loadSessionSnapshotFromStorage(user.uid)?.track?.id
      ) {
        if (get().currentTrack) {
          set({ currentTrack: null });
        }
        get().restoreLastSession();
      }

      if (onlineNow) {
        const pendingInvite = get().pendingInviteCode || getPendingInviteCode();
        if (pendingInvite && user.email) {
          void redeemInviteWithNode(pendingInvite, user.email).then((res) => {
            if (res.ok) {
              setPendingInviteCode(null);
              set({ pendingInviteCode: null });
            }
          });
        }

        const queuedJamCode =
          get().pendingJamRoomId || readPendingSessionKey(PENDING_JAM_SESSION_KEY);
        if (queuedJamCode) {
          writePendingSessionKey(PENDING_JAM_SESSION_KEY, null);
          set({ pendingJamRoomId: null, isJamModalOpen: true, jamError: null });
          void get().joinJamRoom(queuedJamCode);
        } else if (!get().jamRoom) {
          const lastSessionJamId = getLastActiveJamRoomIdSync();
          if (lastSessionJamId) {
            void loadJamEngineModule()
              .then((jam) => jam.checkJamRoomStillActive(lastSessionJamId))
              .then((info) => {
                if (info && !get().jamRoom && get().authUser?.uid === user.uid) {
                  set({ rejoinableJamRoom: info });
                }
              })
              .catch(() => {});
          }
        }

        const queuedCollabId =
          get().pendingCollabId || readPendingSessionKey(PENDING_COLLAB_SESSION_KEY);
        if (queuedCollabId) {
          set({ activePage: 'playlists', pendingCollabId: queuedCollabId, collabError: null });
          if (!get().incomingCollabPlaylist) {
            void loadCollabPlaylistsModule()
              .then((collab) => collab.fetchCollabPlaylistPreview(queuedCollabId))
              .then((preview) => {
                if (preview) {
                  set({ incomingCollabPlaylist: preview });
                  if (preview.memberUids.includes(user.uid)) {
                    const linkedPl = get().playlists.find(
                      (p) => p.collabPlaylistId === preview.id
                    );
                    const openId = linkedPl?.id || preview.id;
                    try {
                      window.sessionStorage.setItem('monolith_open_playlist_id', openId);
                    } catch {}
                    window.dispatchEvent(
                      new CustomEvent('monolith-open-playlist', { detail: openId })
                    );
                  }
                } else {
                  writePendingSessionKey(PENDING_COLLAB_SESSION_KEY, null);
                  set({
                    pendingCollabId: null,
                    collabError: 'Collaborative playlist not found or sharing was closed.',
                  });
                }
              })
              .catch((err) => {
                set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
              });
          }
        }
      }
    };

    let firebaseAuthStarted = false;
    let deferredAuthTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelDeferredAuthBoot = () => {
      if (deferredAuthTimer !== null) {
        clearTimeout(deferredAuthTimer);
        deferredAuthTimer = null;
      }
    };

    const startFirebaseAuthWiring = () => {
      cancelDeferredAuthBoot();
      if (firebaseAuthStarted) return;
      firebaseAuthStarted = true;

      void loadFirebaseModule().then((fb) => {
        // Never stall offline startup waiting for OAuth redirect results
        if (typeof navigator === 'undefined' || navigator.onLine) {
          fb.consumeGoogleRedirectResult().then((outcome) => {
            if (outcome.error) {
              set({
                authRestrictedError: outcome.error,
                isAuthModalOpen: true,
              });
              return;
            }
            if (outcome.user) {
              applyAuthenticatedUserToStore(outcome.user);
            }
          });
        }

        fb.subscribeToAuthChanges((user, restrictedError) => {
          const previousUid = get().authUser?.uid || getLastSignedInUid();

          if (restrictedError) {
            cancelDeferredCollabSub();
            markAuthSessionHint(false);
            markAuthRedirectPending(false);
            stopCloudSyncLazy();
            if (previousUid) {
              resetAccountSessionInStore();
            }
            set({
              authUser: null,
              authRestrictedError: restrictedError,
              isAuthModalOpen: true,
            });
            return;
          }

          if (user) {
            applyAuthenticatedUserToStore(user);
          } else {
            cancelDeferredCollabSub();
            markAuthSessionHint(false);
            markAuthRedirectPending(false);
            stopCloudSyncLazy();
            stopJamRoomListenersLazy();
            stopCollabPlaylistsSubscriptionLazy();
            resetConnectPermissionStateLazy();
            if (previousUid) {
              resetAccountSessionInStore();
            }
            set({ authUser: null, jamRoom: null, collabPlaylists: [] });
          }
        });
      });
    };

    registerFirebaseAuthTrigger(startFirebaseAuthWiring);
    if (hasUrgentFirebaseBootSignal()) {
      startFirebaseAuthWiring();
    } else if (hasFirebaseAuthBootSignal()) {
      deferredAuthTimer = setTimeout(() => {
        deferredAuthTimer = null;
        if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
          window.requestIdleCallback(() => startFirebaseAuthWiring(), { timeout: 500 });
        } else {
          startFirebaseAuthWiring();
        }
      }, 900);
    }
  }
}
