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
  getIframe?: () => HTMLIFrameElement | undefined;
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
  const hasRevealedRef = useRef(false);
  const initialSyncDoneRef = useRef(false);
  const playingStateSinceRef = useRef(0);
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

  const styleIframeElement = (iframe: HTMLIFrameElement | null | undefined) => {
    if (!iframe) return;
    iframe.style.width = '100%';
    iframe.style.height = '100%';
    iframe.style.border = '0';
    iframe.style.display = 'block';
    iframe.style.pointerEvents = 'none';
    iframe.style.userSelect = 'none';
    iframe.className = 'pointer-events-none select-none';
    iframe.setAttribute('tabindex', '-1');
    iframe.setAttribute('aria-hidden', 'true');
  };

  const scheduleVideoReveal = (player: YTPlayerInstance) => {
    const st = useMonolithStore.getState();
    if (!st.isPlaying || !st.isTheaterMode) {
      hasRevealedRef.current = false;
      playingStateSinceRef.current = 0;
      setIsVideoVisible(false);
      return;
    }

    if (hasRevealedRef.current) {
      if (revealTimerRef.current) {
        clearTimeout(revealTimerRef.current);
        revealTimerRef.current = null;
      }
      setIsVideoVisible(true);
      return;
    }

    if (!playingStateSinceRef.current) {
      playingStateSinceRef.current = Date.now();
    }

    if (revealTimerRef.current) return;
    // Allow brief YouTube top-title fade underneath the cover mask, guaranteeing unmask within 300ms
    revealTimerRef.current = setTimeout(() => {
      revealTimerRef.current = null;
      const latest = useMonolithStore.getState();
      const ytState = player.getPlayerState?.();
      if (latest.isPlaying && latest.isTheaterMode && (ytState === 1 || ytState === 3)) {
        hasRevealedRef.current = true;
        setIsVideoVisible(true);
      }
    }, 300);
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
    hasRevealedRef.current = false;
    initialSyncDoneRef.current = false;
    playingStateSinceRef.current = 0;
    lastSeekAtRef.current = 0;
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
        const safeOrigin =
          typeof window !== 'undefined' && window.location.origin.startsWith('http')
            ? window.location.origin
            : undefined;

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
            origin: safeOrigin,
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
              styleIframeElement(target.getIframe?.() ?? hostRef.current?.querySelector('iframe'));
              disableCaptions(target);

              try {
                target.mute();
                target.setVolume(0);
              } catch {}

              const liveAudioTime = Math.max(0, audioEngine.getCurrentTime() || initialTime);
              const st = useMonolithStore.getState();
              const livePlaying = st.isPlaying && st.isTheaterMode;
              const liveRate = audioEngine.getPlaybackRate() || st.playbackRate;

              syncPlayerRate(target, liveRate);
              try {
                const vidDur = target.getDuration?.() ?? 0;
                const beyondVideoEnd = vidDur > 1 && liveAudioTime >= vidDur - 0.5;
                if (!beyondVideoEnd) {
                  const seekPos = clampSeekTarget(target, liveAudioTime);
                  if (seekPos > 0.35) {
                    target.seekTo(seekPos, true);
                    lastSeekAtRef.current = Date.now();
                  }
                  if (livePlaying) {
                    target.playVideo();
                  } else {
                    hasRevealedRef.current = false;
                    setIsVideoVisible(false);
                    target.pauseVideo();
                  }
                } else {
                  hasRevealedRef.current = false;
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

              const st = useMonolithStore.getState();
              const activePlayback = st.isPlaying && st.isTheaterMode;

              // YT Playing (1): disable captions, perform at most coarse drift alignment (never micro-seek thrash), reveal
              if (data === 1) {
                disableCaptions(target);
                if (captionsTimerRef.current) clearTimeout(captionsTimerRef.current);
                captionsTimerRef.current = setTimeout(() => {
                  captionsTimerRef.current = null;
                  if (!cancelled) disableCaptions(target);
                }, 400);

                if (!activePlayback) {
                  hasRevealedRef.current = false;
                  setIsVideoVisible(false);
                  try {
                    target.pauseVideo();
                  } catch {}
                  return;
                }

                const audioTime = Math.max(0, audioEngine.getCurrentTime());
                const vidDur = target.getDuration?.() ?? 0;
                const videoTime = target.getCurrentTime?.() ?? audioTime;
                const withinVideoDur = vidDur <= 1 || audioTime < vidDur - 0.5;
                if (
                  withinVideoDur &&
                  Math.abs(videoTime - audioTime) > 0.75 &&
                  (!initialSyncDoneRef.current || Date.now() - lastSeekAtRef.current >= 2000)
                ) {
                  try {
                    target.seekTo(clampSeekTarget(target, audioTime), true);
                    lastSeekAtRef.current = Date.now();
                  } catch {}
                }
                initialSyncDoneRef.current = true;
                if (!playingStateSinceRef.current) {
                  playingStateSinceRef.current = Date.now();
                }

                scheduleVideoReveal(target);
              } else if (data === 3) {
                // BUFFERING (3): keep currently revealed frame visible to prevent cover-mask flashing
                if (!activePlayback || !hasRevealedRef.current) {
                  playingStateSinceRef.current = 0;
                  setIsVideoVisible(false);
                }
              } else if (data === 0) {
                // ENDED (0)
                if (revealTimerRef.current) {
                  clearTimeout(revealTimerRef.current);
                  revealTimerRef.current = null;
                }
                playingStateSinceRef.current = 0;
                hasRevealedRef.current = false;
                setIsVideoVisible(false);
              } else if (!activePlayback || !hasRevealedRef.current) {
                if (revealTimerRef.current) {
                  clearTimeout(revealTimerRef.current);
                  revealTimerRef.current = null;
                }
                playingStateSinceRef.current = 0;
                setIsVideoVisible(false);
              }
            },
            onError: ({ data }) => {
              if (cancelled) return;
              hasRevealedRef.current = false;
              setIsVideoVisible(false);
              if (EMBED_RESTRICTED_CODES.has(data)) {
                onEmbedRestrictedRef.current?.(data);
              }
            },
          },
        });

        // Style injected iframe strictly non-interactive & unfocusable
        styleIframeElement(hostRef.current.querySelector('iframe'));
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

  // Immediate Play / Pause / Rate reaction
  useEffect(() => {
    const player = playerRef.current;
    if (!isPlaying || !isTheaterMode) {
      if (revealTimerRef.current) {
        clearTimeout(revealTimerRef.current);
        revealTimerRef.current = null;
      }
      hasRevealedRef.current = false;
      setIsVideoVisible(false);
    }

    if (!player || !playerReadyRef.current) return;

    try {
      player.mute();
      const liveRate = audioEngine.getPlaybackRate() || playbackRate;
      syncPlayerRate(player, liveRate);

      if (!isTheaterMode) {
        player.pauseVideo();
        return;
      }

      if (isPlaying) {
        disableCaptions(player);
        const audioTime = Math.max(0, audioEngine.getCurrentTime());
        const vidDur = player.getDuration?.() ?? 0;
        if (vidDur > 1 && audioTime >= vidDur - 0.5) {
          playingStateSinceRef.current = 0;
          hasRevealedRef.current = false;
          setIsVideoVisible(false);
          return;
        }
        const videoTime = player.getCurrentTime?.() ?? audioTime;
        if (
          Math.abs(videoTime - audioTime) > 0.75 &&
          Date.now() - lastSeekAtRef.current >= 2000
        ) {
          player.seekTo(clampSeekTarget(player, audioTime), true);
          lastSeekAtRef.current = Date.now();
        }
        const ytState = player.getPlayerState?.();
        if (ytState !== 1 && ytState !== 3) {
          player.playVideo();
        }
        if (ytState === 1 || (ytState === 3 && hasRevealedRef.current)) {
          scheduleVideoReveal(player);
        }
      } else {
        playingStateSinceRef.current = 0;
        player.pauseVideo();
      }
    } catch {}
  }, [isPlaying, isTheaterMode, playbackRate]);

  // Instant manual seek & 600ms drift resync (> 0.75s, max once per 2s) + 300ms unmask failsafe
  useEffect(() => {
    const unsubscribeSeek = audioEngine.addSeekListener((targetTime) => {
      const player = playerRef.current;
      if (!player || !playerReadyRef.current) return;
      try {
        const vidDur = player.getDuration?.() ?? 0;
        if (vidDur > 1 && targetTime >= vidDur - 0.5) {
          playingStateSinceRef.current = 0;
          hasRevealedRef.current = false;
          setIsVideoVisible(false);
          player.pauseVideo();
          return;
        }
        player.seekTo(clampSeekTarget(player, targetTime), true);
        lastSeekAtRef.current = Date.now();
      } catch {}
    });

    const intervalId = setInterval(() => {
      const player = playerRef.current;
      if (!player || !playerReadyRef.current) return;

      const st = useMonolithStore.getState();
      const playingNow = st.isPlaying;
      const theaterOpen = st.isTheaterMode;
      const audioRate = audioEngine.getPlaybackRate() || st.playbackRate;
      const audioTime = Math.max(0, audioEngine.getCurrentTime());

      syncPlayerRate(player, audioRate);

      try {
        const ytState = player.getPlayerState?.();
        const vidDur = player.getDuration?.() ?? 0;
        const beyondVideoEnd = vidDur > 1 && audioTime >= vidDur - 0.5;

        if (playingNow && theaterOpen && !beyondVideoEnd && (ytState === 2 || ytState === 5 || ytState === -1)) {
          player.playVideo();
        } else if ((!playingNow || !theaterOpen || beyondVideoEnd) && (ytState === 1 || ytState === 3)) {
          player.pauseVideo();
          playingStateSinceRef.current = 0;
          hasRevealedRef.current = false;
          setIsVideoVisible(false);
        }

        if (!playingNow || !theaterOpen || beyondVideoEnd) {
          return;
        }

        // Failsafe: guarantee unmasking within 300ms once YT is actively PLAYING (1) while audio plays
        if (ytState === 1) {
          if (!playingStateSinceRef.current) {
            playingStateSinceRef.current = Date.now();
          }
          if (hasRevealedRef.current || Date.now() - playingStateSinceRef.current >= 300) {
            if (revealTimerRef.current) {
              clearTimeout(revealTimerRef.current);
              revealTimerRef.current = null;
            }
            hasRevealedRef.current = true;
            setIsVideoVisible(true);
          } else {
            scheduleVideoReveal(player);
          }
        }

        if (ytState !== 1) {
          return;
        }

        const videoTime = player.getCurrentTime?.() ?? audioTime;
        const target = clampSeekTarget(player, audioTime);
        const drift = Math.abs(videoTime - target);

        if (drift > 0.75 && Date.now() - lastSeekAtRef.current >= 2000) {
          player.seekTo(target, true);
          lastSeekAtRef.current = Date.now();
        }
      } catch {}
    }, 600);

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
          className={
            cinema
              ? 'absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[177.78vh] min-w-full h-[56.25vw] min-h-full aspect-video scale-[1.24] pointer-events-none select-none'
              : 'absolute inset-0 w-full h-full aspect-video scale-[1.12] pointer-events-none select-none'
          }
        />
      </div>

      {/* Layer 2: Seamless MONOLITH Cover Mask during Pause / Initial Load */}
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
          className="!w-full !h-full object-cover rounded-none border-0"
        />
        <div
          className={`absolute inset-0 transition-colors duration-300 ${
            isPlaying ? 'bg-black/45' : 'bg-black/35'
          }`}
        />

        {!cinema && isPlaying && !isVideoVisible && (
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
