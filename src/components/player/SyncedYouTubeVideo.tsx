'use client';

import React, { useEffect, useRef, useState } from 'react';
import audioEngine from '@/lib/audioEngine';
import { useMonolithStore } from '@/lib/store';

interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  stopVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  mute: () => void;
  setVolume: (volume: number) => void;
  setPlaybackRate: (suggestedRate: number) => void;
  getPlaybackRate?: () => number;
  getAvailablePlaybackRates?: () => number[];
  getCurrentTime?: () => number;
  getDuration?: () => number;
  getPlayerState?: () => number;
  destroy: () => void;
}

interface YTNamespace {
  Player: new (
    element: HTMLElement | string,
    options: {
      videoId: string;
      width?: string | number;
      height?: string | number;
      playerVars?: Record<string, string | number | undefined>;
      events?: {
        onReady?: (event: { target: YTPlayerInstance }) => void;
        onStateChange?: (event: { target: YTPlayerInstance; data: number }) => void;
        onError?: (event: { target: YTPlayerInstance; data: number }) => void;
      };
    }
  ) => YTPlayerInstance;
  PlayerState?: {
    UNSTARTED: number;
    ENDED: number;
    PLAYING: number;
    PAUSED: number;
    BUFFERING: number;
    CUED: number;
  };
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

const DEFAULT_YT_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const EMBED_RESTRICTED_CODES = new Set([100, 101, 150]);

let ytApiPromise: Promise<YTNamespace> | null = null;

function loadYouTubeIframeApi(): Promise<YTNamespace> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('YouTube IFrame API requires a browser environment'));
  }

  if (window.YT?.Player) {
    return Promise.resolve(window.YT);
  }

  if (ytApiPromise) {
    return ytApiPromise;
  }

  ytApiPromise = new Promise<YTNamespace>((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      ytApiPromise = null;
      reject(new Error('YouTube IFrame API load timeout'));
    }, 15_000);

    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timeoutId);
      try {
        prevReady?.();
      } catch {}
      if (window.YT?.Player) {
        resolve(window.YT);
      } else {
        ytApiPromise = null;
        reject(new Error('YouTube IFrame API ready callback missing YT.Player'));
      }
    };

    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[src="https://www.youtube.com/iframe_api"]'
    );
    if (!existingScript) {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      tag.onerror = () => {
        clearTimeout(timeoutId);
        ytApiPromise = null;
        reject(new Error('Failed to load YouTube IFrame API script'));
      };
      document.head.appendChild(tag);
    }
  });

  return ytApiPromise;
}

function snapToYoutubeRate(targetRate: number, availableRates?: number[]): number {
  const candidates =
    Array.isArray(availableRates) && availableRates.length > 0 ? availableRates : DEFAULT_YT_RATES;
  const clamped = Math.max(0.25, Math.min(2, targetRate || 1));
  let closest = candidates[0] ?? 1;
  let bestDiff = Math.abs(closest - clamped);
  for (let i = 1; i < candidates.length; i++) {
    const diff = Math.abs(candidates[i] - clamped);
    if (diff < bestDiff) {
      bestDiff = diff;
      closest = candidates[i];
    }
  }
  return closest;
}

interface SyncedYouTubeVideoProps {
  videoId: string;
  cinema?: boolean;
  onEmbedRestricted?: (errorCode: number) => void;
  className?: string;
}

