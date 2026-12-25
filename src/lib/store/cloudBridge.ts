// ECHOLITH - Lazy Cloud & Social Module Bridge (Keeps Firebase SDK Out of Initial Bundle)
import { getPendingInviteCode } from '../accessClient';
import type {
  CloudPlaybackState,
  CloudProfileData,
  CloudSyncStatus,
} from '../cloudSync';
import { hasAuthRedirectPending, hasAuthSessionHint } from '../firebaseConfig';
import { PENDING_FRIEND_CODE_STORAGE_KEY } from '../friendDeepLink';
import { getLastSignedInUid } from '../storage';
import {
  PENDING_COLLAB_SESSION_KEY,
  PENDING_JAM_SESSION_KEY,
  readPendingSessionKey,
} from './helpers';

type FirebaseModule = typeof import('../firebase');
type CloudSyncModule = typeof import('../cloudSync');
type JamEngineModule = typeof import('../jamEngine');
type CollabPlaylistsModule = typeof import('../collabPlaylists');
type RemoteConnectModule = typeof import('../remoteConnect');
type ShareUtilsModule = typeof import('../shareUtils');

let loadedFirebase: FirebaseModule | null = null;
let firebasePromise: Promise<FirebaseModule> | null = null;

let loadedCloudSync: CloudSyncModule | null = null;
let cloudSyncPromise: Promise<CloudSyncModule> | null = null;
let cloudHooksBound = false;

let pendingStatusListener: ((status: CloudSyncStatus) => void) | null = null;
let pendingHandoffListener: ((state: CloudPlaybackState | null) => void) | null = null;
let pendingCloudHooks: {
  collectLocalState: () => CloudProfileData;
  applyCloudState: (data: CloudProfileData) => void;
} | null = null;

let loadedJamEngine: JamEngineModule | null = null;
let jamEnginePromise: Promise<JamEngineModule> | null = null;

let loadedCollabPlaylists: CollabPlaylistsModule | null = null;
let collabPlaylistsPromise: Promise<CollabPlaylistsModule> | null = null;

let loadedRemoteConnect: RemoteConnectModule | null = null;
let remoteConnectPromise: Promise<RemoteConnectModule> | null = null;

let loadedShareUtils: ShareUtilsModule | null = null;
let shareUtilsPromise: Promise<ShareUtilsModule> | null = null;

const LAST_ACTIVE_JAM_KEY = 'monolith_active_jam_room_id';

let firebaseAuthTrigger: (() => void) | null = null;
let pendingFirebaseAuthWireRequest = false;

export function registerFirebaseAuthTrigger(fn: () => void): void {
  firebaseAuthTrigger = fn;
  if (pendingFirebaseAuthWireRequest) {
    pendingFirebaseAuthWireRequest = false;
    fn();
  }
}

export function ensureFirebaseAuthWired(): void {
  if (firebaseAuthTrigger) {
    firebaseAuthTrigger();
  } else {
    pendingFirebaseAuthWireRequest = true;
  }
}

export function hasUrgentFirebaseBootSignal(): boolean {
  if (typeof window === 'undefined') return false;
  if (hasAuthRedirectPending()) return true;
  if (getPendingInviteCode()) return true;
  if (getLastActiveJamRoomIdSync()) return true;
  if (
    readPendingSessionKey(PENDING_JAM_SESSION_KEY) ||
    readPendingSessionKey(PENDING_COLLAB_SESSION_KEY) ||
    readPendingSessionKey(PENDING_FRIEND_CODE_STORAGE_KEY)
  ) {
    return true;
  }
  try {
    const params = new URLSearchParams(window.location.search);
    if (
      params.has('jam') ||
      params.has('collab') ||
      params.has('share') ||
      params.has('playlist') ||
      params.has('friend') ||
      params.has('invite')
    ) {
      return true;
    }
    if (window.location.hash.includes('share=')) {
      return true;
    }
  } catch {}
  return false;
}

/**
 * Returns true only when there is concrete evidence of an existing/prior session,
 * an in-flight OAuth redirect, or a cloud/social deep link (?jam=, ?collab=, ?share=, ?friend=, ?invite=).
 * Clean guests with no auth or deep-link signals skip downloading firebase/auth and firebase/firestore
 * until they explicitly interact with a cloud feature.
 */
export function hasFirebaseAuthBootSignal(): boolean {
  if (typeof window === 'undefined') return false;
  if (hasAuthSessionHint()) return true;
  if (getLastSignedInUid()) return true;
  return hasUrgentFirebaseBootSignal();
}

