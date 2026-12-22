'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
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
  setPlaybackQuality?: (suggestedQuality: string) => void;
  setPlaybackQualityRange?: (minQuality: string, maxQuality?: string) => void;
  getAvailableQualityLevels?: () => string[];
  getPlaybackQuality?: () => string;
  setSize?: (width: number, height: number) => void;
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
const PREFERRED_YT_QUALITIES = ['hd1080', 'hd720', 'large'] as const;
const EMBED_RESTRICTED_CODES = new Set([100, 101, 150]);
// Wait 4500ms of uninterrupted PLAYING (with live opacity-100 iframe under the opaque z-20 cover mask) so YouTube's auto-hiding UI / center pause bezel (||) disappears completely
const SETTLE_REVEAL_DELAY_MS = 4500;
const RECOVERY_REVEAL_DELAY_MS = 900;
const INITIAL_SYNC_DRIFT_SEC = 2.0;
const BACKGROUND_DRIFT_SEC = 2.5;
const FOCUS_RESYNC_DRIFT_SEC = 1.5;
const BACKGROUND_SEEK_COOLDOWN_MS = 10_000;
const POST_SEEK_COOLDOWN_MS = 250;
const AUTO_RESUME_COOLDOWN_MS = 1200;
const MAX_AUTO_RESUME_ATTEMPTS = 5;
const FROZEN_CHECK_INTERVAL_MS = 2000;
const FROZEN_FRAME_EPSILON_SEC = 0.05;
const FROZEN_KICK_COOLDOWN_MS = 5000;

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

function requestPreferredPlaybackQuality(player: YTPlayerInstance): void {
  if (useMonolithStore.getState().audioQuality === 'saver') return;
  let targetMax: string = 'hd1080';
  let targetMin: string = 'hd720';
  try {
    const levels = player.getAvailableQualityLevels?.();
    if (Array.isArray(levels) && levels.length > 0) {
      const best = PREFERRED_YT_QUALITIES.find((q) => levels.includes(q));
      if (best) {
        targetMax = best;
        targetMin = levels.includes('hd720') ? 'hd720' : best;
      }
    }
  } catch {}
  try {
    player.setPlaybackQualityRange?.(targetMin, targetMax);
  } catch {}
  try {
    player.setPlaybackQuality?.(targetMax);
  } catch {}
}

