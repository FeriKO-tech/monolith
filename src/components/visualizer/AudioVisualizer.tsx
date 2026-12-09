'use client';

import React, { useEffect, useRef } from 'react';
import dynamic from 'next/dynamic';
import audioEngine from '@/lib/audioEngine';
import { isTauri } from '@/lib/platform';
import { useMonolithStore } from '@/lib/store';

const WebGLVisualizer = dynamic(
  () => import('./WebGLVisualizer').then((m) => m.WebGLVisualizer),
  { ssr: false }
);

interface AudioVisualizerProps {
  fullscreen?: boolean;
  mini?: boolean;
  paused?: boolean;
  className?: string;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  baseRadius: number;
  radius: number;
  alpha: number;
}

export const AudioVisualizer: React.FC<AudioVisualizerProps> = ({
  fullscreen = false,
  mini = false,
  paused = false,
  className = '',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const visualizerMode = useMonolithStore((s) => s.visualizerMode);
  const isPlaying = useMonolithStore((s) => s.isPlaying);
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;

  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const particlesRef = useRef<Particle[]>([]);
  const loopControlRef = useRef<{ sync: () => void } | null>(null);
  const themeColorRef = useRef<{
    accent: string;
    accentRgb: string;
    secondary: string;
    secondaryRgb: string;
  }>({
    accent: '#ffffff',
    accentRgb: '255, 255, 255',
    secondary: '#a1a1aa',
    secondaryRgb: '161, 161, 170',
  });

  useEffect(() => {
    loopControlRef.current?.sync();
  }, [paused, isPlaying]);

  useEffect(() => {
    const syncColorsFromDom = () => {
      const st = getComputedStyle(document.documentElement);
      const themeAccent = st.getPropertyValue('--theme-accent').trim();
      const accent = st.getPropertyValue('--accent').trim() || themeAccent || '#ffffff';
      const accentRgb = st.getPropertyValue('--accent-rgb').trim() || '255, 255, 255';
      const secondary = st.getPropertyValue('--accent-secondary').trim() || '#a1a1aa';
      const secondaryRgb =
        st.getPropertyValue('--accent-secondary-rgb').trim() || '161, 161, 170';
      themeColorRef.current = { accent, accentRgb, secondary, secondaryRgb };
      loopControlRef.current?.sync();
    };
    const handleThemeEvent = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          accent?: string;
          accentRgb?: string;
          accentSecondary?: string;
          accentSecondaryRgb?: string;
        }>
      ).detail;
      if (detail?.accent && detail?.accentRgb) {
        themeColorRef.current = {
          accent: detail.accent,
          accentRgb: detail.accentRgb,
          secondary: detail.accentSecondary || themeColorRef.current.secondary,
          secondaryRgb: detail.accentSecondaryRgb || themeColorRef.current.secondaryRgb,
        };
        loopControlRef.current?.sync();
        return;
      }
      syncColorsFromDom();
    };
    syncColorsFromDom();
    window.addEventListener('monolith-theme-applied', handleThemeEvent);
    return () => window.removeEventListener('monolith-theme-applied', handleThemeEvent);
  }, []);

  useEffect(() => {
    if (visualizerMode === 'monolith3d') return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId = 0;
    let isDisposed = false;
    let isVisible = true;
    let currentDpr = 1;
    let phase = 0;
    let lastFrameTime = performance.now();
    let bassSmooth = 0.08;
    let midSmooth = 0.06;
    let highSmooth = 0.05;
    let waveIdleMix = isPlayingRef.current ? 0 : 1;
    let viewWidth = 300;
    let viewHeight = 150;
    let isMobileViewport = false;
    let gridCols = 20;
    let gridRows = 12;

    const MAX_GRID_VERTICES = 20 * 12;
    const gridX = new Float32Array(MAX_GRID_VERTICES);
    const gridY = new Float32Array(MAX_GRID_VERTICES);
    const smoothedMeshBins = new Float32Array(MAX_GRID_VERTICES).fill(0.08);
    const BAR_ALPHA_BUCKETS = 12;
    const MAX_BARS = 96;
    const barHeights = new Float32Array(MAX_BARS);
    const smoothedBars = new Float32Array(MAX_BARS);
    const barBuckets = new Uint8Array(MAX_BARS);
    const bucketCounts = new Uint8Array(BAR_ALPHA_BUCKETS);
    const MAX_WAVE_POINTS = 256;
    const smoothedWave = new Float32Array(MAX_WAVE_POINTS).fill(1);
    const desktopTauri = isTauri();

    const resizeCanvas = () => {
      const rect = canvas.getBoundingClientRect();
      viewWidth = Math.max(rect.width, 100);
      viewHeight = Math.max(rect.height, 50);
      isMobileViewport =
        viewWidth < 768 || (typeof window !== 'undefined' && window.innerWidth < 768);
      // Keep desktop Tauri & desktop fullscreen capped at 1.0 DPR; allow crisp up to 1.5 DPR on mobile phones
      const maxDpr = desktopTauri ? 1 : isMobileViewport ? 1.5 : fullscreen ? 1 : 1.5;
      const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
      currentDpr = dpr;

      gridCols = mini ? 12 : isMobileViewport ? 12 : 20;
      gridRows = mini ? 6 : isMobileViewport ? 8 : 12;

      canvas.width = Math.round(viewWidth * dpr);
      canvas.height = Math.round(viewHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);

    // Pre-allocate drifting ambient sparks once (zero per-frame allocations)
    const numParticles = mini ? 16 : isMobileViewport ? 24 : fullscreen ? 48 : 32;
    particlesRef.current = Array.from({ length: numParticles }, () => ({
      x: Math.random() * viewWidth,
      y: Math.random() * viewHeight,
      vx: (Math.random() - 0.5) * 0.65,
      vy: (Math.random() - 0.5) * 0.65,
      baseRadius: Math.random() * 1.6 + 0.9,
      radius: 1.4,
      alpha: Math.random() * 0.4 + 0.35,
    }));

    const stopLoop = () => {
      if (animId) {
        cancelAnimationFrame(animId);
        animId = 0;
      }
    };

    const drawFrame = (now = performance.now()) => {
      const width = viewWidth;
      const height = viewHeight;
      if (width <= 0 || height <= 0) return;

      const dt = Math.min(0.05, Math.max(0, (now - lastFrameTime) * 0.001));
      lastFrameTime = now;
      const frameScale = dt * 60;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(currentDpr, 0, 0, currentDpr, 0, 0);

      const currentlyPlaying = isPlayingRef.current;
      const smoothAlpha = 1 - Math.exp(-(currentlyPlaying ? 15 : 5) * dt);
      waveIdleMix += ((currentlyPlaying ? 0 : 1) - waveIdleMix) * smoothAlpha;

      const { accent, secondary } = themeColorRef.current;

      if (visualizerMode === 'bars') {
        // Mode 2: Reactive Spectrum Bars (batched by alpha bucket: 0 string allocs, <= 13 draw calls)
        const freqData = audioEngine.getFrequencyData();
        const barCount = mini ? 28 : isMobileViewport ? 48 : fullscreen ? 96 : 64;
        const slotWidth = width / barCount;
        const barWidth = Math.max(1, slotWidth - 1.5);
        const idleNow = currentlyPlaying ? 0 : now * 0.003;
        const freqSpan = freqData.length * 0.65;
        const activeMix = 1 - waveIdleMix;
        const attackAlpha = dt > 0 ? 1 - Math.exp(-22 * dt) : 1;
        const releaseAlpha = dt > 0 ? 1 - Math.exp(-10 * dt) : 1;

        bucketCounts.fill(0);
        let hasCaps = false;
        for (let i = 0; i < barCount; i++) {
          const sampleIndex = Math.floor((i / barCount) * freqSpan);
          const targetVal = currentlyPlaying ? (freqData[sampleIndex] || 0) / 255 : 0;
          const prevVal = smoothedBars[i];
          const nextVal =
            prevVal + (targetVal - prevVal) * (targetVal > prevVal ? attackAlpha : releaseAlpha);
          smoothedBars[i] = nextVal;
          const activeBarH = Math.max(2, nextVal * height * 0.85);
          const idleBarH = 3 + Math.sin(idleNow + i * 0.2) * 2;
          const barHeight = activeBarH * activeMix + idleBarH * waveIdleMix;
          barHeights[i] = barHeight;
          const bucket = Math.min(BAR_ALPHA_BUCKETS - 1, Math.floor(nextVal * BAR_ALPHA_BUCKETS));
          barBuckets[i] = bucket;
          bucketCounts[bucket]++;
          if (barHeight > 8) hasCaps = true;
        }

        ctx.save();
        ctx.fillStyle = accent;
        for (let b = 0; b < BAR_ALPHA_BUCKETS; b++) {
          if (bucketCounts[b] === 0) continue;
          ctx.globalAlpha = 0.25 + ((b + 0.5) / BAR_ALPHA_BUCKETS) * 0.75;
          ctx.beginPath();
          for (let i = 0; i < barCount; i++) {
            if (barBuckets[i] !== b) continue;
            const bh = barHeights[i];
            ctx.rect(i * slotWidth, height - bh, barWidth, bh);
          }
          ctx.fill();
        }

        if (hasCaps) {
          ctx.globalAlpha = 1;
          ctx.beginPath();
          for (let i = 0; i < barCount; i++) {
            const bh = barHeights[i];
            if (bh > 8) {
              ctx.rect(i * slotWidth, height - bh - 2, barWidth, 1.5);
            }
          }
          ctx.fill();
        }
        ctx.restore();
        return;
      }

      // Get Web Audio data (cached in audioEngine to avoid duplicate FFT readbacks)
      const bands = audioEngine.getFrequencyBands();
      const freqData = audioEngine.getFrequencyData();
      const timeData = visualizerMode === 'wave' ? audioEngine.getTimeDomainData() : freqData;

      const targetBass = currentlyPlaying ? bands.bass : 0.08;
      const targetMid = currentlyPlaying ? bands.mid : 0.06;
      const targetHigh = currentlyPlaying ? bands.high : 0.05;

      // Frame-rate-independent smooth attack & soft decay on pause (consistent at 60Hz & 144Hz)
      bassSmooth += (targetBass - bassSmooth) * smoothAlpha;
      midSmooth += (targetMid - midSmooth) * smoothAlpha;
      highSmooth += (targetHigh - highSmooth) * smoothAlpha;

      const bassReaction = bassSmooth;
      const midReaction = midSmooth;
      const highReaction = highSmooth;
      phase += (currentlyPlaying ? 0.022 + bassReaction * 0.045 : 0.012) * frameScale;

      if (visualizerMode === 'wave') {
        // Mode 1: Oscilloscope (dt-smoothed downsampled path for silky 60/90/120Hz motion, 0 allocs)
        ctx.save();
        ctx.strokeStyle = accent;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.beginPath();
        const rawLen = timeData.length || 1;
        const sampleCount = mini ? 72 : isMobileViewport ? 128 : MAX_WAVE_POINTS;
        const denom = Math.max(1, sampleCount - 1);
        const waveLerp = dt > 0 ? 1 - Math.exp(-24 * dt) : 1;

        for (let i = 0; i < sampleCount; i++) {
          const norm = i / denom;
          const srcIdx = Math.min(rawLen - 1, Math.floor(norm * (rawLen - 1)));
          const liveV = (timeData[srcIdx] || 128) / 128.0;
          const envelope = Math.sin(norm * Math.PI);
          const idleV =
            1 +
            (Math.sin(phase * 1.5 + norm * Math.PI * 4) * 0.045 +
              Math.sin(phase * 0.8 - norm * Math.PI * 7) * 0.02) *
              envelope;
          const targetV = liveV * (1 - waveIdleMix) + idleV * waveIdleMix;
          const v = smoothedWave[i] + (targetV - smoothedWave[i]) * waveLerp;
          smoothedWave[i] = v;
          const x = norm * width;
          const y = (v * height) / 2;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }

        ctx.lineWidth = mini ? 3.5 : 5;
        ctx.globalAlpha = 0.14 + bassReaction * 0.18;
        ctx.stroke();

        ctx.lineWidth = mini ? 1.5 : 2;
        ctx.globalAlpha = Math.min(1, 0.72 + bassReaction * 0.28);
        ctx.stroke();
        ctx.restore();
      } else {
        // Mode 3: 60 FPS Batched Audio-Reactive Wireframe Mesh (0 shadowBlur, 0 per-frame allocations)
        const cols = gridCols;
        const rows = gridRows;
        const freqLen = freqData.length || 1;
        const ampScale =
          (mini ? height * 0.22 : fullscreen ? height * 0.2 : height * 0.24) *
          (0.35 + bassReaction * 1.35 + midReaction * 0.75);

        const colDenom = Math.max(1, cols - 1);
        const rowDenom = Math.max(1, rows - 1);
        const gridSpan = cols + rows * 0.5;
        const bassWaveAmp = 0.45 + bassReaction * 0.85;
        const midWaveAmp = 0.18 + midReaction * 0.6;
        const meshBinAlpha = dt > 0 ? 1 - Math.exp(-14 * dt) : 1;

        for (let r = 0; r < rows; r++) {
          const depthProgress = r / rowDenom;
          const persp = 0.42 + depthProgress * 0.78;
          const rowBaseY = height * (0.28 + Math.pow(depthProgress, 1.08) * 0.68);
          const spanWidth = width * (0.72 + persp * 0.62);
          const rowOffset = r * cols;

          for (let c = 0; c < cols; c++) {
            const xNorm = c / colDenom - 0.5;
            const binIdx = Math.min(
              freqLen - 1,
              Math.floor(((c + r * 0.5) / gridSpan) * (freqLen * 0.45))
            );
            const idx = rowOffset + c;
            const targetBin = currentlyPlaying ? (freqData[binIdx] || 0) / 255 : 0.08;
            const smoothBin =
              smoothedMeshBins[idx] + (targetBin - smoothedMeshBins[idx]) * meshBinAlpha;
            smoothedMeshBins[idx] = smoothBin;
            const waveOffset =
              Math.sin(xNorm * 6.5 + phase * 1.15 + depthProgress * 2.4) *
                Math.cos(depthProgress * 4.2 - phase * 0.9) *
                bassWaveAmp +
              Math.sin(xNorm * 11 - phase * 1.6 + r * 0.65) * midWaveAmp;

            const liftY = (waveOffset * 0.55 + smoothBin * 0.85) * ampScale * persp;
            gridX[idx] = width * 0.5 + xNorm * spanWidth;
            gridY[idx] = rowBaseY - liftY;
          }
        }

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = accent;

        // Build full horizontal + longitudinal grid in a single path
        ctx.beginPath();
        for (let r = 0; r < rows; r++) {
          const rowOffset = r * cols;
          ctx.moveTo(gridX[rowOffset], gridY[rowOffset]);
          for (let c = 1; c < cols; c++) {
            ctx.lineTo(gridX[rowOffset + c], gridY[rowOffset + c]);
          }
        }
        for (let c = 0; c < cols; c++) {
          ctx.moveTo(gridX[c], gridY[c]);
          for (let r = 1; r < rows; r++) {
            const idx = r * cols + c;
            ctx.lineTo(gridX[idx], gridY[idx]);
          }
        }

        // Pass 1: Neon Glow
        ctx.lineWidth = 3.5;
        ctx.globalAlpha = 0.14 + bassReaction * 0.14;
        ctx.stroke();

        // Pass 2: Sharp Luminous Core (reuses the exact same path)
        ctx.lineWidth = 1.15;
        ctx.globalAlpha = Math.min(0.95, 0.45 + bassReaction * 0.4);
        ctx.stroke();

        // Batched vertex highlight nodes (1 draw call)
        const dotR = (mini ? 1.1 : 1.4) + bassReaction * 1.3;
        ctx.fillStyle = accent;
        ctx.globalAlpha = Math.min(0.9, 0.38 + bassReaction * 0.45);
        ctx.beginPath();
        for (let r = 1; r < rows; r += 2) {
          const rowOffset = r * cols;
          for (let c = 0; c < cols; c += 2) {
            const vx = gridX[rowOffset + c];
            const vy = gridY[rowOffset + c];
            ctx.moveTo(vx + dotR, vy);
            ctx.arc(vx, vy, dotR, 0, Math.PI * 2);
          }
        }
        ctx.fill();

        // Batched drifting accent sparks (1 draw call)
        const particles = particlesRef.current;
        const speedMultiplier = 0.85 + bassReaction * 2.4;
        const particleScale = 0.9 + highReaction * 1.1 + bassReaction * 0.5;
        ctx.fillStyle = secondary;
        ctx.globalAlpha = Math.min(0.7, 0.25 + midReaction * 0.45);
        ctx.beginPath();
        for (let i = 0; i < particles.length; i++) {
          const pt = particles[i];
          pt.x += pt.vx * speedMultiplier * frameScale;
          pt.y += pt.vy * speedMultiplier * frameScale;

          if (pt.x < 0) pt.x = width;
          else if (pt.x > width) pt.x = 0;
          if (pt.y < 0) pt.y = height;
          else if (pt.y > height) pt.y = 0;

          const pr = pt.baseRadius * particleScale;
          ctx.moveTo(pt.x + pr, pt.y);
          ctx.arc(pt.x, pt.y, pr, 0, Math.PI * 2);
        }
        ctx.fill();

        ctx.restore();
      }
    };

    const shouldRunLoop = () =>
      !isDisposed &&
      !document.hidden &&
      !pausedRef.current &&
      isVisible &&
      isPlayingRef.current;

    const render = (rafNow: number) => {
      animId = 0;
      if (!shouldRunLoop()) return;
      drawFrame(rafNow);
      animId = requestAnimationFrame(render);
    };

    const syncLoop = () => {
      if (shouldRunLoop()) {
        const now = performance.now();
        lastFrameTime = now;
        drawFrame(now);
        if (!animId) {
          animId = requestAnimationFrame(render);
        }
      } else {
        stopLoop();
        // Paint one crisp resting frame when paused (visible & not hidden), then stay at 0 rAF
        if (!isDisposed && !document.hidden && !pausedRef.current && isVisible) {
          bassSmooth = 0.08;
          midSmooth = 0.06;
          highSmooth = 0.05;
          waveIdleMix = 1;
          smoothedBars.fill(0);
          smoothedWave.fill(1);
          smoothedMeshBins.fill(0.08);
          const now = performance.now();
          lastFrameTime = now;
          drawFrame(now);
        }
      }
    };

    loopControlRef.current = { sync: syncLoop };

    const handleVisibilityChange = () => syncLoop();
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const handleResize = () => {
      resizeCanvas();
      if (!isDisposed && !document.hidden && !pausedRef.current && isVisible) {
        drawFrame();
      }
    };

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(handleResize) : null;
    resizeObserver?.observe(canvas);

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
    intersectionObserver?.observe(canvas);

    syncLoop();

    return () => {
      isDisposed = true;
      loopControlRef.current = null;
      stopLoop();
      intersectionObserver?.disconnect();
      resizeObserver?.disconnect();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('resize', resizeCanvas);
    };
  }, [visualizerMode, fullscreen, mini]);

  if (visualizerMode === 'monolith3d') {
    return (
      <WebGLVisualizer
        fullscreen={fullscreen}
        mini={mini}
        paused={paused}
        className={className}
      />
    );
  }

  return (
    <canvas
      ref={canvasRef}
      className={`block w-full h-full pointer-events-none ${className}`}
      style={{ contain: 'strict' }}
    />
  );
};

export default AudioVisualizer;
