// MONOLITH — Client Activity & Listening Usage Tracker (Foreground + Background Playback)
'use client';

import { useEffect } from 'react';
import { getPlaybackStartPriorityRemainingMs, useMonolithStore } from './store';
import { isCapacitor, isDesktopApp } from './platform';
import {
  awaitStreamNodeResolution,
  getStreamNodeSnapshot,
  isLocalOrigin,
  resolveApiUrl,
} from './streamNode';

export type ClientUsagePlatform = 'web' | 'mobile' | 'desktop';

const FLUSH_INTERVAL_MS = 35_000;
const INITIAL_PING_DELAY_MS = 4_000;
const TRACK_COMPLETION_THRESHOLD_SEC = 20;
const MAX_PENDING_SEC_BUFFER = 120;
const MAX_PENDING_TRACKS_BUFFER = 5;
const TOKEN_REFRESH_TTL_MS = 45 * 60_000;

let heartbeatRequestInFlight = false;

async function fetchCurrentFirebaseIdToken(): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  try {
    const { auth } = await import('./firebase');
    const user = auth?.currentUser;
    if (!user) return null;
    const token = await user.getIdToken();
    return token || null;
  } catch {
    return null;
  }
}

export function detectClientUsagePlatform(): ClientUsagePlatform {
  if (isDesktopApp()) return 'desktop';
  if (isCapacitor()) return 'mobile';
  return 'web';
}

function canReachNodeSynchronously(): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return false;
  if (isLocalOrigin()) return true;
  const snap = getStreamNodeSnapshot();
  return snap.status === 'online' && Boolean(snap.activeUrl);
}

/**
 * Mounts once at the root app shell to send lightweight anonymized activity and
 * playback listening heartbeats to the user's active Stream Node when signed in.
 */
