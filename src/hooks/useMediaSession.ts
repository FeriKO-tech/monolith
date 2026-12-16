'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useMonolithStore } from '@/lib/store';
import audioEngine from '@/lib/audioEngine';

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
  const clean = rawUrl?.trim() || '';
  if (!clean) return '';
  if (/^https?:\/\//i.test(clean)) return clean;
  if (clean.startsWith('/') && typeof window !== 'undefined') {
    try {
      return new URL(clean, window.location.origin).toString();
    } catch {
      return '';
    }
  }
  return '';
}

function buildMediaSessionArtwork(coverUrl?: string): MediaImage[] {
  const resolvedCover = resolveCoverForNative(coverUrl);
  if (resolvedCover) {
    // Omit forced MIME type so iOS/Safari lockscreen accepts JPEG, PNG, or WebP covers seamlessly
    return [
      { src: resolvedCover, sizes: '96x96' },
      { src: resolvedCover, sizes: '256x256' },
      { src: resolvedCover, sizes: '512x512' },
    ];
  }
  const icon192 = resolveCoverForNative('/icons/icon-192.png') || '/icons/icon-192.png';
  const icon512 = resolveCoverForNative('/icons/icon-512.png') || '/icons/icon-512.png';
  return [
    { src: icon192, sizes: '192x192', type: 'image/png' },
    { src: icon512, sizes: '512x512', type: 'image/png' },
  ];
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

  const syncAndroidPlaybackState = useCallback(
    (forcePositionSec?: number) => {
      if (typeof window === 'undefined' || !window.MonolithAndroidMedia) return;
      const state = useMonolithStore.getState();
      const track = state.currentTrack;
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
      const playing = Boolean(track && state.isPlaying);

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
    (forcePositionSec?: number) => {
      if (
        typeof navigator === 'undefined' ||
        !('mediaSession' in navigator) ||
        typeof navigator.mediaSession.setPositionState !== 'function'
      ) {
        return;
      }

      const state = useMonolithStore.getState();
      const track = state.currentTrack;
      if (!track) {
        try {
          navigator.mediaSession.setPositionState();
        } catch {}
        return;
      }

      const engineDur = audioEngine.duration;
      const trackDur = track.duration;
      const validEngineDur = Number.isFinite(engineDur) && engineDur > 0 ? engineDur : 0;
      const validTrackDur = Number.isFinite(trackDur) && trackDur > 0 ? trackDur : 0;
      // Never let an inflated (~2x) iOS AVFoundation element duration override clean YouTube metadata on Lock Screen
      const duration =
        validTrackDur >= 20 && validEngineDur > validTrackDur * 1.55
          ? validTrackDur
          : validEngineDur > 0
          ? validEngineDur
          : validTrackDur;

      if (!Number.isFinite(duration) || duration <= 0) return;

      // MediaSession spec requires playbackRate strictly > 0; playbackState conveys paused vs playing
      const safeRate =
        Number.isFinite(state.playbackRate) && state.playbackRate > 0
          ? Math.max(0.25, Math.min(4, state.playbackRate))
          : 1;

      const enginePos = audioEngine.hasActiveSource() ? audioEngine.getCurrentTime() : NaN;
      const rawPos =
        typeof forcePositionSec === 'number' && Number.isFinite(forcePositionSec)
          ? forcePositionSec
          : Number.isFinite(enginePos) && enginePos >= 0
          ? enginePos
          : state.currentTime;

      if (!Number.isFinite(rawPos)) return;
      const safePos = Math.max(0, Math.min(duration, rawPos));

      if (
        Number.isFinite(duration) &&
        duration > 0 &&
        Number.isFinite(safePos) &&
        safePos >= 0 &&
        safePos <= duration &&
        Number.isFinite(safeRate) &&
        safeRate > 0
      ) {
        try {
          navigator.mediaSession.setPositionState({
            duration,
            playbackRate: safeRate,
            position: safePos,
          });
          lastPositionUpdateRef.current = Date.now();
        } catch {}
      }
    },
    []
  );

  // 1. Synchronize Track Metadata & Lockscreen Artwork (Web MediaSession + Native Android)
  useEffect(() => {
    const resolvedDuration =
      currentTrack && Number.isFinite(currentTrack.duration) && currentTrack.duration > 0
        ? currentTrack.duration
        : Number.isFinite(audioEngine.duration) && audioEngine.duration > 0
        ? audioEngine.duration
        : 0;

    if (typeof window !== 'undefined' && window.MonolithAndroidMedia) {
      try {
        if (!currentTrack) {
          window.MonolithAndroidMedia.updateMetadata('ECHOLITH', 'Ready', 'ECHOLITH Audio Lab', '', 0);
        } else {
          window.MonolithAndroidMedia.updateMetadata(
            currentTrack.title || 'Untitled Track',
            currentTrack.artist || 'ECHOLITH Artist',
            currentTrack.album || 'ECHOLITH Audio Lab',
            resolveCoverForNative(currentTrack.coverUrl),
            resolvedDuration
          );
        }
      } catch {}
    }

    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;

    if (!currentTrack) {
      navigator.mediaSession.metadata = null;
      try {
        navigator.mediaSession.setPositionState?.();
      } catch {}
      return;
    }

    const artwork = buildMediaSessionArtwork(currentTrack.coverUrl);

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: currentTrack.title || 'Untitled Track',
        artist: currentTrack.artist || 'ECHOLITH Artist',
        album: currentTrack.album || 'ECHOLITH Audio Lab',
        artwork,
      });
    } catch {}

    syncBrowserPositionState(currentTrack.id !== androidAnchorRef.current.trackId ? 0 : undefined);
  }, [
    currentTrack?.id,
    currentTrack?.title,
    currentTrack?.artist,
    currentTrack?.album,
    currentTrack?.coverUrl,
    currentTrack?.duration,
    syncBrowserPositionState,
  ]);

  // 2. Synchronize OS Playback State (browser/iOS + native Android state/rate/track switches)
  useEffect(() => {
    const isTrackSwitch = currentTrack?.id !== androidAnchorRef.current.trackId;
    syncAndroidPlaybackState(isTrackSwitch ? 0 : undefined);

    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = currentTrack
        ? isPlaying
          ? 'playing'
          : 'paused'
        : 'none';
    } catch {}

    syncBrowserPositionState(isTrackSwitch ? 0 : undefined);
  }, [
    currentTrack?.id,
    currentTrack?.duration,
    isPlaying,
    playbackRate,
    syncAndroidPlaybackState,
    syncBrowserPositionState,
  ]);

  // 3. Register Hardware / Notification / Native Android Action Handlers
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
      syncBrowserPositionState();
    };

    const handlePauseAction = () => {
      audioEngine.pause();
      setIsPlaying(false);
      syncBrowserPositionState();
    };

    const handleSeekToAction = (seekTime: number) => {
      const state = useMonolithStore.getState();
      if (!state.currentTrack || !Number.isFinite(seekTime)) return;
      const target = Math.max(0, Math.min(getBoundedDuration(), seekTime));
      audioEngine.seek(target, state.currentTrack.buffer);
      state.setCurrentTime(target);
      syncAndroidPlaybackState(target);
      syncBrowserPositionState(target);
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
      syncBrowserPositionState();
    };

    const handleVisibilitySync = () => {
      handleDeckSwitched();
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('monolith-native-media', handleNativeMediaEvent);
      window.addEventListener('monolith-deck-switched', handleDeckSwitched);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilitySync);
    }

    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return () => {
        if (typeof window !== 'undefined') {
          window.removeEventListener('monolith-native-media', handleNativeMediaEvent);
          window.removeEventListener('monolith-deck-switched', handleDeckSwitched);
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
  }, [playNext, playPrevious, setIsPlaying, syncAndroidPlaybackState, syncBrowserPositionState]);

  // 4. Sync OS Scrubber Progress without subscribing React to currentTime (zero 4Hz root re-renders):
  //    - Immediate sync on user/remote seeks via audioEngine.addSeekListener
  //    - 1000ms timer strictly while playing (0 timers when paused)
  useEffect(() => {
    if (!currentTrack) {
      return;
    }

    const syncCurrentPosition = (forcedSec?: number) => {
      const state = useMonolithStore.getState();
      const activeTrack = state.currentTrack;
      if (!activeTrack) return;

      const engineDur = audioEngine.duration;
      const resolvedDuration =
        Number.isFinite(engineDur) && engineDur > 0
          ? engineDur
          : Number.isFinite(activeTrack.duration) && activeTrack.duration > 0
          ? activeTrack.duration
          : 0;

      if (!Number.isFinite(resolvedDuration) || resolvedDuration <= 0) {
        return;
      }

      const safeRate =
        Number.isFinite(state.playbackRate) && state.playbackRate > 0
          ? Math.max(0.25, Math.min(4, state.playbackRate))
          : 1;
      const rawPos =
        typeof forcedSec === 'number' && Number.isFinite(forcedSec)
          ? forcedSec
          : audioEngine.hasActiveSource()
          ? audioEngine.getCurrentTime()
          : state.currentTime;
      const safePos = Number.isFinite(rawPos)
        ? Math.max(0, Math.min(rawPos, resolvedDuration))
        : 0;

      // Re-anchor Android PlaybackState on explicit seek or >1.8s timeline drift
      const anchor = androidAnchorRef.current;
      if (typeof forcedSec === 'number') {
        syncAndroidPlaybackState(safePos);
      } else if (anchor.trackId === activeTrack.id && anchor.wallMs > 0) {
        const now = Date.now();
        const elapsedSec = anchor.isPlaying ? ((now - anchor.wallMs) / 1000) * safeRate : 0;
        const expectedPos = anchor.positionSec + elapsedSec;
        const threshold = anchor.isPlaying ? 1.8 : 0.25;
        if (Math.abs(safePos - expectedPos) > threshold) {
          syncAndroidPlaybackState(safePos);
        }
      }

      syncBrowserPositionState(safePos);
    };

    const unsubscribeSeek = audioEngine.addSeekListener((seekSec) => {
      syncCurrentPosition(seekSec);
    });

    if (!isPlaying) {
      return () => {
        unsubscribeSeek();
      };
    }

    const intervalId = setInterval(() => {
      syncCurrentPosition();
    }, 1000);

    return () => {
      unsubscribeSeek();
      clearInterval(intervalId);
    };
  }, [
    currentTrack?.id,
    isPlaying,
    playbackRate,
    syncAndroidPlaybackState,
    syncBrowserPositionState,
  ]);
}
