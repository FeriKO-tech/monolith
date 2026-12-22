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
import {
  isAndroidApp,
  isIOS,
  isMobileEdgeSupported,
  setAndroidEdgeLockscreen,
} from '@/lib/platform';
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

interface NeonPalette {
  primary: RgbColor;
  secondary: RgbColor;
  highlight: RgbColor;
  mid: RgbColor;
  primaryCss: string;
  secondaryCss: string;
  highlightCss: string;
  midCss: string;
  playFgCss: string;
  primarySoftBg: string;
  playGradientCss: string;
  playShadowCss: string;
  coverGlowCss: string;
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
const MAX_BARS = 320;
const WAVE_POINTS = 104;
const BAR_GAP_PX = 1.7;
const PEAK_HOLD_SEC = 0.16;
const PEAK_GRAVITY = 1.55;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function rgbCss(c: RgbColor): string {
  return `rgb(${c.r}, ${c.g}, ${c.b})`;
}

function rgbaCss(c: RgbColor, a: number): string {
  return `rgba(${c.r}, ${c.g}, ${c.b}, ${a})`;
}

function mixRgb(a: RgbColor, b: RgbColor, t: number): RgbColor {
  const k = clamp01(t);
  return {
    r: Math.round(a.r + (b.r - a.r) * k),
    g: Math.round(a.g + (b.g - a.g) * k),
    b: Math.round(a.b + (b.b - a.b) * k),
  };
}

function parseCssColorToRgb(
  raw?: string | null,
  fallback: RgbColor = { r: 168, g: 85, b: 247 }
): RgbColor {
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

function rgbToHsl(c: RgbColor): { h: number; s: number; l: number } {
  const r = c.r / 255;
  const g = c.g / 255;
  const b = c.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) * 0.5;
  if (max === min) {
    return { h: 0, s: 0, l };
  }
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) {
    h = (g - b) / d + (g < b ? 6 : 0);
  } else if (max === g) {
    h = (b - r) / d + 2;
  } else {
    h = (r - g) / d + 4;
  }
  return { h: h * 60, s, l };
}

function hslToRgb(h: number, s: number, l: number): RgbColor {
  const hue = ((h % 360) + 360) % 360 / 360;
  const sat = clamp01(s);
  const lig = clamp01(l);
  if (sat === 0) {
    const v = Math.round(lig * 255);
    return { r: v, g: v, b: v };
  }
  const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
  const p = 2 * lig - q;
  const channel = (t: number) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return {
    r: Math.round(channel(hue + 1 / 3) * 255),
    g: Math.round(channel(hue) * 255),
    b: Math.round(channel(hue - 1 / 3) * 255),
  };
}

function liftNeonColor(raw: RgbColor): RgbColor {
  const hsl = rgbToHsl(raw);
  if (hsl.s < 0.08) return raw;
  return hslToRgb(
    hsl.h,
    Math.min(1, Math.max(0.76, hsl.s * 1.15)),
    Math.max(0.5, Math.min(0.68, hsl.l))
  );
}

function buildNeonPalette(primaryRaw: string, explicitSecondaryRaw?: string | null): NeonPalette {
  const basePrimary = parseCssColorToRgb(primaryRaw);
  const pHsl = rgbToHsl(basePrimary);
  const isNeutral = pHsl.s < 0.08;
  const primary = isNeutral ? { r: 245, g: 247, b: 255 } : liftNeonColor(basePrimary);

  let secondary: RgbColor;
  if (explicitSecondaryRaw && explicitSecondaryRaw.trim()) {
    const parsedSec = parseCssColorToRgb(explicitSecondaryRaw, primary);
    const sHsl = rgbToHsl(parsedSec);
    const hueDiff = Math.min(
      Math.abs(sHsl.h - pHsl.h),
      360 - Math.abs(sHsl.h - pHsl.h)
    );
    secondary =
      sHsl.s >= 0.14 && hueDiff >= 14
        ? liftNeonColor(parsedSec)
        : isNeutral
        ? { r: 165, g: 243, b: 252 }
        : hslToRgb(pHsl.h + 38, Math.min(1, Math.max(0.8, pHsl.s * 1.2)), Math.max(0.52, Math.min(0.66, pHsl.l)));
  } else if (isNeutral) {
    // Give pure white a crisp glacial sheen so multi-stop aurora & wave retain liquid depth on OLED
    secondary = { r: 165, g: 243, b: 252 };
  } else {
    secondary = hslToRgb(
      pHsl.h + 38,
      Math.min(1, Math.max(0.8, pHsl.s * 1.2)),
      Math.max(0.52, Math.min(0.66, pHsl.l))
    );
  }

  const mid = mixRgb(primary, secondary, 0.5);
  const highlight = mixRgb(mid, { r: 255, g: 255, b: 255 }, 0.66);
  const luma = (0.299 * primary.r + 0.587 * primary.g + 0.114 * primary.b) / 255;

  const primaryCss = rgbCss(primary);
  const secondaryCss = rgbCss(secondary);
  return {
    primary,
    secondary,
    highlight,
    mid,
    primaryCss,
    secondaryCss,
    highlightCss: rgbCss(highlight),
    midCss: rgbCss(mid),
    playFgCss: luma > 0.64 ? '#000000' : '#ffffff',
    primarySoftBg: rgbaCss(primary, 0.2),
    playGradientCss: `linear-gradient(135deg, ${primaryCss}, ${secondaryCss})`,
    playShadowCss: `0 0 26px ${rgbaCss(primary, 0.45)}, 0 0 46px ${rgbaCss(secondary, 0.22)}`,
    coverGlowCss: `radial-gradient(circle, ${rgbaCss(primary, 0.58)} 0%, ${rgbaCss(secondary, 0.28)} 42%, rgba(0, 0, 0, 0) 74%)`,
  };
}

function traceRoundedRect(
  target: CanvasRenderingContext2D | Path2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
): void {
  const r = Math.max(0, Math.min(radius, w * 0.5, h * 0.5));
  if (r <= 0.5) {
    target.rect(x, y, w, h);
    return;
  }
  target.moveTo(x + r, y);
  target.lineTo(x + w - r, y);
  target.arc(x + w - r, y + r, r, -HALF_PI, 0, false);
  target.lineTo(x + w, y + h - r);
  target.arc(x + w - r, y + h - r, r, 0, HALF_PI, false);
  target.lineTo(x + r, y + h);
  target.arc(x + r, y + h - r, r, HALF_PI, Math.PI, false);
  target.lineTo(x, y + r);
  target.arc(x + r, y + r, r, Math.PI, Math.PI + HALF_PI, false);
  target.closePath();
}

function makeRoundedRectPath2D(
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
): Path2D {
  const p = new Path2D();
  traceRoundedRect(p, x, y, w, h, radius);
  return p;
}

/**
 * Samples position, inward normal, clockwise unit tangent, corner curvature factor,
 * vertical-phone frequency bin [0 = bass at top/bottom centers, 1 = highs at side centers],
 * and max radial reach scale [1.0 on top/bottom edges, ~0.78 on narrow side edges].
 */