export const SyncedYouTubeVideo: React.FC<SyncedYouTubeVideoProps> = ({
  videoId,
  cinema = false,
  onEmbedRestricted,
  className = '',
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayerInstance | null>(null);
  const playerReadyRef = useRef(false);
  const lastSeekAtRef = useRef(0);
  const onEmbedRestrictedRef = useRef(onEmbedRestricted);
  onEmbedRestrictedRef.current = onEmbedRestricted;

  const isPlaying = useMonolithStore((s) => s.isPlaying);
  const isTheaterMode = useMonolithStore((s) => s.isTheaterMode);
  const playbackRate = useMonolithStore((s) => s.playbackRate);
  const [isReadyVisual, setIsReadyVisual] = useState(false);

  const syncPlayerRate = (player: YTPlayerInstance, rawRate: number) => {
    try {
      const snapped = snapToYoutubeRate(rawRate, player.getAvailablePlaybackRates?.());
      const currentRate = player.getPlaybackRate?.();
      if (currentRate === undefined || Math.abs(currentRate - snapped) > 0.01) {
        player.setPlaybackRate(snapped);
      }
    } catch {}
  };

  const clampSeekTarget = (player: YTPlayerInstance, targetSec: number) => {
    const safeTarget = Math.max(0, targetSec);
    try {
      const vidDur = player.getDuration?.() ?? 0;
      if (vidDur > 0.5) {
        return Math.min(safeTarget, Math.max(0, vidDur - 0.3));
      }
    } catch {}
    return safeTarget;
  };

  // Mount & tear down isolated YouTube IFrame strictly per active videoId
  useEffect(() => {
    let cancelled = false;
    playerReadyRef.current = false;
    setIsReadyVisual(false);

    const host = hostRef.current;
    if (!host || !videoId) return;

    host.innerHTML = '';
    const mountTarget = document.createElement('div');
    mountTarget.style.width = '100%';
    mountTarget.style.height = '100%';
    host.appendChild(mountTarget);

    let localPlayer: YTPlayerInstance | null = null;

    loadYouTubeIframeApi()
      .then((YT) => {
        if (cancelled || !hostRef.current) return;

        const storeState = useMonolithStore.getState();
        const initialTime = Math.max(0, audioEngine.getCurrentTime());

        localPlayer = new YT.Player(mountTarget, {
          videoId,
          width: '100%',
          height: '100%',
          playerVars: {
            autoplay: storeState.isPlaying ? 1 : 0,
            mute: 1,
            controls: 0,
            disablekb: 1,
            rel: 0,
            modestbranding: 1,
            iv_load_policy: 3,
            playsinline: 1,
            fs: 0,
            enablejsapi: 1,
            origin: typeof window !== 'undefined' ? window.location.origin : undefined,
          },
          events: {
            onReady: ({ target }) => {
              if (cancelled) {
                try {
                  target.stopVideo();
                  target.destroy();
                } catch {}
                return;
              }
              playerRef.current = target;
              playerReadyRef.current = true;
              setIsReadyVisual(true);

              try {
                target.mute();
                target.setVolume(0);
              } catch {}

              const liveAudioTime = Math.max(0, audioEngine.getCurrentTime() || initialTime);
              const livePlaying = useMonolithStore.getState().isPlaying;
              const liveRate = audioEngine.getPlaybackRate() || useMonolithStore.getState().playbackRate;

              syncPlayerRate(target, liveRate);
              try {
                const seekPos = clampSeekTarget(target, liveAudioTime);
                if (seekPos > 0.25) {
                  target.seekTo(seekPos, true);
                  lastSeekAtRef.current = Date.now();
                }
                if (livePlaying) {
                  target.playVideo();
                } else {
                  target.pauseVideo();
                }
              } catch {}
            },
            onStateChange: ({ target, data }) => {
              if (cancelled) return;
              try {
                target.mute();
              } catch {}
              // YT Playing (1): verify immediate alignment
              if (data === 1) {
                const playingNow = useMonolithStore.getState().isPlaying;
                if (!playingNow) {
                  try {
                    target.pauseVideo();
                  } catch {}
                  return;
                }
                const audioTime = audioEngine.getCurrentTime();
                const videoTime = target.getCurrentTime?.() ?? audioTime;
                if (
                  Math.abs(videoTime - audioTime) > 0.45 &&
                  Date.now() - lastSeekAtRef.current > 650
                ) {
                  try {
                    target.seekTo(clampSeekTarget(target, audioTime), true);
                    lastSeekAtRef.current = Date.now();
                  } catch {}
                }
              }
            },
            onError: ({ data }) => {
              if (cancelled) return;
              if (EMBED_RESTRICTED_CODES.has(data)) {
                onEmbedRestrictedRef.current?.(data);
              }
            },
          },
        });

        // Style injected iframe cleanly for edge-to-edge fit
        const iframe = hostRef.current.querySelector('iframe');
        if (iframe) {
          iframe.style.width = '100%';
          iframe.style.height = '100%';
          iframe.style.border = '0';
          iframe.style.pointerEvents = 'none';
          iframe.setAttribute('tabindex', '-1');
          iframe.setAttribute('aria-hidden', 'true');
        }
      })
      .catch(() => {
        // Non-fatal; fallback cover remains underneath if IFrame script fails to load offline
      });

    return () => {
      cancelled = true;
      playerReadyRef.current = false;
      setIsReadyVisual(false);
      const target = playerRef.current || localPlayer;
      playerRef.current = null;
      if (target) {
        try {
          target.stopVideo();
        } catch {}
        try {
          target.destroy();
        } catch {}
      }
      if (hostRef.current) {
        hostRef.current.innerHTML = '';
      }
    };
  }, [videoId]);

  // Immediate Play / Pause / Rate reaction
  useEffect(() => {
    const player = playerRef.current;
    if (!player || !playerReadyRef.current) return;

    try {
      player.mute();
      const liveRate = audioEngine.getPlaybackRate() || playbackRate;
      syncPlayerRate(player, liveRate);

      if (!isTheaterMode) {
        player.stopVideo();
        return;
      }

      if (isPlaying) {
        const audioTime = audioEngine.getCurrentTime();
        const videoTime = player.getCurrentTime?.() ?? audioTime;
        if (Math.abs(videoTime - audioTime) > 0.45) {
          player.seekTo(clampSeekTarget(player, audioTime), true);
          lastSeekAtRef.current = Date.now();
        }
        player.playVideo();
      } else {
        player.pauseVideo();
      }
    } catch {}
  }, [isPlaying, isTheaterMode, playbackRate]);

  // Instant manual seek & continuous 450ms drift resynchronization
  useEffect(() => {
    const unsubscribeSeek = audioEngine.addSeekListener((targetTime) => {
      const player = playerRef.current;
      if (!player || !playerReadyRef.current) return;
      try {
        player.seekTo(clampSeekTarget(player, targetTime), true);
        lastSeekAtRef.current = Date.now();
      } catch {}
    });

    const intervalId = setInterval(() => {
      const player = playerRef.current;
      if (!player || !playerReadyRef.current) return;

      const playingNow = useMonolithStore.getState().isPlaying;
      const audioRate = audioEngine.getPlaybackRate() || useMonolithStore.getState().playbackRate;
      const audioTime = Math.max(0, audioEngine.getCurrentTime());

      syncPlayerRate(player, audioRate);

      try {
        const ytState = player.getPlayerState?.();
        if (playingNow && ytState === 2) {
          player.playVideo();
        } else if (!playingNow && ytState === 1) {
          player.pauseVideo();
        }

        const videoTime = player.getCurrentTime?.() ?? audioTime;
        const target = clampSeekTarget(player, audioTime);
        const drift = Math.abs(videoTime - target);

        if (drift > 0.45) {
          // Avoid thrashing seek during active YouTube buffering
          const cooldown = ytState === 3 ? 1100 : 420;
          if (Date.now() - lastSeekAtRef.current >= cooldown) {
            player.seekTo(target, true);
            lastSeekAtRef.current = Date.now();
          }
        }
      } catch {}
    }, 450);

    return () => {
      unsubscribeSeek();
      clearInterval(intervalId);
    };
  }, [videoId]);

  return (
    <div
      className={`relative w-full h-full overflow-hidden pointer-events-none select-none transition-opacity duration-500 ${
        isReadyVisual ? 'opacity-100' : 'opacity-0'
      } ${className}`}
      aria-hidden="true"
    >
      <div
        ref={hostRef}
        className={
          cinema
            ? 'absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[177.78vh] min-w-full h-[56.25vw] min-h-full pointer-events-none'
            : 'w-full h-full scale-[1.06] pointer-events-none'
        }
      />
    </div>
  );
};

export default SyncedYouTubeVideo;
