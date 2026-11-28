'use client';

import React, { useEffect, useRef, useState, useCallback } from 'react';
import { useShallow } from 'zustand/react/shallow';
import audioEngine from '@/lib/audioEngine';
import { useMonolithStore } from '@/lib/store';
import { formatTime } from '@/lib/utils';

interface WaveformScrubberProps {
  className?: string;
  height?: number;
}

export const WaveformScrubber: React.FC<WaveformScrubberProps> = ({
  className = '',
  height = 36,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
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
  } = useMonolithStore(
    useShallow((s) => ({
      currentTrackId: s.currentTrack?.id || '',
      coverSeed: s.currentTrack?.coverSeed || 1,
      waveform: s.currentTrack?.waveform,
      duration: s.currentTrack?.duration || 1,
      isPlaying: s.isPlaying,
      setCurrentTime: s.setCurrentTime,
    }))
  );

  const [hoverX, setHoverX] = useState<number | null>(null);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const hoverXRef = useRef<number | null>(null);
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const isDraggingRef = useRef(isDragging);
  isDraggingRef.current = isDragging;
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
    const syncColors = () => {
      const st = getComputedStyle(document.documentElement);
      const accent = st.getPropertyValue('--accent').trim() || '#ffffff';
      const accentRgb = st.getPropertyValue('--accent-rgb').trim() || '255, 255, 255';
      themeAccentRef.current = { accent, accentRgb };
      drawControllerRef.current?.draw(true);
    };
    syncColors();
    window.addEventListener('monolith-theme-applied', syncColors);
    return () => window.removeEventListener('monolith-theme-applied', syncColors);
  }, []);

  useEffect(() => {
    drawControllerRef.current?.syncLoop();
  }, [isPlaying, isDragging, duration]);

  // Handle Seek Calculation
  const seekAtPosition = useCallback(
    (clientX: number) => {
      const container = containerRef.current;
      const dur = durationRef.current;
      if (!container || !dur) return;

      const rect = container.getBoundingClientRect();
      const clickRatio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const targetTime = clickRatio * dur;

      audioEngine.seek(targetTime);
      setCurrentTime(targetTime);
      drawControllerRef.current?.draw(true);
    },
    [setCurrentTime]
  );

  // Mouse / Pointer handlers
  const handlePointerDown = (e: React.PointerEvent) => {
    isDraggingRef.current = true;
    setIsDragging(true);
    seekAtPosition(e.clientX);
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const container = containerRef.current;
    if (!container) return;

    const rect = container.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    hoverXRef.current = x;
    setHoverX(x);
    setHoverTime((x / Math.max(1, rect.width)) * durationRef.current);

    if (isDraggingRef.current) {
      seekAtPosition(e.clientX);
    } else {
      drawControllerRef.current?.draw(true);
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (isDraggingRef.current) {
      isDraggingRef.current = false;
      setIsDragging(false);
      try {
        (e.target as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {
        // Ignored
      }
      drawControllerRef.current?.draw(true);
    }
  };

  const handlePointerLeave = () => {
    if (!isDraggingRef.current) {
      hoverXRef.current = null;
      setHoverX(null);
      setHoverTime(null);
      drawControllerRef.current?.draw(true);
    }
  };

  // Sub-pixel-gated Canvas Waveform Renderer (0 rAF frames when paused/hidden)
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId = 0;
    let isDisposed = false;
    let lastProgressPx = -1;
    let lastHoverPx = -1;
    let lastPhysWidth = 0;
    let lastPhysHeight = 0;
    let lastTrackSig = '';
    let lastAccentSig = '';

    const drawFrame = (force = false) => {
      if (isDisposed) return;

      const width = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (width <= 0 || h <= 0) return;

      const currentPeaks = peaks.current;
      if (currentPeaks.length === 0) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const physW = Math.round(width * dpr);
      const physH = Math.round(h * dpr);

      const dur = Math.max(0.001, durationRef.current);
      const currentPos =
        isPlayingRef.current && audioEngine.isPlaying
          ? audioEngine.getCurrentTime()
          : useMonolithStore.getState().currentTime;
      const progressRatio = Math.min(1, Math.max(0, currentPos / dur));
      const progressPx = Math.round(progressRatio * physW);

      const currentHoverX = hoverXRef.current;
      const hoverPx = currentHoverX === null ? -1 : Math.round(currentHoverX * dpr);
      const trackSig = `${useMonolithStore.getState().currentTrack?.id || ''}:${currentPeaks.length}:${dur}`;
      const { accent, accentRgb } = themeAccentRef.current;
      const accentSig = `${accent}:${accentRgb}`;

      // Redraw only when progress shifts by >= 1 physical pixel or layout/hover/track/theme changes
      if (
        !force &&
        lastProgressPx === progressPx &&
        lastHoverPx === hoverPx &&
        lastPhysWidth === physW &&
        lastPhysHeight === physH &&
        lastTrackSig === trackSig &&
        lastAccentSig === accentSig
      ) {
        return;
      }

      lastProgressPx = progressPx;
      lastHoverPx = hoverPx;
      lastPhysWidth = physW;
      lastPhysHeight = physH;
      lastTrackSig = trackSig;
      lastAccentSig = accentSig;

      if (canvas.width !== physW || canvas.height !== physH) {
        canvas.width = physW;
        canvas.height = physH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, h);

      const numBars = currentPeaks.length;
      const barSpacing = width / numBars;
      const barWidth = Math.max(1.5, barSpacing - 1.2);
      const activeBarThreshold = progressRatio * numBars;

      ctx.shadowBlur = 0;

      for (let i = 0; i < numBars; i++) {
        let peak = currentPeaks[i];
        const barX = i * barSpacing;

        if (currentHoverX !== null) {
          const distToCursor = Math.abs(barX - currentHoverX);
          if (distToCursor < 35) {
            const lift = (1 - distToCursor / 35) * 0.45;
            peak = Math.min(1, peak + lift);
          }
        }

        const barH = Math.max(3, peak * (h * 0.88));
        const barY = (h - barH) / 2;
        const isPast = i <= activeBarThreshold;

        ctx.fillStyle = isPast ? accent : '#262626';
        ctx.beginPath();
        ctx.roundRect(barX, barY, barWidth, barH, 1.5);
        ctx.fill();
      }

      if (currentHoverX !== null) {
        ctx.fillStyle = `rgba(${accentRgb}, 0.85)`;
        ctx.fillRect(currentHoverX - 0.5, 0, 1, h);
      }
    };

    const stopLoop = () => {
      if (animId) {
        cancelAnimationFrame(animId);
        animId = 0;
      }
    };

    const tick = () => {
      animId = 0;
      if (isDisposed || document.hidden || (!isPlayingRef.current && !isDraggingRef.current)) {
        return;
      }
      drawFrame(false);
      animId = requestAnimationFrame(tick);
    };

    const syncLoop = () => {
      if (isDisposed) return;
      if (!document.hidden && (isPlayingRef.current || isDraggingRef.current)) {
        if (!animId) {
          drawFrame(false);
          animId = requestAnimationFrame(tick);
        }
      } else {
        stopLoop();
        drawFrame(true);
      }
    };

    drawControllerRef.current = { draw: drawFrame, syncLoop };

    const handleVisibilityChange = () => syncLoop();
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const resizeObserver = new ResizeObserver(() => drawFrame(true));
    resizeObserver.observe(container);

    // Repaint cleanly on paused/external seeks without keeping an active rAF loop
    let lastSeenTime = useMonolithStore.getState().currentTime;
    const unsubscribeTime = useMonolithStore.subscribe((state) => {
      if (state.currentTime !== lastSeenTime) {
        lastSeenTime = state.currentTime;
        if (!isPlayingRef.current && !isDraggingRef.current) {
          drawFrame(false);
        }
      }
    });

    drawFrame(true);
    syncLoop();

    return () => {
      isDisposed = true;
      drawControllerRef.current = null;
      stopLoop();
      unsubscribeTime();
      resizeObserver.disconnect();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerLeave}
      className={`relative w-full cursor-pointer select-none py-1 group ${className}`}
      style={{ height }}
    >
      <canvas ref={canvasRef} className="w-full h-full block" />

      {/* Hover Timecode Pill */}
      {hoverX !== null && hoverTime !== null && (
        <div
          className="absolute -top-7 transform -translate-x-1/2 px-2 py-0.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-mono text-[10px] font-bold shadow-md pointer-events-none transition-transform z-30"
          style={{ left: hoverX }}
        >
          {formatTime(hoverTime)}
        </div>
      )}
    </div>
  );
};

export default WaveformScrubber;