function samplePerimeterPoint(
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
  outTanX: Float32Array,
  outTanY: Float32Array,
  outCornerInvR: Float32Array,
  outBinNorm: Float32Array,
  outReachScale: Float32Array,
  idx: number
): void {
  const topLen = Math.max(0, w - 2 * r);
  const sideLen = Math.max(0, h - 2 * r);
  const cornerLen = HALF_PI * r;
  const halfPerim = topLen + sideLen + 2 * cornerLen;

  // Distance from nearest horizontal edge center (top center or bottom center), normalized to [0..1]
  const topCenterDist = topLen * 0.5;
  const botCenterDist = topLen + 2 * cornerLen + sideLen + topLen * 0.5;
  const dTop = Math.min(Math.abs(dist - topCenterDist), halfPerim * 2 - Math.abs(dist - topCenterDist));
  const dBot = Math.min(Math.abs(dist - botCenterDist), halfPerim * 2 - Math.abs(dist - botCenterDist));
  const edgeSym = clamp01(Math.min(dTop, dBot) / Math.max(1, halfPerim * 0.5));
  outBinNorm[idx] = edgeSym;
  // Slightly deeper amplitude room on top & bottom edges of tall portrait smartphones
  outReachScale[idx] = 1.0 - 0.24 * Math.pow(edgeSym, 0.9);

  let d = dist;
  if (d <= topLen) {
    outPosX[idx] = x0 + r + d;
    outPosY[idx] = y0;
    outNormX[idx] = 0;
    outNormY[idx] = 1;
    outTanX[idx] = 1;
    outTanY[idx] = 0;
    outCornerInvR[idx] = 0;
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
    outTanX[idx] = -sa;
    outTanY[idx] = ca;
    outCornerInvR[idx] = 1 / r;
    outReachScale[idx] *= 0.62 + 0.38 * Math.pow(Math.cos((d / cornerLen) * Math.PI), 2);
    return;
  }
  d -= cornerLen;

  if (d <= sideLen) {
    outPosX[idx] = x0 + w;
    outPosY[idx] = y0 + r + d;
    outNormX[idx] = -1;
    outNormY[idx] = 0;
    outTanX[idx] = 0;
    outTanY[idx] = 1;
    outCornerInvR[idx] = 0;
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
    outTanX[idx] = -sa;
    outTanY[idx] = ca;
    outCornerInvR[idx] = 1 / r;
    outReachScale[idx] *= 0.62 + 0.38 * Math.pow(Math.cos((d / cornerLen) * Math.PI), 2);
    return;
  }
  d -= cornerLen;

  if (d <= topLen) {
    outPosX[idx] = x0 + w - r - d;
    outPosY[idx] = y0 + h;
    outNormX[idx] = 0;
    outNormY[idx] = -1;
    outTanX[idx] = -1;
    outTanY[idx] = 0;
    outCornerInvR[idx] = 0;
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
    outTanX[idx] = -sa;
    outTanY[idx] = ca;
    outCornerInvR[idx] = 1 / r;
    outReachScale[idx] *= 0.62 + 0.38 * Math.pow(Math.cos((d / cornerLen) * Math.PI), 2);
    return;
  }
  d -= cornerLen;

  if (d <= sideLen) {
    outPosX[idx] = x0;
    outPosY[idx] = y0 + h - r - d;
    outNormX[idx] = 1;
    outNormY[idx] = 0;
    outTanX[idx] = 0;
    outTanY[idx] = -1;
    outCornerInvR[idx] = 0;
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
  outTanX[idx] = -sa;
  outTanY[idx] = ca;
  outCornerInvR[idx] = r > 0 ? 1 / r : 0;
  if (r > 0 && cornerLen > 0) {
    const frac = clamp01(d / cornerLen);
    outReachScale[idx] *= 0.62 + 0.38 * Math.pow(Math.cos(frac * Math.PI), 2);
  }
}

function makeUnitBloomGradient(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: RgbColor,
  innerTint: RgbColor
): CanvasGradient {
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  g.addColorStop(0, rgbaCss(color, 1));
  g.addColorStop(0.22, rgbaCss(color, 0.56));
  g.addColorStop(0.55, rgbaCss(innerTint, 0.18));
  g.addColorStop(0.82, rgbaCss(innerTint, 0.045));
  g.addColorStop(1, rgbaCss(innerTint, 0));
  return g;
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
      className="font-mono text-[4rem] font-extralight leading-none tracking-[0.11em] text-white/92 tabular-nums"
    >
      {clockText}
    </div>
  );
});
EdgeClock.displayName = 'EdgeClock';

interface EdgeProgressBarProps {
  duration: number;
  gradientCss: string;
  glowColorCss: string;
}

