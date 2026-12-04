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
// Wait 3300ms of uninterrupted PLAYING so YouTube's 3-second auto-hiding UI / center pause bezel (||) disappears completely under the cover mask
const SETTLE_REVEAL_DELAY_MS = 3300;
const INITIAL_SYNC_DRIFT_SEC = 2.0;
const BACKGROUND_DRIFT_SEC = 2.5;
const BACKGROUND_SEEK_COOLDOWN_MS = 10_000;
const POST_SEEK_COOLDOWN_MS = 250;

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
  const initialPlayingSyncedRef = useRef(false);
  const lastSeekAtRef = useRef(0);
  const ytStateRef = useRef(-1);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const captionsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pauseRafRef = useRef<number | null>(null);
  const onEmbedRestrictedRef = useRef(onEmbedRestricted);
  onEmbedRestrictedRef.current = onEmbedRestricted;

  const isPlaying = useMonolithStore((s) => s.isPlaying);
  const isTheaterMode = useMonolithStore((s) => s.isTheaterMode);
  const playbackRate = useMonolithStore((s) => s.playbackRate);
  const togglePlay = useMonolithStore((s) => s.togglePlay);
  const [ytState, setYtState] = useState<number>(-1);
  const [settleReady, setSettleReady] = useState(false);

  const clearSettleTimer = () => {
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  };

  const clearVisualTimers = () => {
    clearSettleTimer();
    if (captionsTimerRef.current) {
      clearTimeout(captionsTimerRef.current);
      captionsTimerRef.current = null;
    }
    if (pauseRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pauseRafRef.current);
      pauseRafRef.current = null;
    }
  };

  const resetSettleState = () => {
    clearSettleTimer();
    setSettleReady(false);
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
    iframe.tabIndex = -1;
    iframe.setAttribute('tabindex', '-1');
    iframe.setAttribute('aria-hidden', 'true');
  };

  const scheduleSettleReveal = (player: YTPlayerInstance) => {
    const st = useMonolithStore.getState();
    const stateNow = player.getPlayerState?.();
    if (!st.isPlaying || !st.isTheaterMode || stateNow !== 1) {
      resetSettleState();
      return;
    }

    // Never start the reveal countdown right after a seekTo; wait for YouTube to settle back into PLAYING
    if (lastSeekAtRef.current > 0 && Date.now() - lastSeekAtRef.current < POST_SEEK_COOLDOWN_MS) {
      return;
    }

    if (settleTimerRef.current) return;
    // Wait 3300ms of continuous PLAYING so YouTube's 3s auto-hiding UI and center pause bezel (||) fully vanish beneath the cover mask
    settleTimerRef.current = setTimeout(() => {
      settleTimerRef.current = null;
      const latest = useMonolithStore.getState();
      const liveYtState = player.getPlayerState?.();
      if (latest.isPlaying && latest.isTheaterMode && liveYtState === 1) {
        ytStateRef.current = 1;
        setYtState(1);
        setSettleReady(true);
      } else {
        setSettleReady(false);
      }
    }, SETTLE_REVEAL_DELAY_MS);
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

  const performSeek = (player: YTPlayerInstance, targetSec: number) => {
    resetSettleState();
    try {
      player.seekTo(clampSeekTarget(player, targetSec), true);
      lastSeekAtRef.current = Date.now();
    } catch {}
  };

  // Mount & tear down isolated youtube-nocookie IFrame strictly per active videoId
  useEffect(() => {
    let cancelled = false;
    playerReadyRef.current = false;
    initialPlayingSyncedRef.current = false;
    ytStateRef.current = -1;
    lastSeekAtRef.current = 0;
    clearVisualTimers();
    setYtState(-1);
    setSettleReady(false);

    const host = hostRef.current;
    if (!host || !videoId) return;

    host.innerHTML = '';
    const mountTarget = document.createElement('div');
    mountTarget.className = 'w-full h-full';
    host.appendChild(mountTarget);

    let localPlayer: YTPlayerInstance | null = null;

    loadYouTubeIframeApi()
      .then((YT) => {
        if (cancelled || !hostRef.current) return;

        const initialTime = Math.max(0, audioEngine.getCurrentTime());
        const initialStartSec = Math.max(0, Math.floor(initialTime));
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
            start: initialStartSec,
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
                if (!beyondVideoEnd && livePlaying) {
                  const seekPos = clampSeekTarget(target, liveAudioTime);
                  // Avoid redundant startup seekTo when playerVars.start already positioned playback closely
                  const currentYtPos = target.getCurrentTime?.();
                  const anchorPos =
                    typeof currentYtPos === 'number' && Number.isFinite(currentYtPos) && currentYtPos > 0
                      ? currentYtPos
                      : initialStartSec;
                  if (Math.abs(seekPos - anchorPos) > INITIAL_SYNC_DRIFT_SEC) {
                    initialPlayingSyncedRef.current = true;
                    performSeek(target, seekPos);
                  }
                  const curState = target.getPlayerState?.();
                  if (curState !== 1 && curState !== 3) {
                    target.playVideo();
                  } else if (curState === 1) {
                    ytStateRef.current = 1;
                    setYtState(1);
                    scheduleSettleReveal(target);
                  }
                } else {
                  resetSettleState();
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

              ytStateRef.current = data;
              setYtState(data);

              const st = useMonolithStore.getState();
              const activePlayback = st.isPlaying && st.isTheaterMode;

              if (data === 1) {
                disableCaptions(target);
                if (captionsTimerRef.current) clearTimeout(captionsTimerRef.current);
                captionsTimerRef.current = setTimeout(() => {
                  captionsTimerRef.current = null;
                  if (!cancelled) disableCaptions(target);
                }, 400);

                if (!activePlayback) {
                  resetSettleState();
                  try {
                    target.pauseVideo();
                  } catch {}
                  return;
                }

                const audioTime = Math.max(0, audioEngine.getCurrentTime());
                const vidDur = target.getDuration?.() ?? 0;
                const videoTime = target.getCurrentTime?.() ?? audioTime;
                const withinVideoDur = vidDur <= 1 || audioTime < vidDur - 0.5;

                if (!withinVideoDur) {
                  resetSettleState();
                  try {
                    target.pauseVideo();
                  } catch {}
                  return;
                }

                const isFirstPlaying = !initialPlayingSyncedRef.current;
                initialPlayingSyncedRef.current = true;

                if (isFirstPlaying) {
                  if (Math.abs(videoTime - audioTime) > INITIAL_SYNC_DRIFT_SEC) {
                    performSeek(target, audioTime);
                    // Keep mask opaque until YouTube returns to steady PLAYING for 3300ms after this seek
                    return;
                  }
                } else if (
                  Math.abs(videoTime - audioTime) > BACKGROUND_DRIFT_SEC &&
                  Date.now() - lastSeekAtRef.current >= BACKGROUND_SEEK_COOLDOWN_MS
                ) {
                  performSeek(target, audioTime);
                  // Keep mask opaque until YouTube returns to steady PLAYING for 3300ms after this seek
                  return;
                }

                scheduleSettleReveal(target);
              } else {
                // Any state other than PLAYING (1): immediately mask with cover art
                resetSettleState();
              }
            },
            onError: ({ data }) => {
              if (cancelled) return;
              ytStateRef.current = -1;
              setYtState(-1);
              resetSettleState();
              if (EMBED_RESTRICTED_CODES.has(data)) {
                onEmbedRestrictedRef.current?.(data);
              }
            },
          },
        });

        styleIframeElement(hostRef.current.querySelector('iframe'));
      })
      .catch(() => {
        // Non-fatal; cover mask remains cleanly visible
      });

    return () => {
      cancelled = true;
      playerReadyRef.current = false;
      ytStateRef.current = -1;
      clearVisualTimers();
      setYtState(-1);
      setSettleReady(false);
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

  // Immediate Play / Pause / Rate reaction (cover mask snaps opaque before pauseVideo())
  useEffect(() => {
    const player = playerRef.current;

    if (!isPlaying || !isTheaterMode) {
      resetSettleState();
      if (!player || !playerReadyRef.current) return;

      if (pauseRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(pauseRafRef.current);
      }
      pauseRafRef.current = requestAnimationFrame(() => {
        pauseRafRef.current = null;
        const latest = useMonolithStore.getState();
        if (!latest.isPlaying || !latest.isTheaterMode) {
          try {
            player.pauseVideo();
          } catch {}
        }
      });
      return;
    }

    if (!player || !playerReadyRef.current) return;

    try {
      player.mute();
      const liveRate = audioEngine.getPlaybackRate() || playbackRate;
      syncPlayerRate(player, liveRate);

      disableCaptions(player);
      const audioTime = Math.max(0, audioEngine.getCurrentTime());
      const vidDur = player.getDuration?.() ?? 0;
      if (vidDur > 1 && audioTime >= vidDur - 0.5) {
        resetSettleState();
        player.pauseVideo();
        return;
      }

      const videoTime = player.getCurrentTime?.() ?? audioTime;
      let didSeek = false;
      if (
        Math.abs(videoTime - audioTime) > BACKGROUND_DRIFT_SEC &&
        Date.now() - lastSeekAtRef.current >= BACKGROUND_SEEK_COOLDOWN_MS
      ) {
        performSeek(player, audioTime);
        didSeek = true;
      }

      const currentYtState = player.getPlayerState?.();
      if (currentYtState !== 1 && currentYtState !== 3) {
        player.playVideo();
      } else if (currentYtState === 1 && !didSeek) {
        ytStateRef.current = 1;
        setYtState(1);
        scheduleSettleReveal(player);
      }
    } catch {}
  }, [isPlaying, isTheaterMode, playbackRate]);

  // Instant manual seek (re-masks for 3300ms) & periodic soft drift resync (> 2.5s, max once per 10s)
  useEffect(() => {
    const unsubscribeSeek = audioEngine.addSeekListener((targetTime) => {
      const player = playerRef.current;
      resetSettleState();
      if (!player || !playerReadyRef.current) return;
      try {
        const vidDur = player.getDuration?.() ?? 0;
        if (vidDur > 1 && targetTime >= vidDur - 0.5) {
          player.pauseVideo();
          return;
        }
        performSeek(player, targetTime);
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
        const liveState = player.getPlayerState?.() ?? -1;
        if (liveState !== ytStateRef.current) {
          ytStateRef.current = liveState;
          setYtState(liveState);
          if (liveState !== 1) {
            resetSettleState();
          }
        }

        const vidDur = player.getDuration?.() ?? 0;
        const beyondVideoEnd = vidDur > 1 && audioTime >= vidDur - 0.5;

        if (playingNow && theaterOpen && !beyondVideoEnd && (liveState === 2 || liveState === 5 || liveState === -1)) {
          player.playVideo();
        } else if ((!playingNow || !theaterOpen || beyondVideoEnd) && (liveState === 1 || liveState === 3)) {
          resetSettleState();
          requestAnimationFrame(() => {
            try {
              player.pauseVideo();
            } catch {}
          });
        }

        if (!playingNow || !theaterOpen || beyondVideoEnd || liveState !== 1) {
          return;
        }

        const videoTime = player.getCurrentTime?.() ?? audioTime;
        const target = clampSeekTarget(player, audioTime);
        const drift = Math.abs(videoTime - target);

        if (
          drift > BACKGROUND_DRIFT_SEC &&
          Date.now() - lastSeekAtRef.current >= BACKGROUND_SEEK_COOLDOWN_MS
        ) {
          performSeek(player, target);
          return;
        }

        scheduleSettleReveal(player);
      } catch {}
    }, 500);

    return () => {
      unsubscribeSeek();
      clearInterval(intervalId);
    };
  }, [videoId]);

  const showVideo = isPlaying && isTheaterMode && ytState === 1 && settleReady;

  const outerContainerClass = cinema
    ? `absolute inset-0 overflow-hidden bg-black pointer-events-none select-none ${className}`
    : `relative w-full aspect-video overflow-hidden bg-black select-none ${className}`;

  const overscanWrapperClass = cinema
    ? 'z-10 absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[max(100%,177.78vh)] h-[max(56.25vw,100%)] min-w-full min-h-full aspect-video scale-[1.32] pointer-events-none select-none [&_iframe]:!w-full [&_iframe]:!h-full [&_iframe]:!border-0 [&_iframe]:pointer-events-none'
    : 'z-10 absolute left-0 right-0 -top-[150px] h-[calc(100%+300px)] pointer-events-none select-none [&_iframe]:!w-full [&_iframe]:!h-full [&_iframe]:!border-0 [&_iframe]:pointer-events-none';

  return (
    <div className={outerContainerClass}>
      {/* Layer 1 (z-10): Overscanned YouTube wrapper (iframe pushed outside bounds; YT.Player replaces inner child only) */}
      <div
        className={`${overscanWrapperClass} ${
          showVideo ? 'opacity-100 transition-opacity duration-300' : 'opacity-0 transition-none'
        }`}
        tabIndex={-1}
        aria-hidden="true"
      >
        <div
          ref={hostRef}
          className="w-full h-full pointer-events-none select-none"
          tabIndex={-1}
          aria-hidden="true"
        />
      </div>

      {/* Layer 2 (z-20): Instant opaque cover mask hiding pause/end/title overlays */}
      <div
        className={`absolute inset-0 z-20 bg-black pointer-events-none ${
          showVideo ? 'opacity-0 transition-opacity duration-300' : 'opacity-100 transition-none'
        }`}
      >
        <CoverArt
          seed={coverSeed}
          coverUrl={coverUrl}
          coverFallbacks={coverFallbacks}
          size={640}
          className="!w-full !h-full object-cover opacity-90 rounded-none border-0"
        />

        {!cinema && isPlaying && !showVideo && (
          <div className="absolute bottom-3 right-3 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/80 border border-white/15 text-[10px] font-mono text-white/85">
            <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)]" />
            <span>{t('theater.bufferingVideo')}</span>
          </div>
        )}
      </div>

      {/* Layer 3 (z-30): Transparent Play / Pause click layer above cover mask */}
      {!cinema && (
        <div
          role="button"
          tabIndex={0}
          onClick={() => {
            void togglePlay();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              void togglePlay();
            }
          }}
          aria-label={isPlaying ? t('player.pause') : t('player.play')}
          className="absolute inset-0 z-30 cursor-pointer"
        />
      )}
    </div>
  );
};

export default SyncedYouTubeVideo;
