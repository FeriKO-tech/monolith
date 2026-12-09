'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  ChevronUp,
  Heart,
  Lock,
  Palette,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Sun,
  X,
} from 'lucide-react';
import {
  useMonolithStore,
  type EdgeColorMode,
  type EdgeVisualizerStyle,
} from '@/lib/store';
import audioEngine from '@/lib/audioEngine';
import { isAndroidApp, isIOS, setAndroidEdgeLockscreen } from '@/lib/platform';
import { extractDominantCoverColors } from '@/lib/themeEngine';
import { getTrackMetaFromMap, resolveVerifiedTrackBpm } from '@/lib/bpmDetector';
import { CoverArt } from '@/components/ui/CoverArt';
import { useTranslation } from '@/lib/i18n';
import { formatTime } from '@/lib/utils';

interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', listener: () => void) => void;
  removeEventListener?: (type: 'release', listener: () => void) => void;
}

interface RgbColor {
  r: number;
  g: number;
  b: number;
}

const NEON_PRESETS: readonly { hex: string; name: string }[] = [
  { hex: '#a855f7', name: 'Violet' },
  { hex: '#06b6d4', name: 'Cyan' },
  { hex: '#10b981', name: 'Emerald' },
  { hex: '#f43f5e', name: 'Crimson' },
  { hex: '#f59e0b', name: 'Amber' },
  { hex: '#3b82f6', name: 'Cobalt' },
  { hex: '#84cc16', name: 'Lime' },
  { hex: '#ffffff', name: 'White' },
];

const BURN_IN_OFFSETS: readonly [number, number][] = [
  [0, 0],
  [3, -2],
  [4, 2],
  [1, 4],
  [-3, 3],
  [-4, -1],
  [-2, -4],
  [2, -3],
];

const SETTINGS_AUTO_HIDE_MS = 10_000;
const HALF_PI = Math.PI * 0.5;
const TWO_PI = Math.PI * 2;

function parseCssColorToRgb(raw: string, fallback: RgbColor = { r: 168, g: 85, b: 247 }): RgbColor {
  const input = (raw || '').trim();
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(input);
  if (hexMatch) {
    const digits = hexMatch[1];
    if (digits.length === 3) {
      return {
        r: parseInt(digits[0] + digits[0], 16),
        g: parseInt(digits[1] + digits[1], 16),
        b: parseInt(digits[2] + digits[2], 16),
      };
    }
    return {
      r: parseInt(digits.slice(0, 2), 16),
      g: parseInt(digits.slice(2, 4), 16),
      b: parseInt(digits.slice(4, 6), 16),
    };
  }
  const rgbMatch = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/i.exec(input);
  if (rgbMatch) {
    return {
      r: Math.min(255, Math.max(0, Number(rgbMatch[1]))),
      g: Math.min(255, Math.max(0, Number(rgbMatch[2]))),
      b: Math.min(255, Math.max(0, Number(rgbMatch[3]))),
    };
  }
  return fallback;
}

function getContrastingForeground(rgb: RgbColor): string {
  const luma = (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255;
  return luma > 0.62 ? '#000000' : '#ffffff';
}

function buildRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
): void {
  const r = Math.max(0, Math.min(radius, w * 0.5, h * 0.5));
  ctx.beginPath();
  if (r <= 0.5) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arc(x + w - r, y + r, r, -HALF_PI, 0, false);
  ctx.lineTo(x + w, y + h - r);
  ctx.arc(x + w - r, y + h - r, r, 0, HALF_PI, false);
  ctx.lineTo(x + r, y + h);
  ctx.arc(x + r, y + h - r, r, HALF_PI, Math.PI, false);
  ctx.lineTo(x, y + r);
  ctx.arc(x + r, y + r, r, Math.PI, Math.PI + HALF_PI, false);
  ctx.closePath();
}

function sampleRoundedRectPerimeter(
  dist: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  r: number,
  outPosX: Float32Array,
  outPosY: Float32Array,
  outNormX: Float32Array,
  outNormY: Float32Array,
  idx: number
): void {
  const topLen = Math.max(0, w - 2 * r);
  const sideLen = Math.max(0, h - 2 * r);
  const cornerLen = HALF_PI * r;
  let d = dist;

  if (d <= topLen) {
    outPosX[idx] = x0 + r + d;
    outPosY[idx] = y0;
    outNormX[idx] = 0;
    outNormY[idx] = 1;
    return;
  }
  d -= topLen;

  if (r > 0 && d <= cornerLen) {
    const a = -HALF_PI + d / r;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    outPosX[idx] = x0 + w - r + ca * r;
    outPosY[idx] = y0 + r + sa * r;
    outNormX[idx] = -ca;
    outNormY[idx] = -sa;
    return;
  }
  d -= cornerLen;

  if (d <= sideLen) {
    outPosX[idx] = x0 + w;
    outPosY[idx] = y0 + r + d;
    outNormX[idx] = -1;
    outNormY[idx] = 0;
    return;
  }
  d -= sideLen;

  if (r > 0 && d <= cornerLen) {
    const a = d / r;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    outPosX[idx] = x0 + w - r + ca * r;
    outPosY[idx] = y0 + h - r + sa * r;
    outNormX[idx] = -ca;
    outNormY[idx] = -sa;
    return;
  }
  d -= cornerLen;

  if (d <= topLen) {
    outPosX[idx] = x0 + w - r - d;
    outPosY[idx] = y0 + h;
    outNormX[idx] = 0;
    outNormY[idx] = -1;
    return;
  }
  d -= topLen;

  if (r > 0 && d <= cornerLen) {
    const a = HALF_PI + d / r;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    outPosX[idx] = x0 + r + ca * r;
    outPosY[idx] = y0 + h - r + sa * r;
    outNormX[idx] = -ca;
    outNormY[idx] = -sa;
    return;
  }
  d -= cornerLen;

  if (d <= sideLen) {
    outPosX[idx] = x0;
    outPosY[idx] = y0 + h - r - d;
    outNormX[idx] = 1;
    outNormY[idx] = 0;
    return;
  }
  d -= sideLen;

  const a = r > 0 ? Math.PI + Math.min(cornerLen, d) / r : Math.PI;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  outPosX[idx] = x0 + r + ca * r;
  outPosY[idx] = y0 + r + sa * r;
  outNormX[idx] = -ca;
  outNormY[idx] = -sa;
}

