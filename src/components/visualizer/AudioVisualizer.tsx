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
  const themeColorRef = useRef<{ accent: string; accentRgb: string }>({
    accent: '#ffffff',
    accentRgb: '255, 255, 255',
  });

  useEffect(() => {
    const syncColors = () => {
      const st = getComputedStyle(document.documentElement);
      const accent = st.getPropertyValue('--accent').trim() || '#ffffff';
      const accentRgb = st.getPropertyValue('--accent-rgb').trim() || '255, 255, 255';
      themeColorRef.current = { accent, accentRgb };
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

    // Handle responsive resize with devicePixelRatio
    const resizeCanvas = () => {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(rect.width * dpr, 100);
      canvas.height = Math.max(rect.height * dpr, 50);
      ctx.scale(dpr, dpr);
    };

    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);

    // Initialize particles for 'particles' mode
    const numParticles = mini ? 40 : fullscreen ? 140 : 80;
    particlesRef.current = Array.from({ length: numParticles }, () => ({
      x: Math.random() * (canvas.clientWidth || 400),
      y: Math.random() * (canvas.clientHeight || 200),
      vx: (Math.random() - 0.5) * 0.8,
      vy: (Math.random() - 0.5) * 0.8,
      baseRadius: Math.random() * 2 + 1,
      radius: Math.random() * 2 + 1,
      alpha: Math.random() * 0.5 + 0.3,
    }));

    // Main 60 FPS render loop
    const render = () => {
      animId = requestAnimationFrame(render);

      // Check visibility or paused
      if (document.hidden || pausedRef.current) return;

      const width = canvas.clientWidth;
      const height = canvas.clientHeight;

      ctx.clearRect(0, 0, width, height);

      // Get Web Audio data
      const freqData = audioEngine.getFrequencyData();
      const timeData = audioEngine.getTimeDomainData();
      const bands = audioEngine.getFrequencyBands();

      const currentlyPlaying = isPlayingRef.current;
      const bassReaction = currentlyPlaying ? bands.bass : 0.05;
      const midReaction = currentlyPlaying ? bands.mid : 0.05;
      const highReaction = currentlyPlaying ? bands.high : 0.05;
      const { accent, accentRgb } = themeColorRef.current;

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
        // Mode 3: Kinetic Mesh / Particle Constellation
        const particles = particlesRef.current;
        const maxDist = mini ? 45 : 90;

        ctx.save();
        for (let i = 0; i < particles.length; i++) {
          const p = particles[i];

          // React to bass kick
          const speedMultiplier = 1 + bassReaction * 3;
          p.x += p.vx * speedMultiplier;
          p.y += p.vy * speedMultiplier;

          // Wrap around edges
          if (p.x < 0) p.x = width;
          if (p.x > width) p.x = 0;
          if (p.y < 0) p.y = height;
          if (p.y > height) p.y = 0;

          // Reactive radius & brightness
          p.radius = p.baseRadius * (1 + bassReaction * 1.8);
          p.alpha = Math.min(0.9, 0.2 + midReaction * 0.8);

          // Draw particle
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(${accentRgb}, ${p.alpha})`;

          if (bassReaction > 0.5) {
            ctx.shadowBlur = 10;
            ctx.shadowColor = `rgba(${accentRgb}, 0.85)`;
          } else {
            ctx.shadowBlur = 0;
          }
          ctx.fill();

          // Connect adjacent particles
          for (let j = i + 1; j < particles.length; j++) {
            const p2 = particles[j];
            const dx = p.x - p2.x;
            const dy = p.y - p2.y;
            const dist = Math.sqrt(dx * dx + dy * dy);

            if (dist < maxDist) {
              const lineAlpha = (1 - dist / maxDist) * (0.15 + highReaction * 0.35);
              ctx.strokeStyle = `rgba(${accentRgb}, ${lineAlpha})`;
              ctx.lineWidth = 0.75;
              ctx.beginPath();
              ctx.moveTo(p.x, p.y);
              ctx.lineTo(p2.x, p2.y);
              ctx.stroke();
            }
          }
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
