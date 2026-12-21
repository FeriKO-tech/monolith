'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useMonolithStore } from '@/lib/store';
import audioEngine from '@/lib/audioEngine';
import {
  buildLockscreenArtworkList,
  computeSafePositionState,
  MEDIA_SESSION_IDLE_PAUSE_DISMISS_MS,
  normalizeLockscreenArtworkUrl,
  shouldPublishMediaSession,
} from '@/lib/mediaSessionUtils';

export interface MonolithAndroidMediaBridge {
  updateMetadata: (
    title: string,
    artist: string,
    album: string,
    coverUrl: string,
    durationSec: number
  ) => void;
  updatePlaybackState: (
    isPlaying: boolean,
    positionSec: number,
    durationSec: number,
    playbackRate: number
  ) => void;
  stopPlayback?: () => void;
}

declare global {
  interface Window {
    MonolithAndroidMedia?: MonolithAndroidMediaBridge;
  }
}

interface NativeMediaEventDetail {
  action?: string;
  position?: number | null;
}

function resolveCoverForNative(rawUrl?: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
  return normalizeLockscreenArtworkUrl(rawUrl, origin)?.src || '';
}

function buildMediaSessionArtwork(coverUrl?: string): MediaImage[] {
  const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
  return buildLockscreenArtworkList(coverUrl, origin);
}

/**
 * Integrates the ECHOLITH playback engine with OS / Hardware Media Session Controls:
 * Lockscreen cover art, hardware Play/Pause/Prev/Next buttons, scrubber seek handlers,
 * native Capacitor Android MediaSession bridge, and live timeline position HUD synchronization.
 */