function waitForMeasurableHost(
  host: HTMLElement,
  isCancelled: () => boolean
): Promise<{ width: number; height: number }> {
  const readSize = () => {
    const rect = host.getBoundingClientRect();
    return {
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  };

  const initial = readSize();
  if (initial.width >= 160 && initial.height >= 90) {
    return Promise.resolve(initial);
  }

  return new Promise((resolve) => {
    let settled = false;
    let ro: ResizeObserver | null = null;
    let rafId = 0;

    const finish = (size: { width: number; height: number }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      ro?.disconnect();
      resolve(size);
    };

    const check = () => {
      if (isCancelled()) {
        finish(readSize());
        return;
      }
      const next = readSize();
      if (next.width >= 160 && next.height >= 90) {
        finish(next);
      }
    };

    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => check());
      ro.observe(host);
    }
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => check());
    }
    const timer = setTimeout(() => finish(readSize()), 600);
  });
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
  const hasRevealedOnceRef = useRef(false);
  const settleReadyRef = useRef(false);
  const pendingShortRevealRef = useRef(false);
  const lastSeekAtRef = useRef(0);
  const lastAutoResumeAtRef = useRef(0);
  const autoResumeAttemptsRef = useRef(0);
  const expectedPauseUntilRef = useRef(0);
  const lastFrozenCheckAtRef = useRef(0);
  const lastObservedYtTimeRef = useRef<number | null>(null);
  const lastObservedAudioTimeRef = useRef<number | null>(null);
  const frozenStreakRef = useRef(0);
  const lastFrozenKickAtRef = useRef(0);
  const ytStateRef = useRef(-1);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pauseRafRef = useRef<number | null>(null);
  const onEmbedRestrictedRef = useRef(onEmbedRestricted);

  const isPlaying = useMonolithStore((s) => s.isPlaying);
  const isTheaterMode = useMonolithStore((s) => s.isTheaterMode);
  const playbackRate = useMonolithStore((s) => s.playbackRate);
  const togglePlay = useMonolithStore((s) => s.togglePlay);
  const isPlayingRef = useRef(isPlaying);
  const isTheaterModeRef = useRef(isTheaterMode);

  useEffect(() => {
    onEmbedRestrictedRef.current = onEmbedRestricted;
    isPlayingRef.current = isPlaying;
    isTheaterModeRef.current = isTheaterMode;
  }, [onEmbedRestricted, isPlaying, isTheaterMode]);

  const [ytStateEntry, setYtStateEntry] = useState<{ videoId: string; state: number }>({
    videoId: '',
    state: -1,
  });
  const [settleReadyEntry, setSettleReadyEntry] = useState<{ videoId: string; ready: boolean }>({
    videoId: '',
    ready: false,
  });
  const ytState = ytStateEntry.videoId === videoId ? ytStateEntry.state : -1;
  const settleReady = settleReadyEntry.videoId === videoId ? settleReadyEntry.ready : false;

  const setYtState = useCallback(
    (state: number) => {
      setYtStateEntry({ videoId, state });
    },
    [videoId]
  );

  const applySettleReady = useCallback(
    (ready: boolean) => {
      settleReadyRef.current = ready;
      if (ready) {
        hasRevealedOnceRef.current = true;
        pendingShortRevealRef.current = false;
        autoResumeAttemptsRef.current = 0;
      }
      setSettleReadyEntry({ videoId, ready });
    },
    [videoId]
  );

  const resetFrozenDetector = useCallback(() => {
    lastFrozenCheckAtRef.current = 0;
    lastObservedYtTimeRef.current = null;
    lastObservedAudioTimeRef.current = null;
    frozenStreakRef.current = 0;
  }, []);

  const pausePlayerIntentionally = useCallback((player: YTPlayerInstance) => {
    expectedPauseUntilRef.current = Date.now() + 1500;
    try {
      player.pauseVideo();
    } catch {}
  }, []);

  const cancelPendingPauseRaf = useCallback(() => {
    if (pauseRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pauseRafRef.current);
      pauseRafRef.current = null;
    }
  }, []);

  const scheduleIntentionalPause = useCallback(
    (player: YTPlayerInstance, checkBeyondVideoEnd = false) => {
      cancelPendingPauseRaf();
      if (typeof document !== 'undefined' && document.hidden) {
        pausePlayerIntentionally(player);
        return;
      }
      pauseRafRef.current = requestAnimationFrame(() => {
        pauseRafRef.current = null;
        const latest = useMonolithStore.getState();
        const vidDur = checkBeyondVideoEnd ? player.getDuration?.() ?? 0 : 0;
        const liveAudioTime = checkBeyondVideoEnd ? Math.max(0, audioEngine.getCurrentTime()) : 0;
        const beyondVideoEnd =
          checkBeyondVideoEnd && vidDur > 1 && liveAudioTime >= vidDur - 0.5;
        if (!latest.isPlaying || !latest.isTheaterMode || beyondVideoEnd) {
          pausePlayerIntentionally(player);
        }
      });
    },
    [cancelPendingPauseRaf, pausePlayerIntentionally]
  );

  const clearSettleTimer = useCallback(() => {
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);

  const clearVisualTimers = useCallback(() => {
    clearSettleTimer();
    if (pauseRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pauseRafRef.current);
      pauseRafRef.current = null;
    }
  }, [clearSettleTimer]);

  const resetSettleRefsOnly = useCallback(
    (preserveShortReveal = false) => {
      clearSettleTimer();
      if (!preserveShortReveal) {
        pendingShortRevealRef.current = false;
      }
      settleReadyRef.current = false;
    },
    [clearSettleTimer]
  );

  const resetSettleState = useCallback(
    (preserveShortReveal = false) => {
      resetSettleRefsOnly(preserveShortReveal);
      applySettleReady(false);
    },
    [resetSettleRefsOnly, applySettleReady]
  );

  const styleIframeElement = useCallback((iframe: HTMLIFrameElement | null | undefined) => {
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
  }, []);

  const scheduleSettleReveal = useCallback(
    (player: YTPlayerInstance, customDelayMs?: number) => {
      const st = useMonolithStore.getState();
      const stateNow = player.getPlayerState?.();
      if (!st.isPlaying || !st.isTheaterMode || stateNow !== 1) {
        resetSettleRefsOnly();
        return;
      }

      if (settleReadyRef.current) return;

      // Never start the reveal countdown right after a seekTo; wait for YouTube to settle back into PLAYING
      if (lastSeekAtRef.current > 0 && Date.now() - lastSeekAtRef.current < POST_SEEK_COOLDOWN_MS) {
        return;
      }

      if (settleTimerRef.current) return;
      const delayMs =
        typeof customDelayMs === 'number'
          ? customDelayMs
          : pendingShortRevealRef.current && hasRevealedOnceRef.current
          ? RECOVERY_REVEAL_DELAY_MS
          : SETTLE_REVEAL_DELAY_MS;
      // Wait 4500ms on initial start / manual seek (or 900ms on focus/decoder recovery after already revealed)
      settleTimerRef.current = setTimeout(() => {
        settleTimerRef.current = null;
        const latest = useMonolithStore.getState();
        const liveYtState = player.getPlayerState?.();
        if (latest.isPlaying && latest.isTheaterMode && liveYtState === 1) {
          ytStateRef.current = 1;
          setYtState(1);
          applySettleReady(true);
        } else {
          applySettleReady(false);
        }
      }, delayMs);
    },
    [resetSettleRefsOnly, setYtState, applySettleReady]
  );

  const syncPlayerRate = useCallback((player: YTPlayerInstance, rawRate: number) => {
    try {
      const snapped = snapToYoutubeRate(rawRate, player.getAvailablePlaybackRates?.());
      const currentRate = player.getPlaybackRate?.();
      if (currentRate === undefined || Math.abs(currentRate - snapped) > 0.01) {
        player.setPlaybackRate(snapped);
      }
    } catch {}
  }, []);

  const clampSeekTarget = useCallback((player: YTPlayerInstance, targetSec: number) => {
    const safeTarget = Math.max(0, targetSec);
    try {
      const vidDur = player.getDuration?.() ?? 0;
      if (vidDur > 0.5) {
        return Math.min(safeTarget, Math.max(0, vidDur - 0.3));
      }
    } catch {}
    return safeTarget;
  }, []);

  const performSeek = useCallback(
    (player: YTPlayerInstance, targetSec: number, shortRecovery = false) => {
      if (shortRecovery && hasRevealedOnceRef.current) {
        pendingShortRevealRef.current = true;
        resetSettleState(true);
      } else {
        resetSettleState(false);
      }
      resetFrozenDetector();
      try {
        player.seekTo(clampSeekTarget(player, targetSec), true);
        lastSeekAtRef.current = Date.now();
      } catch {}
    },
    [resetSettleState, resetFrozenDetector, clampSeekTarget]
  );

  const performSeekDeferredReset = useCallback(
    (player: YTPlayerInstance, targetSec: number, shortRecovery = false) => {
      if (shortRecovery && hasRevealedOnceRef.current) {
        pendingShortRevealRef.current = true;
        resetSettleRefsOnly(true);
      } else {
        resetSettleRefsOnly(false);
      }
      resetFrozenDetector();
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => applySettleReady(false));
      }
      try {
        player.seekTo(clampSeekTarget(player, targetSec), true);
        lastSeekAtRef.current = Date.now();
      } catch {}
    },
    [resetSettleRefsOnly, resetFrozenDetector, applySettleReady, clampSeekTarget]
  );

  // Mount & tear down isolated youtube-nocookie IFrame strictly per active videoId
  useEffect(() => {
    let cancelled = false;
    playerReadyRef.current = false;
    initialPlayingSyncedRef.current = false;
    hasRevealedOnceRef.current = false;
    pendingShortRevealRef.current = false;
    lastAutoResumeAtRef.current = 0;
    autoResumeAttemptsRef.current = 0;
    expectedPauseUntilRef.current = 0;
    lastFrozenKickAtRef.current = 0;
    resetFrozenDetector();
    ytStateRef.current = -1;
    lastSeekAtRef.current = 0;
    clearVisualTimers();
    resetSettleRefsOnly(false);

    const host = hostRef.current;
    if (!host || !videoId) return;

    host.innerHTML = '';
    const mountTarget = document.createElement('div');
    mountTarget.className = 'w-full h-full';
    host.appendChild(mountTarget);

    let localPlayer: YTPlayerInstance | null = null;

    Promise.all([
      loadYouTubeIframeApi(),
      waitForMeasurableHost(host, () => cancelled),
    ])
      .then(([YT, hostSize]) => {
        if (cancelled || !hostRef.current) return;

        const initialTime = Math.max(0, audioEngine.getCurrentTime());
        const initialStartSec = Math.max(0, Math.floor(initialTime));
        const safeOrigin =
          typeof window !== 'undefined' && window.location.origin.startsWith('http')
            ? window.location.origin
            : undefined;
        const isDataSaver = useMonolithStore.getState().audioQuality === 'saver';
        // Give YouTube's initial ABR estimator a full HD-class player size attribute
        // while CSS keeps the iframe cleanly responsive at 100% x 100% of its container
        const initialPlayerWidth = isDataSaver ? Math.max(640, hostSize.width) : Math.max(1280, hostSize.width);
        const initialPlayerHeight = isDataSaver ? Math.max(360, hostSize.height) : Math.max(720, hostSize.height);

        localPlayer = new YT.Player(mountTarget, {
          host: 'https://www.youtube-nocookie.com',
          videoId,
          width: initialPlayerWidth,
          height: initialPlayerHeight,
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
            ...(isDataSaver ? {} : { vq: 'hd1080' }),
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
              requestPreferredPlaybackQuality(target);

              try {
                target.mute();
                target.setVolume(0);
              } catch {}

              const rawLive = audioEngine.getCurrentTime();
              const liveAudioTime = Math.max(
                0,
                typeof rawLive === 'number' && Number.isFinite(rawLive) ? rawLive : initialTime
              );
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
                  pausePlayerIntentionally(target);
                }
              } catch {}
            },
            onApiChange: ({ target }) => {
              if (!cancelled) {
                disableCaptions(target);
                requestPreferredPlaybackQuality(target);
              }
            },
            onStateChange: ({ target, data }) => {
              if (cancelled) return;
              try {
                target.mute();
              } catch {}

              if (data === 1 || data === 3 || data === 5) {
                requestPreferredPlaybackQuality(target);
              }

              ytStateRef.current = data;
              setYtState(data);

              const st = useMonolithStore.getState();
              const activePlayback = st.isPlaying && st.isTheaterMode;

              if (data === 1) {
                if (!activePlayback) {
                  resetSettleState();
                  pausePlayerIntentionally(target);
                  return;
                }

                const audioTime = Math.max(0, audioEngine.getCurrentTime());
                const vidDur = target.getDuration?.() ?? 0;
                const videoTime = target.getCurrentTime?.() ?? audioTime;
                const withinVideoDur = vidDur <= 1 || audioTime < vidDur - 0.5;

                if (!withinVideoDur) {
                  resetSettleState();
                  pausePlayerIntentionally(target);
                  return;
                }

                const isFirstPlaying = !initialPlayingSyncedRef.current;
                initialPlayingSyncedRef.current = true;

                if (isFirstPlaying) {
                  if (Math.abs(videoTime - audioTime) > INITIAL_SYNC_DRIFT_SEC) {
                    performSeek(target, audioTime);
                    // Keep mask opaque until YouTube returns to steady PLAYING for 4500ms after this seek
                    return;
                  }
                } else if (
                  Math.abs(videoTime - audioTime) > BACKGROUND_DRIFT_SEC &&
                  Date.now() - lastSeekAtRef.current >= BACKGROUND_SEEK_COOLDOWN_MS
                ) {
                  performSeek(target, audioTime, true);
                  return;
                }

                scheduleSettleReveal(target);
              } else if (data === 2 || data === 5 || data === 0) {
                // Guard against spontaneous YouTube / Chromium pause or clip end (Repeat One / A-B loop / Alt+Tab) while MONOLITH is still playing
                const now = Date.now();
                const isIntentionalPause =
                  !isPlayingRef.current ||
                  !isTheaterModeRef.current ||
                  !activePlayback ||
                  now < expectedPauseUntilRef.current;

                const audioTime = Math.max(0, audioEngine.getCurrentTime());
                const vidDur = target.getDuration?.() ?? 0;
                const beyondVideoEnd = vidDur > 1 && audioTime >= vidDur - 0.5;

                if (!isIntentionalPause && !beyondVideoEnd) {
                  if (hasRevealedOnceRef.current) {
                    pendingShortRevealRef.current = true;
                    resetSettleState(true);
                  } else {
                    resetSettleState(false);
                  }

                  if (
                    autoResumeAttemptsRef.current < MAX_AUTO_RESUME_ATTEMPTS &&
                    now - lastAutoResumeAtRef.current >= AUTO_RESUME_COOLDOWN_MS
                  ) {
                    autoResumeAttemptsRef.current += 1;
                    lastAutoResumeAtRef.current = now;
                    try {
                      target.mute();
                      if (data === 0) {
                        performSeek(target, audioTime, hasRevealedOnceRef.current);
                      }
                      target.playVideo();
                    } catch {}
                  }
                } else {
                  resetSettleState();
                }
              } else {
                // Any other non-PLAYING state (UNSTARTED, BUFFERING, ENDED): mask with cover art
                resetSettleState(pendingShortRevealRef.current && hasRevealedOnceRef.current);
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
      resetSettleRefsOnly(false);
      resetFrozenDetector();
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
      host.innerHTML = '';
    };
  }, [
    videoId,
    clearVisualTimers,
    resetSettleRefsOnly,
    resetFrozenDetector,
    styleIframeElement,
    syncPlayerRate,
    clampSeekTarget,
    performSeek,
    setYtState,
    scheduleSettleReveal,
    resetSettleState,
    pausePlayerIntentionally,
  ]);

  // Immediate Play / Pause / Rate reaction (cover mask snaps opaque before pauseVideo())
  useEffect(() => {
    const player = playerRef.current;

    if (!isPlaying || !isTheaterMode) {
      resetSettleRefsOnly(false);
      if (!player || !playerReadyRef.current) return;

      scheduleIntentionalPause(player, false);
      return;
    }

    cancelPendingPauseRaf();
    if (!player || !playerReadyRef.current) return;

    try {
      player.mute();
      const liveRate = audioEngine.getPlaybackRate() || playbackRate;
      syncPlayerRate(player, liveRate);

      const audioTime = Math.max(0, audioEngine.getCurrentTime());
      const vidDur = player.getDuration?.() ?? 0;
      if (vidDur > 1 && audioTime >= vidDur - 0.5) {
        resetSettleRefsOnly(false);
        pausePlayerIntentionally(player);
        return;
      }

      const videoTime = player.getCurrentTime?.() ?? audioTime;
      let didSeek = false;
      if (
        Math.abs(videoTime - audioTime) > BACKGROUND_DRIFT_SEC &&
        Date.now() - lastSeekAtRef.current >= BACKGROUND_SEEK_COOLDOWN_MS
      ) {
        performSeekDeferredReset(player, audioTime, true);
        didSeek = true;
      }

      const currentYtState = player.getPlayerState?.();
      if (currentYtState !== 1 && currentYtState !== 3) {
        player.playVideo();
      } else if (currentYtState === 1 && !didSeek) {
        ytStateRef.current = 1;
        scheduleSettleReveal(player);
      }
    } catch {}
  }, [
    isPlaying,
    isTheaterMode,
    playbackRate,
    resetSettleRefsOnly,
    scheduleIntentionalPause,
    cancelPendingPauseRaf,
    syncPlayerRate,
    pausePlayerIntentionally,
    performSeekDeferredReset,
    scheduleSettleReveal,
  ]);

  // Instant manual seek (re-masks for 4500ms), focus/visibility auto-recovery, soft drift resync & frozen-frame detector
  useEffect(() => {
    const unsubscribeSeek = audioEngine.addSeekListener((targetTime) => {
      if (!isPlayingRef.current) return;
      const player = playerRef.current;
      resetSettleState(false);
      if (!player || !playerReadyRef.current) return;
      cancelPendingPauseRaf();
      try {
        const vidDur = player.getDuration?.() ?? 0;
        if (vidDur > 1 && targetTime >= vidDur - 0.5) {
          pausePlayerIntentionally(player);
          return;
        }
        performSeek(player, targetTime, false);
        if (isPlayingRef.current && isTheaterModeRef.current) {
          player.mute();
          player.playVideo();
        }
      } catch {}
    });

    // Instant recovery on window focus / tab visibility return (never pauses on blur/hidden)
    const recoverPlaybackOnReturn = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (!isPlayingRef.current || !isTheaterModeRef.current) return;
      const player = playerRef.current;
      if (!player || !playerReadyRef.current) return;

      cancelPendingPauseRaf();
      autoResumeAttemptsRef.current = 0;
      resetFrozenDetector();

      try {
        const audioTime = Math.max(0, audioEngine.getCurrentTime());
        const vidDur = player.getDuration?.() ?? 0;
        if (vidDur > 1 && audioTime >= vidDur - 0.5) return;

        player.mute();
        const state = player.getPlayerState?.() ?? -1;
        const videoTime = player.getCurrentTime?.() ?? audioTime;
        const targetPos = clampSeekTarget(player, audioTime);
        const drift = Math.abs(videoTime - targetPos);

        if (drift > FOCUS_RESYNC_DRIFT_SEC) {
          // Real seek needed: use short recovery mask if video had already revealed, then resume
          performSeek(player, targetPos, true);
          player.playVideo();
          return;
        }

        if (state === 2 || state === 5 || state === -1 || state === 0) {
          // Mask immediately before playVideo() so YouTube's center pause bezel (||) never flashes on return
          if (state === 0) {
            performSeek(player, targetPos, hasRevealedOnceRef.current);
          } else {
            if (hasRevealedOnceRef.current) {
              pendingShortRevealRef.current = true;
            }
            resetSettleState(hasRevealedOnceRef.current);
          }
          player.playVideo();
        } else if (state === 1 && !settleReadyRef.current) {
          scheduleSettleReveal(player);
        }
      } catch {}
    };

    let intervalId: ReturnType<typeof setInterval> | null = null;

    const stopSyncInterval = () => {
      if (intervalId !== null) {
        clearInterval(intervalId);
        intervalId = null;
      }
    };

    const shouldRunSync = () => {
      if (typeof document !== 'undefined' && document.hidden) return false;
      const st = useMonolithStore.getState();
      return st.isPlaying && st.isTheaterMode;
    };

    const runSyncTick = () => {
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
            resetSettleState(
              playingNow && theaterOpen && hasRevealedOnceRef.current && pendingShortRevealRef.current
            );
          }
        }

        const vidDur = player.getDuration?.() ?? 0;
        const beyondVideoEnd = vidDur > 1 && audioTime >= vidDur - 0.5;

        if (
          playingNow &&
          theaterOpen &&
          !beyondVideoEnd &&
          (liveState === 2 || liveState === 5 || liveState === -1 || liveState === 0)
        ) {
          const now = Date.now();
          if (
            autoResumeAttemptsRef.current < MAX_AUTO_RESUME_ATTEMPTS &&
            now - lastAutoResumeAtRef.current >= AUTO_RESUME_COOLDOWN_MS
          ) {
            autoResumeAttemptsRef.current += 1;
            lastAutoResumeAtRef.current = now;
            cancelPendingPauseRaf();
            if (liveState === 0) {
              performSeek(player, clampSeekTarget(player, audioTime), hasRevealedOnceRef.current);
            } else {
              if (hasRevealedOnceRef.current) {
                pendingShortRevealRef.current = true;
              }
              resetSettleState(hasRevealedOnceRef.current);
            }
            player.playVideo();
          }
        } else if ((!playingNow || !theaterOpen || beyondVideoEnd) && (liveState === 1 || liveState === 3)) {
          resetSettleState();
          resetFrozenDetector();
          scheduleIntentionalPause(player, true);
        }

        if (!playingNow || !theaterOpen || beyondVideoEnd || liveState !== 1) {
          resetFrozenDetector();
          return;
        }

        const videoTime = player.getCurrentTime?.() ?? audioTime;
        const target = clampSeekTarget(player, audioTime);
        const now = Date.now();

        // Frozen-frame detector (Chromium muted-video decoder suspension while reporting PLAYING):
        // Check every ~2s while visible; if 2 consecutive checks (~4s) show advancing audio with stagnant ytTime, kick the decoder
        if (!document.hidden && now - lastFrozenCheckAtRef.current >= FROZEN_CHECK_INTERVAL_MS) {
          lastFrozenCheckAtRef.current = now;
          const prevYt = lastObservedYtTimeRef.current;
          const prevAudio = lastObservedAudioTimeRef.current;

          if (prevYt !== null && prevAudio !== null) {
            const audioMoved = audioTime - prevAudio > 0.35;
            const videoStuck = Math.abs(videoTime - prevYt) < FROZEN_FRAME_EPSILON_SEC;
            if (audioMoved && videoStuck) {
              frozenStreakRef.current += 1;
              if (
                frozenStreakRef.current >= 2 &&
                now - lastFrozenKickAtRef.current >= FROZEN_KICK_COOLDOWN_MS
              ) {
                frozenStreakRef.current = 0;
                lastFrozenKickAtRef.current = now;
                performSeek(player, target, true);
                player.playVideo();
                return;
              }
            } else {
              frozenStreakRef.current = 0;
            }
          }

          lastObservedYtTimeRef.current = videoTime;
          lastObservedAudioTimeRef.current = audioTime;
        }

        const drift = Math.abs(videoTime - target);

        if (
          drift > BACKGROUND_DRIFT_SEC &&
          now - lastSeekAtRef.current >= BACKGROUND_SEEK_COOLDOWN_MS
        ) {
          performSeek(player, target, true);
          return;
        }

        scheduleSettleReveal(player);
      } catch {}
    };

    const syncIntervalLifecycle = () => {
      if (shouldRunSync()) {
        if (intervalId === null) {
          intervalId = setInterval(runSyncTick, 500);
        }
      } else {
        stopSyncInterval();
      }
    };

    const handleWindowFocus = () => {
      recoverPlaybackOnReturn();
      syncIntervalLifecycle();
    };

    const handleVisibilityChange = () => {
      if (!document.hidden) {
        recoverPlaybackOnReturn();
      } else {
        // Clear frozen-frame baseline while hidden so return isn't misclassified; never pause video
        resetFrozenDetector();
      }
      syncIntervalLifecycle();
    };

    window.addEventListener('focus', handleWindowFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const unsubscribeStore = useMonolithStore.subscribe((state, prevState) => {
      if (
        state.isPlaying !== prevState.isPlaying ||
        state.isTheaterMode !== prevState.isTheaterMode
      ) {
        if (!state.isPlaying || !state.isTheaterMode) {
          resetFrozenDetector();
          applySettleReady(false);
        }
        syncIntervalLifecycle();
      }
    });

    syncIntervalLifecycle();

    return () => {
      window.removeEventListener('focus', handleWindowFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      unsubscribeSeek();
      unsubscribeStore();
      stopSyncInterval();
    };
  }, [
    videoId,
    resetSettleState,
    cancelPendingPauseRaf,
    pausePlayerIntentionally,
    performSeek,
    clampSeekTarget,
    syncPlayerRate,
    scheduleSettleReveal,
    resetFrozenDetector,
    applySettleReady,
    setYtState,
    scheduleIntentionalPause,
  ]);

  const showVideo = isPlaying && isTheaterMode && ytState === 1 && settleReady;

  const outerContainerClass = cinema
    ? `absolute inset-0 overflow-hidden bg-black pointer-events-none select-none ${className}`
    : `relative w-full aspect-video overflow-hidden bg-black select-none ${className}`;

  const overscanWrapperClass = cinema
    ? 'z-10 absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[max(100%,177.78vh)] h-[max(56.25vw,100%)] min-w-full min-h-full aspect-video scale-[1.32] pointer-events-none select-none [&_iframe]:!w-full [&_iframe]:!h-full [&_iframe]:!border-0 [&_iframe]:pointer-events-none'
    : 'z-10 absolute left-0 right-0 -top-[150px] h-[calc(100%+300px)] pointer-events-none select-none [&_iframe]:!w-full [&_iframe]:!h-full [&_iframe]:!border-0 [&_iframe]:pointer-events-none';

  return (
    <div className={outerContainerClass}>
      {/* Layer 1 (z-10): Overscanned YouTube wrapper kept at opacity-100 under the opaque z-20 mask so Chromium never freezes YouTube's internal UI autohide timer */}
      <div
        className={`${overscanWrapperClass} opacity-100`}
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
          quality="xl"
          className="!w-full !h-full object-cover opacity-90 rounded-none border-0"
        />

        {!cinema && isPlaying && !showVideo && (
          <div className="absolute bottom-3 right-3 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/80 border border-white/15 text-xs font-mono text-white/85">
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
