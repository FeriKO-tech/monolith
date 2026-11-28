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

/**
 * Integrates the MONOLITH playback engine with OS / Hardware Media Session Controls:
 * Lockscreen cover art, hardware Play/Pause/Prev/Next buttons, scrubber seek handlers,
 * native Capacitor Android MediaSession bridge, and live timeline position HUD synchronization.
 */
export function useMediaSession() {
  const currentTrack = useMonolithStore((s) => s.currentTrack);
  const isPlaying = useMonolithStore((s) => s.isPlaying);
  const currentTime = useMonolithStore((s) => s.currentTime);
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

  // 1. Synchronize Track Metadata & Lockscreen Artwork (Web MediaSession + Native Android)
  useEffect(() => {
    if (typeof window !== 'undefined' && window.MonolithAndroidMedia) {
      try {
        if (!currentTrack) {
          window.MonolithAndroidMedia.updateMetadata('MONOLITH', 'Ready', 'MONOLITH Audio Lab', '', 0);
        } else {
          const safeDuration =
            Number.isFinite(currentTrack.duration) && currentTrack.duration > 0
              ? currentTrack.duration
              : 0;
          window.MonolithAndroidMedia.updateMetadata(
            currentTrack.title || 'Untitled Track',
            currentTrack.artist || 'MONOLITH Artist',
            currentTrack.album || 'MONOLITH Audio Lab',
            resolveCoverForNative(currentTrack.coverUrl),
            safeDuration
          );
        }
      } catch {}
    }

    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;

    if (!currentTrack) {
      navigator.mediaSession.metadata = null;
      return;
    }

    const artwork: MediaImage[] = [];
    if (currentTrack.coverUrl) {
      artwork.push(
        { src: currentTrack.coverUrl, sizes: '96x96', type: 'image/jpeg' },
        { src: currentTrack.coverUrl, sizes: '256x256', type: 'image/jpeg' },
        { src: currentTrack.coverUrl, sizes: '512x512', type: 'image/jpeg' }
      );
    } else {
      artwork.push(
        { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' }
      );
    }

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: currentTrack.title || 'Untitled Track',
        artist: currentTrack.artist || 'MONOLITH Artist',
        album: currentTrack.album || 'MONOLITH Audio Lab',
        artwork,
      });
    } catch {}
  }, [
    currentTrack?.id,
    currentTrack?.title,
    currentTrack?.artist,
    currentTrack?.album,
    currentTrack?.coverUrl,
    currentTrack?.duration,
  ]);

  // 2. Synchronize OS Playback State (browser/iOS + native Android state/rate/track switches)
  useEffect(() => {
    syncAndroidPlaybackState(currentTrack?.id !== androidAnchorRef.current.trackId ? 0 : undefined);

    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = currentTrack
        ? isPlaying
          ? 'playing'
          : 'paused'
        : 'none';
    } catch {}
  }, [currentTrack?.id, currentTrack?.duration, isPlaying, playbackRate, syncAndroidPlaybackState]);

  // 3. Register Hardware / Notification / Native Android Action Handlers
  useEffect(() => {
    const getBoundedDuration = () => {
      const store = useMonolithStore.getState();
      const raw = store.currentTrack?.duration || audioEngine.duration || 0;
      return Number.isFinite(raw) && raw > 0 ? raw : Infinity;
    };

    const handlePlayAction = async () => {
      const state = useMonolithStore.getState();
      if (!state.currentTrack) return;
      if (!audioEngine.isInitialized) await audioEngine.init();
      await audioEngine.resume(state.currentTrack.buffer, state.currentTime);
      setIsPlaying(true);
    };

    const handlePauseAction = () => {
      audioEngine.pause();
      setIsPlaying(false);
    };

    const handleSeekToAction = (seekTime: number) => {
      const state = useMonolithStore.getState();
      if (!state.currentTrack || !Number.isFinite(seekTime)) return;
      const target = Math.max(0, Math.min(getBoundedDuration(), seekTime));
      audioEngine.seek(target, state.currentTrack.buffer);
      state.setCurrentTime(target);
      syncAndroidPlaybackState(target);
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

    if (typeof window !== 'undefined') {
      window.addEventListener('monolith-native-media', handleNativeMediaEvent);
    }

    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return () => {
        if (typeof window !== 'undefined') {
          window.removeEventListener('monolith-native-media', handleNativeMediaEvent);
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
  }, [playNext, playPrevious, setIsPlaying, syncAndroidPlaybackState]);

  // 4. Sync OS Scrubber Progress (Browser every ~900ms; Native Android only on real seek jump)
  useEffect(() => {
    if (!currentTrack || !Number.isFinite(currentTrack.duration) || currentTrack.duration <= 0) {
      return;
    }

    const now = Date.now();
    const safeRate = Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1;
    const safePos = Math.max(0, Math.min(currentTime, currentTrack.duration));

    // Re-anchor Android PlaybackState only when timeline jumps by >1.8s (or >0.25s while paused)
    const anchor = androidAnchorRef.current;
    if (anchor.trackId === currentTrack.id && anchor.wallMs > 0) {
      const elapsedSec = anchor.isPlaying ? ((now - anchor.wallMs) / 1000) * safeRate : 0;
      const expectedPos = anchor.positionSec + elapsedSec;
      const threshold = anchor.isPlaying ? 1.8 : 0.25;
      if (Math.abs(safePos - expectedPos) > threshold) {
        syncAndroidPlaybackState(safePos);
      }
    }

    if (
      typeof navigator === 'undefined' ||
      !('mediaSession' in navigator) ||
      typeof navigator.mediaSession.setPositionState !== 'function'
    ) {
      return;
    }

    if (now - lastPositionUpdateRef.current < 900 && isPlaying) return;
    lastPositionUpdateRef.current = now;

    try {
      navigator.mediaSession.setPositionState({
        duration: currentTrack.duration,
        playbackRate: isPlaying ? safeRate : 0,
        position: safePos,
      });
    } catch {}
  }, [currentTrack, isPlaying, currentTime, playbackRate, syncAndroidPlaybackState]);
}