export function useMediaSession() {
  const currentTrack = useMonolithStore((s) => s.currentTrack);
  const isPlaying = useMonolithStore((s) => s.isPlaying);
  const playbackRate = useMonolithStore((s) => s.playbackRate);
  const setIsPlaying = useMonolithStore((s) => s.setIsPlaying);
  const playNext = useMonolithStore((s) => s.playNext);
  const playPrevious = useMonolithStore((s) => s.playPrevious);

  const lastPositionUpdateRef = useRef<number>(0);
  const hasPlayedInSessionRef = useRef<boolean>(false);
  const idlePauseDismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const androidAnchorRef = useRef<{
    trackId: string | null;
    isPlaying: boolean;
    playbackRate: number;
    positionSec: number;
    durationSec: number;
    wallMs: number;
  }>({
    trackId: null,
    isPlaying: false,
    playbackRate: 1,
    positionSec: 0,
    durationSec: 0,
    wallMs: 0,
  });

  const dismissOsMediaControls = useCallback(() => {
    hasPlayedInSessionRef.current = false;
    if (idlePauseDismissTimerRef.current) {
      clearTimeout(idlePauseDismissTimerRef.current);
      idlePauseDismissTimerRef.current = null;
    }
    if (typeof window !== 'undefined' && window.MonolithAndroidMedia) {
      try {
        window.MonolithAndroidMedia.stopPlayback?.();
      } catch {}
    }
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = 'none';
        navigator.mediaSession.metadata = null;
        navigator.mediaSession.setPositionState?.();
      } catch {}
    }
  }, []);

  const syncAndroidPlaybackState = useCallback(
    (forcePositionSec?: number) => {
      if (typeof window === 'undefined' || !window.MonolithAndroidMedia) return;
      const state = useMonolithStore.getState();
      const track = state.currentTrack;
      const playing = Boolean(track && state.isPlaying);
      if (playing) {
        hasPlayedInSessionRef.current = true;
      }

      // Never wake or keep Android Foreground Service alive before real playback or when no track exists
      if (
        !shouldPublishMediaSession({
          hasTrack: Boolean(track),
          isPlaying: playing,
          hasPlayedInSession: hasPlayedInSessionRef.current,
        })
      ) {
        try {
          window.MonolithAndroidMedia.stopPlayback?.();
        } catch {}
        return;
      }

      const safeRate =
        Number.isFinite(state.playbackRate) && state.playbackRate > 0 ? state.playbackRate : 1;
      const rawDuration = track?.duration || audioEngine.duration || 0;
      const durationSec = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 0;
      const enginePos = audioEngine.getCurrentTime();
      const rawPos =
        typeof forcePositionSec === 'number' && Number.isFinite(forcePositionSec)
          ? forcePositionSec
          : Number.isFinite(enginePos) && enginePos > 0
          ? enginePos
          : state.currentTime;
      const posSec = Math.max(0, durationSec > 0 ? Math.min(rawPos, durationSec) : rawPos);

      try {
        window.MonolithAndroidMedia.updatePlaybackState(playing, posSec, durationSec, safeRate);
      } catch {}

      androidAnchorRef.current = {
        trackId: track?.id || null,
        isPlaying: playing,
        playbackRate: safeRate,
        positionSec: posSec,
        durationSec,
        wallMs: Date.now(),
      };
    },
    []
  );

  const syncBrowserPositionState = useCallback(
    (forcePositionSec?: number, options?: { immediate?: boolean }) => {
      if (
        typeof navigator === 'undefined' ||
        !('mediaSession' in navigator) ||
        typeof navigator.mediaSession.setPositionState !== 'function'
      ) {
        return;
      }

      const now = Date.now();
      if (!options?.immediate && now - lastPositionUpdateRef.current < 800) {
        return;
      }

      const state = useMonolithStore.getState();
      const track = state.currentTrack;
      if (!track) {
        try {
          navigator.mediaSession.setPositionState();
          lastPositionUpdateRef.current = now;
        } catch {}
        return;
      }

      const enginePos = audioEngine.hasActiveSource() ? audioEngine.getCurrentTime() : NaN;
      const rawPos =
        typeof forcePositionSec === 'number' && Number.isFinite(forcePositionSec)
          ? forcePositionSec
          : Number.isFinite(enginePos) && enginePos >= 0
          ? enginePos
          : state.currentTime;

      const safeState = computeSafePositionState({
        engineDurationSec: audioEngine.duration,
        trackDurationSec: track.duration,
        positionSec: rawPos,
        playbackRate: state.playbackRate,
      });

      if (!safeState) return;

      try {
        navigator.mediaSession.setPositionState(safeState);
        lastPositionUpdateRef.current = now;
      } catch {}
    },
    []
  );

  const currentTrackId = currentTrack?.id;
  const currentTrackTitle = currentTrack?.title;
  const currentTrackArtist = currentTrack?.artist;
  const currentTrackAlbum = currentTrack?.album;
  const currentTrackCoverUrl = currentTrack?.coverUrl;
  const currentTrackDuration = currentTrack?.duration;

  // Synchronize Lock Screen metadata and artwork (Web MediaSession + Native Android)
  useEffect(() => {
    const hasTrack = Boolean(currentTrackId);
    if (isPlaying && hasTrack) {
      hasPlayedInSessionRef.current = true;
    }

    const resolvedDuration =
      typeof currentTrackDuration === 'number' &&
      Number.isFinite(currentTrackDuration) &&
      currentTrackDuration > 0
        ? currentTrackDuration
        : Number.isFinite(audioEngine.duration) && audioEngine.duration > 0
        ? audioEngine.duration
        : 0;

    const shouldPublish = shouldPublishMediaSession({
      hasTrack,
      isPlaying,
      hasPlayedInSession: hasPlayedInSessionRef.current,
    });

    if (typeof window !== 'undefined' && window.MonolithAndroidMedia) {
      try {
        if (!shouldPublish || !hasTrack) {
          window.MonolithAndroidMedia.stopPlayback?.();
        } else {
          window.MonolithAndroidMedia.updateMetadata(
            currentTrackTitle || 'Untitled Track',
            currentTrackArtist || 'ECHOLITH Artist',
            currentTrackAlbum || 'ECHOLITH Audio Lab',
            resolveCoverForNative(currentTrackCoverUrl),
            resolvedDuration
          );
        }
      } catch {}
    }

    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;

    if (!shouldPublish || !hasTrack) {
      navigator.mediaSession.metadata = null;
      try {
        navigator.mediaSession.playbackState = 'none';
        navigator.mediaSession.setPositionState?.();
      } catch {}
      return;
    }

    const artwork = buildMediaSessionArtwork(currentTrackCoverUrl);

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: currentTrackTitle || 'Untitled Track',
        artist: currentTrackArtist || 'ECHOLITH Artist',
        album: currentTrackAlbum || 'ECHOLITH Audio Lab',
        artwork,
      });
    } catch {}

    syncBrowserPositionState(
      currentTrackId !== androidAnchorRef.current.trackId ? 0 : undefined,
      { immediate: true }
    );
  }, [
    currentTrackId,
    currentTrackTitle,
    currentTrackArtist,
    currentTrackAlbum,
    currentTrackCoverUrl,
    currentTrackDuration,
    isPlaying,
    syncBrowserPositionState,
  ]);

  // Synchronize OS playback state and auto-dismiss paused media pill after 90s to avoid idle battery drain
  useEffect(() => {
    if (idlePauseDismissTimerRef.current) {
      clearTimeout(idlePauseDismissTimerRef.current);
      idlePauseDismissTimerRef.current = null;
    }

    const hasTrack = Boolean(currentTrackId);
    if (isPlaying && hasTrack) {
      hasPlayedInSessionRef.current = true;
    }

    const shouldPublish = shouldPublishMediaSession({
      hasTrack,
      isPlaying,
      hasPlayedInSession: hasPlayedInSessionRef.current,
    });

    if (!shouldPublish) {
      dismissOsMediaControls();
      return;
    }

    const isTrackSwitch = currentTrackId !== androidAnchorRef.current.trackId;
    syncAndroidPlaybackState(isTrackSwitch ? 0 : undefined);

    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
      } catch {}
      syncBrowserPositionState(isTrackSwitch ? 0 : undefined, { immediate: true });
    }

    // Automatically hide OS media pill/notification after 90s on pause so it never lingers or drains battery
    if (!isPlaying) {
      idlePauseDismissTimerRef.current = setTimeout(() => {
        idlePauseDismissTimerRef.current = null;
        if (!useMonolithStore.getState().isPlaying) {
          dismissOsMediaControls();
        }
      }, MEDIA_SESSION_IDLE_PAUSE_DISMISS_MS);
    }

    return () => {
      if (idlePauseDismissTimerRef.current) {
        clearTimeout(idlePauseDismissTimerRef.current);
        idlePauseDismissTimerRef.current = null;
      }
    };
  }, [
    currentTrackId,
    currentTrackDuration,
    isPlaying,
    playbackRate,
    dismissOsMediaControls,
    syncAndroidPlaybackState,
    syncBrowserPositionState,
  ]);

  // Register hardware, Lock Screen, and native Android action handlers
  useEffect(() => {
    const getBoundedDuration = () => {
      const store = useMonolithStore.getState();
      const raw = audioEngine.duration || store.currentTrack?.duration || 0;
      return Number.isFinite(raw) && raw > 0 ? raw : Infinity;
    };

    const handlePlayAction = async () => {
      const state = useMonolithStore.getState();
      if (!state.currentTrack) return;
      if (!audioEngine.isInitialized) await audioEngine.init();
      if (!audioEngine.hasActiveSource()) {
        await state.playTrack(
          state.currentTrack,
          state.queueIndex >= 0 ? state.queueIndex : undefined,
          state.queue.length > 0 ? state.queue : undefined,
          { startAtSec: state.currentTime }
        );
        return;
      }
      await audioEngine.resume(state.currentTrack.buffer, state.currentTime);
      setIsPlaying(true);
      syncBrowserPositionState(undefined, { immediate: true });
    };

    const handlePauseAction = () => {
      audioEngine.pause();
      setIsPlaying(false);
      syncBrowserPositionState(undefined, { immediate: true });
    };

    const handleSeekToAction = (seekTime: number) => {
      const state = useMonolithStore.getState();
      if (!state.currentTrack || !Number.isFinite(seekTime)) return;
      const target = Math.max(0, Math.min(getBoundedDuration(), seekTime));
      audioEngine.seek(target, state.currentTrack.buffer);
      state.setCurrentTime(target);
      syncAndroidPlaybackState(target);
      syncBrowserPositionState(target, { immediate: true });
    };

    const handleNativeMediaEvent = (event: Event) => {
      const customEvent = event as CustomEvent<NativeMediaEventDetail>;
      const action = customEvent.detail?.action;
      if (!action) return;

      if (action === 'play') {
        void handlePlayAction();
      } else if (action === 'pause') {
        handlePauseAction();
      } else if (action === 'toggle') {
        if (useMonolithStore.getState().isPlaying) {
          handlePauseAction();
        } else {
          void handlePlayAction();
        }
      } else if (action === 'next') {
        playNext(false);
      } else if (action === 'prev') {
        playPrevious();
      } else if (action === 'seek') {
        const rawPos = Number(customEvent.detail?.position);
        if (Number.isFinite(rawPos)) {
          handleSeekToAction(rawPos);
        }
      }
    };

    const handleDeckSwitched = () => {
      const state = useMonolithStore.getState();
      const track = state.currentTrack;
      if (
        !shouldPublishMediaSession({
          hasTrack: Boolean(track),
          isPlaying: state.isPlaying,
          hasPlayedInSession: hasPlayedInSessionRef.current,
        })
      ) {
        return;
      }
      syncAndroidPlaybackState();
      if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
      try {
        if (track) {
          const artwork = buildMediaSessionArtwork(track.coverUrl);
          navigator.mediaSession.metadata = new MediaMetadata({
            title: track.title || 'Untitled Track',
            artist: track.artist || 'ECHOLITH Artist',
            album: track.album || 'ECHOLITH Audio Lab',
            artwork,
          });
        }
        navigator.mediaSession.playbackState = track
          ? state.isPlaying
            ? 'playing'
            : 'paused'
          : 'none';
      } catch {}
      syncBrowserPositionState(undefined, { immediate: true });
    };

    const handleVisibilitySync = () => {
      // Only sync Lock Screen position on visibility change while ACTUALLY playing;
      // never wake a paused/dismissed media pill when switching apps or waking the screen.
      const state = useMonolithStore.getState();
      if (!state.isPlaying || !state.currentTrack) return;
      handleDeckSwitched();
    };

    const handlePageHide = (ev: PageTransitionEvent) => {
      // On full tab/PWA close (not bfcache persist), immediately clear paused pill & stop native service
      if (ev.persisted) return;
      const state = useMonolithStore.getState();
      if (!state.isPlaying) {
        dismissOsMediaControls();
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('monolith-native-media', handleNativeMediaEvent);
      window.addEventListener('monolith-deck-switched', handleDeckSwitched);
      window.addEventListener('pagehide', handlePageHide);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilitySync);
    }

    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return () => {
        if (typeof window !== 'undefined') {
          window.removeEventListener('monolith-native-media', handleNativeMediaEvent);
          window.removeEventListener('monolith-deck-switched', handleDeckSwitched);
          window.removeEventListener('pagehide', handlePageHide);
        }
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', handleVisibilitySync);
        }
      };
    }

    const ms = navigator.mediaSession;
    const safeHandler = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {}
    };

    safeHandler('play', handlePlayAction);
    safeHandler('pause', handlePauseAction);
    safeHandler('stop', () => {
      audioEngine.stop();
      setIsPlaying(false);
      dismissOsMediaControls();
    });
    safeHandler('previoustrack', () => playPrevious());
    safeHandler('nexttrack', () => playNext(false));

    safeHandler('seekbackward', (details) => {
      const state = useMonolithStore.getState();
      if (!state.currentTrack) return;
      const step = details.seekOffset || 10;
      const cur = audioEngine.getCurrentTime() || state.currentTime;
      handleSeekToAction(Math.max(0, cur - step));
    });

    safeHandler('seekforward', (details) => {
      const state = useMonolithStore.getState();
      if (!state.currentTrack) return;
      const step = details.seekOffset || 10;
      const cur = audioEngine.getCurrentTime() || state.currentTime;
      handleSeekToAction(Math.min(getBoundedDuration(), cur + step));
    });

    safeHandler('seekto', (details) => {
      if (details.seekTime != null) {
        handleSeekToAction(details.seekTime);
      }
    });

    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('monolith-native-media', handleNativeMediaEvent);
        window.removeEventListener('monolith-deck-switched', handleDeckSwitched);
        window.removeEventListener('pagehide', handlePageHide);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilitySync);
      }
      safeHandler('play', null);
      safeHandler('pause', null);
      safeHandler('stop', null);
      safeHandler('previoustrack', null);
      safeHandler('nexttrack', null);
      safeHandler('seekbackward', null);
      safeHandler('seekforward', null);
      safeHandler('seekto', null);
    };
  }, [
    dismissOsMediaControls,
    playNext,
    playPrevious,
    setIsPlaying,
    syncAndroidPlaybackState,
    syncBrowserPositionState,
  ]);

  // Sync OS scrubber progress without subscribing React to currentTime (zero 4Hz root re-renders):
  // immediate sync on state transitions/seeks + 5000ms periodic anchor strictly while playing
  useEffect(() => {
    if (!currentTrackId) {
      return;
    }

    const syncCurrentPosition = (forcedSec?: number, immediate = false) => {
      const state = useMonolithStore.getState();
      const activeTrack = state.currentTrack;
      if (!activeTrack) return;

      const rawPos =
        typeof forcedSec === 'number' && Number.isFinite(forcedSec)
          ? forcedSec
          : audioEngine.hasActiveSource()
          ? audioEngine.getCurrentTime()
          : state.currentTime;

      const safeState = computeSafePositionState({
        engineDurationSec: audioEngine.duration,
        trackDurationSec: activeTrack.duration,
        positionSec: rawPos,
        playbackRate: state.playbackRate,
      });

      if (!safeState) {
        return;
      }

      // Re-anchor Android PlaybackState on explicit seek or >1.8s timeline drift
      const anchor = androidAnchorRef.current;
      if (typeof forcedSec === 'number') {
        syncAndroidPlaybackState(safeState.position);
      } else if (anchor.trackId === activeTrack.id && anchor.wallMs > 0) {
        const now = Date.now();
        const elapsedSec = anchor.isPlaying
          ? ((now - anchor.wallMs) / 1000) * safeState.playbackRate
          : 0;
        const expectedPos = anchor.positionSec + elapsedSec;
        const threshold = anchor.isPlaying ? 1.8 : 0.25;
        if (Math.abs(safeState.position - expectedPos) > threshold) {
          syncAndroidPlaybackState(safeState.position);
        }
      }

      syncBrowserPositionState(safeState.position, { immediate });
    };

    const unsubscribeSeek = audioEngine.addSeekListener((seekSec) => {
      syncCurrentPosition(seekSec, true);
    });

    const unsubscribeMediaState = audioEngine.addMediaStateListener((reason) => {
      if (reason === 'play' || reason === 'pause') {
        syncAndroidPlaybackState();
      }
      syncCurrentPosition(undefined, true);
    });

    if (!isPlaying) {
      return () => {
        unsubscribeSeek();
        unsubscribeMediaState();
      };
    }

    const intervalId = setInterval(() => {
      syncCurrentPosition(undefined, false);
    }, 5000);

    return () => {
      unsubscribeSeek();
      unsubscribeMediaState();
      clearInterval(intervalId);
    };
  }, [
    currentTrackId,
    isPlaying,
    playbackRate,
    syncAndroidPlaybackState,
    syncBrowserPositionState,
  ]);
}
