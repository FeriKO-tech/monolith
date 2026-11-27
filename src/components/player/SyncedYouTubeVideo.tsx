'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import audioEngine from '@/lib/audioEngine';
import { useMonolithStore } from '@/lib/store';
import { CoverArt } from '@/components/ui/CoverArt';
import { useTranslation } from '@/lib/i18n';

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
  unloadModule?: (moduleName: string) => void;
  setOption?: (moduleName: string, option: string, value: unknown) => void;
  destroy: () => void;
}

interface YTNamespace {
  Player: new (
    element: HTMLElement | string,
    options: {
      host?: string;
      videoId: string;
      width?: string | number;
      height?: string | number;
      playerVars?: Record<string, string | number | undefined>;
      events?: {
        onReady?: (event: { target: YTPlayerInstance }) => void;
        onStateChange?: (event: { target: YTPlayerInstance; data: number }) => void;
        onApiChange?: (event: { target: YTPlayerInstance }) => void;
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

function disableCaptions(player: YTPlayerInstance): void {
  try {
    player.unloadModule?.('captions');
  } catch {}
  try {
    player.unloadModule?.('cc');
  } catch {}
  try {
    player.setOption?.('captions', 'track', {});
  } catch {}
  try {
    player.setOption?.('cc', 'track', {});
  } catch {}
}

interface SyncedYouTubeVideoProps {
  videoId: string;
  cinema?: boolean;
  coverSeed?: number;
  coverUrl?: string;
  coverFallbacks?: string[];
  onEmbedRestricted?: (errorCode: number) => void;
  className?: string;
}

export const SyncedYouTubeVideo: React.FC<SyncedYouTubeVideoProps> = ({
  videoId,
  cinema = false,
  coverSeed = 42,
  coverUrl,
  coverFallbacks,
  onEmbedRestricted,
  className = '',
}) => {
  const { t } = useTranslation();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayerInstance | null>(null);
  const playerReadyRef = useRef(false);
  const lastSeekAtRef = useRef(0);
  const revealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const captionsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onEmbedRestrictedRef = useRef(onEmbedRestricted);
  onEmbedRestrictedRef.current = onEmbedRestricted;

  const isPlaying = useMonolithStore((s) => s.isPlaying);
  const isTheaterMode = useMonolithStore((s) => s.isTheaterMode);
  const playbackRate = useMonolithStore((s) => s.playbackRate);
  const togglePlay = useMonolithStore((s) => s.togglePlay);
  const [isVideoVisible, setIsVideoVisible] = useState(false);

  const clearVisualTimers = () => {
    if (revealTimerRef.current) {
      clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }
    if (captionsTimerRef.current) {
      clearTimeout(captionsTimerRef.current);
      captionsTimerRef.current = null;
    }
  };

  const scheduleVideoReveal = (player: YTPlayerInstance) => {
    if (!useMonolithStore.getState().isPlaying || !useMonolithStore.getState().isTheaterMode) {
      setIsVideoVisible(false);
      return;
    }
    if (revealTimerRef.current) clearTimeout(revealTimerRef.current);
    // Allow YouTube header banner (~350ms) to fade out underneath the cover mask before revealing clip
    revealTimerRef.current = setTimeout(() => {
      revealTimerRef.current = null;
      const st = useMonolithStore.getState();
      const ytState = player.getPlayerState?.();
      if (st.isPlaying && st.isTheaterMode && ytState === 1) {
        setIsVideoVisible(true);
      }
    }, 350);
  };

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

  // Mount & tear down isolated youtube-nocookie IFrame strictly per active videoId
  useEffect(() => {
    let cancelled = false;
    playerReadyRef.current = false;
    clearVisualTimers();
    setIsVideoVisible(false);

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

        const initialTime = Math.max(0, audioEngine.getCurrentTime());

        localPlayer = new YT.Player(mountTarget, {
          host: 'https://www.youtube-nocookie.com',
          videoId,
          width: '100%',
          height: '100%',
          playerVars: {
            autoplay: 1,
            mute: 1,
            controls: 0,
            disablekb: 1,
            fs: 0,
            rel: 0,
            iv_load_policy: 3,
            cc_load_policy: 0,
            playsinline: 1,
            modestbranding: 1,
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
              disableCaptions(target);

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
                  setIsVideoVisible(false);
                  target.pauseVideo();
                }
              } catch {}
            },
            onApiChange: ({ target }) => {
              if (!cancelled) {
                disableCaptions(target);
              }
            },
            onStateChange: ({ target, data }) => {
              if (cancelled) return;
              try {
                target.mute();
              } catch {}

              // YT Playing (1): disable captions immediately + 400ms later, align drift & schedule mask reveal
              if (data === 1) {
                disableCaptions(target);
                if (captionsTimerRef.current) clearTimeout(captionsTimerRef.current);
                captionsTimerRef.current = setTimeout(() => {
                  captionsTimerRef.current = null;
                  if (!cancelled) disableCaptions(target);
                }, 400);

                const playingNow = useMonolithStore.getState().isPlaying;
                if (!playingNow) {
                  setIsVideoVisible(false);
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

                scheduleVideoReveal(target);
              } else {
                // UNSTARTED (-1), ENDED (0), PAUSED (2), BUFFERING (3), CUED (5): keep hidden behind cover mask
                if (revealTimerRef.current) {
                  clearTimeout(revealTimerRef.current);
                  revealTimerRef.current = null;
                }
                setIsVideoVisible(false);
              }
            },
            onError: ({ data }) => {
              if (cancelled) return;
              setIsVideoVisible(false);
              if (EMBED_RESTRICTED_CODES.has(data)) {
                onEmbedRestrictedRef.current?.(data);
              }
            },
          },
        });

        // Style injected iframe strictly non-interactive & unfocusable
        const iframe = hostRef.current.querySelector('iframe');
        if (iframe) {
          iframe.style.width = '100%';
          iframe.style.height = '100%';
          iframe.style.border = '0';
          iframe.style.pointerEvents = 'none';
          iframe.style.userSelect = 'none';
          iframe.className = 'pointer-events-none select-none';
          iframe.setAttribute('tabindex', '-1');
          iframe.setAttribute('aria-hidden', 'true');
        }
      })
      .catch(() => {
        // Non-fatal; cover mask remains cleanly visible
      });

    return () => {
      cancelled = true;
      playerReadyRef.current = false;
      clearVisualTimers();
      setIsVideoVisible(false);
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

  // Immediate Play / Pause / Rate reaction (instantly mask on pause)
  useEffect(() => {
    const player = playerRef.current;
    if (!isPlaying || !isTheaterMode) {
      if (revealTimerRef.current) {
        clearTimeout(revealTimerRef.current);
        revealTimerRef.current = null;
      }
      setIsVideoVisible(false);
    }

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
        disableCaptions(player);
        const audioTime = audioEngine.getCurrentTime();
        const videoTime = player.getCurrentTime?.() ?? audioTime;
        if (Math.abs(videoTime - audioTime) > 0.45) {
          player.seekTo(clampSeekTarget(player, audioTime), true);
          lastSeekAtRef.current = Date.now();
        }
        player.playVideo();
        if (player.getPlayerState?.() === 1) {
          scheduleVideoReveal(player);
        }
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
      const theaterOpen = useMonolithStore.getState().isTheaterMode;
      const audioRate = audioEngine.getPlaybackRate() || useMonolithStore.getState().playbackRate;
      const audioTime = Math.max(0, audioEngine.getCurrentTime());

      syncPlayerRate(player, audioRate);

      try {
        const ytState = player.getPlayerState?.();
        if (playingNow && theaterOpen && ytState === 2) {
          player.playVideo();
        } else if ((!playingNow || !theaterOpen) && ytState === 1) {
          player.pauseVideo();
          setIsVideoVisible(false);
        }

        const videoTime = player.getCurrentTime?.() ?? audioTime;
        const target = clampSeekTarget(player, audioTime);
        const drift = Math.abs(videoTime - target);

        if (drift > 0.45) {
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

  const containerClass = cinema
    ? `absolute inset-0 overflow-hidden bg-black pointer-events-none select-none ${className}`
    : `relative w-full aspect-video overflow-hidden bg-black select-none ${className}`;

  return (
    <div className={containerClass}>
      {/* Layer 1: Clipped & Over-scanned YouTube IFrame (top/bottom UI pushed outside 16:9 frame) */}
      <div
        className={`absolute inset-0 transition-opacity duration-300 pointer-events-none select-none ${
          isVideoVisible && isPlaying ? 'opacity-100' : 'opacity-0'
        }`}
        aria-hidden="true"
      >
        <div
          ref={hostRef}
          style={
            cinema
              ? undefined
              : {
                  position: 'absolute',
                  left: 0,
                  width: '100%',
                  top: '-110px',
                  height: 'calc(100% + 220px)',
                }
          }
          className={
            cinema
              ? 'absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[177.78vh] min-w-full h-[56.25vw] min-h-full aspect-video scale-[1.28] pointer-events-none select-none'
              : 'pointer-events-none select-none'
          }
        />
      </div>

      {/* Layer 2: Seamless MONOLITH Cover Mask during Pause / Load / Buffering */}
      <div
        className={`absolute inset-0 z-10 transition-opacity duration-300 pointer-events-none ${
          isVideoVisible && isPlaying ? 'opacity-0' : 'opacity-100'
        }`}
      >
        <CoverArt
          seed={coverSeed}
          coverUrl={coverUrl}
          coverFallbacks={coverFallbacks}
          size={640}
          className="w-full h-full object-cover"
        />
        <div
          className={`absolute inset-0 transition-colors duration-300 ${
            isPlaying ? 'bg-black/45' : 'bg-black/35'
          }`}
        />

        {!cinema && isPlaying && (
          <div className="absolute bottom-3 right-3 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/75 border border-white/15 backdrop-blur-md text-[10px] font-mono text-white/85">
            <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)]" />
            <span>{t('theater.bufferingVideo')}</span>
          </div>
        )}
      </div>

      {/* Layer 3: Transparent Interactive Play / Pause Layer for Card Clip */}
      {!cinema && (
        <button
          type="button"
          onClick={() => {
            void togglePlay();
          }}
          aria-label={isPlaying ? t('player.pause') : t('player.play')}
          className="absolute inset-0 z-20 w-full h-full bg-transparent cursor-pointer focus:outline-none"
        />
      )}
    </div>
  );
};

export default SyncedYouTubeVideo;