export function loadFirebaseModule(): Promise<FirebaseModule> {
  if (loadedFirebase) return Promise.resolve(loadedFirebase);
  if (!firebasePromise) {
    firebasePromise = import('../firebase').then((mod) => {
      loadedFirebase = mod;
      return mod;
    });
  }
  return firebasePromise;
}

function bindPendingCloudSyncListeners(mod: CloudSyncModule): void {
  if (cloudHooksBound) return;
  cloudHooksBound = true;
  if (pendingStatusListener) {
    mod.setCloudSyncStatusListener(pendingStatusListener);
  }
  if (pendingHandoffListener) {
    mod.setHandoffCandidateListener(pendingHandoffListener);
  }
  if (pendingCloudHooks) {
    mod.registerCloudSyncHooks(pendingCloudHooks);
  }
}

export function loadCloudSyncModule(): Promise<CloudSyncModule> {
  if (loadedCloudSync) {
    bindPendingCloudSyncListeners(loadedCloudSync);
    return Promise.resolve(loadedCloudSync);
  }
  if (!cloudSyncPromise) {
    cloudSyncPromise = import('../cloudSync').then((mod) => {
      loadedCloudSync = mod;
      bindPendingCloudSyncListeners(mod);
      return mod;
    });
  }
  return cloudSyncPromise;
}

export function setCloudSyncStatusListenerLazy(
  cb: (status: CloudSyncStatus) => void
): void {
  pendingStatusListener = cb;
  if (loadedCloudSync) {
    loadedCloudSync.setCloudSyncStatusListener(cb);
  }
}

export function setHandoffCandidateListenerLazy(
  cb: (state: CloudPlaybackState | null) => void
): void {
  pendingHandoffListener = cb;
  if (loadedCloudSync) {
    loadedCloudSync.setHandoffCandidateListener(cb);
  }
}

export function registerCloudSyncHooksLazy(hooks: {
  collectLocalState: () => CloudProfileData;
  applyCloudState: (data: CloudProfileData) => void;
}): void {
  pendingCloudHooks = hooks;
  if (loadedCloudSync) {
    loadedCloudSync.registerCloudSyncHooks(hooks);
  }
}

let deferredCloudSyncTimer: ReturnType<typeof setTimeout> | null = null;
let deferredCloudSyncIdleId: number | null = null;
let deferredCloudSyncRequest: {
  uid: string;
  options?: {
    expectGuestMigration?: boolean;
    onGuestMigrationSynced?: () => void;
  };
} | null = null;

function clearDeferredCloudSyncTimers(): void {
  if (deferredCloudSyncTimer !== null) {
    clearTimeout(deferredCloudSyncTimer);
    deferredCloudSyncTimer = null;
  }
  if (
    deferredCloudSyncIdleId !== null &&
    typeof window !== 'undefined' &&
    typeof window.cancelIdleCallback === 'function'
  ) {
    window.cancelIdleCallback(deferredCloudSyncIdleId);
    deferredCloudSyncIdleId = null;
  }
}

function startCloudSyncImmediately(
  uid: string,
  options?: {
    expectGuestMigration?: boolean;
    onGuestMigrationSynced?: () => void;
  }
): void {
  clearDeferredCloudSyncTimers();
  deferredCloudSyncRequest = null;
  if (loadedCloudSync) {
    bindPendingCloudSyncListeners(loadedCloudSync);
    loadedCloudSync.startCloudSync(uid, options);
    return;
  }
  void loadCloudSyncModule().then((mod) => {
    mod.startCloudSync(uid, options);
  });
}

function promoteDeferredCloudSyncIfPending(): void {
  if (!deferredCloudSyncRequest) return;
  const req = deferredCloudSyncRequest;
  startCloudSyncImmediately(req.uid, req.options);
}