function formatClockHHMM(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

const EdgeClock: React.FC = React.memo(() => {
  const [clockText, setClockText] = useState<string>(() => formatClockHHMM(new Date()));

  useEffect(() => {
    const sync = () => {
      const next = formatClockHHMM(new Date());
      setClockText((prev) => (prev === next ? prev : next));
    };
    sync();
    const timer = window.setInterval(sync, 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div
      data-edge-clock="true"
      className="font-mono text-[3.85rem] sm:text-7xl font-extralight leading-none tracking-[0.1em] text-white/90 tabular-nums"
    >
      {clockText}
    </div>
  );
});
EdgeClock.displayName = 'EdgeClock';

interface EdgeProgressBarProps {
  duration: number;
  colorCss: string;
}

const EdgeProgressBar: React.FC<EdgeProgressBarProps> = React.memo(({ duration, colorCss }) => {
  const wholeSec = useMonolithStore((s) => Math.floor(s.currentTime || 0));
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const safeTime = safeDuration > 0 ? Math.min(safeDuration, Math.max(0, wholeSec)) : 0;
  const ratio = safeDuration > 0 ? Math.max(0, Math.min(1, safeTime / safeDuration)) : 0;

  return (
    <div className="w-full max-w-[260px] space-y-1.5">
      <div className="w-full h-[2px] rounded-full bg-white/12 overflow-hidden">
        <div
          className="h-full w-full origin-left transition-transform duration-300 ease-linear"
          style={{
            transform: `scaleX(${ratio})`,
            backgroundColor: colorCss,
            boxShadow: `0 0 8px ${colorCss}`,
          }}
        />
      </div>
      <div className="flex items-center justify-between font-mono text-[10px] text-white/38 tabular-nums">
        <span>{formatTime(safeTime)}</span>
        <span>{formatTime(safeDuration)}</span>
      </div>
    </div>
  );
});
EdgeProgressBar.displayName = 'EdgeProgressBar';

export const EdgeModeOverlay: React.FC = () => {
  const { t } = useTranslation();
  const {
    edgeModeOpen,
    setEdgeModeOpen,
    edgeColorMode,
    setEdgeColorMode,
    edgeCustomColor,
    setEdgeCustomColor,
    edgeStyle,
    setEdgeStyle,
    edgeThickness,
    setEdgeThickness,
    edgeAndroidLockscreen,
    setEdgeAndroidLockscreen,
    themeAccent,
    dynamicCoverAccent,
    currentTrack,
    currentTrackBpm,
    isPlaying,
    isBuffering,
    isLiked,
    togglePlay,
    playNext,
    playPrevious,
    toggleLike,
  } = useMonolithStore(
    useShallow((s) => {
      const ct = s.currentTrack;
      const metaBpm = ct ? getTrackMetaFromMap(s.trackMetaById, ct.id)?.bpm : 0;
      const verifiedBpm = ct ? resolveVerifiedTrackBpm(ct) : 0;
      const rawBpm = metaBpm || verifiedBpm || 120;
      return {
        edgeModeOpen: s.edgeModeOpen,
        setEdgeModeOpen: s.setEdgeModeOpen,
        edgeColorMode: s.edgeColorMode,
        setEdgeColorMode: s.setEdgeColorMode,
        edgeCustomColor: s.edgeCustomColor,
        setEdgeCustomColor: s.setEdgeCustomColor,
        edgeStyle: s.edgeStyle,
        setEdgeStyle: s.setEdgeStyle,
        edgeThickness: s.edgeThickness,
        setEdgeThickness: s.setEdgeThickness,
        edgeAndroidLockscreen: s.edgeAndroidLockscreen,
        setEdgeAndroidLockscreen: s.setEdgeAndroidLockscreen,
        themeAccent: s.themeConfig.accent,
        dynamicCoverAccent: s.dynamicCoverColors?.accent ?? null,
        currentTrack: ct,
        currentTrackBpm: Number.isFinite(rawBpm) ? Math.max(60, Math.min(200, rawBpm)) : 120,
        isPlaying: s.isPlaying,
        isBuffering: s.isBuffering,
        isLiked: Boolean(ct && s.likedIds[ct.id]),
        togglePlay: s.togglePlay,
        playNext: s.playNext,
        playPrevious: s.playPrevious,
        toggleLike: s.toggleLike,
      };
    })
  );

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [isAndroid, setIsAndroid] = useState(false);
  const [extractedCoverAccent, setExtractedCoverAccent] = useState<string | null>(null);
  const [burnInIndex, setBurnInIndex] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const settingsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setIsAndroid(isAndroidApp());
  }, []);

  // Extract cover accent lazily when user picks 'cover' color source and adaptive theme color is not populated
  useEffect(() => {
    if (!edgeModeOpen || edgeColorMode !== 'cover') return;
    if (dynamicCoverAccent) {
      setExtractedCoverAccent(dynamicCoverAccent);
      return;
    }
    const coverUrl = currentTrack?.coverUrl;
    if (!coverUrl) {
      setExtractedCoverAccent(null);
      return;
    }
    let cancelled = false;
    void extractDominantCoverColors(coverUrl)
      .then((res) => {
        if (!cancelled) {
          setExtractedCoverAccent(res?.accent ?? null);
        }
      })
      .catch(() => {
        if (!cancelled) setExtractedCoverAccent(null);
      });
    return () => {
      cancelled = true;
    };
  }, [edgeModeOpen, edgeColorMode, dynamicCoverAccent, currentTrack?.coverUrl]);

  const resolvedColorHex = useMemo(() => {
    if (edgeColorMode === 'custom') return edgeCustomColor || '#a855f7';
    if (edgeColorMode === 'cover') return dynamicCoverAccent || extractedCoverAccent || themeAccent || '#a855f7';
    return themeAccent || '#a855f7';
  }, [edgeColorMode, edgeCustomColor, dynamicCoverAccent, extractedCoverAccent, themeAccent]);

  const resolvedRgb = useMemo(() => parseCssColorToRgb(resolvedColorHex), [resolvedColorHex]);
  const colorCss = `rgb(${resolvedRgb.r}, ${resolvedRgb.g}, ${resolvedRgb.b})`;
  const playFgCss = useMemo(() => getContrastingForeground(resolvedRgb), [resolvedRgb]);

  // Keep live parameters in refs so the canvas loop updates seamlessly without reallocating buffers
  const renderParamsRef = useRef({
    r: resolvedRgb.r,
    g: resolvedRgb.g,
    b: resolvedRgb.b,
    style: edgeStyle,
    thickness: edgeThickness,
    isPlaying,
    bpm: currentTrackBpm,
  });
  renderParamsRef.current = {
    r: resolvedRgb.r,
    g: resolvedRgb.g,
    b: resolvedRgb.b,
    style: edgeStyle,
    thickness: edgeThickness,
    isPlaying,
    bpm: currentTrackBpm,
  };

  const bumpSettingsAutoHide = useCallback(() => {
    if (settingsTimerRef.current) {
      clearTimeout(settingsTimerRef.current);
      settingsTimerRef.current = null;
    }
    settingsTimerRef.current = setTimeout(() => {
      setSettingsOpen(false);
      settingsTimerRef.current = null;
    }, SETTINGS_AUTO_HIDE_MS);
  }, []);

  useEffect(() => {
    if (!edgeModeOpen) {
      setSettingsOpen(false);
      if (settingsTimerRef.current) {
        clearTimeout(settingsTimerRef.current);
        settingsTimerRef.current = null;
      }
      return;
    }
    if (settingsOpen) {
      bumpSettingsAutoHide();
    } else if (settingsTimerRef.current) {
      clearTimeout(settingsTimerRef.current);
      settingsTimerRef.current = null;
    }
    return () => {
      if (settingsTimerRef.current) {
        clearTimeout(settingsTimerRef.current);
        settingsTimerRef.current = null;
      }
    };
  }, [edgeModeOpen, settingsOpen, bumpSettingsAutoHide]);

  // Subtle OLED burn-in protection: drift center cluster within +/-4px every 60s
  useEffect(() => {
    if (!edgeModeOpen) {
      setBurnInIndex(0);
      return;
    }
    const timer = window.setInterval(() => {
      setBurnInIndex((prev) => (prev + 1) % BURN_IN_OFFSETS.length);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [edgeModeOpen]);

  // Close on Escape key
  useEffect(() => {
    if (!edgeModeOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (settingsOpen) {
          setSettingsOpen(false);
        } else {
          setEdgeModeOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [edgeModeOpen, settingsOpen, setEdgeModeOpen]);

  // Screen Wake Lock with 'release' listener, visibilitychange re-acquire, and strict cleanup
  useEffect(() => {
    if (!edgeModeOpen) return;

    let cancelled = false;
    let activeReleaseListener: (() => void) | null = null;

    const detachSentinelListener = (sentinel: WakeLockSentinelLike | null) => {
      if (sentinel && activeReleaseListener) {
        try {
          sentinel.removeEventListener?.('release', activeReleaseListener);
        } catch {}
      }
      activeReleaseListener = null;
    };

    const acquireWakeLock = async () => {
      if (wakeLockRef.current && !wakeLockRef.current.released) {
        setWakeLockActive(true);
        return;
      }
      try {
        const nav = navigator as Navigator & {
          wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
        };
        if (!nav.wakeLock?.request) return;
        const sentinel = await nav.wakeLock.request('screen');
        if (cancelled) {
          await sentinel.release().catch(() => {});
          return;
        }
        detachSentinelListener(wakeLockRef.current);
        const onRelease = () => {
          if (wakeLockRef.current === sentinel) {
            wakeLockRef.current = null;
          }
          if (!cancelled) {
            setWakeLockActive(false);
          }
        };
        activeReleaseListener = onRelease;
        sentinel.addEventListener?.('release', onRelease);
        wakeLockRef.current = sentinel;
        setWakeLockActive(true);
      } catch {
        setWakeLockActive(false);
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !cancelled) {
        void acquireWakeLock();
      }
    };

    void acquireWakeLock();
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      setWakeLockActive(false);
      const sentinel = wakeLockRef.current;
      detachSentinelListener(sentinel);
      wakeLockRef.current = null;
      if (sentinel && !sentinel.released) {
        void sentinel.release().catch(() => {});
      }
    };
  }, [edgeModeOpen]);

  // Android native immersive fullscreen + proximity screen-off guard + optional lockscreen display
  useEffect(() => {
    if (!isAndroid || !edgeModeOpen) return;
    void setAndroidEdgeLockscreen(true, edgeAndroidLockscreen);
  }, [isAndroid, edgeModeOpen, edgeAndroidLockscreen]);

  useEffect(() => {
    if (!isAndroid || !edgeModeOpen) return;
    return () => {
      void setAndroidEdgeLockscreen(false, false);
    };
  }, [isAndroid, edgeModeOpen]);

  // Ref trigger so static paused frame redraws immediately when style/color/thickness change
  const syncCanvasLoopRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!edgeModeOpen) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const iosDevice = isIOS();
    const MAX_BARS = 168;
    const posX = new Float32Array(MAX_BARS);
    const posY = new Float32Array(MAX_BARS);
    const normX = new Float32Array(MAX_BARS);
    const normY = new Float32Array(MAX_BARS);
    const binNorm = new Float32Array(MAX_BARS);
    const smoothedBars = new Float32Array(MAX_BARS);

    let viewW = 360;
    let viewH = 800;
    let cornerRadius = 30;
    let inset = 1.5;
    let perimeter = 2200;
    let barCount = 112;
    let smoothBass = 0;
    let smoothMid = 0;
    let beatAccum = 0;
    let silenceDuration = 0;
    let lastRafMs = 0;
    let rafId = 0;
    let disposed = false;

    const recomputeGeometry = () => {
      viewW = Math.max(200, window.innerWidth || 360);
      viewH = Math.max(200, window.innerHeight || 800);
      const isPhone = viewW < 768;
      const dpr = Math.min(window.devicePixelRatio || 1, isPhone ? 1.5 : 1.5);
      canvas.width = Math.round(viewW * dpr);
      canvas.height = Math.round(viewH * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      inset = 1.5;
      const rectW = Math.max(10, viewW - inset * 2);
      const rectH = Math.max(10, viewH - inset * 2);
      cornerRadius = isPhone
        ? Math.round(Math.max(28, Math.min(36, Math.min(viewW, viewH) * 0.082)))
        : 0;
      const safeR = Math.min(cornerRadius, rectW * 0.5, rectH * 0.5);
      perimeter = 2 * (rectW + rectH - 4 * safeR) + TWO_PI * safeR;
      barCount = isPhone ? 112 : 168;

      const step = perimeter / barCount;
      for (let i = 0; i < barCount; i++) {
        sampleRoundedRectPerimeter(
          i * step,
          inset,
          inset,
          rectW,
          rectH,
          safeR,
          posX,
          posY,
          normX,
          normY,
          i
        );
        // 4-side mirror symmetry: low/punchy bands peak at the center of each edge, tapering softly at corners
        const quarter = ((i / barCount) * 4) % 1;
        binNorm[i] = Math.abs(quarter * 2 - 1);
      }
    };

    const strokeBarLayer = (
      baseStroke: string,
      alpha: number,
      lineWidth: number,
      minLen: number,
      maxLen: number,
      lengthScale: number
    ) => {
      ctx.strokeStyle = baseStroke;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = lineWidth;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < barCount; i++) {
        const len = (minLen + smoothedBars[i] * maxLen) * lengthScale;
        const sx = posX[i];
        const sy = posY[i];
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx + normX[i] * len, sy + normY[i] * len);
      }
      ctx.stroke();
    };

    const drawRestingFrame = () => {
      const p = renderParamsRef.current;
      const stroke = `rgb(${p.r},${p.g},${p.b})`;
      const rectW = Math.max(10, viewW - inset * 2);
      const rectH = Math.max(10, viewH - inset * 2);

      ctx.clearRect(0, 0, viewW, viewH);
      buildRoundedRectPath(ctx, inset, inset, rectW, rectH, cornerRadius);
      ctx.strokeStyle = stroke;
      ctx.globalAlpha = 0.09;
      ctx.lineWidth = 4 + p.thickness * 1.4;
      ctx.stroke();

      ctx.globalAlpha = 0.28;
      ctx.lineWidth = 1.2 + p.thickness * 0.35;
      ctx.stroke();
      ctx.globalAlpha = 1;
    };

    const drawActiveFrame = (dt: number) => {
      const p = renderParamsRef.current;
      const stroke = `rgb(${p.r},${p.g},${p.b})`;
      const isPhone = viewW < 768;
      const beatsPerSec = p.bpm / 60;
      beatAccum += dt * beatsPerSec;

      let freqData: Uint8Array | null = null;
      let targetBass = 0;
      let targetMid = 0;
      let useProcedural = iosDevice;

      if (!iosDevice) {
        // Safe read only on non-iOS devices; never touches Web Audio initialization on iOS
        const candidate = audioEngine.getFrequencyData();
        let peak = 0;
        const probeStep = Math.max(1, Math.floor(candidate.length / 48));
        for (let i = 0; i < candidate.length; i += probeStep) {
          if (candidate[i] > peak) peak = candidate[i];
        }
        if (peak <= 2) {
          silenceDuration += dt;
          if (silenceDuration >= 0.4) {
            useProcedural = true;
          }
        } else {
          silenceDuration = 0;
          freqData = candidate;
          const bands = audioEngine.getFrequencyBands();
          targetBass = bands.bass;
          targetMid = bands.mid;
        }
      }

      const beatPhase = beatAccum % 1;
      const halfBeatPhase = (beatAccum + 0.5) % 1;
      const kick = Math.pow(1 - beatPhase, 3.6);
      const offBeat = Math.pow(1 - halfBeatPhase, 4.4);
      const barPhase = (beatAccum * 0.25) % 1;
      const swell = 0.55 + 0.45 * Math.sin(barPhase * TWO_PI);

      if (useProcedural) {
        targetBass = Math.min(1, 0.22 + kick * 0.72 * (0.82 + 0.18 * swell));
        targetMid = Math.min(1, 0.18 + offBeat * 0.46 + 0.16 * Math.sin(beatAccum * 3.1));
      }

      const riseAlpha = 1 - Math.exp(-15 * dt);
      const fallAlpha = 1 - Math.exp(-7.5 * dt);
      smoothBass += (targetBass - smoothBass) * (targetBass > smoothBass ? riseAlpha : fallAlpha);
      smoothMid += (targetMid - smoothMid) * (targetMid > smoothMid ? riseAlpha : fallAlpha);

      ctx.clearRect(0, 0, viewW, viewH);
      const rectW = Math.max(10, viewW - inset * 2);
      const rectH = Math.max(10, viewH - inset * 2);

      if (p.style === 'bars') {
        const usableBins = freqData ? Math.max(8, Math.floor(freqData.length * 0.58)) : 0;
        for (let i = 0; i < barCount; i++) {
          const bn = binNorm[i];
          let target = 0;
          if (freqData && usableBins > 0) {
            const binIdx = Math.min(usableBins - 1, Math.floor(Math.pow(bn, 1.35) * usableBins));
            const raw = freqData[binIdx] / 255;
            const neighbor = freqData[Math.min(usableBins - 1, binIdx + 1)] / 255;
            target = Math.pow((raw * 0.7 + neighbor * 0.3), 1.15);
          } else {
            const centerWeight = 1 - bn * 0.65;
            const rippleA = 0.5 + 0.5 * Math.sin(bn * 9.5 - beatAccum * 4.6);
            const rippleB = 0.5 + 0.5 * Math.cos(bn * 15.0 + beatAccum * 6.8 + i * 0.08);
            target = Math.min(
              1,
              (0.14 + kick * 0.62 * centerWeight + offBeat * 0.28 * rippleA + rippleB * 0.18) *
                (0.75 + 0.25 * swell)
            );
          }
          const cur = smoothedBars[i];
          const k = target > cur ? riseAlpha : fallAlpha;
          smoothedBars[i] = cur + (target - cur) * k;
        }

        const minLen = 2.5 + p.thickness * 0.85;
        const maxLen = (isPhone ? 13 : 18) + p.thickness * (isPhone ? 8.5 : 11);
        const coreWidth = (isPhone ? 1.8 : 2.2) + p.thickness * 0.55;

        // Subtle continuous edge anchor line
        buildRoundedRectPath(ctx, inset, inset, rectW, rectH, cornerRadius);
        ctx.strokeStyle = stroke;
        ctx.globalAlpha = 0.22 + smoothBass * 0.22;
        ctx.lineWidth = 1.4 + p.thickness * 0.3;
        ctx.stroke();

        // Multi-pass batched glow without expensive per-segment shadowBlur
        strokeBarLayer(stroke, 0.15 + smoothBass * 0.1, coreWidth * 3.1, minLen, maxLen, 1.1);
        strokeBarLayer(stroke, 0.38 + smoothBass * 0.14, coreWidth * 1.75, minLen, maxLen, 1.03);
        strokeBarLayer(stroke, 0.92, coreWidth, minLen, maxLen, 1);
        ctx.globalAlpha = 1;
        return;
      }

      // Style: 'pulse' (continuous layered neon aura frame breathing with bass + drifting highlight arc)
      const energy = Math.min(1, smoothBass * 0.82 + smoothMid * 0.28);
      const scale = 0.65 + p.thickness * 0.45;
      buildRoundedRectPath(ctx, inset, inset, rectW, rectH, cornerRadius);
      ctx.strokeStyle = stroke;

      ctx.globalAlpha = 0.08 + energy * 0.14;
      ctx.lineWidth = (18 + energy * 24) * scale;
      ctx.stroke();

      ctx.globalAlpha = 0.18 + energy * 0.22;
      ctx.lineWidth = (9 + energy * 12) * scale;
      ctx.stroke();

      ctx.globalAlpha = 0.42 + energy * 0.32;
      ctx.lineWidth = (4 + energy * 5.2) * scale;
      ctx.stroke();

      ctx.globalAlpha = 0.8 + energy * 0.2;
      ctx.lineWidth = (1.6 + energy * 2.0) * scale;
      ctx.stroke();

      // Opposite travelling highlight ribbons hugging the rounded frame
      const arcLen = perimeter * (0.14 + energy * 0.08);
      const gapLen = Math.max(10, perimeter * 0.5 - arcLen);
      ctx.setLineDash([arcLen, gapLen]);
      ctx.lineDashOffset = -(beatAccum * perimeter * 0.16) % perimeter;
      ctx.globalAlpha = 0.36 + energy * 0.44;
      ctx.lineWidth = (3.4 + energy * 3.6) * scale;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    };

    const stopLoop = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      lastRafMs = 0;
    };

    const tick = (nowMs: number) => {
      rafId = 0;
      if (disposed || document.hidden || !renderParamsRef.current.isPlaying) {
        drawRestingFrame();
        return;
      }
      const rawDt = lastRafMs > 0 ? (nowMs - lastRafMs) / 1000 : 1 / 60;
      lastRafMs = nowMs;
      const dt = Math.min(0.05, Math.max(0.001, rawDt));
      drawActiveFrame(dt);
      rafId = requestAnimationFrame(tick);
    };

    const syncLoop = () => {
      if (disposed) return;
      if (!document.hidden && renderParamsRef.current.isPlaying) {
        if (!rafId) {
          lastRafMs = 0;
          rafId = requestAnimationFrame(tick);
        }
      } else {
        stopLoop();
        smoothedBars.fill(0);
        smoothBass = 0;
        smoothMid = 0;
        drawRestingFrame();
      }
    };

    syncCanvasLoopRef.current = syncLoop;
    recomputeGeometry();
    syncLoop();

    const onResize = () => {
      recomputeGeometry();
      if (!renderParamsRef.current.isPlaying || document.hidden) {
        drawRestingFrame();
      }
    };
    const onVisibility = () => syncLoop();

    window.addEventListener('resize', onResize, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      disposed = true;
      syncCanvasLoopRef.current = null;
      stopLoop();
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [edgeModeOpen]);

  useEffect(() => {
    if (edgeModeOpen) {
      syncCanvasLoopRef.current?.();
    }
  }, [edgeModeOpen, isPlaying, edgeStyle, edgeThickness, resolvedRgb.r, resolvedRgb.g, resolvedRgb.b]);

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, [data-edge-settings-panel="true"]')) {
      swipeStartRef.current = null;
      return;
    }
    const touch = e.touches[0];
    const vh = window.innerHeight || 800;
    // Require upward swipe starting inside the lower zone to prevent accidental exits
    if (touch.clientY >= vh - Math.max(190, vh * 0.3)) {
      swipeStartRef.current = { x: touch.clientX, y: touch.clientY };
    } else {
      swipeStartRef.current = null;
    }
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!start || e.changedTouches.length === 0) return;
    const touch = e.changedTouches[0];
    const dy = start.y - touch.clientY;
    const dx = Math.abs(touch.clientX - start.x);
    if (dy >= 72 && dy > dx * 1.2) {
      setEdgeModeOpen(false);
    }
  };

  const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!settingsOpen) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('[data-edge-settings-panel="true"], [data-edge-settings-btn="true"]')) {
      return;
    }
    setSettingsOpen(false);
  };

  const [shiftX, shiftY] = BURN_IN_OFFSETS[burnInIndex];
  const duration = currentTrack?.duration || audioEngine.duration || 0;

  return (
    <AnimatePresence>
      {edgeModeOpen && (
        <motion.div
          data-edge-mode-overlay="true"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          onClick={handleBackdropClick}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          className="fixed inset-0 z-[120] bg-black text-white select-none overflow-hidden flex flex-col justify-between px-7 pt-[max(1.5rem,calc(env(safe-area-inset-top)+0.75rem))] pb-[max(1.5rem,calc(env(safe-area-inset-bottom)+0.75rem))]"
        >
          {/* Full-bleed OLED Perimeter Canvas */}
          <canvas
            ref={canvasRef}
            data-edge-canvas="true"
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 w-full h-full"
          />

          {/* Subtle Top Utility Row */}
          <div className="relative z-20 flex items-center justify-between gap-2 shrink-0">
            <button
              type="button"
              data-edge-settings-btn="true"
              onClick={() => setSettingsOpen((prev) => !prev)}
              aria-label={t('edgeMode.settingsAria')}
              title={t('edgeMode.settingsAria')}
              aria-expanded={settingsOpen}
              className="w-9 h-9 rounded-full flex items-center justify-center border transition-colors bg-black/70"
              style={{
                borderColor: settingsOpen ? colorCss : 'rgba(255,255,255,0.16)',
                color: settingsOpen ? colorCss : 'rgba(255,255,255,0.68)',
              }}
            >
              <Palette className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-[0.22em] text-white/32">
              <span>{t('edgeMode.title')}</span>
              {wakeLockActive && (
                <span className="inline-flex items-center gap-1 text-white/40">
                  <Sun className="w-2.5 h-2.5" />
                  <span className="sr-only">{t('edgeMode.screenAwake')}</span>
                </span>
              )}
            </div>

            <button
              type="button"
              data-edge-close-btn="true"
              onClick={() => setEdgeModeOpen(false)}
              aria-label={t('common.close')}
              title={t('common.close')}
              className="w-9 h-9 rounded-full flex items-center justify-center bg-black/70 border border-white/16 text-white/68 hover:text-white hover:border-white/35 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Floating Compact Customization Panel */}
          <AnimatePresence>
            {settingsOpen && (
              <motion.div
                data-edge-settings-panel="true"
                initial={{ opacity: 0, y: -10, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -8, scale: 0.97 }}
                transition={{ duration: 0.16 }}
                onPointerDown={bumpSettingsAutoHide}
                onChange={bumpSettingsAutoHide}
                className="fixed left-1/2 -translate-x-1/2 top-[max(4.4rem,calc(env(safe-area-inset-top)+3.6rem))] z-30 w-[min(calc(100vw-3rem),21.5rem)] rounded-2xl bg-[#09090d]/95 border border-white/16 p-4 shadow-2xl space-y-3.5"
              >
                {/* Style Selector: Bars / Pulse */}
                <div className="space-y-1.5">
                  <div className="text-[10px] font-mono uppercase tracking-widest text-white/50">
                    {t('edgeMode.styleLabel')}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(['bars', 'pulse'] as EdgeVisualizerStyle[]).map((styleId) => {
                      const active = edgeStyle === styleId;
                      return (
                        <button
                          key={styleId}
                          type="button"
                          onClick={() => {
                            setEdgeStyle(styleId);
                            bumpSettingsAutoHide();
                          }}
                          className="py-1.5 px-3 rounded-lg text-xs font-mono font-semibold border transition-all"
                          style={{
                            backgroundColor: active ? `rgba(${resolvedRgb.r},${resolvedRgb.g},${resolvedRgb.b},0.18)` : 'rgba(255,255,255,0.04)',
                            borderColor: active ? colorCss : 'rgba(255,255,255,0.12)',
                            color: active ? '#ffffff' : 'rgba(255,255,255,0.65)',
                          }}
                        >
                          {styleId === 'bars' ? t('edgeMode.styleBars') : t('edgeMode.stylePulse')}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Color Source Selector: Theme Accent / Cover / Custom */}
                <div className="space-y-1.5">
                  <div className="text-[10px] font-mono uppercase tracking-widest text-white/50">
                    {t('edgeMode.colorSourceLabel')}
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'accent', label: t('edgeMode.sourceAccent') },
                        { id: 'cover', label: t('edgeMode.sourceCover') },
                        { id: 'custom', label: t('edgeMode.sourceCustom') },
                      ] as { id: EdgeColorMode; label: string }[]
                    ).map((item) => {
                      const active = edgeColorMode === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            setEdgeColorMode(item.id);
                            bumpSettingsAutoHide();
                          }}
                          className="py-1.5 px-2 rounded-lg text-[11px] font-mono font-medium border transition-all truncate"
                          style={{
                            backgroundColor: active ? `rgba(${resolvedRgb.r},${resolvedRgb.g},${resolvedRgb.b},0.18)` : 'rgba(255,255,255,0.04)',
                            borderColor: active ? colorCss : 'rgba(255,255,255,0.12)',
                            color: active ? '#ffffff' : 'rgba(255,255,255,0.62)',
                          }}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Quick Neon Swatches + Native Color Picker */}
                <div className="space-y-1.5">
                  <div className="text-[10px] font-mono uppercase tracking-widest text-white/50">
                    {t('edgeMode.presetsLabel')}
                  </div>
                  <div className="flex items-center justify-between gap-1.5 flex-wrap">
                    {NEON_PRESETS.map((preset) => {
                      const selected =
                        edgeColorMode === 'custom' &&
                        edgeCustomColor.toLowerCase() === preset.hex.toLowerCase();
                      return (
                        <button
                          key={preset.hex}
                          type="button"
                          onClick={() => {
                            setEdgeCustomColor(preset.hex);
                            setEdgeColorMode('custom');
                            bumpSettingsAutoHide();
                          }}
                          aria-label={preset.name}
                          title={preset.name}
                          className="w-6 h-6 rounded-full transition-transform active:scale-90 shrink-0"
                          style={{
                            backgroundColor: preset.hex,
                            boxShadow: selected
                              ? `0 0 0 2px #09090d, 0 0 0 4px ${preset.hex}, 0 0 10px ${preset.hex}`
                              : `0 0 6px ${preset.hex}55`,
                          }}
                        />
                      );
                    })}
                    <label
                      className="relative w-6 h-6 rounded-full overflow-hidden border border-white/35 cursor-pointer shrink-0"
                      title={t('edgeMode.customColorAria')}
                      style={{
                        background:
                          'conic-gradient(#f43f5e, #f59e0b, #84cc16, #06b6d4, #3b82f6, #a855f7, #f43f5e)',
                      }}
                    >
                      <input
                        type="color"
                        value={edgeCustomColor}
                        onChange={(e) => {
                          setEdgeCustomColor(e.target.value);
                          setEdgeColorMode('custom');
                          bumpSettingsAutoHide();
                        }}
                        aria-label={t('edgeMode.customColorAria')}
                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                      />
                    </label>
                  </div>
                </div>

                {/* Edge Thickness / Intensity Slider */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-widest text-white/50">
                    <span>{t('edgeMode.thicknessLabel')}</span>
                    <span className="text-white/75 tabular-nums">{edgeThickness.toFixed(1)}x</span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={3}
                    step={0.1}
                    value={edgeThickness}
                    onChange={(e) => {
                      setEdgeThickness(Number(e.target.value));
                      bumpSettingsAutoHide();
                    }}
                    aria-label={t('edgeMode.thicknessLabel')}
                    className="w-full h-2 cursor-pointer"
                    style={{ accentColor: colorCss }}
                  />
                </div>

                {/* Android-only Lockscreen Overlay Toggle */}
                {isAndroid && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={edgeAndroidLockscreen}
                    data-edge-android-lockscreen="true"
                    onClick={() => {
                      setEdgeAndroidLockscreen(!edgeAndroidLockscreen);
                      bumpSettingsAutoHide();
                    }}
                    className="w-full flex items-center justify-between gap-3 pt-2.5 border-t border-white/10 text-left"
                  >
                    <div className="flex items-start gap-2 min-w-0">
                      <Lock
                        className="w-3.5 h-3.5 mt-0.5 shrink-0"
                        style={{ color: edgeAndroidLockscreen ? colorCss : 'rgba(255,255,255,0.5)' }}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-white/90 leading-snug">
                          {t('edgeMode.androidLockscreenTitle')}
                        </div>
                        <div className="text-[10px] text-white/45 leading-snug mt-0.5">
                          {t('edgeMode.androidLockscreenDesc')}
                        </div>
                      </div>
                    </div>
                    <span
                      className="w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 flex items-center"
                      style={{
                        backgroundColor: edgeAndroidLockscreen ? colorCss : 'rgba(255,255,255,0.16)',
                      }}
                    >
                      <span
                        className={`w-4 h-4 rounded-full bg-white shadow transition-transform ${
                          edgeAndroidLockscreen ? 'translate-x-4' : 'translate-x-0'
                        }`}
                      />
                    </span>
                  </button>
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {/* Center Minimalist OLED Cluster (anti-burn-in pixel shift) */}
          <div
            className="relative z-10 flex-1 flex flex-col items-center justify-center text-center gap-6 max-w-sm w-full mx-auto transition-transform duration-[1600ms] ease-in-out"
            style={{ transform: `translate3d(${shiftX}px, ${shiftY}px, 0)` }}
          >
            <EdgeClock />

            {currentTrack ? (
              <div className="flex flex-col items-center gap-3 w-full">
                <CoverArt
                  seed={currentTrack.coverSeed}
                  coverUrl={currentTrack.coverUrl}
                  coverFallbacks={currentTrack.coverFallbacks}
                  size={76}
                  className="rounded-xl opacity-80 border border-white/12 shrink-0"
                />
                <div className="w-full px-2 space-y-0.5">
                  <h2 className="font-display text-lg sm:text-xl font-semibold text-white/88 leading-snug line-clamp-2">
                    {currentTrack.title}
                  </h2>
                  <p className="text-xs sm:text-sm text-white/50 truncate">
                    {currentTrack.artist}
                  </p>
                </div>
                <EdgeProgressBar duration={duration} colorCss={colorCss} />
              </div>
            ) : (
              <div className="space-y-1 px-2">
                <p className="font-display text-base font-medium text-white/65">
                  {t('edgeMode.noTrackTitle')}
                </p>
                <p className="text-xs font-mono text-white/35">
                  {t('edgeMode.noTrackDesc')}
                </p>
              </div>
            )}

            {/* Controls: Prev, Play/Pause, Next, Like */}
            <div className="flex items-center justify-center gap-4 pt-1">
              <button
                type="button"
                onClick={() => playPrevious()}
                aria-label={t('player.previous')}
                title={t('player.previous')}
                className="w-12 h-12 rounded-full bg-white/[0.04] hover:bg-white/[0.1] active:scale-95 border border-white/14 flex items-center justify-center text-white/80 hover:text-white transition-all"
              >
                <SkipBack className="w-5 h-5 fill-current" />
              </button>

              <button
                type="button"
                onClick={() => void togglePlay()}
                disabled={isBuffering}
                aria-label={isPlaying ? t('player.pause') : t('player.play')}
                title={isPlaying ? t('player.pause') : t('player.play')}
                className="w-16 h-16 rounded-full active:scale-95 flex items-center justify-center transition-all disabled:opacity-65"
                style={{
                  backgroundColor: colorCss,
                  color: playFgCss,
                  boxShadow: `0 0 24px rgba(${resolvedRgb.r},${resolvedRgb.g},${resolvedRgb.b},0.48)`,
                }}
              >
                {isPlaying ? (
                  <Pause className="w-7 h-7 fill-current" />
                ) : (
                  <Play className="w-7 h-7 fill-current ml-0.5" />
                )}
              </button>

              <button
                type="button"
                onClick={() => playNext(false)}
                aria-label={t('player.next')}
                title={t('player.next')}
                className="w-12 h-12 rounded-full bg-white/[0.04] hover:bg-white/[0.1] active:scale-95 border border-white/14 flex items-center justify-center text-white/80 hover:text-white transition-all"
              >
                <SkipForward className="w-5 h-5 fill-current" />
              </button>

              <button
                type="button"
                disabled={!currentTrack}
                onClick={() => currentTrack && toggleLike(currentTrack.id, currentTrack)}
                aria-label={t('carMode.likeBtn')}
                title={t('carMode.likeBtn')}
                className="w-12 h-12 rounded-full active:scale-95 border flex items-center justify-center transition-all disabled:opacity-30"
                style={{
                  backgroundColor: isLiked
                    ? `rgba(${resolvedRgb.r},${resolvedRgb.g},${resolvedRgb.b},0.18)`
                    : 'rgba(255,255,255,0.04)',
                  borderColor: isLiked ? colorCss : 'rgba(255,255,255,0.14)',
                  color: isLiked ? colorCss : 'rgba(255,255,255,0.7)',
                }}
              >
                <Heart className={`w-5 h-5 ${isLiked ? 'fill-current' : ''}`} />
              </button>
            </div>
          </div>

          {/* Bottom Swipe-Up Exit Hint */}
          <div className="relative z-10 flex flex-col items-center gap-0.5 text-white/30 shrink-0 pointer-events-none">
            <ChevronUp className="w-3.5 h-3.5" />
            <span className="font-mono text-[10px] tracking-[0.18em] uppercase">
              {t('edgeMode.swipeUpExit')}
            </span>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default EdgeModeOverlay;
