'use client';

import React, { useEffect, useRef } from 'react';
import dynamic from 'next/dynamic';
import audioEngine from '@/lib/audioEngine';
import { isElectron, isTauri } from '@/lib/platform';
import { useMonolithStore } from '@/lib/store';
import { useTranslation } from '@/lib/i18n';
import { ErrorBoundary } from '@/components/common/ErrorBoundary';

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
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const visualizerMode = useMonolithStore((s) => s.visualizerMode);
  const isPlaying = useMonolithStore((s) => s.isPlaying);
  const isPlayingRef = useRef(isPlaying);
  const pausedRef = useRef(paused);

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
    isPlayingRef.current = isPlaying;
    pausedRef.current = paused;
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
    const MOBILE_WAVE_POINTS = 40;
    const mobileWaveRaw = new Float32Array(MOBILE_WAVE_POINTS);
    const mobileWaveSmooth = new Float32Array(MOBILE_WAVE_POINTS);
    const ORBIT_SEGMENTS = 40;
    const orbitBins = new Float32Array(ORBIT_SEGMENTS).fill(0.08);
    const orbitX = new Float32Array(ORBIT_SEGMENTS);
    const orbitY = new Float32Array(ORBIT_SEGMENTS);
    const desktopTauri = isTauri() && !isElectron();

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
      const isMobilePortrait = width < 640 && height > width;
      phase += (currentlyPlaying ? 0.022 + bassReaction * 0.045 : 0.012) * frameScale;

      if (visualizerMode === 'wave') {
        if (isMobilePortrait) {
          // Mobile portrait Wave: block-averaged, spatially smoothed 40-point soft layered silk ribbons
          const rawLen = timeData.length || 1;
          const pts = MOBILE_WAVE_POINTS;
          const denom = pts - 1;
          const binSpan = rawLen / pts;
          const activeMix = 1 - waveIdleMix;

          for (let i = 0; i < pts; i++) {
            const norm = i / denom;
            const start = Math.floor(i * binSpan);
            const end = Math.max(start + 1, Math.min(rawLen, Math.floor((i + 1) * binSpan)));
            let sum = 0;
            for (let j = start; j < end; j++) {
              sum += ((timeData[j] ?? 128) - 128) / 128;
            }
            const avgSample = Math.max(-1, Math.min(1, sum / (end - start)));
            const idleSample =
              Math.sin(phase * 1.15 + norm * Math.PI * 3.0) * 0.24 +
              Math.sin(phase * 0.65 - norm * Math.PI * 5.0) * 0.1;
            mobileWaveRaw[i] = avgSample * activeMix + idleSample * waveIdleMix;
          }

          const temporalAlpha = dt > 0 ? 1 - Math.exp(-11 * dt) : 1;
          for (let i = 0; i < pts; i++) {
            const prev = mobileWaveRaw[Math.max(0, i - 1)];
            const curr = mobileWaveRaw[i];
            const next = mobileWaveRaw[Math.min(pts - 1, i + 1)];
            const spatial = prev * 0.25 + curr * 0.5 + next * 0.25;
            mobileWaveSmooth[i] += (spatial - mobileWaveSmooth[i]) * temporalAlpha;
          }

          const centerY = height * 0.51;
          const maxAmp = height * 0.11; // Cap softly at ~11% viewport height (no jagged half-screen spikes)

          const traceRibbon = (
            ampMult: number,
            driftAmp: number,
            freqMult: number,
            phaseOffset: number,
            verticalShift: number
          ) => {
            ctx.beginPath();
            let prevX = 0;
            let prevY = centerY + verticalShift;
            ctx.moveTo(prevX, prevY);
            for (let i = 1; i < pts; i++) {
              const norm = i / denom;
              const envelope = Math.pow(Math.sin(norm * Math.PI), 1.35);
              const sample = mobileWaveSmooth[i];
              const drift =
                Math.sin(norm * Math.PI * freqMult + phase * 1.1 + phaseOffset) *
                driftAmp *
                (0.45 + bassReaction * 0.85);
              const clamped = Math.max(-1, Math.min(1, sample * ampMult + drift));
              const x = norm * width;
              const y = centerY + verticalShift + clamped * maxAmp * envelope;
              const midX = (prevX + x) * 0.5;
              const midY = (prevY + y) * 0.5;
              ctx.quadraticCurveTo(prevX, prevY, midX, midY);
              prevX = x;
              prevY = y;
            }
            ctx.lineTo(width, centerY + verticalShift);
          };

          ctx.save();
          ctx.lineJoin = 'round';
          ctx.lineCap = 'round';

          // Layer 1: Secondary airy back aura ribbon
          traceRibbon(0.72, 0.22, 2.4, -1.15, 8);
          ctx.strokeStyle = secondary;
          ctx.lineWidth = 2.8;
          ctx.globalAlpha = 0.08 + bassReaction * 0.1;
          ctx.stroke();

          // Layer 2: Soft offset harmonic echo ribbon
          traceRibbon(-0.52, 0.18, 3.6, 0.95, -6);
          ctx.strokeStyle = accent;
          ctx.lineWidth = 1.4;
          ctx.globalAlpha = 0.14 + midReaction * 0.16;
          ctx.stroke();

          // Layer 3: Primary silk wave (soft outer glow + crisp airy core)
          traceRibbon(0.95, 0.14, 3.0, 0, 0);
          ctx.strokeStyle = accent;
          ctx.lineWidth = 4.2;
          ctx.globalAlpha = 0.08 + bassReaction * 0.12;
          ctx.stroke();

          ctx.lineWidth = 1.4;
          ctx.globalAlpha = Math.min(0.72, 0.38 + bassReaction * 0.28);
          ctx.stroke();
          ctx.restore();
          return;
        }

        // Mode 1 (Desktop / landscape): Oscilloscope (dt-smoothed downsampled path, 0 allocs)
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
        if (isMobilePortrait) {
          // Mobile portrait Orbit (3rd mode): balanced radial orbital rings bounded to min(width, height) * 0.37
          const cx = width * 0.5;
          const cy = height * 0.5;
          const baseRadius = Math.min(width, height) * 0.37;
          const segs = ORBIT_SEGMENTS;
          const freqLen = freqData.length || 1;
          const binAlpha = dt > 0 ? 1 - Math.exp(-12 * dt) : 1;

          for (let i = 0; i < segs; i++) {
            const symNorm = 1 - Math.abs((i / segs) * 2 - 1);
            const binIdx = Math.min(freqLen - 1, Math.floor(symNorm * (freqLen * 0.38)));
            const target = currentlyPlaying ? (freqData[binIdx] || 0) / 255 : 0.08;
            orbitBins[i] += (target - orbitBins[i]) * binAlpha;
          }

          const traceClosedOrbit = (
            radiusScale: number,
            wobbleAmp: number,
            lobeCount: number,
            rotOffset: number,
            freqWeight: number
          ) => {
            const step = (Math.PI * 2) / segs;
            for (let i = 0; i < segs; i++) {
              const angle = i * step + rotOffset;
              const prevB = orbitBins[(i - 1 + segs) % segs];
              const currB = orbitBins[i];
              const nextB = orbitBins[(i + 1) % segs];
              const smoothB = prevB * 0.25 + currB * 0.5 + nextB * 0.25;
              const harmonic =
                Math.sin(angle * lobeCount + phase * 1.15) * wobbleAmp +
                Math.cos(angle * (lobeCount + 2) - phase * 0.8) * (wobbleAmp * 0.45);
              const radialDelta = Math.max(-0.08, Math.min(0.09, harmonic + (smoothB - 0.15) * freqWeight));
              const r = baseRadius * (radiusScale + radialDelta);
              orbitX[i] = cx + Math.cos(angle) * r;
              orbitY[i] = cy + Math.sin(angle) * r;
            }
            ctx.beginPath();
            const startMidX = (orbitX[segs - 1] + orbitX[0]) * 0.5;
            const startMidY = (orbitY[segs - 1] + orbitY[0]) * 0.5;
            ctx.moveTo(startMidX, startMidY);
            for (let i = 0; i < segs; i++) {
              const nextIdx = (i + 1) % segs;
              const midX = (orbitX[i] + orbitX[nextIdx]) * 0.5;
              const midY = (orbitY[i] + orbitY[nextIdx]) * 0.5;
              ctx.quadraticCurveTo(orbitX[i], orbitY[i], midX, midY);
            }
            ctx.closePath();
          };

          ctx.save();
          ctx.globalCompositeOperation = 'lighter';

          // Outer subtle halo circle (always inside viewport with side air)
          traceClosedOrbit(1.0 + bassReaction * 0.04, 0.022, 3, -phase * 0.16, 0.055);
          ctx.strokeStyle = secondary;
          ctx.lineWidth = 0.9;
          ctx.globalAlpha = 0.13 + highReaction * 0.14;
          ctx.stroke();

          // Primary audio-reactive orbital ring (soft glow + fine crisp core)
          traceClosedOrbit(0.84 + bassReaction * 0.05, 0.032 + bassReaction * 0.025, 4, phase * 0.22, 0.09);
          ctx.strokeStyle = accent;
          ctx.lineWidth = 3.2;
          ctx.globalAlpha = 0.09 + bassReaction * 0.12;
          ctx.stroke();

          ctx.lineWidth = 1.2;
          ctx.globalAlpha = Math.min(0.68, 0.34 + bassReaction * 0.26);
          ctx.stroke();

          // Two sleek counter-rotating tilted orbital ellipses (minimal, uncluttered futuristic mark)
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(phase * 0.24 - 0.42);
          ctx.beginPath();
          ctx.ellipse(
            0,
            0,
            baseRadius * (0.9 + midReaction * 0.04),
            baseRadius * (0.34 + bassReaction * 0.04),
            0,
            0,
            Math.PI * 2
          );
          ctx.strokeStyle = accent;
          ctx.lineWidth = 0.95;
          ctx.globalAlpha = 0.2 + midReaction * 0.18;
          ctx.stroke();
          ctx.restore();

          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(-phase * 0.18 + 0.58);
          ctx.beginPath();
          ctx.ellipse(
            0,
            0,
            baseRadius * (0.78 + highReaction * 0.04),
            baseRadius * (0.28 + midReaction * 0.035),
            0,
            0,
            Math.PI * 2
          );
          ctx.strokeStyle = secondary;
          ctx.lineWidth = 0.8;
          ctx.globalAlpha = 0.14 + highReaction * 0.14;
          ctx.stroke();
          ctx.restore();

          // Inner subtle resting core ring
          ctx.beginPath();
          ctx.arc(cx, cy, baseRadius * (0.56 + bassReaction * 0.04), 0, Math.PI * 2);
          ctx.strokeStyle = accent;
          ctx.lineWidth = 0.75;
          ctx.globalAlpha = 0.11 + bassReaction * 0.1;
          ctx.stroke();

          // Minimal batched satellite nodes orbiting smoothly along the primary ring
          const nodeCount = 8;
          const nodeR = 1.5 + bassReaction * 1.1;
          ctx.fillStyle = accent;
          ctx.globalAlpha = Math.min(0.78, 0.38 + bassReaction * 0.3);
          ctx.beginPath();
          for (let i = 0; i < nodeCount; i++) {
            const idx = Math.floor((i / nodeCount) * segs);
            const nx = orbitX[idx];
            const ny = orbitY[idx];
            ctx.moveTo(nx + nodeR, ny);
            ctx.arc(nx, ny, nodeR, 0, Math.PI * 2);
          }
          ctx.fill();

          // Gentle radial drifting ambient sparks (kept compact inside baseRadius * 1.14)
          const sparkCount = Math.min(12, particlesRef.current.length);
          const maxOrbitR = baseRadius * 1.14;
          const sparkR = 1.0 + highReaction * 0.7;
          ctx.fillStyle = secondary;
          ctx.globalAlpha = Math.min(0.45, 0.16 + midReaction * 0.24);
          ctx.beginPath();
          for (let i = 0; i < sparkCount; i++) {
            const angle = (i / sparkCount) * Math.PI * 2 + phase * (i % 2 === 0 ? 0.14 : -0.11);
            const ringFrac = 0.66 + ((i * 37) % 100) / 100 * 0.48;
            const sr = Math.min(maxOrbitR, baseRadius * ringFrac);
            const sx = cx + Math.cos(angle) * sr;
            const sy = cy + Math.sin(angle) * sr;
            ctx.moveTo(sx + sparkR, sy);
            ctx.arc(sx, sy, sparkR, 0, Math.PI * 2);
          }
          ctx.fill();

          ctx.restore();
          return;
        }

        // Mode 3 (Desktop / landscape): 60 FPS Batched Audio-Reactive Wireframe Mesh (0 shadowBlur, 0 per-frame allocations)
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
          mobileWaveRaw.fill(0);
          mobileWaveSmooth.fill(0);
          orbitBins.fill(0.08);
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
      <ErrorBoundary
        variant="inline"
        moduleName="3D Visualizer"
        resetKey={visualizerMode}
        title={t('errorBoundary.visualizerTitle')}
        description={t('errorBoundary.visualizerDesc')}
        onReset={() => useMonolithStore.getState().setVisualizerMode('bars')}
        className="w-full max-w-sm mx-auto my-auto"
      >
        <WebGLVisualizer
          fullscreen={fullscreen}
          mini={mini}
          paused={paused}
          className={className}
        />
      </ErrorBoundary>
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
