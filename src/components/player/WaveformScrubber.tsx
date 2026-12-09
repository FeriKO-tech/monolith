'use client';

import React, { useEffect, useRef, useCallback } from 'react';
import { useShallow } from 'zustand/react/shallow';
import audioEngine from '@/lib/audioEngine';
import { useMonolithStore } from '@/lib/store';
import { formatTime, MAX_DISPLAY_DURATION_SEC } from '@/lib/utils';

interface WaveformScrubberProps {
  className?: string;
  height?: number;
  paused?: boolean;
}

export const WaveformScrubber: React.FC<WaveformScrubberProps> = ({
  className = '',
  height = 36,
  paused = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hoverPillRef = useRef<HTMLDivElement | null>(null);
  const containerRectRef = useRef<DOMRect | null>(null);
  const themeAccentRef = useRef<{ accent: string; accentRgb: string }>({
    accent: '#ffffff',
    accentRgb: '255, 255, 255',
  });

  const {
    currentTrackId,
    coverSeed,
    waveform,
    duration,
    isPlaying,
    setCurrentTime,
    loopA,
    loopB,
    isAbLoopActive,
  } = useMonolithStore(
    useShallow((s) => ({
      currentTrackId: s.currentTrack?.id || '',
      coverSeed: s.currentTrack?.coverSeed || 1,
      waveform: s.currentTrack?.waveform,
      duration: (() => {
        const raw = s.currentTrack?.duration || 0;
        return Number.isFinite(raw) && raw > 0 && raw <= MAX_DISPLAY_DURATION_SEC ? raw : 0;
      })(),
      isPlaying: s.isPlaying,
      setCurrentTime: s.setCurrentTime,
      loopA: s.loopA,
      loopB: s.loopB,
      isAbLoopActive: s.isAbLoopActive,
    }))
  );

  const hoverXRef = useRef<number | null>(null);
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const isDraggingRef = useRef(false);
  const dragPreviewTimeRef = useRef<number | null>(null);
  const lastThrottledSeekAtRef = useRef(0);
  const pendingSeekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const durationRef = useRef(duration);
  durationRef.current = duration;

  const drawControllerRef = useRef<{
    draw: (force?: boolean) => void;
    syncLoop: () => void;
  } | null>(null);

  // Generate fallback peaks if none provided
  const peaks = useRef<number[]>([]);
  useEffect(() => {
    if (waveform && waveform.length > 0) {
      peaks.current = waveform;
    } else {
      const count = 120;
      const seed = coverSeed || 1;
      const temp: number[] = [];
      for (let i = 0; i < count; i++) {
        const val =
          0.2 +
          Math.sin(i * 0.15 + seed) * 0.35 +
          Math.cos(i * 0.05) * 0.25 +
          Math.random() * 0.15;
        temp.push(Math.max(0.1, Math.min(1, Math.abs(val))));
      }
      peaks.current = temp;
    }
    drawControllerRef.current?.draw(true);
  }, [waveform, currentTrackId, coverSeed]);

  useEffect(() => {
    const syncColorsFromDom = () => {
      const st = getComputedStyle(document.documentElement);
      const accent = st.getPropertyValue('--accent').trim() || '#ffffff';
      const accentRgb = st.getPropertyValue('--accent-rgb').trim() || '255, 255, 255';
      themeAccentRef.current = { accent, accentRgb };
      drawControllerRef.current?.draw(true);
    };
    const handleThemeEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<{ accent?: string; accentRgb?: string }>).detail;
      if (detail?.accent && detail?.accentRgb) {
        themeAccentRef.current = { accent: detail.accent, accentRgb: detail.accentRgb };
        drawControllerRef.current?.draw(true);
        return;
      }
      syncColorsFromDom();
    };
    syncColorsFromDom();
    window.addEventListener('monolith-theme-applied', handleThemeEvent);
    return () => window.removeEventListener('monolith-theme-applied', handleThemeEvent);
  }, []);

  useEffect(() => {
    drawControllerRef.current?.syncLoop();
  }, [isPlaying, paused, duration, currentTrackId, loopA, loopB]);

  const getActiveRect = useCallback((): DOMRect | null => {
    const container = containerRef.current;
    if (!container) return null;
    if (!containerRectRef.current || containerRectRef.current.width <= 0) {
      containerRectRef.current = container.getBoundingClientRect();
    }
    return containerRectRef.current;
  }, []);

  const hideHoverPill = useCallback(() => {
    const pill = hoverPillRef.current;
    if (!pill) return;
    pill.style.opacity = '0';
    pill.style.visibility = 'hidden';
  }, []);

  const updateHoverPillDom = useCallback((x: number, rectWidth: number) => {
    const pill = hoverPillRef.current;
    if (!pill) return;

    const dur = durationRef.current;
    const isValidDuration =
      Number.isFinite(dur) && dur > 0 && dur <= MAX_DISPLAY_DURATION_SEC;
    const nextText = isValidDuration
      ? formatTime((x / Math.max(1, rectWidth)) * dur)
      : '--:--';

    pill.style.transform = `translate3d(${Math.round(x)}px, 0, 0) translateX(-50%)`;
    pill.style.opacity = '1';
    pill.style.visibility = 'visible';
    if (pill.textContent !== nextText) {
      pill.textContent = nextText;
    }
  }, []);

  // Handle Seek Calculation (preview at 144Hz locally; throttle real audioEngine.seek to ~120ms during drag)
  const computeTargetTime = useCallback(
    (clientX: number): number | null => {
      const rect = getActiveRect();
      const dur = durationRef.current;
      if (!rect || rect.width <= 0 || !Number.isFinite(dur) || dur <= 0 || dur > MAX_DISPLAY_DURATION_SEC) {
        return null;
      }

      const clickRatio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return clickRatio * dur;
    },
    [getActiveRect]
  );

  const commitSeek = useCallback(
    (targetTime: number) => {
      const trackBuffer = useMonolithStore.getState().currentTrack?.buffer;
      audioEngine.seek(targetTime, trackBuffer);
      setCurrentTime(targetTime);
      lastThrottledSeekAtRef.current =
        typeof performance !== 'undefined' ? performance.now() : Date.now();
    },
    [setCurrentTime]
  );

  const clearPendingSeekTimer = useCallback(() => {
    if (pendingSeekTimerRef.current !== null) {
      clearTimeout(pendingSeekTimerRef.current);
      pendingSeekTimerRef.current = null;
    }
  }, []);

  const scheduleThrottledSeek = useCallback(
    (targetTime: number) => {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const elapsed = now - lastThrottledSeekAtRef.current;
      if (elapsed >= 120) {
        clearPendingSeekTimer();
        commitSeek(targetTime);
        return;
      }
      if (pendingSeekTimerRef.current === null) {
        pendingSeekTimerRef.current = setTimeout(() => {
          pendingSeekTimerRef.current = null;
          if (!isDraggingRef.current) return;
          const latestPreview = dragPreviewTimeRef.current;
          if (latestPreview !== null) {
            commitSeek(latestPreview);
          }
        }, Math.max(16, 120 - elapsed));
      }
    },
    [clearPendingSeekTimer, commitSeek]
  );

  useEffect(() => {
    return () => {
      clearPendingSeekTimer();
    };
  }, [clearPendingSeekTimer]);

  // Zero-rerender Pointer handlers (direct DOM + ref updates only)
  const handlePointerEnter = () => {
    const container = containerRef.current;
    if (container) {
      containerRectRef.current = container.getBoundingClientRect();
    }
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const container = containerRef.current;
    if (container) {
      containerRectRef.current = container.getBoundingClientRect();
    }
    clearPendingSeekTimer();
    isDraggingRef.current = true;
    const targetTime = computeTargetTime(e.clientX);
    if (targetTime !== null) {
      dragPreviewTimeRef.current = targetTime;
      commitSeek(targetTime);
      drawControllerRef.current?.draw(true);
    }
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // Ignored
    }
    drawControllerRef.current?.syncLoop();
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const rect = getActiveRect();
    if (!rect || rect.width <= 0) return;

    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    hoverXRef.current = x;
    updateHoverPillDom(x, rect.width);

    if (isDraggingRef.current) {
      const targetTime = computeTargetTime(e.clientX);
      if (targetTime !== null) {
        dragPreviewTimeRef.current = targetTime;
        drawControllerRef.current?.draw(true);
        scheduleThrottledSeek(targetTime);
      }
    } else {
      drawControllerRef.current?.draw(false);
    }
  };

  const finishDragging = (e: React.PointerEvent) => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    clearPendingSeekTimer();
    const finalTime = computeTargetTime(e.clientX) ?? dragPreviewTimeRef.current;
    dragPreviewTimeRef.current = null;
    if (finalTime !== null) {
      commitSeek(finalTime);
    }
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // Ignored
    }
    const rect = containerRectRef.current;
    if (
      !rect ||
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    ) {
      hoverXRef.current = null;
      containerRectRef.current = null;
      hideHoverPill();
    }
    drawControllerRef.current?.syncLoop();
  };

  const handlePointerLeave = () => {
    if (!isDraggingRef.current) {
      hoverXRef.current = null;
      containerRectRef.current = null;
      hideHoverPill();
      drawControllerRef.current?.draw(true);
    }
  };

  // Pixel-delta-gated Canvas Waveform Renderer (0 rAF frames when paused/hidden, full physical clear)
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId = 0;
    let isDisposed = false;
    let isVisible = true;
    let cachedW = canvas.clientWidth;
    let cachedH = canvas.clientHeight;
    let lastProgressPx = -1;
    let lastHoverPx = -1;
    let lastWidth = 0;
    let lastHeight = 0;
    let lastAccent = '';

    const drawFrame = (force = false) => {
      if (isDisposed || pausedRef.current) return;

      const width = cachedW;
      const h = cachedH;
      if (width <= 0 || h <= 0) return;

      const currentPeaks = peaks.current;
      if (currentPeaks.length === 0) return;

      const dur = durationRef.current;
      const currentPos =
        isDraggingRef.current && dragPreviewTimeRef.current !== null
          ? dragPreviewTimeRef.current
          : audioEngine.isPlaying
          ? audioEngine.getCurrentTime()
          : useMonolithStore.getState().currentTime;
      const progressRatio =
        Number.isFinite(dur) && dur > 0 && dur <= MAX_DISPLAY_DURATION_SEC
          ? Math.min(1, Math.max(0, currentPos / dur))
          : 0;

      const currentHoverX = hoverXRef.current;
      const progressPx = Math.round(progressRatio * width);
      const hoverPx = currentHoverX !== null ? Math.round(currentHoverX) : -1;
      const { accent, accentRgb } = themeAccentRef.current;

      if (
        !force &&
        progressPx === lastProgressPx &&
        hoverPx === lastHoverPx &&
        width === lastWidth &&
        h === lastHeight &&
        accent === lastAccent
      ) {
        return;
      }

      lastProgressPx = progressPx;
      lastHoverPx = hoverPx;
      lastWidth = width;
      lastHeight = h;
      lastAccent = accent;

      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const physW = Math.max(1, Math.floor(width * dpr));
      const physH = Math.max(1, Math.floor(h * dpr));
      const scaleX = physW / width;
      const scaleY = physH / h;

      if (canvas.width !== physW || canvas.height !== physH) {
        canvas.width = physW;
        canvas.height = physH;
      }

      // Reset transform before clearing the full physical buffer so fractional DPI
      // scaling (e.g. 125%-150% Windows) never leaves 1px residue along the bottom edge.
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, physW, physH);
      ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);

      const numBars = currentPeaks.length;
      const barSpacing = width / numBars;
      const barWidth = Math.max(1.5, barSpacing - 1.2);
      const activeBarThreshold = progressRatio * numBars;

      // Batch played (accent) and unplayed (#262626) bars into 2 draw calls with zero shadowBlur bleed
      ctx.fillStyle = accent;
      ctx.beginPath();
      for (let i = 0; i < numBars; i++) {
        if (i > activeBarThreshold) break;
        let peak = currentPeaks[i];
        const barX = i * barSpacing;
        if (currentHoverX !== null) {
          const distToCursor = Math.abs(barX - currentHoverX);
          if (distToCursor < 35) {
            peak = Math.min(1, peak + (1 - distToCursor / 35) * 0.45);
          }
        }
        const barH = Math.max(3, Math.min(h - 2, peak * (h * 0.86)));
        const barY = (h - barH) * 0.5;
        ctx.roundRect(barX, barY, barWidth, barH, 1.5);
      }
      ctx.fill();

      ctx.fillStyle = '#262626';
      ctx.beginPath();
      for (let i = Math.floor(activeBarThreshold) + 1; i < numBars; i++) {
        let peak = currentPeaks[i];
        const barX = i * barSpacing;
        if (currentHoverX !== null) {
          const distToCursor = Math.abs(barX - currentHoverX);
          if (distToCursor < 35) {
            peak = Math.min(1, peak + (1 - distToCursor / 35) * 0.45);
          }
        }
        const barH = Math.max(3, Math.min(h - 2, peak * (h * 0.86)));
        const barY = (h - barH) * 0.5;
        ctx.roundRect(barX, barY, barWidth, barH, 1.5);
      }
      ctx.fill();

      if (currentHoverX !== null) {
        const cursorX = Math.max(0.5, Math.min(width - 0.5, Math.round(currentHoverX) + 0.5));
        ctx.fillStyle = `rgba(${accentRgb}, 0.9)`;
        ctx.fillRect(cursorX - 0.5, 1, 1, Math.max(1, h - 2));
      }
    };

    const stopLoop = () => {
      if (animId) {
        cancelAnimationFrame(animId);
        animId = 0;
      }
    };

    const shouldAnimate = () =>
      !isDisposed &&
      !document.hidden &&
      !pausedRef.current &&
      isVisible &&
      (isPlayingRef.current || isDraggingRef.current);

    const tick = () => {
      animId = 0;
      if (!shouldAnimate()) {
        return;
      }
      drawFrame(false);
      animId = requestAnimationFrame(tick);
    };

    const syncLoop = () => {
      if (isDisposed) return;
      if (shouldAnimate()) {
        drawFrame(true);
        if (!animId) {
          animId = requestAnimationFrame(tick);
        }
      } else {
        stopLoop();
        if (!document.hidden && !pausedRef.current && isVisible) {
          drawFrame(true);
        }
      }
    };

    drawControllerRef.current = { draw: drawFrame, syncLoop };

    const unsubStore = useMonolithStore.subscribe((state, prev) => {
      if (
        state.currentTime !== prev.currentTime ||
        state.currentTrack?.id !== prev.currentTrack?.id ||
        state.currentTrack?.duration !== prev.currentTrack?.duration ||
        state.loopA !== prev.loopA ||
        state.loopB !== prev.loopB
      ) {
        if (
          !isPlayingRef.current &&
          !isDraggingRef.current &&
          !document.hidden &&
          !pausedRef.current &&
          isVisible
        ) {
          drawFrame(false);
        }
      }
    });

    const handleVisibilityChange = () => syncLoop();
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const resizeObserver = new ResizeObserver((entries) => {
      let canvasSizeUpdated = false;
      for (const entry of entries) {
        if (entry.target === container) {
          containerRectRef.current = null;
        }
        if (entry.target === canvas) {
          const nextW = Math.round(entry.contentRect.width);
          const nextH = Math.round(entry.contentRect.height);
          if (nextW > 0 && nextH > 0) {
            cachedW = nextW;
            cachedH = nextH;
            canvasSizeUpdated = true;
          }
        }
      }
      if (!canvasSizeUpdated) {
        cachedW = canvas.clientWidth;
        cachedH = canvas.clientHeight;
      }
      if (isVisible && !pausedRef.current) drawFrame(true);
    });
    resizeObserver.observe(container);
    resizeObserver.observe(canvas);

    const intersectionObserver =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              const nextVisible = entries.some((entry) => entry.isIntersecting);
              if (nextVisible !== isVisible) {
                isVisible = nextVisible;
                syncLoop();
              }
            },
            { threshold: 0.01 }
          )
        : null;
    intersectionObserver?.observe(container);

    syncLoop();

    return () => {
      isDisposed = true;
      drawControllerRef.current = null;
      stopLoop();
      unsubStore();
      intersectionObserver?.disconnect();
      resizeObserver.disconnect();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  return (
    <div
      ref={containerRef}
      onPointerEnter={handlePointerEnter}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDragging}
      onPointerCancel={finishDragging}
      onPointerLeave={handlePointerLeave}
      className={`relative w-full cursor-pointer select-none touch-none py-1 group outline-none focus:outline-none focus-visible:outline-1 focus-visible:outline-[var(--accent)]/60 ${className}`}
      style={{ height }}
    >
      <div className="w-full h-full overflow-hidden">
        <canvas ref={canvasRef} className="w-full h-full block border-0 outline-none" />
      </div>

      {/* A-B Loop Highlight Region & Markers */}
      {duration > 0 && (loopA !== null || loopB !== null) && (
        <div className="pointer-events-none absolute inset-y-1 inset-x-0 z-10">
          {loopA !== null && loopB !== null && loopB > loopA && (
            <div
              className={`absolute inset-y-0 rounded-sm border-x border-[var(--accent)] transition-opacity ${
                isAbLoopActive ? 'bg-[var(--accent)]/25' : 'bg-[var(--accent)]/12'
              }`}
              style={{
                left: `${Math.min(100, Math.max(0, (loopA / duration) * 100))}%`,
                width: `${Math.min(
                  100,
                  Math.max(0.5, ((loopB - loopA) / duration) * 100)
                )}%`,
              }}
            />
          )}
          {loopA !== null && (
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-[var(--accent)]"
              style={{ left: `${Math.min(100, Math.max(0, (loopA / duration) * 100))}%` }}
            >
              <span className="absolute -top-2.5 -left-1.5 px-1 rounded bg-[var(--accent)] text-[var(--accent-foreground)] font-mono text-[8px] font-black leading-tight shadow">
                A
              </span>
            </div>
          )}
          {loopB !== null && (
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-[var(--accent)]"
              style={{ left: `${Math.min(100, Math.max(0, (loopB / duration) * 100))}%` }}
            >
              <span className="absolute -top-2.5 -left-1.5 px-1 rounded bg-[var(--accent)] text-[var(--accent-foreground)] font-mono text-[8px] font-black leading-tight shadow">
                B
              </span>
            </div>
          )}
        </div>
      )}

      {/* Hover Timecode Pill (updated purely via DOM refs for 0 React re-renders) */}
      <div
        ref={hoverPillRef}
        className="absolute -top-7 left-0 px-2 py-0.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-mono text-[10px] font-bold shadow-md pointer-events-none z-30 will-change-transform"
        style={{
          opacity: 0,
          visibility: 'hidden',
          transform: 'translate3d(0px, 0, 0) translateX(-50%)',
        }}
      >
        --:--
      </div>
    </div>
  );
};

export default WaveformScrubber;