const EdgeProgressBar: React.FC<EdgeProgressBarProps> = React.memo(
  ({ duration, gradientCss, glowColorCss }) => {
    const wholeSec = useMonolithStore((s) => Math.floor(s.currentTime || 0));
    const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
    const safeTime = safeDuration > 0 ? Math.min(safeDuration, Math.max(0, wholeSec)) : 0;
    const ratio = safeDuration > 0 ? Math.max(0, Math.min(1, safeTime / safeDuration)) : 0;

    return (
      <div className="w-full max-w-[248px] space-y-1.5">
        <div className="w-full h-[2px] rounded-full bg-white/10 overflow-hidden">
          <div
            className="h-full w-full origin-left transition-transform duration-300 ease-linear"
            style={{
              transform: `scaleX(${ratio})`,
              backgroundImage: gradientCss,
              boxShadow: `0 0 10px ${glowColorCss}`,
            }}
          />
        </div>
        <div className="flex items-center justify-between font-mono text-xs text-white/34 tabular-nums">
          <span>{formatTime(safeTime)}</span>
          <span>{formatTime(safeDuration)}</span>
        </div>
      </div>
    );
  }
);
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
    themeSecondary,
    dynamicCoverAccent,
    dynamicCoverSecondary,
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
      const normalizedStyle: EdgeVisualizerStyle =
        s.edgeStyle === 'bars' || s.edgeStyle === 'wave' ? s.edgeStyle : 'aurora';
      return {
        edgeModeOpen: s.edgeModeOpen,
        setEdgeModeOpen: s.setEdgeModeOpen,
        edgeColorMode: s.edgeColorMode,
        setEdgeColorMode: s.setEdgeColorMode,
        edgeCustomColor: s.edgeCustomColor,
        setEdgeCustomColor: s.setEdgeCustomColor,
        edgeStyle: normalizedStyle,
        setEdgeStyle: s.setEdgeStyle,
        edgeThickness: s.edgeThickness,
        setEdgeThickness: s.setEdgeThickness,
        edgeAndroidLockscreen: s.edgeAndroidLockscreen,
        setEdgeAndroidLockscreen: s.setEdgeAndroidLockscreen,
        themeAccent: s.themeConfig.accent,
        themeSecondary: s.themeConfig.accentSecondary,
        dynamicCoverAccent: s.dynamicCoverColors?.accent ?? null,
        dynamicCoverSecondary: s.dynamicCoverColors?.accentSecondary ?? null,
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

  const [isSupported, setIsSupported] = useState<boolean>(() => isMobileEdgeSupported());
  const [rawSettingsOpen, setSettingsOpen] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [isAndroid, setIsAndroid] = useState(false);
  const [extractedCoverEntry, setExtractedCoverEntry] = useState<{
    coverUrl: string;
    colors: { accent: string; accentSecondary: string } | null;
  } | null>(null);
  const [rawBurnInIndex, setBurnInIndex] = useState(0);

  const settingsOpen = isSupported && edgeModeOpen && rawSettingsOpen;
  const burnInIndex = isSupported && edgeModeOpen ? rawBurnInIndex : 0;

  const overlayRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const settingsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const syncPlatform = () => {
      setIsSupported(isMobileEdgeSupported());
      setIsAndroid(isAndroidApp());
    };
    syncPlatform();
    window.addEventListener('resize', syncPlatform, { passive: true });
    return () => window.removeEventListener('resize', syncPlatform);
  }, []);

  // Reset transient Edge UI state via store subscription whenever Edge Mode closes
  useEffect(() => {
    return useMonolithStore.subscribe((state, prev) => {
      if (!state.edgeModeOpen && prev.edgeModeOpen) {
        setSettingsOpen(false);
        setBurnInIndex(0);
      }
    });
  }, []);

  // Extract both primary and secondary dominant colors from album art in 'cover' mode
  useEffect(() => {
    if (!isSupported || !edgeModeOpen || edgeColorMode !== 'cover') return;
    if (dynamicCoverAccent && dynamicCoverSecondary) return;
    const coverUrl = currentTrack?.coverUrl;
    if (!coverUrl) return;
    let cancelled = false;
    void extractDominantCoverColors(coverUrl)
      .then((res) => {
        if (!cancelled) {
          setExtractedCoverEntry({
            coverUrl,
            colors: res ? { accent: res.accent, accentSecondary: res.accentSecondary } : null,
          });
        }
      })
      .catch(() => {
        if (!cancelled) setExtractedCoverEntry({ coverUrl, colors: null });
      });
    return () => {
      cancelled = true;
    };
  }, [
    isSupported,
    edgeModeOpen,
    edgeColorMode,
    dynamicCoverAccent,
    dynamicCoverSecondary,
    currentTrack?.coverUrl,
  ]);

  const currentCoverUrl = currentTrack?.coverUrl;

  const palette = useMemo<NeonPalette>(() => {
    if (edgeColorMode === 'custom') {
      return buildNeonPalette(edgeCustomColor || '#a855f7', null);
    }
    if (edgeColorMode === 'cover') {
      const extractedCoverColors =
        dynamicCoverAccent && dynamicCoverSecondary
          ? { accent: dynamicCoverAccent, accentSecondary: dynamicCoverSecondary }
          : currentCoverUrl && extractedCoverEntry?.coverUrl === currentCoverUrl
          ? extractedCoverEntry.colors
          : null;
      const p = dynamicCoverAccent || extractedCoverColors?.accent || themeAccent || '#a855f7';
      const s = dynamicCoverSecondary || extractedCoverColors?.accentSecondary || null;
      return buildNeonPalette(p, s);
    }
    return buildNeonPalette(themeAccent || '#a855f7', themeSecondary || null);
  }, [
    edgeColorMode,
    edgeCustomColor,
    dynamicCoverAccent,
    dynamicCoverSecondary,
    currentCoverUrl,
    extractedCoverEntry,
    themeAccent,
    themeSecondary,
  ]);

  const paletteVersionRef = useRef(0);
  const renderParamsRef = useRef({
    palette,
    paletteVersion: 0,
    style: edgeStyle,
    thickness: edgeThickness,
    isPlaying,
    bpm: currentTrackBpm,
  });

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
    if (!isSupported || !edgeModeOpen) {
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
  }, [isSupported, edgeModeOpen, settingsOpen, bumpSettingsAutoHide]);

  // Subtle OLED burn-in protection: drift center cluster within +/-4px every 60s
  useEffect(() => {
    if (!isSupported || !edgeModeOpen) {
      return;
    }
    const timer = window.setInterval(() => {
      setBurnInIndex((prev) => (prev + 1) % BURN_IN_OFFSETS.length);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [isSupported, edgeModeOpen]);

  // Close on Escape
  useEffect(() => {
    if (!isSupported || !edgeModeOpen) return;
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
  }, [isSupported, edgeModeOpen, settingsOpen, setEdgeModeOpen]);

  // Screen Wake Lock with 'release' listener, visibilitychange re-acquire, and cleanup
  useEffect(() => {
    if (!isSupported || !edgeModeOpen) return;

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
  }, [isSupported, edgeModeOpen]);

  // Android native EdgeLock (immersive sticky fullscreen, proximity screen-off, optional lockscreen display)
  useEffect(() => {
    if (!isSupported || !isAndroid || !edgeModeOpen) return;
    void setAndroidEdgeLockscreen(true, edgeAndroidLockscreen);
  }, [isSupported, isAndroid, edgeModeOpen, edgeAndroidLockscreen]);

  useEffect(() => {
    if (!isSupported || !isAndroid || !edgeModeOpen) return;
    return () => {
      void setAndroidEdgeLockscreen(false, false);
    };
  }, [isSupported, isAndroid, edgeModeOpen]);

  const syncCanvasLoopRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!isSupported || !edgeModeOpen) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const iosDevice = isIOS();
    const supportsConic = typeof ctx.createConicGradient === 'function';

    // Pre-allocated typed arrays (zero per-frame array allocations)
    const barPosX = new Float32Array(MAX_BARS);
    const barPosY = new Float32Array(MAX_BARS);
    const barNormX = new Float32Array(MAX_BARS);
    const barNormY = new Float32Array(MAX_BARS);
    const barTanX = new Float32Array(MAX_BARS);
    const barTanY = new Float32Array(MAX_BARS);
    const barCornerInvR = new Float32Array(MAX_BARS);
    const barBinNorm = new Float32Array(MAX_BARS);
    const barReachScale = new Float32Array(MAX_BARS);
    const rawBars = new Float32Array(MAX_BARS);
    const smoothedBars = new Float32Array(MAX_BARS);
    const peakLevels = new Float32Array(MAX_BARS);
    const peakHold = new Float32Array(MAX_BARS);
    const peakVel = new Float32Array(MAX_BARS);

    const wavePosX = new Float32Array(WAVE_POINTS);
    const wavePosY = new Float32Array(WAVE_POINTS);
    const waveNormX = new Float32Array(WAVE_POINTS);
    const waveNormY = new Float32Array(WAVE_POINTS);
    const waveTanX = new Float32Array(WAVE_POINTS);
    const waveTanY = new Float32Array(WAVE_POINTS);
    const waveCornerInvR = new Float32Array(WAVE_POINTS);
    const waveBinNorm = new Float32Array(WAVE_POINTS);
    const waveReachScale = new Float32Array(WAVE_POINTS);
    const waveRaw = new Float32Array(WAVE_POINTS);
    const waveSmooth = new Float32Array(WAVE_POINTS);
    const curveX = new Float32Array(WAVE_POINTS);
    const curveY = new Float32Array(WAVE_POINTS);

    let viewW = 390;
    let viewH = 844;
    let cornerRadius = 32;
    let perimeter = 2400;
    let barCount = 240;
    let barHalfWidth = 3.8;
    let outerClipPath: Path2D = makeRoundedRectPath2D(0, 0, viewW, viewH, cornerRadius);
    let edgeStrokePath: Path2D = makeRoundedRectPath2D(1, 1, viewW - 2, viewH - 2, cornerRadius);

    // Cached palette-dependent 1px unit bloom gradients (scaled via ctx.scale, 0 allocs per frame)
    let cachedPalVersion = -1;
    let bloomTop: CanvasGradient | null = null;
    let bloomBottom: CanvasGradient | null = null;
    let bloomLeft: CanvasGradient | null = null;
    let bloomRight: CanvasGradient | null = null;

    let smoothBass = 0;
    let smoothMid = 0;
    let smoothHigh = 0;
    let bassAvg = 0.2;
    let transientBoost = 0;
    let transientCooldown = 0;
    let flowAngle = 0;
    let cometProgress = 0;
    let beatAccum = 0;
    let silenceDuration = 0;
    let lastCssBass = -1;
    let lastRafMs = 0;
    let rafId = 0;
    let disposed = false;

    const ensureBloomGradients = (pal: NeonPalette, ver: number) => {
      if (cachedPalVersion === ver && bloomTop) return;
      cachedPalVersion = ver;
      bloomTop = makeUnitBloomGradient(ctx, 0, 0, 0, 1, pal.primary, pal.mid);
      bloomBottom = makeUnitBloomGradient(ctx, 0, 0, 0, -1, pal.secondary, pal.mid);
      bloomLeft = makeUnitBloomGradient(ctx, 0, 0, 1, 0, pal.mid, pal.primary);
      bloomRight = makeUnitBloomGradient(ctx, 0, 0, -1, 0, pal.mid, pal.secondary);
    };

    const createFlowGradient = (pal: NeonPalette, angle: number): CanvasGradient => {
      const cx = viewW * 0.5;
      const cy = viewH * 0.5;
      if (supportsConic) {
        const g = ctx.createConicGradient(angle, cx, cy);
        g.addColorStop(0, pal.primaryCss);
        g.addColorStop(0.22, pal.secondaryCss);
        g.addColorStop(0.36, pal.highlightCss);
        g.addColorStop(0.5, pal.primaryCss);
        g.addColorStop(0.72, pal.secondaryCss);
        g.addColorStop(0.86, pal.highlightCss);
        g.addColorStop(1, pal.primaryCss);
        return g;
      }
      const span = Math.max(viewW, viewH) * 0.65;
      const dx = Math.cos(angle) * span;
      const dy = Math.sin(angle) * span;
      const g = ctx.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
      g.addColorStop(0, pal.primaryCss);
      g.addColorStop(0.42, pal.secondaryCss);
      g.addColorStop(0.55, pal.highlightCss);
      g.addColorStop(1, pal.primaryCss);
      return g;
    };

    const recomputeGeometry = () => {
      viewW = Math.max(240, window.innerWidth || 390);
      viewH = Math.max(320, window.innerHeight || 844);
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(viewW * dpr);
      canvas.height = Math.round(viewH * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const minDim = Math.min(viewW, viewH);
      cornerRadius = Math.round(Math.max(28, Math.min(36, minDim * 0.084)));
      const safeR = Math.min(cornerRadius, viewW * 0.5, viewH * 0.5);
      outerClipPath = makeRoundedRectPath2D(0, 0, viewW, viewH, safeR);
      edgeStrokePath = makeRoundedRectPath2D(1.1, 1.1, viewW - 2.2, viewH - 2.2, Math.max(0, safeR - 1.1));
      perimeter = 2 * (viewW + viewH - 4 * safeR) + TWO_PI * safeR;

      // Dense monolithic slot step (~9.2px wide slots with crisp 1.7px gap)
      barCount = Math.min(MAX_BARS, Math.max(128, Math.round(perimeter / 9.2)));
      const barStep = perimeter / barCount;
      barHalfWidth = Math.max(1.8, (barStep - BAR_GAP_PX) * 0.5);

      for (let i = 0; i < barCount; i++) {
        samplePerimeterPoint(
          (i + 0.5) * barStep,
          0,
          0,
          viewW,
          viewH,
          safeR,
          barPosX,
          barPosY,
          barNormX,
          barNormY,
          barTanX,
          barTanY,
          barCornerInvR,
          barBinNorm,
          barReachScale,
          i
        );
      }

      const waveStep = perimeter / WAVE_POINTS;
      for (let i = 0; i < WAVE_POINTS; i++) {
        samplePerimeterPoint(
          i * waveStep,
          0,
          0,
          viewW,
          viewH,
          safeR,
          wavePosX,
          wavePosY,
          waveNormX,
          waveNormY,
          waveTanX,
          waveTanY,
          waveCornerInvR,
          waveBinNorm,
          waveReachScale,
          i
        );
      }
    };

    const publishCoverBassCss = (val: number) => {
      const clamped = clamp01(val);
      if (Math.abs(clamped - lastCssBass) < 0.005) return;
      lastCssBass = clamped;
      const el = overlayRef.current;
      if (el) {
        el.style.setProperty('--edge-bass', clamped.toFixed(3));
      }
    };

    const drawAmbientEdgeBloom = (depthTB: number, depthLR: number, alpha: number) => {
      if (!bloomTop || !bloomBottom || !bloomLeft || !bloomRight || alpha <= 0.005) return;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = alpha;

      // Top bloom
      ctx.save();
      ctx.scale(1, depthTB);
      ctx.fillStyle = bloomTop;
      ctx.fillRect(0, 0, viewW, 1);
      ctx.restore();

      // Bottom bloom
      ctx.save();
      ctx.translate(0, viewH);
      ctx.scale(1, depthTB);
      ctx.fillStyle = bloomBottom;
      ctx.fillRect(0, -1, viewW, 1);
      ctx.restore();

      // Left bloom
      ctx.save();
      ctx.scale(depthLR, 1);
      ctx.fillStyle = bloomLeft;
      ctx.fillRect(0, 0, 1, viewH);
      ctx.restore();

      // Right bloom
      ctx.save();
      ctx.translate(viewW, 0);
      ctx.scale(depthLR, 1);
      ctx.fillStyle = bloomRight;
      ctx.fillRect(-1, 0, 1, viewH);
      ctx.restore();

      ctx.restore();
    };

    const appendBarQuads = (
      fromFrac: number,
      toFrac: number,
      minLen: number,
      maxLen: number,
      minTrigger: number,
      halfWidthScale: number
    ) => {
      ctx.beginPath();
      for (let i = 0; i < barCount; i++) {
        const level = smoothedBars[i];
        if (level < minTrigger) continue;
        const len = minLen + level * maxLen * barReachScale[i];
        const d0 = len * fromFrac;
        const d1 = len * toFrac;
        if (d1 <= d0 + 0.1) continue;

        const px = barPosX[i];
        const py = barPosY[i];
        const nx = barNormX[i];
        const ny = barNormY[i];
        const tx = barTanX[i];
        const ty = barTanY[i];
        const invR = barCornerInvR[i];

        // Taper inner bar chord smoothly inside rounded phone corners so neighbors stay sharply separated
        const hw0 = barHalfWidth * halfWidthScale * (invR > 0 ? Math.max(0.28, 1 - d0 * invR) : 1);
        const hw1 = barHalfWidth * halfWidthScale * (invR > 0 ? Math.max(0.22, 1 - d1 * invR) : 1);

        const bx0 = px + nx * d0;
        const by0 = py + ny * d0;
        const bx1 = px + nx * d1;
        const by1 = py + ny * d1;

        ctx.moveTo(bx0 - tx * hw0, by0 - ty * hw0);
        ctx.lineTo(bx0 + tx * hw0, by0 + ty * hw0);
        ctx.lineTo(bx1 + tx * hw1, by1 + ty * hw1);
        ctx.lineTo(bx1 - tx * hw1, by1 - ty * hw1);
        ctx.closePath();
      }
    };

    const appendPeakCaps = (minLen: number, maxLen: number, capThickness: number, padPx: number) => {
      let hasAny = false;
      ctx.beginPath();
      for (let i = 0; i < barCount; i++) {
        const pLen = minLen + peakLevels[i] * maxLen * barReachScale[i];
        if (pLen < 7) continue;
        hasAny = true;
        const d0 = pLen + 2.2 - padPx;
        const d1 = d0 + capThickness + padPx * 2;
        const px = barPosX[i];
        const py = barPosY[i];
        const nx = barNormX[i];
        const ny = barNormY[i];
        const tx = barTanX[i];
        const ty = barTanY[i];
        const invR = barCornerInvR[i];
        const hw0 = (barHalfWidth + padPx * 0.4) * (invR > 0 ? Math.max(0.22, 1 - d0 * invR) : 1);
        const hw1 = (barHalfWidth + padPx * 0.4) * (invR > 0 ? Math.max(0.2, 1 - d1 * invR) : 1);

        const bx0 = px + nx * d0;
        const by0 = py + ny * d0;
        const bx1 = px + nx * d1;
        const by1 = py + ny * d1;

        ctx.moveTo(bx0 - tx * hw0, by0 - ty * hw0);
        ctx.lineTo(bx0 + tx * hw0, by0 + ty * hw0);
        ctx.lineTo(bx1 + tx * hw1, by1 + ty * hw1);
        ctx.lineTo(bx1 - tx * hw1, by1 - ty * hw1);
        ctx.closePath();
      }
      return hasAny;
    };

    const computeWaveCurvePoints = (
      baseDepth: number,
      ampDepth: number,
      phaseShift: number,
      waveFreq: number,
      driftAmt: number
    ) => {
      for (let i = 0; i < WAVE_POINTS; i++) {
        const prev = waveSmooth[(i - 1 + WAVE_POINTS) % WAVE_POINTS];
        const curr = waveSmooth[i];
        const next = waveSmooth[(i + 1) % WAVE_POINTS];
        const smooth = prev * 0.22 + curr * 0.56 + next * 0.22;
        const u = i / WAVE_POINTS;
        const organic =
          Math.sin(u * TWO_PI * waveFreq - flowAngle * 2.3 + phaseShift) * 0.62 +
          Math.cos(u * TWO_PI * (waveFreq * 1.5 + 1) + flowAngle * 1.7 - phaseShift * 0.8) * 0.38;
        const depth = Math.max(
          2.5,
          (baseDepth + (smooth * ampDepth + organic * driftAmt * (0.45 + smoothBass * 0.8))) *
            waveReachScale[i]
        );
        curveX[i] = wavePosX[i] + waveNormX[i] * depth;
        curveY[i] = wavePosY[i] + waveNormY[i] * depth;
      }
    };

    const traceClosedBezierWave = () => {
      const startX = (curveX[WAVE_POINTS - 1] + curveX[0]) * 0.5;
      const startY = (curveY[WAVE_POINTS - 1] + curveY[0]) * 0.5;
      ctx.moveTo(startX, startY);
      for (let i = 0; i < WAVE_POINTS; i++) {
        const next = (i + 1) % WAVE_POINTS;
        const mx = (curveX[i] + curveX[next]) * 0.5;
        const my = (curveY[i] + curveY[next]) * 0.5;
        ctx.quadraticCurveTo(curveX[i], curveY[i], mx, my);
      }
      ctx.closePath();
    };

    const drawRestingFrame = () => {
      const p = renderParamsRef.current;
      const pal = p.palette;
      ensureBloomGradients(pal, p.paletteVersion);
      publishCoverBassCss(0);

      ctx.clearRect(0, 0, viewW, viewH);
      ctx.save();
      ctx.clip(outerClipPath);

      const flowGrad = createFlowGradient(pal, flowAngle);
      drawAmbientEdgeBloom(14 + p.thickness * 3, 10 + p.thickness * 2.2, 0.16);

      if (p.style === 'bars') {
        for (let i = 0; i < barCount; i++) {
          smoothedBars[i] = 0.04 + 0.025 * Math.cos(barBinNorm[i] * Math.PI);
        }
        appendBarQuads(0, 1, 2.5, 16 + p.thickness * 4, 0, 1);
        ctx.fillStyle = flowGrad;
        ctx.globalAlpha = 0.34;
        ctx.fill();
      }

      ctx.strokeStyle = flowGrad;
      ctx.globalAlpha = 0.22;
      ctx.lineWidth = 4 + p.thickness * 1.1;
      ctx.stroke(edgeStrokePath);

      ctx.globalAlpha = 0.52;
      ctx.lineWidth = 1.4 + p.thickness * 0.25;
      ctx.stroke(edgeStrokePath);

      ctx.restore();
      ctx.globalAlpha = 1;
    };

    const drawActiveFrame = (dt: number) => {
      const p = renderParamsRef.current;
      const pal = p.palette;
      ensureBloomGradients(pal, p.paletteVersion);

      const intensity = 0.58 + p.thickness * 0.34; // 1 -> 0.92, 2 -> 1.26, 3 -> 1.60
      const beatsPerSec = p.bpm / 60;
      beatAccum += dt * beatsPerSec;

      let freqData: Uint8Array | null = null;
      let targetBass = 0;
      let targetMid = 0;
      let targetHigh = 0;
      let useProcedural = iosDevice;

      if (!iosDevice) {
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
          targetHigh = bands.high;
        }
      }

      // Expressive procedural rhythm synthesis (kick + ghost kick + backbeat snare + swung 16th hats) for iOS/silence
      const beatPhase = beatAccum % 1;
      const barPos = beatAccum % 4;
      const measureIdx = Math.floor(beatAccum / 4);
      const kick = Math.pow(1 - beatPhase, 4.1);
      const ghostDist = barPos >= 3.75 ? (barPos - 3.75) * 4 : 1;
      const ghostKick = measureIdx % 2 === 1 && ghostDist < 1 ? Math.pow(1 - ghostDist, 4.6) * 0.55 : 0;
      const subKick = Math.min(1, kick + ghostKick);

      const backbeatPhase = (barPos + 3) % 2; // hits sharply on beats 2 and 4 (barPos 1 and 3)
      const snare = backbeatPhase < 0.85 ? Math.pow(1 - backbeatPhase / 0.85, 4.8) : 0;
      const eighthPhase = (beatAccum * 2) % 1;
      const isOffEighth = Math.floor(beatAccum * 2) % 2 === 1;
      const hat = Math.pow(1 - eighthPhase, 5.5) * (isOffEighth ? 0.92 : 0.42);
      const sixteenthPhase = (beatAccum * 4) % 1;
      const shimmerHat = Math.pow(1 - sixteenthPhase, 6.2) * 0.34;
      const phraseSwell = 0.72 + 0.28 * (0.5 + 0.5 * Math.sin((beatAccum / 16) * TWO_PI));

      if (useProcedural) {
        targetBass = clamp01((0.16 + subKick * 0.84) * phraseSwell);
        targetMid = clamp01((0.14 + snare * 0.68 + 0.16 * (0.5 + 0.5 * Math.sin(beatAccum * 3.14))) * phraseSwell);
        targetHigh = clamp01((0.12 + hat * 0.58 + shimmerHat * 0.36 + snare * 0.28) * phraseSwell);
      }

      const bassAttack = 1 - Math.exp(-24 * dt);
      const bassRelease = 1 - Math.exp(-7.2 * dt);
      smoothBass += (targetBass - smoothBass) * (targetBass > smoothBass ? bassAttack : bassRelease);
      smoothMid += (targetMid - smoothMid) * (targetMid > smoothMid ? bassAttack : bassRelease);
      smoothHigh += (targetHigh - smoothHigh) * (targetHigh > smoothHigh ? 1 - Math.exp(-28 * dt) : 1 - Math.exp(-11 * dt));

      // Bass transient detector driving symmetric comet surges
      bassAvg += (targetBass - bassAvg) * (1 - Math.exp(-2.8 * dt));
      transientCooldown = Math.max(0, transientCooldown - dt);
      if (targetBass - bassAvg > 0.14 && targetBass > 0.38 && transientCooldown <= 0) {
        transientBoost = 1;
        transientCooldown = 0.24;
      } else {
        transientBoost *= Math.exp(-3.4 * dt);
      }

      flowAngle = (flowAngle + dt * (0.52 + smoothBass * 0.95 + transientBoost * 0.85)) % TWO_PI;
      cometProgress = (cometProgress + dt * (0.22 + smoothBass * 0.28 + transientBoost * 0.42)) % 1;

      publishCoverBassCss(smoothBass * 0.82 + transientBoost * 0.25);

      ctx.clearRect(0, 0, viewW, viewH);
      ctx.save();
      ctx.clip(outerClipPath);

      const flowGrad = createFlowGradient(pal, flowAngle);
      const minDim = Math.min(viewW, viewH);

      if (p.style === 'aurora') {
        const energy = clamp01(smoothBass * 0.78 + smoothMid * 0.24 + transientBoost * 0.26);
        const bloomDepthTB = (18 + energy * 42 + transientBoost * 13) * (0.7 + p.thickness * 0.22);
        const bloomDepthLR = bloomDepthTB * 0.82;

        // Deep ambient edge bloom bleeding smoothly into pure #000000
        drawAmbientEdgeBloom(bloomDepthTB, bloomDepthLR, 0.28 + energy * 0.44);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = flowGrad;

        ctx.globalAlpha = 0.12 + energy * 0.16;
        ctx.lineWidth = (22 + energy * 24) * intensity;
        ctx.stroke(edgeStrokePath);

        ctx.globalAlpha = 0.24 + energy * 0.22;
        ctx.lineWidth = (11 + energy * 12) * intensity;
        ctx.stroke(edgeStrokePath);

        ctx.globalAlpha = 0.48 + energy * 0.28;
        ctx.lineWidth = (5 + energy * 5.2) * intensity;
        ctx.stroke(edgeStrokePath);

        // Crisp liquid glass hairline hugging the display bezel
        ctx.strokeStyle = flowGrad;
        ctx.globalAlpha = 0.94;
        ctx.lineWidth = 2 + p.thickness * 0.38;
        ctx.stroke(edgeStrokePath);

        ctx.strokeStyle = pal.highlightCss;
        ctx.globalAlpha = 0.45 + energy * 0.35;
        ctx.lineWidth = 1.25;
        ctx.stroke(edgeStrokePath);

        // Two opposite bass-transient light comets with soft tapered trails
        const cometAlpha = 0.24 + transientBoost * 0.74 + smoothBass * 0.18;
        const headOffset = -cometProgress * perimeter;
        ctx.lineCap = 'round';

        const drawCometPass = (lenFrac: number, widthPx: number, stroke: string | CanvasGradient, alpha: number) => {
          const seg = perimeter * lenFrac;
          const gap = Math.max(8, perimeter * 0.5 - seg);
          ctx.setLineDash([seg, gap]);
          ctx.lineDashOffset = headOffset + seg * 0.5;
          ctx.strokeStyle = stroke;
          ctx.lineWidth = widthPx;
          ctx.globalAlpha = clamp01(alpha);
          ctx.stroke(edgeStrokePath);
        };

        drawCometPass(0.16 + transientBoost * 0.08, (9 + transientBoost * 9) * intensity, pal.secondaryCss, cometAlpha * 0.34);
        drawCometPass(0.085 + transientBoost * 0.045, (4.8 + transientBoost * 4.8) * intensity, pal.primaryCss, cometAlpha * 0.68);
        drawCometPass(0.032 + transientBoost * 0.02, (2.6 + transientBoost * 2.2) * intensity, pal.highlightCss, cometAlpha * 0.96);
        ctx.setLineDash([]);
        ctx.restore();
        ctx.restore();
        ctx.globalAlpha = 1;
        return;
      }

      if (p.style === 'bars') {
        const usableBins = freqData ? Math.max(12, Math.floor(freqData.length * 0.58)) : 0;
        for (let i = 0; i < barCount; i++) {
          const bn = barBinNorm[i];
          if (freqData && usableBins > 0) {
            const idxF = Math.pow(bn, 1.32) * (usableBins - 1);
            const b0 = Math.floor(idxF);
            const b1 = Math.min(usableBins - 1, b0 + 1);
            const sampled = (freqData[b0] * 0.65 + freqData[b1] * 0.35) / 255;
            rawBars[i] = clamp01(Math.pow(sampled, 1.08));
          } else {
            const bassEnv = Math.exp(-bn * bn * 7.5);
            const midEnv = Math.exp(-Math.pow((bn - 0.5) / 0.24, 2));
            const highEnv = Math.exp(-Math.pow((bn - 0.88) / 0.22, 2));
            const waveA = 0.5 + 0.5 * Math.sin(bn * 18 - beatAccum * 5.4);
            const waveB = 0.5 + 0.5 * Math.cos(bn * 31 + beatAccum * 8.2);
            const harmonicFill = (0.1 + 0.14 * waveA + 0.09 * waveB) * (0.65 + 0.35 * subKick);
            const combined =
              bassEnv * (0.16 + subKick * 0.82 * (0.86 + 0.14 * waveA)) +
              midEnv * (0.12 + snare * 0.68 + waveA * 0.24 * phraseSwell) +
              highEnv * (0.09 + hat * 0.62 * waveB + shimmerHat * 0.32) +
              harmonicFill;
            rawBars[i] = clamp01(combined * phraseSwell);
          }
        }

        const atk = 1 - Math.exp(-26 * dt);
        const rel = 1 - Math.exp(-9.2 * dt);
        for (let i = 0; i < barCount; i++) {
          const prev = rawBars[(i - 1 + barCount) % barCount];
          const curr = rawBars[i];
          const next = rawBars[(i + 1) % barCount];
          const target = prev * 0.16 + curr * 0.68 + next * 0.16;
          const cur = smoothedBars[i];
          const val = cur + (target - cur) * (target > cur ? atk : rel);
          smoothedBars[i] = val;

          // Physical peak cap with brief hang time and gravity drop
          if (val >= peakLevels[i]) {
            peakLevels[i] = val;
            peakHold[i] = PEAK_HOLD_SEC;
            peakVel[i] = 0;
          } else if (peakHold[i] > 0) {
            peakHold[i] -= dt;
          } else {
            peakVel[i] += PEAK_GRAVITY * dt;
            peakLevels[i] = Math.max(val, peakLevels[i] - peakVel[i] * dt);
          }
        }

        const minLen = 3 + p.thickness * 0.7;
        const maxLen = minDim * (0.11 + p.thickness * 0.042); // ~15%..23% of screen width at peaks

        // Soft glowing OLED base cushion beneath the dense bar wall
        drawAmbientEdgeBloom(18 + smoothBass * 28, 14 + smoothBass * 20, 0.24 + smoothBass * 0.3);

        // 4-tier flush-joined perpendicular fade from soft bezel base to glowing neon tip (no seam overlap)
        ctx.fillStyle = flowGrad;
        appendBarQuads(0, 0.3, minLen, maxLen, 0, 1);
        ctx.globalAlpha = 0.28;
        ctx.fill();

        appendBarQuads(0.3, 0.58, minLen, maxLen, 0.02, 1);
        ctx.globalAlpha = 0.52;
        ctx.fill();

        appendBarQuads(0.58, 0.82, minLen, maxLen, 0.04, 1);
        ctx.globalAlpha = 0.78;
        ctx.fill();

        appendBarQuads(0.82, 1.0, minLen, maxLen, 0.05, 1);
        ctx.globalAlpha = 0.98;
        ctx.fill();

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        appendBarQuads(0.88, 1.0, minLen, maxLen, 0.28, 0.96);
        ctx.fillStyle = pal.highlightCss;
        ctx.globalAlpha = 0.42 + smoothBass * 0.22;
        ctx.fill();

        // Falling peak caps (soft colored halo + sharp bright cap line)
        if (appendPeakCaps(minLen, maxLen, 2.2, 1.1)) {
          ctx.fillStyle = pal.secondaryCss;
          ctx.globalAlpha = 0.36;
          ctx.fill();
        }
        if (appendPeakCaps(minLen, maxLen, 1.8, 0)) {
          ctx.fillStyle = pal.highlightCss;
          ctx.globalAlpha = 0.96;
          ctx.fill();
        }
        ctx.restore();

        // Thin luminous anchor thread along the outer bezel
        ctx.strokeStyle = flowGrad;
        ctx.globalAlpha = 0.55 + smoothBass * 0.3;
        ctx.lineWidth = 1.6;
        ctx.stroke(edgeStrokePath);

        ctx.restore();
        ctx.globalAlpha = 1;
        return;
      }

      // Style: 'wave' (3-layer closed liquid Bezier silk wave hugging all 4 screen edges)
      const usableBins = freqData ? Math.max(12, Math.floor(freqData.length * 0.52)) : 0;
      for (let i = 0; i < WAVE_POINTS; i++) {
        const bn = waveBinNorm[i];
        if (freqData && usableBins > 0) {
          const idxF = Math.pow(bn, 1.25) * (usableBins - 1);
          const b0 = Math.floor(idxF);
          const b1 = Math.min(usableBins - 1, b0 + 1);
          waveRaw[i] = clamp01((freqData[b0] * 0.6 + freqData[b1] * 0.4) / 255);
        } else {
          const bassEnv = Math.exp(-bn * bn * 5.2);
          const midEnv = Math.exp(-Math.pow((bn - 0.52) / 0.28, 2));
          const highEnv = Math.pow(bn, 1.6);
          const flow = 0.5 + 0.5 * Math.sin(bn * 10 - beatAccum * 4.2);
          waveRaw[i] = clamp01(
            (bassEnv * (0.18 + subKick * 0.78) +
              midEnv * (0.14 + snare * 0.62 + flow * 0.24) +
              highEnv * (0.1 + hat * 0.48 + shimmerHat * 0.24)) *
              phraseSwell
          );
        }
      }

      const wAtk = 1 - Math.exp(-16 * dt);
      const wRel = 1 - Math.exp(-7.5 * dt);
      for (let i = 0; i < WAVE_POINTS; i++) {
        const cur = waveSmooth[i];
        const target = waveRaw[i];
        waveSmooth[i] = cur + (target - cur) * (target > cur ? wAtk : wRel);
      }

      drawAmbientEdgeBloom(16 + smoothBass * 28, 12 + smoothBass * 22, 0.22 + smoothBass * 0.28);

      const ampBase = minDim * (0.08 + p.thickness * 0.032);
      const drawWaveLayer = (
        baseDepth: number,
        ampMult: number,
        phaseShift: number,
        waveFreq: number,
        driftAmt: number,
        fillAlpha: number,
        glowWidth: number,
        coreWidth: number,
        coreStroke: string | CanvasGradient,
        coreAlpha: number
      ) => {
        computeWaveCurvePoints(baseDepth, ampBase * ampMult, phaseShift, waveFreq, driftAmt);

        // Soft translucent gradient fill tucked strictly between the outer rounded edge and the closed Bezier wave
        ctx.beginPath();
        traceRoundedRect(ctx, -1, -1, viewW + 2, viewH + 2, cornerRadius + 1);
        traceClosedBezierWave();
        ctx.fillStyle = flowGrad;
        ctx.globalAlpha = fillAlpha;
        ctx.fill('evenodd');

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        traceClosedBezierWave();
        ctx.strokeStyle = flowGrad;
        ctx.lineWidth = glowWidth;
        ctx.globalAlpha = fillAlpha * 0.95;
        ctx.stroke();

        ctx.strokeStyle = coreStroke;
        ctx.lineWidth = coreWidth;
        ctx.globalAlpha = coreAlpha;
        ctx.stroke();
        ctx.restore();
      };

      // Back airy secondary tide
      drawWaveLayer(10 + smoothBass * 8, 1.04, 1.55, 6, 7.5, 0.13 + smoothBass * 0.08, 9, 1.35, pal.secondaryCss, 0.44);
      // Mid flowing chromatic silk
      drawWaveLayer(7 + smoothBass * 5.5, 0.82, -1.15, 8, 5.5, 0.18 + smoothMid * 0.1, 6.5, 1.65, flowGrad, 0.74);
      // Foreground luminous crest
      drawWaveLayer(4.5 + smoothBass * 3.5, 0.62, 0, 10, 4, 0.25 + smoothBass * 0.12, 4.8, 1.9, pal.highlightCss, 0.86);

      ctx.strokeStyle = pal.highlightCss;
      ctx.globalAlpha = 0.36 + smoothBass * 0.24;
      ctx.lineWidth = 1.2;
      ctx.stroke(edgeStrokePath);

      ctx.restore();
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
        peakLevels.fill(0);
        peakHold.fill(0);
        peakVel.fill(0);
        waveSmooth.fill(0);
        smoothBass = 0;
        smoothMid = 0;
        smoothHigh = 0;
        transientBoost = 0;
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
  }, [isSupported, edgeModeOpen]);

  useEffect(() => {
    if (renderParamsRef.current.palette !== palette) {
      paletteVersionRef.current += 1;
    }
    renderParamsRef.current = {
      palette,
      paletteVersion: paletteVersionRef.current,
      style: edgeStyle,
      thickness: edgeThickness,
      isPlaying,
      bpm: currentTrackBpm,
    };
    if (isSupported && edgeModeOpen) {
      syncCanvasLoopRef.current?.();
    }
  }, [isSupported, edgeModeOpen, isPlaying, edgeStyle, edgeThickness, palette, currentTrackBpm]);

  if (!isSupported) {
    return null;
  }

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, [data-edge-settings-panel="true"]')) {
      swipeStartRef.current = null;
      return;
    }
    const touch = e.touches[0];
    const vh = window.innerHeight || 800;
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
          ref={overlayRef}
          data-edge-mode-overlay="true"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.22 }}
          onClick={handleBackdropClick}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          style={{ ['--edge-bass' as string]: '0' }}
          className="fixed inset-0 z-[120] bg-black text-white select-none overflow-hidden flex flex-col justify-between pl-[max(1.75rem,calc(env(safe-area-inset-left)+1.25rem))] pr-[max(1.75rem,calc(env(safe-area-inset-right)+1.25rem))] pt-[max(1.75rem,calc(env(safe-area-inset-top)+1.15rem))] pb-[max(1.6rem,calc(env(safe-area-inset-bottom)+1.05rem))]"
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
              className="w-9 h-9 rounded-full flex items-center justify-center border transition-colors bg-black/65"
              style={{
                borderColor: settingsOpen ? palette.primaryCss : 'rgba(255,255,255,0.14)',
                color: settingsOpen ? palette.primaryCss : 'rgba(255,255,255,0.62)',
              }}
            >
              <Palette className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-1.5 text-xs font-mono uppercase tracking-[0.28em] text-white/20">
              <span>{t('edgeMode.title')}</span>
              {wakeLockActive && (
                <span className="inline-flex items-center text-white/28">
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
              className="w-9 h-9 rounded-full flex items-center justify-center bg-black/65 border border-white/14 text-white/62 hover:text-white hover:border-white/32 transition-colors"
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
                className="fixed left-1/2 -translate-x-1/2 top-[max(4.75rem,calc(env(safe-area-inset-top)+4.1rem))] z-30 w-[min(calc(100vw-3rem),21.5rem)] rounded-2xl bg-[#08080c]/[0.96] border border-white/15 p-4 shadow-2xl space-y-3.5"
              >
                {/* Style Selector: Aurora / Bars / Wave */}
                <div className="space-y-1.5">
                  <div className="text-xs font-mono uppercase tracking-widest text-white/48">
                    {t('edgeMode.styleLabel')}
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'aurora', label: t('edgeMode.styleAurora') },
                        { id: 'bars', label: t('edgeMode.styleBars') },
                        { id: 'wave', label: t('edgeMode.styleWave') },
                      ] as { id: EdgeVisualizerStyle; label: string }[]
                    ).map((item) => {
                      const active = edgeStyle === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-edge-style-btn={item.id}
                          onClick={() => {
                            setEdgeStyle(item.id);
                            bumpSettingsAutoHide();
                          }}
                          className="py-1.5 px-2 rounded-lg text-xs font-mono font-semibold border transition-all truncate"
                          style={{
                            backgroundColor: active ? palette.primarySoftBg : 'rgba(255,255,255,0.04)',
                            borderColor: active ? palette.primaryCss : 'rgba(255,255,255,0.12)',
                            color: active ? '#ffffff' : 'rgba(255,255,255,0.62)',
                          }}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Color Source Selector: Theme / Cover / Custom */}
                <div className="space-y-1.5">
                  <div className="text-xs font-mono uppercase tracking-widest text-white/48">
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
                          className="py-1.5 px-2 rounded-lg text-xs font-mono font-medium border transition-all truncate"
                          style={{
                            backgroundColor: active ? palette.primarySoftBg : 'rgba(255,255,255,0.04)',
                            borderColor: active ? palette.primaryCss : 'rgba(255,255,255,0.12)',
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
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-mono uppercase tracking-widest text-white/48">
                      {t('edgeMode.presetsLabel')}
                    </span>
                    <span
                      aria-hidden="true"
                      className="w-8 h-1.5 rounded-full"
                      style={{ backgroundImage: palette.playGradientCss }}
                    />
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
                              ? `0 0 0 2px #08080c, 0 0 0 4px ${preset.hex}, 0 0 10px ${preset.hex}`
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

                {/* Intensity Slider */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs font-mono uppercase tracking-widest text-white/48">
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
                    style={{ accentColor: palette.primaryCss }}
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
                        style={{
                          color: edgeAndroidLockscreen ? palette.primaryCss : 'rgba(255,255,255,0.5)',
                        }}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-white/90 leading-snug">
                          {t('edgeMode.androidLockscreenTitle')}
                        </div>
                        <div className="text-xs text-white/45 leading-snug mt-0.5">
                          {t('edgeMode.androidLockscreenDesc')}
                        </div>
                      </div>
                    </div>
                    <span
                      className="w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 flex items-center"
                      style={{
                        backgroundColor: edgeAndroidLockscreen
                          ? palette.primaryCss
                          : 'rgba(255,255,255,0.16)',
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
            className="relative z-10 flex-1 flex flex-col items-center justify-center text-center gap-6 max-w-[18.5rem] w-full mx-auto transition-transform duration-[1600ms] ease-in-out"
            style={{ transform: `translate3d(${shiftX}px, ${shiftY}px, 0)` }}
          >
            <EdgeClock />

            {currentTrack ? (
              <div className="flex flex-col items-center gap-3.5 w-full">
                {/* Compact Cover with restrained CSS-variable bass-reactive radial glow */}
                <div className="relative flex items-center justify-center">
                  <div
                    aria-hidden="true"
                    data-edge-cover-glow="true"
                    className="pointer-events-none absolute -inset-8 rounded-full will-change-transform"
                    style={{
                      background: palette.coverGlowCss,
                      opacity: 'calc(0.14 + var(--edge-bass, 0) * 0.34)',
                      transform:
                        'scale3d(calc(0.92 + var(--edge-bass, 0) * 0.24), calc(0.92 + var(--edge-bass, 0) * 0.24), 1)',
                    }}
                  />
                  <CoverArt
                    seed={currentTrack.coverSeed}
                    coverUrl={currentTrack.coverUrl}
                    coverFallbacks={currentTrack.coverFallbacks}
                    size={78}
                    className="relative z-10 rounded-xl opacity-88 border border-white/14 shrink-0"
                  />
                </div>
                <div className="w-full px-1 space-y-0.5">
                  <h2 className="font-display text-lg font-semibold text-white/90 leading-snug line-clamp-2">
                    {currentTrack.title}
                  </h2>
                  <p className="text-xs text-white/48 truncate">{currentTrack.artist}</p>
                </div>
                <EdgeProgressBar
                  duration={duration}
                  gradientCss={palette.playGradientCss}
                  glowColorCss={palette.primaryCss}
                />
              </div>
            ) : (
              <div className="space-y-1 px-2">
                <p className="font-display text-base font-medium text-white/62">
                  {t('edgeMode.noTrackTitle')}
                </p>
                <p className="text-xs font-mono text-white/32">{t('edgeMode.noTrackDesc')}</p>
              </div>
            )}

            {/* Controls: Prev, Play/Pause, Next, Like */}
            <div className="flex items-center justify-center gap-4 pt-1">
              <button
                type="button"
                onClick={() => playPrevious()}
                aria-label={t('player.previous')}
                title={t('player.previous')}
                className="w-12 h-12 rounded-full bg-white/[0.04] hover:bg-white/[0.1] active:scale-95 border border-white/13 flex items-center justify-center text-white/78 hover:text-white transition-all"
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
                  backgroundImage: palette.playGradientCss,
                  color: palette.playFgCss,
                  boxShadow: palette.playShadowCss,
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
                className="w-12 h-12 rounded-full bg-white/[0.04] hover:bg-white/[0.1] active:scale-95 border border-white/13 flex items-center justify-center text-white/78 hover:text-white transition-all"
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
                  backgroundColor: isLiked ? palette.primarySoftBg : 'rgba(255,255,255,0.04)',
                  borderColor: isLiked ? palette.primaryCss : 'rgba(255,255,255,0.13)',
                  color: isLiked ? palette.primaryCss : 'rgba(255,255,255,0.68)',
                }}
              >
                <Heart className={`w-5 h-5 ${isLiked ? 'fill-current' : ''}`} />
              </button>
            </div>
          </div>

          {/* Subtle Bottom Swipe-Up Exit Hint */}
          <div className="relative z-10 flex flex-col items-center gap-0.5 text-white/20 shrink-0 pointer-events-none">
            <ChevronUp className="w-3 h-3 opacity-75" />
            <span className="font-mono text-xs tracking-[0.24em] uppercase">
              {t('edgeMode.swipeUpExit')}
            </span>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default EdgeModeOverlay;