export function useUsageTracker(): void {
  useEffect(() => {
    if (typeof window === 'undefined') return;

    let disposed = false;
    let flushing = false;
    let currentEmail: string | null = null;
    let currentDisplayName: string | undefined;
    let currentPhotoUrl: string | undefined;
    let cachedIdToken: string | null = null;
    let cachedIdTokenAt = 0;

    let pendingActiveSec = 0;
    let pendingListeningSec = 0;
    let pendingTracks = 0;
    let pendingNewSession = false;

    let isAppForeground =
      typeof document === 'undefined' ? true : document.visibilityState === 'visible';
    let lastTickMs = Date.now();

    let trackedTrackId: string | null = null;
    let trackedTrackPlaySec = 0;
    let trackedTrackCounted = false;

    let initialPingTimer: ReturnType<typeof setTimeout> | null = null;
    let removeCapacitorListener: (() => void) | null = null;

    const resetBuffers = () => {
      pendingActiveSec = 0;
      pendingListeningSec = 0;
      pendingTracks = 0;
      pendingNewSession = false;
      trackedTrackPlaySec = 0;
      trackedTrackCounted = false;
    };

    const scheduleInitialPing = () => {
      if (initialPingTimer) clearTimeout(initialPingTimer);
      initialPingTimer = setTimeout(() => {
        initialPingTimer = null;
        if (!disposed) {
          void flush(false, true);
        }
      }, INITIAL_PING_DELAY_MS);
    };

    const flush = async (useKeepalive = false, allowZeroDelta = false) => {
      if (disposed || !currentEmail) return;
      // Strict overlap protection: never send a new heartbeat while the previous one is still in flight
      if (heartbeatRequestInFlight || flushing) return;
      // Avoid competing with track startup during the 3000ms playback CPU priority window
      if (!useKeepalive && getPlaybackStartPriorityRemainingMs() > 0) return;

      const hasDelta =
        pendingActiveSec > 0 ||
        pendingListeningSec > 0 ||
        pendingTracks > 0 ||
        pendingNewSession;

      if (!hasDelta && !allowZeroDelta) return;

      heartbeatRequestInFlight = true;
      flushing = true;

      try {
        if (useKeepalive) {
          if (!canReachNodeSynchronously()) return;
        } else {
          if (typeof navigator !== 'undefined' && !navigator.onLine) return;
          let reachable = canReachNodeSynchronously();
          if (!reachable && !isLocalOrigin() && getStreamNodeSnapshot().status === 'checking') {
            const resolved = await awaitStreamNodeResolution(2500);
            if (disposed || !currentEmail) return;
            reachable = resolved.status === 'online' && Boolean(resolved.activeUrl);
          }
          if (!reachable) return;
        }

        const targetEmail = currentEmail;
        let authToken = cachedIdToken;
        if (!useKeepalive && (!authToken || Date.now() - cachedIdTokenAt > TOKEN_REFRESH_TTL_MS)) {
          authToken = await fetchCurrentFirebaseIdToken();
          if (disposed || currentEmail !== targetEmail) return;
          if (authToken) {
            cachedIdToken = authToken;
            cachedIdTokenAt = Date.now();
          }
        }
        if (!authToken) {
          return;
        }

        const snapshotActive = Math.min(MAX_PENDING_SEC_BUFFER, Math.round(pendingActiveSec));
        const snapshotListening = Math.min(MAX_PENDING_SEC_BUFFER, Math.round(pendingListeningSec));
        const snapshotTracks = Math.min(MAX_PENDING_TRACKS_BUFFER, Math.round(pendingTracks));
        const snapshotNewSession = pendingNewSession;

        if (!snapshotActive && !snapshotListening && !snapshotTracks && !snapshotNewSession && !allowZeroDelta) {
          return;
        }

        pendingActiveSec = Math.max(0, pendingActiveSec - snapshotActive);
        pendingListeningSec = Math.max(0, pendingListeningSec - snapshotListening);
        pendingTracks = Math.max(0, pendingTracks - snapshotTracks);
        pendingNewSession = false;

        const body = JSON.stringify({
          email: targetEmail,
          ...(currentDisplayName ? { displayName: currentDisplayName } : {}),
          ...(currentPhotoUrl ? { photoUrl: currentPhotoUrl } : {}),
          deltaActiveSec: snapshotActive,
          deltaListeningSec: snapshotListening,
          tracksDelta: snapshotTracks,
          platform: detectClientUsagePlatform(),
          newSession: snapshotNewSession,
        });

        const restoreOnTransientFailure = () => {
          if (disposed || currentEmail !== targetEmail) return;
          pendingActiveSec = Math.min(MAX_PENDING_SEC_BUFFER, pendingActiveSec + snapshotActive);
          pendingListeningSec = Math.min(
            MAX_PENDING_SEC_BUFFER,
            pendingListeningSec + snapshotListening
          );
          pendingTracks = Math.min(MAX_PENDING_TRACKS_BUFFER, pendingTracks + snapshotTracks);
          if (snapshotNewSession) {
            pendingNewSession = true;
          }
        };

        const url = resolveApiUrl('/api/usage/heartbeat');

        try {
          const res = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${authToken}`,
            },
            body,
            keepalive: useKeepalive,
          });
          if (res.status === 401) {
            cachedIdToken = null;
            cachedIdTokenAt = 0;
            restoreOnTransientFailure();
          } else if (!res.ok && res.status !== 400 && res.status !== 403) {
            restoreOnTransientFailure();
          }
        } catch {
          restoreOnTransientFailure();
        }
      } finally {
        heartbeatRequestInFlight = false;
        flushing = false;
      }
    };

    let tickInterval: ReturnType<typeof setInterval> | null = null;
    let flushInterval: ReturnType<typeof setInterval> | null = null;

    const stopTimers = () => {
      if (tickInterval) {
        clearInterval(tickInterval);
        tickInterval = null;
      }
      if (flushInterval) {
        clearInterval(flushInterval);
        flushInterval = null;
      }
    };

    const startTimers = () => {
      if (!tickInterval) {
        lastTickMs = Date.now();
        tickInterval = setInterval(() => {
          const now = Date.now();
          const rawElapsedSec = Math.round((now - lastTickMs) / 1000);
          lastTickMs = now;
          const elapsedSec = Math.min(10, Math.max(0, rawElapsedSec));

          if (!currentEmail || elapsedSec <= 0) return;

          const state = useMonolithStore.getState();
          const foregroundVisible = isCapacitor()
            ? isAppForeground
            : typeof document === 'undefined'
            ? true
            : document.visibilityState === 'visible';

          if (foregroundVisible) {
            pendingActiveSec = Math.min(MAX_PENDING_SEC_BUFFER, pendingActiveSec + elapsedSec);
          }

          if (state.isPlaying) {
            pendingListeningSec = Math.min(
              MAX_PENDING_SEC_BUFFER,
              pendingListeningSec + elapsedSec
            );
            if (trackedTrackId && trackedTrackId === state.currentTrack?.id) {
              trackedTrackPlaySec += elapsedSec;
              if (!trackedTrackCounted && trackedTrackPlaySec >= TRACK_COMPLETION_THRESHOLD_SEC) {
                trackedTrackCounted = true;
                pendingTracks = Math.min(MAX_PENDING_TRACKS_BUFFER, pendingTracks + 1);
              }
            }
          }
        }, 1000);
      }

      if (!flushInterval) {
        flushInterval = setInterval(() => {
          if (!currentEmail) return;
          const state = useMonolithStore.getState();
          const foregroundVisible = isCapacitor()
            ? isAppForeground
            : typeof document === 'undefined'
            ? true
            : document.visibilityState === 'visible';
          // Avoid sending empty zero-delta heartbeat pings when tab is hidden and nothing is playing
          const allowZeroDelta = foregroundVisible || state.isPlaying;
          void flush(false, allowZeroDelta);
        }, FLUSH_INTERVAL_MS);
      }
    };

    const syncAuthIdentity = () => {
      const { authUser, currentTrack } = useMonolithStore.getState();
      const nextEmail = authUser?.email?.trim().toLowerCase() || null;

      if (nextEmail !== currentEmail) {
        if (currentEmail) {
          void flush(true, false);
        }
        resetBuffers();
        currentEmail = nextEmail;
        cachedIdToken = null;
        cachedIdTokenAt = 0;
        currentDisplayName = authUser?.displayName || undefined;
        currentPhotoUrl = authUser?.photoURL || undefined;
        trackedTrackId = currentTrack?.id || null;
        lastTickMs = Date.now();

        if (currentEmail) {
          const expectedEmail = currentEmail;
          void fetchCurrentFirebaseIdToken().then((token) => {
            if (!disposed && currentEmail === expectedEmail && token) {
              cachedIdToken = token;
              cachedIdTokenAt = Date.now();
            }
          });
          startTimers();
          pendingNewSession = true;
          scheduleInitialPing();
        } else {
          stopTimers();
          if (initialPingTimer) {
            clearTimeout(initialPingTimer);
            initialPingTimer = null;
          }
        }
      } else if (authUser) {
        currentDisplayName = authUser.displayName || currentDisplayName;
        currentPhotoUrl = authUser.photoURL || currentPhotoUrl;
      }
    };

    syncAuthIdentity();

    const unsubscribeStore = useMonolithStore.subscribe((state, prevState) => {
      if (
        state.authUser?.email !== prevState.authUser?.email ||
        state.authUser?.displayName !== prevState.authUser?.displayName ||
        state.authUser?.photoURL !== prevState.authUser?.photoURL
      ) {
        syncAuthIdentity();
      }

      const nextTrackId = state.currentTrack?.id || null;
      if (nextTrackId !== trackedTrackId) {
        trackedTrackId = nextTrackId;
        trackedTrackPlaySec = 0;
        trackedTrackCounted = false;
      } else if (
        trackedTrackCounted &&
        trackedTrackPlaySec >= TRACK_COMPLETION_THRESHOLD_SEC + 5 &&
        state.currentTime < 2 &&
        prevState.currentTime >= TRACK_COMPLETION_THRESHOLD_SEC
      ) {
        // Count replayed track when Repeat One restarts from the beginning
        trackedTrackPlaySec = 0;
        trackedTrackCounted = false;
      }
    });

    const handleVisibilityChange = () => {
      const visible = document.visibilityState === 'visible';
      isAppForeground = visible;
      lastTickMs = Date.now();
      if (!visible) {
        void flush(true, false);
      }
    };

    const handlePageHide = () => {
      void flush(true, false);
    };

    const handleOnline = () => {
      lastTickMs = Date.now();
      if (currentEmail) {
        void flush(false, pendingNewSession);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('online', handleOnline);

    if (isCapacitor()) {
      import('@capacitor/app')
        .then(async ({ App }) => {
          if (disposed) return;
          const handle = await App.addListener('appStateChange', ({ isActive }) => {
            isAppForeground = Boolean(isActive);
            lastTickMs = Date.now();
            if (!isActive) {
              void flush(true, false);
            } else if (currentEmail) {
              void flush(false, pendingNewSession);
            }
          });
          if (disposed) {
            void handle.remove();
          } else {
            removeCapacitorListener = () => {
              void handle.remove();
            };
          }
        })
        .catch(() => {});
    }

    return () => {
      if (currentEmail) {
        void flush(true, false);
      }
      disposed = true;
      if (initialPingTimer) clearTimeout(initialPingTimer);
      stopTimers();
      unsubscribeStore();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('online', handleOnline);
      removeCapacitorListener?.();
    };
  }, []);
}
