'use client';

import React, { useEffect, useRef } from 'react';
import audioEngine from '@/lib/audioEngine';
import { useMonolithStore } from '@/lib/store';
import { WebGLVisualizer } from './WebGLVisualizer';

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
    const syncColors = () => {
      const st = getComputedStyle(document.documentElement);
      const themeAccent = st.getPropertyValue('--theme-accent').trim();
      const accent = st.getPropertyValue('--accent').trim() || themeAccent || '#ffffff';
      const accentRgb = st.getPropertyValue('--accent-rgb').trim() || '255, 255, 255';
      const secondary = st.getPropertyValue('--accent-secondary').trim() || '#a1a1aa';
      const secondaryRgb =
        st.getPropertyValue('--accent-secondary-rgb').trim() || '161, 161, 170';
      themeColorRef.current = { accent, accentRgb, secondary, secondaryRgb };
    };
    syncColors();
    window.addEventListener('monolith-theme-applied', syncColors);
    return () => window.removeEventListener('monolith-theme-applied', syncColors);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId: number;
    let phase = 0;

    // Handle responsive resize with devicePixelRatio
    const resizeCanvas = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(rect.width, 100);
      const h = Math.max(rect.height, 50);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);

    // Initialize drifting ambient particles for MESH highlight depth
    const numParticles = mini ? 24 : fullscreen ? 85 : 48;
    particlesRef.current = Array.from({ length: numParticles }, () => ({
      x: Math.random() * (canvas.clientWidth || 400),
      y: Math.random() * (canvas.clientHeight || 200),
      vx: (Math.random() - 0.5) * 0.65,
      vy: (Math.random() - 0.5) * 0.65,
      baseRadius: Math.random() * 1.8 + 0.9,
      radius: 1.5,
      alpha: Math.random() * 0.45 + 0.35,
    }));

    // Main 60 FPS render loop
    const render = () => {
      animId = requestAnimationFrame(render);

      // Check visibility or paused
      if (document.hidden || pausedRef.current) return;

      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width <= 0 || height <= 0) return;

      ctx.clearRect(0, 0, width, height);

      // Get Web Audio data
      const freqData = audioEngine.getFrequencyData();
      const timeData = audioEngine.getTimeDomainData();
      const bands = audioEngine.getFrequencyBands();

      const currentlyPlaying = isPlayingRef.current;
      const bassReaction = currentlyPlaying ? bands.bass : 0.08;
      const midReaction = currentlyPlaying ? bands.mid : 0.06;
      const highReaction = currentlyPlaying ? bands.high : 0.05;
      phase += currentlyPlaying ? 0.022 + bassReaction * 0.045 : 0.008;
      const { accent, accentRgb, secondaryRgb } = themeColorRef.current;

      if (visualizerMode === 'wave') {
        // Mode 1: Oscilloscope (living theme-tinted thread with reactive glow)
        ctx.save();
        ctx.lineWidth = mini ? 1.5 : 2;
        ctx.strokeStyle = accent;

        if (bassReaction > 0.4) {
          ctx.shadowBlur = Math.min(bassReaction * 20, 25);
          ctx.shadowColor = `rgba(${accentRgb}, 0.9)`;
        } else {
          ctx.shadowBlur = 4;
          ctx.shadowColor = `rgba(${accentRgb}, 0.25)`;
        }

        ctx.beginPath();
        const sliceWidth = width / (timeData.length || 1024);
        let x = 0;

        for (let i = 0; i < timeData.length; i++) {
          const v = (timeData[i] || 128) / 128.0;
          const y = (v * height) / 2;

          if (i === 0) {
            ctx.moveTo(x, y);
          } else {
            ctx.lineTo(x, y);
          }
          x += sliceWidth;
        }

        ctx.lineTo(width, height / 2);
        ctx.stroke();
        ctx.restore();
      } else if (visualizerMode === 'bars') {
        // Mode 2: Reactive Spectrum Bars (ultra-crisp vertical columns)
        const barCount = mini ? 32 : fullscreen ? 128 : 64;
        const slotWidth = width / barCount;
        const barWidth = Math.max(1, slotWidth - 1.5);

        ctx.save();
        for (let i = 0; i < barCount; i++) {
          const sampleIndex = Math.floor((i / barCount) * (freqData.length * 0.65));
          const rawVal = (freqData[sampleIndex] || 0) / 255;
          const barHeight = currentlyPlaying
            ? Math.max(2, rawVal * height * 0.85)
            : 3 + Math.sin(Date.now() * 0.003 + i * 0.2) * 2;

          const x = i * slotWidth;
          const y = height - barHeight;

          const alpha = 0.25 + rawVal * 0.75;
          ctx.fillStyle = `rgba(${accentRgb}, ${alpha})`;

          if (rawVal > 0.7) {
            ctx.shadowBlur = 8;
            ctx.shadowColor = accent;
          } else {
            ctx.shadowBlur = 0;
          }

          ctx.fillRect(x, y, barWidth, barHeight);

          // Top peak dot
          if (barHeight > 8) {
            ctx.fillStyle = accent;
            ctx.fillRect(x, y - 2, barWidth, 1.5);
          }
        }
        ctx.restore();
      } else {
        // Mode 3: Vivid Audio-Reactive Perspective Wireframe Mesh + Glow Nodes
        const cols = mini ? 14 : fullscreen ? 30 : 20;
        const rows = mini ? 7 : fullscreen ? 15 : 10;
        const freqLen = freqData.length || 1;
        const ampScale = (mini ? height * 0.22 : fullscreen ? height * 0.2 : height * 0.24) *
          (0.35 + bassReaction * 1.35 + midReaction * 0.75);

        const projected: { x: number; y: number; energy: number; depthFactor: number }[][] = [];

        for (let r = 0; r < rows; r++) {
          const depthProgress = r / Math.max(1, rows - 1); // 0 = far horizon, 1 = near foreground
          const persp = 0.42 + depthProgress * 0.78;
          const rowBaseY = height * (0.28 + Math.pow(depthProgress, 1.08) * 0.68);
          const rowPts: { x: number; y: number; energy: number; depthFactor: number }[] = [];

          for (let c = 0; c < cols; c++) {
            const xNorm = c / Math.max(1, cols - 1) - 0.5;
            const binIdx = Math.min(
              freqLen - 1,
              Math.floor(((c + r * 0.5) / (cols + rows * 0.5)) * (freqLen * 0.45))
            );
            const rawBin = currentlyPlaying ? (freqData[binIdx] || 0) / 255 : 0.08;
            const waveOffset =
              Math.sin(xNorm * 6.5 + phase * 1.15 + depthProgress * 2.4) *
                Math.cos(depthProgress * 4.2 - phase * 0.9) *
                (0.45 + bassReaction * 0.85) +
              Math.sin(xNorm * 11 - phase * 1.6 + r * 0.65) * (0.18 + midReaction * 0.6);

            const totalEnergy = Math.min(1.4, rawBin * (0.65 + bassReaction * 0.9) + bassReaction * 0.45);
            const liftY = (waveOffset * 0.55 + rawBin * 0.85) * ampScale * persp;

            const screenX = width * 0.5 + xNorm * width * (0.72 + persp * 0.62);
            const screenY = rowBaseY - liftY;

            rowPts.push({
              x: screenX,
              y: screenY,
              energy: totalEnergy,
              depthFactor: depthProgress,
            });
          }
          projected.push(rowPts);
        }

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.shadowBlur = mini ? 5 + bassReaction * 7 : 10 + bassReaction * 20;
        ctx.shadowColor = `rgba(${accentRgb}, ${Math.min(0.95, 0.45 + bassReaction * 0.5).toFixed(3)})`;

        // Base grid alpha strictly readable between 0.35 and 0.85 driven by bass energy & depth
        const bassDynamicBoost = Math.min(0.5, bassReaction * 0.68 + midReaction * 0.18);

        // Draw horizontal mesh contour rows with depth gradient (--accent -> --accent-secondary)
        for (let r = 0; r < rows; r++) {
          const pts = projected[r];
          const depthFactor = pts[0]?.depthFactor ?? 0.5;
          const rowAlpha = Math.max(
            0.35,
            Math.min(0.85, 0.35 + bassDynamicBoost * (0.45 + depthFactor * 0.55))
          );

          const rowGrad = ctx.createLinearGradient(0, pts[0].y, width, pts[pts.length - 1].y);
          rowGrad.addColorStop(0, `rgba(${secondaryRgb}, ${(rowAlpha * 0.85).toFixed(3)})`);
          rowGrad.addColorStop(0.5, `rgba(${accentRgb}, ${rowAlpha.toFixed(3)})`);
          rowGrad.addColorStop(1, `rgba(${secondaryRgb}, ${(rowAlpha * 0.85).toFixed(3)})`);

          ctx.strokeStyle = rowGrad;
          ctx.lineWidth = (mini ? 0.9 : 1.15) + depthFactor * 0.9 + bassReaction * 0.65;
          ctx.beginPath();
          for (let c = 0; c < cols; c++) {
            if (c === 0) ctx.moveTo(pts[c].x, pts[c].y);
            else ctx.lineTo(pts[c].x, pts[c].y);
          }
          ctx.stroke();
        }

        // Draw vertical longitudinal mesh lines with horizon -> foreground gradient
        for (let c = 0; c < cols; c++) {
          const colGrad = ctx.createLinearGradient(
            projected[0][c].x,
            projected[0][c].y,
            projected[rows - 1][c].x,
            projected[rows - 1][c].y
          );
          const farAlpha = Math.max(0.35, Math.min(0.65, 0.35 + bassDynamicBoost * 0.4));
          const nearAlpha = Math.max(0.45, Math.min(0.85, 0.45 + bassDynamicBoost * 0.85));
          colGrad.addColorStop(0, `rgba(${secondaryRgb}, ${farAlpha.toFixed(3)})`);
          colGrad.addColorStop(1, `rgba(${accentRgb}, ${nearAlpha.toFixed(3)})`);

          ctx.strokeStyle = colGrad;
          ctx.lineWidth = (mini ? 0.8 : 1.0) + bassReaction * 0.55;
          ctx.beginPath();
          for (let r = 0; r < rows; r++) {
            const p = projected[r][c];
            if (r === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
          }
          ctx.stroke();
        }

        // Peak vertex nodes glow brightly on bass/mid surges
        for (let r = 1; r < rows; r += 2) {
          for (let c = 0; c < cols; c += 2) {
            const p = projected[r][c];
            const nodeAlpha = Math.max(0.35, Math.min(0.92, 0.35 + p.energy * 0.45));
            const dotR = (mini ? 1.1 : 1.5) + p.depthFactor * 1.1 + bassReaction * 1.6;
            ctx.beginPath();
            ctx.arc(p.x, p.y, dotR, 0, Math.PI * 2);
            ctx.fillStyle = `rgba(${accentRgb}, ${nodeAlpha.toFixed(3)})`;
            ctx.fill();
          }
        }

        // Subtle floating accent energy sparks integrated with the mesh
        const particles = particlesRef.current;
        for (let i = 0; i < particles.length; i++) {
          const pt = particles[i];
          const speedMultiplier = 0.85 + bassReaction * 2.4;
          pt.x += pt.vx * speedMultiplier;
          pt.y += pt.vy * speedMultiplier;

          if (pt.x < 0) pt.x = width;
          if (pt.x > width) pt.x = 0;
          if (pt.y < 0) pt.y = height;
          if (pt.y > height) pt.y = 0;

          pt.radius = pt.baseRadius * (0.9 + highReaction * 1.2 + bassReaction * 0.6);
          pt.alpha = Math.min(0.75, 0.25 + midReaction * 0.55);

          ctx.beginPath();
          ctx.arc(pt.x, pt.y, pt.radius, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(${accentRgb}, ${pt.alpha.toFixed(3)})`;
          ctx.fill();
        }

        ctx.restore();
      }
    };

    render();

    return () => {
      cancelAnimationFrame(animId);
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
    />
  );
};

export default AudioVisualizer;
