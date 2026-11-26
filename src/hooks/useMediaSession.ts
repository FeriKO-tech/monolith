'use client';

import { useEffect, useRef } from 'react';
import { useMonolithStore } from '@/lib/store';
import audioEngine from '@/lib/audioEngine';

/**
 * Integrates the MONOLITH playback engine with OS / Hardware Media Session Controls:
 * Lockscreen cover art, hardware Play/Pause/Prev/Next buttons, scrubber seek handlers,
 * and live timeline position HUD synchronization.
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

  // 1. Synchronize Track Metadata & Lockscreen Artwork
  useEffect(() => {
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
  }, [currentTrack?.id, currentTrack?.title, currentTrack?.artist, currentTrack?.coverUrl]);

  // 2. Synchronize OS Playback State
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = currentTrack
        ? isPlaying
          ? 'playing'
          : 'paused'
        : 'none';
    } catch {}
  }, [currentTrack, isPlaying]);

  // 3. Register Hardware / Notification Action Handlers
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;

    const getBoundedDuration = () => {
      const store = useMonolithStore.getState();
      const raw = store.currentTrack?.duration || audioEngine.duration || 0;
      return Number.isFinite(raw) && raw > 0 ? raw : Infinity;
    };

    const safeHandler = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {}
    };

    safeHandler('play', async () => {
      const state = useMonolithStore.getState();
      if (!state.currentTrack) return;
      if (!audioEngine.isInitialized) await audioEngine.init();
      await audioEngine.resume(state.currentTrack.buffer, state.currentTime);
      setIsPlaying(true);
    });

    safeHandler('pause', () => {
      audioEngine.pause();
      setIsPlaying(false);
    });

    safeHandler('stop', () => {
      audioEngine.stop();
      setIsPlaying(false);
    });

    safeHandler('previoustrack', () => {
      playPrevious();
    });

    safeHandler('nexttrack', () => {
      playNext(false);
    });

    safeHandler('seekbackward', (details) => {
      const state = useMonolithStore.getState();
      if (!state.currentTrack) return;
      const step = details.seekOffset || 10;
      const cur = audioEngine.getCurrentTime() || state.currentTime;
      const target = Math.max(0, cur - step);
      audioEngine.seek(target, state.currentTrack.buffer);
      state.setCurrentTime(target);
    });

    safeHandler('seekforward', (details) => {
      const state = useMonolithStore.getState();
      if (!state.currentTrack) return;
      const step = details.seekOffset || 10;
      const cur = audioEngine.getCurrentTime() || state.currentTime;
      const target = Math.min(getBoundedDuration(), cur + step);
      audioEngine.seek(target, state.currentTrack.buffer);
      state.setCurrentTime(target);
    });

    safeHandler('seekto', (details) => {
      const state = useMonolithStore.getState();
      if (!state.currentTrack || details.seekTime == null) return;
      const target = Math.max(0, Math.min(getBoundedDuration(), details.seekTime));
      audioEngine.seek(target, state.currentTrack.buffer);
      state.setCurrentTime(target);
    });

    return () => {
      safeHandler('play', null);
      safeHandler('pause', null);
      safeHandler('stop', null);
      safeHandler('previoustrack', null);
      safeHandler('nexttrack', null);
      safeHandler('seekbackward', null);
      safeHandler('seekforward', null);
      safeHandler('seekto', null);
    };
  }, [playNext, playPrevious, setIsPlaying]);

  // 4. Sync OS Scrubber Progress Periodically
  useEffect(() => {
    if (
      typeof navigator === 'undefined' ||
      !('mediaSession' in navigator) ||
      typeof navigator.mediaSession.setPositionState !== 'function'
    ) {
      return;
    }
    if (!currentTrack || !Number.isFinite(currentTrack.duration) || currentTrack.duration <= 0) {
      return;
    }

    const now = Date.now();
    if (now - lastPositionUpdateRef.current < 900 && isPlaying) return;
    lastPositionUpdateRef.current = now;

    try {
      const safeRate = Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1;
      const safePos = Math.max(0, Math.min(currentTime, currentTrack.duration));
      navigator.mediaSession.setPositionState({
        duration: currentTrack.duration,
        playbackRate: isPlaying ? safeRate : 0,
        position: safePos,
      });
    } catch {}
  }, [currentTrack, isPlaying, currentTime, playbackRate]);
}