export function startCloudSyncLazy(
  uid: string,
  options?: {
    expectGuestMigration?: boolean;
    onGuestMigrationSynced?: () => void;
    deferMs?: number;
  }
): void {
  const deferMs = options?.deferMs ?? 0;
  const syncOptions = {
    expectGuestMigration: options?.expectGuestMigration,
    onGuestMigrationSynced: options?.onGuestMigrationSynced,
  };

  if (deferMs <= 0 || typeof window === 'undefined') {
    startCloudSyncImmediately(uid, syncOptions);
    return;
  }

  clearDeferredCloudSyncTimers();
  deferredCloudSyncRequest = { uid, options: syncOptions };
  deferredCloudSyncTimer = setTimeout(() => {
    deferredCloudSyncTimer = null;
    const run = () => {
      deferredCloudSyncIdleId = null;
      if (deferredCloudSyncRequest?.uid !== uid) return;
      startCloudSyncImmediately(uid, syncOptions);
    };
    if (typeof window.requestIdleCallback === 'function') {
      deferredCloudSyncIdleId = window.requestIdleCallback(run, { timeout: 500 });
    } else {
      run();
    }
  }, deferMs);
}

export function stopCloudSyncLazy(): void {
  clearDeferredCloudSyncTimers();
  deferredCloudSyncRequest = null;
  if (loadedCloudSync) {
    loadedCloudSync.stopCloudSync();
  }
}

export function scheduleCloudSyncLazy(): void {
  promoteDeferredCloudSyncIfPending();
  if (loadedCloudSync) {
    loadedCloudSync.scheduleCloudSync();
  }
}

export function flushCloudSyncNowLazy(): Promise<boolean> {
  promoteDeferredCloudSyncIfPending();
  if (loadedCloudSync) {
    return loadedCloudSync.flushCloudSyncNow();
  }
  return Promise.resolve(false);
}

export function writePlaybackStateNowLazy(payload: CloudPlaybackState): void {
  promoteDeferredCloudSyncIfPending();
  if (loadedCloudSync) {
    loadedCloudSync.writePlaybackStateNow(payload);
    return;
  }
  void loadCloudSyncModule().then((mod) => {
    mod.writePlaybackStateNow(payload);
  });
}

export function loadJamEngineModule(): Promise<JamEngineModule> {
  if (loadedJamEngine) return Promise.resolve(loadedJamEngine);
  if (!jamEnginePromise) {
    jamEnginePromise = import('../jamEngine').then((mod) => {
      loadedJamEngine = mod;
      return mod;
    });
  }
  return jamEnginePromise;
}

export function getLoadedJamClientId(): string {
  return loadedJamEngine?.JAM_CLIENT_ID ?? '';
}

export function getLastActiveJamRoomIdSync(): string | null {
  if (loadedJamEngine) {
    return loadedJamEngine.getLastActiveJamRoomId();
  }
  if (typeof window === 'undefined') return null;
  try {
    const raw = (localStorage.getItem(LAST_ACTIVE_JAM_KEY) || '').trim();
    return raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

export function clearLastActiveJamRoomIdSync(): void {
  if (loadedJamEngine) {
    loadedJamEngine.clearLastActiveJamRoomId();
    return;
  }
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(LAST_ACTIVE_JAM_KEY);
  } catch {}
}

export function stopJamRoomListenersLazy(): void {
  if (loadedJamEngine) {
    loadedJamEngine.stopJamRoomListeners();
  }
}

export function loadCollabPlaylistsModule(): Promise<CollabPlaylistsModule> {
  if (loadedCollabPlaylists) return Promise.resolve(loadedCollabPlaylists);
  if (!collabPlaylistsPromise) {
    collabPlaylistsPromise = import('../collabPlaylists').then((mod) => {
      loadedCollabPlaylists = mod;
      return mod;
    });
  }
  return collabPlaylistsPromise;
}

export function stopCollabPlaylistsSubscriptionLazy(): void {
  if (loadedCollabPlaylists) {
    loadedCollabPlaylists.stopCollabPlaylistsSubscription();
  }
}

export function loadRemoteConnectModule(): Promise<RemoteConnectModule> {
  if (loadedRemoteConnect) return Promise.resolve(loadedRemoteConnect);
  if (!remoteConnectPromise) {
    remoteConnectPromise = import('../remoteConnect').then((mod) => {
      loadedRemoteConnect = mod;
      return mod;
    });
  }
  return remoteConnectPromise;
}

export function resetConnectPermissionStateLazy(): void {
  if (loadedRemoteConnect) {
    loadedRemoteConnect.resetConnectPermissionState();
  }
}

export function loadShareUtilsModule(): Promise<ShareUtilsModule> {
  if (loadedShareUtils) return Promise.resolve(loadedShareUtils);
  if (!shareUtilsPromise) {
    shareUtilsPromise = import('../shareUtils').then((mod) => {
      loadedShareUtils = mod;
      return mod;
    });
  }
  return shareUtilsPromise;
}
