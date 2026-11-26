'use client';

import React, { useEffect, useRef, useState, useCallback } from 'react';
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

  useEffect(() => {
    const syncColors = () => {
      const st = getComputedStyle(document.documentElement);
      const accent = st.getPropertyValue('--accent').trim() || '#ffffff';
      const accentRgb = st.getPropertyValue('--accent-rgb').trim() || '255, 255, 255';
      themeAccentRef.current = { accent, accentRgb };
    };
    syncColors();
    window.addEventListener('monolith-theme-applied', syncColors);
    return () => window.removeEventListener('monolith-theme-applied', syncColors);
  }, []);

  const { currentTrack, setCurrentTime } = useMonolithStore();

  const [hoverX, setHoverX] = useState<number | null>(null);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const duration = currentTrack?.duration || 1;
  const waveform = currentTrack?.waveform || [];

  // Generate fallback peaks if none provided
  const peaks = useRef<number[]>([]);
  useEffect(() => {
    if (waveform.length > 0) {
      peaks.current = waveform;
    } else {
      // 120 procedural peaks
      const count = 120;
      const seed = currentTrack?.coverSeed || 1;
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
  }, [waveform, currentTrack]);

  // Handle Seek Calculation
  const seekAtPosition = useCallback(
    (clientX: number) => {
      const container = containerRef.current;
      if (!container || !duration) return;

      const rect = container.getBoundingClientRect();
      const clickRatio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const targetTime = clickRatio * duration;

      audioEngine.seek(targetTime);
      setCurrentTime(targetTime);
    },
    [duration, setCurrentTime]
  );

  // Mouse / Pointer handlers
  const handlePointerDown = (e: React.PointerEvent) => {
    setIsDragging(true);
    seekAtPosition(e.clientX);
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const container = containerRef.current;
    if (!container) return;

    const rect = container.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    setHoverX(x);
    setHoverTime((x / rect.width) * duration);

    if (isDragging) {
      seekAtPosition(e.clientX);
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (isDragging) {
      setIsDragging(false);
      try {
        (e.target as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {
        // Ignored
      }
    }
  };

  const handlePointerLeave = () => {
    if (!isDragging) {
      setHoverX(null);
      setHoverTime(null);
    }
  };

  // 60 FPS Canvas Waveform Draw
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId: number;

    const render = () => {
      animId = requestAnimationFrame(render);

      const dpr = window.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const h = canvas.clientHeight;

      if (canvas.width !== width * dpr || canvas.height !== h * dpr) {
        canvas.width = width * dpr;
        canvas.height = h * dpr;
        ctx.scale(dpr, dpr);
      }

      ctx.clearRect(0, 0, width, h);

      const currentPeaks = peaks.current;
      if (currentPeaks.length === 0) return;

      const numBars = currentPeaks.length;
      const barSpacing = width / numBars;
      const barWidth = Math.max(1.5, barSpacing - 1.2);

      const currentPos = useMonolithStore.getState().currentTime;
      const progressRatio = Math.min(1, Math.max(0, currentPos / duration));
      const activeBarThreshold = progressRatio * numBars;

      for (let i = 0; i < numBars; i++) {
        let peak = currentPeaks[i];
        const barX = i * barSpacing;

        // Magnetic hover elevation
        if (hoverX !== null) {
          const distToCursor = Math.abs(barX - hoverX);
          if (distToCursor < 35) {
            const lift = (1 - distToCursor / 35) * 0.45;
            peak = Math.min(1, peak + lift);
          }
        }

        const barH = Math.max(3, peak * (h * 0.88));
        const barY = (h - barH) / 2;

        const isPast = i <= activeBarThreshold;
        const { accent, accentRgb } = themeAccentRef.current;

        if (isPast) {
          ctx.fillStyle = accent;
          if (Math.abs(i - activeBarThreshold) < 1.5) {
            ctx.shadowBlur = 6;
            ctx.shadowColor = accent;
          } else {
            ctx.shadowBlur = 0;
          }
        } else {
          ctx.shadowBlur = 0;
          ctx.fillStyle = '#262626';
        }

        // Draw rounded capsule bar
        ctx.beginPath();
        ctx.roundRect(barX, barY, barWidth, barH, 1.5);
        ctx.fill();
      }

      // Draw hover cursor guide line
      if (hoverX !== null) {
        const { accent, accentRgb } = themeAccentRef.current;
        ctx.shadowBlur = 4;
        ctx.shadowColor = accent;
        ctx.fillStyle = `rgba(${accentRgb}, 0.75)`;
        ctx.fillRect(hoverX - 0.5, 0, 1, h);
      }
    };

    render();

    return () => cancelAnimationFrame(animId);
  }, [duration, hoverX, isDragging]);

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
