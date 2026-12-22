'use client';

import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  X,
  Download,
  Copy,
  Check,
  Smartphone,
  Square,
  Sparkles,
  Loader2,
  Crown,
  Lock,
} from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { useMonolithStore, TrackItem, hasSupporterPerks } from '@/lib/store';
import { fetchTrackLyrics } from '@/lib/lyricsProvider';
import { useTranslation } from '@/lib/i18n';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { buildCoverCascade, isYoutubeHighResProbeUrl } from '@/lib/coverArt';

type CardFormat = 'square' | 'story';
type CardFrameStyle = 'classic' | 'founder-gold' | 'obsidian-foil';

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6);
  const r = Number.parseInt(full.slice(0, 2), 16) || 255;
  const g = Number.parseInt(full.slice(2, 4), 16) || 255;
  const b = Number.parseInt(full.slice(4, 6), 16) || 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function getContrastTextHex(hex: string): string {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6);
  const r = Number.parseInt(full.slice(0, 2), 16) || 255;
  const g = Number.parseInt(full.slice(2, 4), 16) || 255;
  const b = Number.parseInt(full.slice(4, 6), 16) || 255;
  return r * 0.299 + g * 0.587 + b * 0.114 > 145 ? '#000000' : '#ffffff';
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = words[0];

  for (let i = 1; i < words.length; i++) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
      if (lines.length >= maxLines) break;
    }
  }
  if (lines.length < maxLines && current) {
    lines.push(current);
  }

  if (lines.length === maxLines) {
    let last = lines[maxLines - 1];
    while (ctx.measureText(`${last}…`).width > maxWidth && last.length > 3) {
      last = last.slice(0, -1);
    }
    if (words.join(' ').length > lines.join(' ').length) {
      lines[maxLines - 1] = `${last.trimEnd()}…`;
    }
  }
  return lines;
}

function drawProceduralCoverFallback(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  seed: number,
  accent: string
) {
  const grad = ctx.createLinearGradient(x, y, x + size, y + size);
  grad.addColorStop(0, '#141418');
  grad.addColorStop(0.55, '#09090b');
  grad.addColorStop(1, hexToRgba(accent, 0.25));
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, size, size);

  ctx.save();
  ctx.strokeStyle = hexToRgba(accent, 0.35);
  ctx.lineWidth = 3;
  const cx = x + size * 0.5;
  const cy = y + size * 0.5;
  for (let i = 1; i <= 4; i++) {
    ctx.beginPath();
    ctx.arc(cx, cy, size * (0.11 * i + ((seed % 7) * 0.008)), 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.06, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function loadCorsSafeImage(url?: string): Promise<HTMLImageElement | null> {
  if (!url) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timeout = setTimeout(() => resolve(null), 3500);
    img.onload = () => {
      clearTimeout(timeout);
      if (isYoutubeHighResProbeUrl(url) && img.naturalWidth <= 120) {
        resolve(null);
        return;
      }
      try {
        // Test whether CORS permits canvas pixel export cleanly
        const testCanvas = document.createElement('canvas');
        testCanvas.width = 4;
        testCanvas.height = 4;
        const tctx = testCanvas.getContext('2d');
        if (tctx) {
          tctx.drawImage(img, 0, 0, 4, 4);
          testCanvas.toDataURL('image/png');
        }
        resolve(img);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => {
      clearTimeout(timeout);
      resolve(null);
    };
    img.src = url;
  });
}

export const ShareCardModal: React.FC = () => {
  const { isShareCardModalOpen, currentTrack } = useMonolithStore(
    useShallow((s) => ({
      isShareCardModalOpen: s.isShareCardModalOpen,
      currentTrack: s.currentTrack,
    }))
  );

  return (
    <AnimatePresence>
      {isShareCardModalOpen && currentTrack && (
        <ShareCardModalContent key={currentTrack.id} currentTrack={currentTrack} />
      )}
    </AnimatePresence>
  );
};

const ShareCardModalContent: React.FC<{ currentTrack: TrackItem }> = ({ currentTrack }) => {
  const { t } = useTranslation();
  const {
    setShareCardModalOpen,
    shareCardLinesSnapshot,
    themeConfig,
    dynamicCoverColors,
    isMonochromeCover,
    supporterTier,
    setSupportModalOpen,
  } = useMonolithStore(
    useShallow((s) => ({
      setShareCardModalOpen: s.setShareCardModalOpen,
      shareCardLinesSnapshot: s.shareCardLinesSnapshot,
      themeConfig: s.themeConfig,
      dynamicCoverColors: s.dynamicCoverColors,
      isMonochromeCover: s.isMonochromeCover,
      supporterTier: s.supporterTier,
      setSupportModalOpen: s.setSupportModalOpen,
    }))
  );

  const isShareCardModalOpen = true;
  const canUseSupporterStyles = hasSupporterPerks(supporterTier);
  const [format, setFormat] = useState<CardFormat>('square');
  const [frameStyle, setFrameStyle] = useState<CardFrameStyle>('classic');
  const [availableLines, setAvailableLines] = useState<string[]>([]);
  const [selectedIndices, setSelectedIndices] = useState<number[]>([]);
  const [lyricsLoadedKey, setLyricsLoadedKey] = useState<string | null>(null);
  const [monochromeArt, setMonochromeArt] = useState(isMonochromeCover);
  const [loadedCoverImg, setLoadedCoverImg] = useState<HTMLImageElement | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);

  const lyricsRequestKey = `${currentTrack.id}:${shareCardLinesSnapshot?.join('\n') || ''}`;
  const isLoadingLyrics = lyricsLoadedKey !== lyricsRequestKey;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const accentColor = useMemo(() => {
    return (
      (themeConfig.adaptiveCover && dynamicCoverColors?.accent) ||
      themeConfig.accent ||
      '#ffffff'
    );
  }, [themeConfig.adaptiveCover, themeConfig.accent, dynamicCoverColors?.accent]);

  const bgBaseColor = themeConfig.bgBase || '#040406';
  const bgSurfaceColor = themeConfig.bgSurface || '#0c0d10';

  // Load CORS-safe cover art image whenever track changes while modal open
  useEffect(() => {
    let cancelled = false;
    const candidates = buildCoverCascade(
      currentTrack.coverUrl,
      currentTrack.coverFallbacks,
      'xl'
    );

    async function resolveImage() {
      for (const candidate of candidates) {
        const img = await loadCorsSafeImage(candidate);
        if (cancelled) return;
        if (img) {
          setLoadedCoverImg(img);
          return;
        }
      }
      if (!cancelled) setLoadedCoverImg(null);
    }

    void resolveImage();
    return () => {
      cancelled = true;
    };
  }, [currentTrack]);

  // Load lyrics lines from cache / LRCLIB when modal opens
  useEffect(() => {
    let cancelled = false;

    async function loadLines() {
      let extracted: string[] = [];

      if (currentTrack.syncedLyrics && currentTrack.syncedLyrics.length > 0) {
        extracted = currentTrack.syncedLyrics
          .map((l) => l.text.trim())
          .filter(Boolean);
      } else if (currentTrack.plainLyrics) {
        extracted = currentTrack.plainLyrics
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
      } else {
        try {
          const res = await fetchTrackLyrics(currentTrack);
          if (!cancelled && res.success) {
            if (res.syncedLyrics && res.syncedLyrics.length > 0) {
              extracted = res.syncedLyrics.map((l) => l.text.trim()).filter(Boolean);
            } else if (res.plainLyrics) {
              extracted = res.plainLyrics
                .split(/\r?\n/)
                .map((s) => s.trim())
                .filter(Boolean);
            }
          }
        } catch {}
      }

      if (cancelled) return;

      if (extracted.length === 0 && shareCardLinesSnapshot?.length) {
        extracted = shareCardLinesSnapshot.filter((l) => l.trim().length > 0);
      }

      setAvailableLines(extracted.slice(0, 180));

      // Pre-select snapshot lines passed from LiveLyrics, or first 2 lines
      if (shareCardLinesSnapshot && shareCardLinesSnapshot.length > 0 && extracted.length > 0) {
        const picked: number[] = [];
        for (const snapLine of shareCardLinesSnapshot.slice(0, 4)) {
          const matchIdx = extracted.findIndex(
            (line, i) => !picked.includes(i) && line === snapLine
          );
          if (matchIdx >= 0) picked.push(matchIdx);
        }
        setSelectedIndices(
          picked.length > 0
            ? picked
            : extracted.slice(0, Math.min(2, extracted.length)).map((_, i) => i)
        );
      } else if (extracted.length > 0) {
        setSelectedIndices(extracted.length >= 2 ? [0, 1] : [0]);
      } else {
        setSelectedIndices([]);
      }

      setLyricsLoadedKey(lyricsRequestKey);
    }

    void loadLines();
    return () => {
      cancelled = true;
    };
  }, [currentTrack, shareCardLinesSnapshot, lyricsRequestKey]);

  const toggleLineSelection = (index: number) => {
    setSelectedIndices((prev) => {
      if (prev.includes(index)) {
        return prev.filter((i) => i !== index);
      }
      if (prev.length >= 4) {
        return [...prev.slice(1), index].sort((a, b) => a - b);
      }
      return [...prev, index].sort((a, b) => a - b);
    });
  };

  const selectedQuotes = useMemo(() => {
    return [...selectedIndices]
      .sort((a, b) => a - b)
      .map((i) => availableLines[i])
      .filter((l): l is string => Boolean(l));
  }, [selectedIndices, availableLines]);

  // Draw PNG card directly onto high-DPI HTMLCanvas
  const renderCard = useCallback(
    (track: TrackItem) => {
      const canvas = canvasRef.current;
      if (!canvas) return;

      const W = 1080;
      const H = format === 'story' ? 1920 : 1080;
      if (canvas.width !== W) canvas.width = W;
      if (canvas.height !== H) canvas.height = H;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.clearRect(0, 0, W, H);

      // 1. Deep Ambient Backdrop
      const bgGrad = ctx.createLinearGradient(0, 0, W, H);
      bgGrad.addColorStop(0, bgBaseColor);
      bgGrad.addColorStop(0.5, bgSurfaceColor);
      bgGrad.addColorStop(1, '#020203');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, W, H);

      // Optional blurred cover art backdrop
      if (loadedCoverImg) {
        ctx.save();
        ctx.globalAlpha = 0.24;
        ctx.filter = `blur(64px) ${monochromeArt ? 'grayscale(100%)' : 'saturate(130%)'}`;
        const scale = Math.max(W / loadedCoverImg.width, H / loadedCoverImg.height) * 1.15;
        const dw = loadedCoverImg.width * scale;
        const dh = loadedCoverImg.height * scale;
        ctx.drawImage(loadedCoverImg, (W - dw) / 2, (H - dh) / 2, dw, dh);
        ctx.restore();
      }

      // Dark vignette + Theme Studio Accent Glow
      const glow = ctx.createRadialGradient(W * 0.5, H * 0.3, 40, W * 0.5, H * 0.45, W * 0.85);
      glow.addColorStop(0, hexToRgba(accentColor, 0.24));
      glow.addColorStop(0.55, 'rgba(0,0,0,0.52)');
      glow.addColorStop(1, 'rgba(0,0,0,0.88)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);

      // Outer Frame Container
      const pad = 56;
      const innerW = W - pad * 2;
      const innerH = H - pad * 2;
      ctx.save();
      drawRoundedRectPath(ctx, pad, pad, innerW, innerH, 42);
      if (frameStyle === 'obsidian-foil') {
        const foilGrad = ctx.createLinearGradient(pad, pad, pad + innerW, pad + innerH);
        foilGrad.addColorStop(0, 'rgba(34, 38, 48, 0.86)');
        foilGrad.addColorStop(0.35, 'rgba(14, 16, 22, 0.82)');
        foilGrad.addColorStop(0.55, 'rgba(72, 78, 94, 0.72)');
        foilGrad.addColorStop(0.75, 'rgba(12, 13, 18, 0.86)');
        foilGrad.addColorStop(1, 'rgba(38, 42, 54, 0.88)');
        ctx.fillStyle = foilGrad;
        ctx.fill();
        const foilStroke = ctx.createLinearGradient(pad, pad, pad + innerW, pad + innerH);
        foilStroke.addColorStop(0, 'rgba(226, 232, 240, 0.65)');
        foilStroke.addColorStop(0.5, 'rgba(148, 163, 184, 0.25)');
        foilStroke.addColorStop(1, 'rgba(248, 250, 252, 0.7)');
        ctx.lineWidth = 3;
        ctx.strokeStyle = foilStroke;
        ctx.stroke();
      } else if (frameStyle === 'founder-gold') {
        const goldBg = ctx.createLinearGradient(pad, pad, pad + innerW, pad + innerH);
        goldBg.addColorStop(0, 'rgba(26, 20, 10, 0.82)');
        goldBg.addColorStop(0.5, 'rgba(10, 10, 12, 0.82)');
        goldBg.addColorStop(1, 'rgba(30, 21, 8, 0.86)');
        ctx.fillStyle = goldBg;
        ctx.fill();
        const goldStroke = ctx.createLinearGradient(pad, pad, pad + innerW, pad + innerH);
        goldStroke.addColorStop(0, '#fde047');
        goldStroke.addColorStop(0.5, '#f59e0b');
        goldStroke.addColorStop(1, '#fbbf24');
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = goldStroke;
        ctx.stroke();
      } else {
        ctx.fillStyle = 'rgba(10, 10, 14, 0.68)';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = hexToRgba(accentColor, 0.28);
        ctx.stroke();
      }
      ctx.restore();

      // Supporter / Founder Corner Pill inside Founder Gold or Obsidian Foil frame
      if (frameStyle === 'founder-gold' || frameStyle === 'obsidian-foil') {
        const badgeText =
          supporterTier === 'founder' ? 'ECHOLITH FOUNDER' : 'ECHOLITH SUPPORTER';
        ctx.save();
        ctx.font = '700 20px monospace';
        const textW = ctx.measureText(badgeText).width;
        const bw = textW + 40;
        const bh = 42;
        const bx = W - pad - 36 - bw;
        const by = pad + 34;
        drawRoundedRectPath(ctx, bx, by, bw, bh, 21);
        if (frameStyle === 'founder-gold') {
          const pillGrad = ctx.createLinearGradient(bx, by, bx + bw, by);
          pillGrad.addColorStop(0, 'rgba(245, 158, 11, 0.28)');
          pillGrad.addColorStop(1, 'rgba(253, 224, 71, 0.22)');
          ctx.fillStyle = pillGrad;
          ctx.fill();
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = 'rgba(251, 191, 36, 0.75)';
          ctx.stroke();
          ctx.fillStyle = '#fde68a';
        } else {
          ctx.fillStyle = 'rgba(226, 232, 240, 0.14)';
          ctx.fill();
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = 'rgba(226, 232, 240, 0.45)';
          ctx.stroke();
          ctx.fillStyle = '#e2e8f0';
        }
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, bx + bw / 2, by + bh / 2 + 1);
        ctx.restore();
      }

      const drawArtwork = (ax: number, ay: number, aSize: number, radius: number) => {
        ctx.save();
        ctx.shadowColor = hexToRgba(accentColor, 0.32);
        ctx.shadowBlur = 42;
        ctx.shadowOffsetY = 16;
        drawRoundedRectPath(ctx, ax, ay, aSize, aSize, radius);
        ctx.fillStyle = '#09090b';
        ctx.fill();
        ctx.restore();

        ctx.save();
        drawRoundedRectPath(ctx, ax, ay, aSize, aSize, radius);
        ctx.clip();
        if (loadedCoverImg) {
          if (monochromeArt) {
            ctx.filter = 'grayscale(100%) contrast(1.08)';
          }
          const imgRatio = loadedCoverImg.width / loadedCoverImg.height;
          let sx = 0,
            sy = 0,
            sw = loadedCoverImg.width,
            sh = loadedCoverImg.height;
          if (imgRatio > 1) {
            sw = loadedCoverImg.height;
            sx = (loadedCoverImg.width - sw) / 2;
          } else if (imgRatio < 1) {
            sh = loadedCoverImg.width;
            sy = (loadedCoverImg.height - sh) / 2;
          }
          ctx.drawImage(loadedCoverImg, sx, sy, sw, sh, ax, ay, aSize, aSize);
        } else {
          drawProceduralCoverFallback(ctx, ax, ay, aSize, track.coverSeed || 7, accentColor);
        }
        ctx.restore();

        ctx.save();
        drawRoundedRectPath(ctx, ax, ay, aSize, aSize, radius);
        ctx.lineWidth = 2;
        ctx.strokeStyle = 'rgba(255,255,255,0.16)';
        ctx.stroke();
        ctx.restore();
      };

      const hasQuotes = selectedQuotes.length > 0;
      const contentPad = pad + 56;
      const contentW = W - contentPad * 2;

      if (format === 'story') {
        // Vertical 9:16 Layout
        const coverSize = hasQuotes ? 520 : 640;
        const coverX = (W - coverSize) / 2;
        const coverY = hasQuotes ? pad + 110 : pad + 260;
        drawArtwork(coverX, coverY, coverSize, 32);

        // Title & Artist
        const metaTop = coverY + coverSize + 64;
        ctx.save();
        ctx.textAlign = 'center';
        ctx.fillStyle = '#ffffff';
        ctx.font = '800 50px Inter, system-ui, sans-serif';
        const titleLines = wrapTextLines(ctx, track.title, contentW, 2);
        titleLines.forEach((line, i) => {
          ctx.fillText(line, W / 2, metaTop + i * 62);
        });

        const artistY = metaTop + titleLines.length * 62 + 12;
        ctx.fillStyle = 'rgba(255,255,255,0.68)';
        ctx.font = '600 32px Inter, system-ui, sans-serif';
        const artistLine = wrapTextLines(ctx, track.artist, contentW, 1)[0] || '';
        ctx.fillText(artistLine, W / 2, artistY);

        // Quote Box
        if (hasQuotes) {
          const quoteTop = artistY + 72;
          const quoteBoxH = H - pad - 150 - quoteTop;
          drawRoundedRectPath(ctx, contentPad, quoteTop, contentW, Math.max(240, quoteBoxH), 28);
          ctx.fillStyle = 'rgba(255,255,255,0.035)';
          ctx.fill();
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = 'rgba(255,255,255,0.08)';
          ctx.stroke();

          // Left Accent Bar
          ctx.fillStyle = accentColor;
          drawRoundedRectPath(ctx, contentPad + 28, quoteTop + 36, 8, Math.max(120, quoteBoxH - 72), 4);
          ctx.fill();

          ctx.textAlign = 'left';
          ctx.fillStyle = '#ffffff';
          const fontSize = selectedQuotes.length >= 3 ? 40 : 46;
          const lineStep = selectedQuotes.length >= 3 ? 56 : 64;
          ctx.font = `700 ${fontSize}px Inter, system-ui, sans-serif`;

          let cursorY = quoteTop + 78;
          const maxQuoteTextW = contentW - 96;
          for (const qLine of selectedQuotes) {
            const wrapped = wrapTextLines(ctx, qLine, maxQuoteTextW, 3);
            for (const wl of wrapped) {
              if (cursorY > quoteTop + quoteBoxH - 40) break;
              ctx.fillText(wl, contentPad + 64, cursorY);
              cursorY += lineStep;
            }
            cursorY += 16;
          }
        }
        ctx.restore();
      } else if (hasQuotes) {
        // Square 1:1 with Header Cover + Quote Body
        const artSize = 210;
        drawArtwork(contentPad, pad + 64, artSize, 24);

        const metaX = contentPad + artSize + 36;
        const metaW = contentW - artSize - 36;
        ctx.save();
        ctx.textAlign = 'left';
        ctx.fillStyle = accentColor;
        ctx.font = '700 21px "JetBrains Mono", monospace';
        const srcBadge =
          track.source === 'youtube'
            ? 'YT STREAM'
            : track.source === 'soundcloud'
            ? 'SOUNDCLOUD'
            : track.source === 'audius'
            ? 'AUDIUS'
            : 'ECHOLITH VAULT';
        ctx.fillText(srcBadge, metaX, pad + 106);

        ctx.fillStyle = '#ffffff';
        ctx.font = '800 42px Inter, system-ui, sans-serif';
        const titleLines = wrapTextLines(ctx, track.title, metaW, 2);
        titleLines.forEach((line, i) => {
          ctx.fillText(line, metaX, pad + 162 + i * 52);
        });

        ctx.fillStyle = 'rgba(255,255,255,0.68)';
        ctx.font = '600 28px Inter, system-ui, sans-serif';
        const artistLine = wrapTextLines(ctx, track.artist, metaW, 1)[0] || '';
        ctx.fillText(artistLine, metaX, pad + 162 + titleLines.length * 52 + 8);

        // Quote Box
        const quoteTop = pad + 64 + artSize + 44;
        const quoteBoxH = H - pad - 140 - quoteTop;
        drawRoundedRectPath(ctx, contentPad, quoteTop, contentW, quoteBoxH, 28);
        ctx.fillStyle = 'rgba(255,255,255,0.035)';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = 'rgba(255,255,255,0.08)';
        ctx.stroke();

        ctx.fillStyle = accentColor;
        drawRoundedRectPath(ctx, contentPad + 26, quoteTop + 32, 7, quoteBoxH - 64, 4);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        const fontSize = selectedQuotes.length >= 3 ? 36 : 42;
        const lineStep = selectedQuotes.length >= 3 ? 50 : 58;
        ctx.font = `700 ${fontSize}px Inter, system-ui, sans-serif`;

        let cursorY = quoteTop + 74;
        const maxQuoteTextW = contentW - 88;
        for (const qLine of selectedQuotes) {
          const wrapped = wrapTextLines(ctx, qLine, maxQuoteTextW, 2);
          for (const wl of wrapped) {
            if (cursorY > quoteTop + quoteBoxH - 36) break;
            ctx.fillText(wl, contentPad + 60, cursorY);
            cursorY += lineStep;
          }
          cursorY += 12;
        }
        ctx.restore();
      } else {
        // Square 1:1 Cover + Metadata Card (no lyrics)
        const coverSize = 480;
        const coverX = (W - coverSize) / 2;
        const coverY = pad + 88;
        drawArtwork(coverX, coverY, coverSize, 30);

        ctx.save();
        ctx.textAlign = 'center';
        ctx.fillStyle = '#ffffff';
        ctx.font = '800 46px Inter, system-ui, sans-serif';
        const titleLines = wrapTextLines(ctx, track.title, contentW, 2);
        titleLines.forEach((line, i) => {
          ctx.fillText(line, W / 2, coverY + coverSize + 68 + i * 56);
        });

        ctx.fillStyle = 'rgba(255,255,255,0.68)';
        ctx.font = '600 30px Inter, system-ui, sans-serif';
        const artistLine = wrapTextLines(ctx, track.artist, contentW, 1)[0] || '';
        ctx.fillText(artistLine, W / 2, coverY + coverSize + 68 + titleLines.length * 56 + 12);
        ctx.restore();
      }

      // Bottom Watermark Footer
      const footerY = H - pad - 56;
      ctx.save();
      drawRoundedRectPath(ctx, contentPad, footerY - 30, 38, 38, 8);
      ctx.fillStyle = accentColor;
      ctx.fill();

      ctx.fillStyle = getContrastTextHex(accentColor);
      ctx.save();
      const markScale = 34 / 512;
      ctx.translate(contentPad + 2, footerY - 28);
      ctx.scale(markScale, markScale);
      const brandRects: ReadonlyArray<readonly [number, number, number, number]> = [
        [116, 100, 76, 312],
        [192, 100, 96, 14],
        [192, 121, 132, 14],
        [192, 142, 168, 14],
        [192, 163, 204, 14],
        [192, 217, 96, 14],
        [192, 238, 132, 14],
        [192, 259, 168, 14],
        [192, 280, 204, 14],
        [192, 335, 96, 14],
        [192, 356, 132, 14],
        [192, 377, 168, 14],
        [192, 398, 204, 14],
      ];
      for (const [rx, ry, rw, rh] of brandRects) {
        ctx.fillRect(rx, ry, rw, rh);
      }
      ctx.restore();

      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.font = '800 22px "JetBrains Mono", monospace';
      ctx.fillText('ECHOLITH // AUDIO LAB', contentPad + 54, footerY - 4);

      // Subtle decorative spectrum bars on bottom right
      const barHeights = [14, 26, 18, 30, 22, 12];
      barHeights.forEach((bh, idx) => {
        ctx.fillStyle = idx % 2 === 0 ? accentColor : 'rgba(255,255,255,0.35)';
        const bx = W - contentPad - (barHeights.length - idx) * 12;
        ctx.fillRect(bx, footerY - 4 - bh, 6, bh);
      });
      ctx.restore();
    },
    [
      format,
      frameStyle,
      supporterTier,
      loadedCoverImg,
      monochromeArt,
      selectedQuotes,
      accentColor,
      bgBaseColor,
      bgSurfaceColor,
    ]
  );

  useEffect(() => {
    if (!isShareCardModalOpen || !currentTrack) return;
    renderCard(currentTrack);
  }, [isShareCardModalOpen, currentTrack, renderCard]);

  const exportBlob = (): Promise<Blob | null> => {
    return new Promise((resolve) => {
      const canvas = canvasRef.current;
      if (!canvas) {
        resolve(null);
        return;
      }
      try {
        canvas.toBlob((b) => resolve(b), 'image/png');
      } catch {
        resolve(null);
      }
    });
  };

  const buildExportFileName = () => {
    const slug =
      (currentTrack?.title || 'echolith-track')
        .toLowerCase()
        .replace(/[^a-z0-9]+/gi, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'track';
    return `${slug}-echolith-${format}.png`;
  };

  const showTransientFeedback = (msg: string, ms = 2400) => {
    setCopyFeedback(msg);
    setTimeout(() => setCopyFeedback(null), ms);
  };

  const blobToBase64 = (blob: Blob): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const res = typeof reader.result === 'string' ? reader.result : '';
        const commaIdx = res.indexOf(',');
        if (commaIdx === -1) {
          reject(new Error('Failed to encode PNG as base64'));
          return;
        }
        resolve(res.slice(commaIdx + 1));
      };
      reader.onerror = () => reject(reader.error || new Error('FileReader failed'));
      reader.readAsDataURL(blob);
    });
  };

  const isShareCancelError = (err: unknown): boolean => {
    if (!err) return false;
    const name =
      typeof (err as { name?: unknown }).name === 'string' ? (err as { name: string }).name : '';
    const msg =
      typeof (err as { message?: unknown }).message === 'string'
        ? (err as { message: string }).message.toLowerCase()
        : '';
    return name === 'AbortError' || msg.includes('cancel') || msg.includes('abort');
  };

  const isMobileWebBrowser = (): boolean => {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua)) {
      return true;
    }
    return Boolean(window.matchMedia?.('(pointer: coarse)')?.matches && window.innerWidth < 1024);
  };

  const triggerDownload = (blob: Blob, fileName = buildExportFileName()) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const shareImageViaSystemSheet = async (
    blob: Blob
  ): Promise<'shared' | 'canceled' | 'unsupported'> => {
    const fileName = buildExportFileName();
    const shareTitle = currentTrack
      ? `${currentTrack.title} - ${currentTrack.artist}`
      : 'ECHOLITH Share Card';

    if (Capacitor.isNativePlatform()) {
      const base64Data = await blobToBase64(blob);
      const written = await Filesystem.writeFile({
        path: fileName,
        data: base64Data,
        directory: Directory.Cache,
      });
      const fileUri =
        written?.uri ||
        (
          await Filesystem.getUri({
            path: fileName,
            directory: Directory.Cache,
          })
        ).uri;

      try {
        await Share.share({
          title: shareTitle,
          url: fileUri,
          dialogTitle: t('shareCard.shareDialogTitle'),
        });
        return 'shared';
      } catch (err) {
        if (isShareCancelError(err)) return 'canceled';
        throw err;
      }
    }

    if (
      typeof navigator !== 'undefined' &&
      typeof File !== 'undefined' &&
      typeof navigator.share === 'function'
    ) {
      const pngFile = new File([blob], fileName, { type: 'image/png' });
      if (navigator.canShare?.({ files: [pngFile] })) {
        try {
          await navigator.share({
            files: [pngFile],
            title: shareTitle,
          });
          return 'shared';
        } catch (err) {
          if (isShareCancelError(err)) return 'canceled';
          throw err;
        }
      }
    }

    return 'unsupported';
  };

  const handleDownloadPng = async () => {
    setIsExporting(true);
    try {
      const blob = await exportBlob();
      if (!blob) return;

      if (Capacitor.isNativePlatform()) {
        try {
          const outcome = await shareImageViaSystemSheet(blob);
          if (outcome === 'shared') {
            showTransientFeedback(t('shareCard.feedbackShareOpened'));
          }
        } catch {
          showTransientFeedback(t('shareCard.feedbackExportFailed'), 2600);
        }
        return;
      }

      if (isMobileWebBrowser()) {
        try {
          const outcome = await shareImageViaSystemSheet(blob);
          if (outcome === 'shared') {
            showTransientFeedback(t('shareCard.feedbackShareOpened'));
            return;
          }
          if (outcome === 'canceled') {
            return;
          }
        } catch {
          showTransientFeedback(t('shareCard.feedbackShareUnavailableDownload'), 2600);
        }
      }

      triggerDownload(blob);
      showTransientFeedback(t('shareCard.feedbackPngDownloaded'), 2200);
    } finally {
      setIsExporting(false);
    }
  };

  const handleCopyImage = async () => {
    setIsExporting(true);
    try {
      const blob = await exportBlob();
      if (!blob) return;

      if (
        !Capacitor.isNativePlatform() &&
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof ClipboardItem !== 'undefined'
      ) {
        try {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
          showTransientFeedback(t('shareCard.feedbackImageCopied'), 2400);
          return;
        } catch {
          // Clipboard API blocked on mobile/WebView: fall back to native/Web Share sheet
        }
      }

      try {
        const outcome = await shareImageViaSystemSheet(blob);
        if (outcome === 'shared') {
          showTransientFeedback(t('shareCard.feedbackShareOpened'), 2400);
          return;
        }
        if (outcome === 'canceled') {
          return;
        }
      } catch {
        showTransientFeedback(t('shareCard.feedbackShareFailedTryDownload'), 2800);
        return;
      }

      showTransientFeedback(t('shareCard.feedbackClipboardBlocked'), 2800);
    } finally {
      setIsExporting(false);
    }
  };

  return (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => setShareCardModalOpen(false)}
          style={{
            backdropFilter: 'blur(min(var(--glass-blur, 8px), 8px))',
            WebkitBackdropFilter: 'blur(min(var(--glass-blur, 8px), 8px))',
          }}
          className="fixed inset-0 z-[75] flex items-end sm:items-center justify-center p-2 sm:p-5 bg-black/75"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-4xl max-h-[92dvh] overflow-y-auto rounded-[var(--radius-lg)] glass-panel border-[var(--border-active)] shadow-2xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:p-6 flex flex-col gap-4 sm:gap-5"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-[var(--border-subtle)] shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-[var(--radius-md)] bg-[var(--accent)]/15 border border-[var(--accent)]/40 flex items-center justify-center text-[var(--accent)] shrink-0">
                  <BrandLogo className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="font-display text-base font-bold text-white truncate">
                    {t('shareCard.title')}
                  </h2>
                  <p className="text-xs font-mono text-white/70 truncate">
                    {currentTrack.title} - {currentTrack.artist}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShareCardModalOpen(false)}
                className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/[0.08] transition-colors shrink-0"
                aria-label={t('shareCard.closeAria')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body Container: vertical stack on mobile (< md), 2-column grid on md+ */}
            <div className="flex flex-col md:grid md:grid-cols-2 gap-4 sm:gap-5 items-stretch md:items-start">
              {/* Left: Live High-Res Canvas Preview */}
              <div className="flex flex-col items-center gap-3 p-3.5 sm:p-4 rounded-[var(--radius-md)] bg-black/55 border border-[var(--border-subtle)] min-w-0">
                <div className="flex flex-wrap items-center justify-between w-full gap-2">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setFormat('square')}
                      className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs font-mono uppercase border transition-all ${
                        format === 'square'
                          ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] font-bold shadow-[var(--glow-shadow)]'
                          : 'bg-white/[0.04] text-white/60 border-[var(--border-subtle)] hover:text-white'
                      }`}
                    >
                      <Square className="w-3 h-3" />
                      <span>{t('shareCard.squareFormat')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setFormat('story')}
                      className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs font-mono uppercase border transition-all ${
                        format === 'story'
                          ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] font-bold shadow-[var(--glow-shadow)]'
                          : 'bg-white/[0.04] text-white/60 border-[var(--border-subtle)] hover:text-white'
                      }`}
                    >
                      <Smartphone className="w-3 h-3" />
                      <span>{t('shareCard.storyFormat')}</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setMonochromeArt((v) => !v)}
                    className={`px-2 py-1 rounded-[var(--radius-sm)] text-xs font-mono border transition-colors ${
                      monochromeArt
                        ? 'bg-white/15 text-white border-white/30'
                        : 'bg-white/[0.03] text-white/70 border-[var(--border-subtle)]'
                    }`}
                  >
                    {monochromeArt ? t('shareCard.noirArt') : t('shareCard.colorArt')}
                  </button>
                </div>

                {/* Exclusive Supporter Frame Style Selector */}
                <div className="flex flex-wrap items-center gap-1.5 w-full">
                  {(
                    [
                      { id: 'classic' as const, label: t('support.shareStyleClassic'), locked: false },
                      {
                        id: 'founder-gold' as const,
                        label: t('support.shareStyleFounderGold'),
                        locked: !canUseSupporterStyles,
                      },
                      {
                        id: 'obsidian-foil' as const,
                        label: t('support.shareStyleObsidianFoil'),
                        locked: !canUseSupporterStyles,
                      },
                    ]
                  ).map((st) => {
                    const active = frameStyle === st.id;
                    return (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => {
                          if (st.locked) {
                            setShareCardModalOpen(false);
                            setSupportModalOpen(true);
                            return;
                          }
                          setFrameStyle(st.id);
                        }}
                        className={`flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] text-xs font-mono border transition-all ${
                          active
                            ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] font-bold'
                            : st.locked
                            ? 'bg-amber-500/10 text-amber-200/80 border-amber-400/25 hover:border-amber-400/50'
                            : 'bg-white/[0.04] text-white/65 border-[var(--border-subtle)] hover:text-white'
                        }`}
                      >
                        {st.id !== 'classic' &&
                          (st.locked ? (
                            <Lock className="w-2.5 h-2.5" />
                          ) : (
                            <Crown className="w-2.5 h-2.5" />
                          ))}
                        <span>{st.label}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="w-full flex items-center justify-center py-1 sm:py-2">
                  <canvas
                    ref={canvasRef}
                    className={`rounded-xl shadow-2xl border border-white/[0.1] ${
                      format === 'story'
                        ? 'h-[280px] sm:h-[420px] w-auto aspect-[9/16]'
                        : 'w-full max-w-[260px] sm:max-w-[340px] aspect-square'
                    }`}
                  />
                </div>

                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 w-full">
                  <button
                    type="button"
                    onClick={handleDownloadPng}
                    disabled={isExporting}
                    className="flex-1 min-w-[130px] flex items-center justify-center gap-2 py-2.5 px-3 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] hover:opacity-95 transition-opacity disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{t('shareCard.downloadPng')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyImage}
                    disabled={isExporting}
                    className="flex-1 min-w-[130px] flex items-center justify-center gap-2 py-2.5 px-3 rounded-[var(--radius-md)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-xs font-mono text-white transition-all disabled:opacity-50"
                  >
                    {copyFeedback ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                        <span className="truncate">{copyFeedback}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{t('shareCard.copyImage')}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Right: Lyric Quote Selector */}
              <div className="flex flex-col gap-3 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-mono text-white/80">
                    <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span>{t('shareCard.selectLines', { count: selectedIndices.length })}</span>
                  </div>
                  {selectedIndices.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedIndices([])}
                      className="text-xs font-mono text-white/70 hover:text-white underline shrink-0"
                    >
                      {t('shareCard.coverOnly')}
                    </button>
                  )}
                </div>

                <div className="h-[240px] sm:h-[340px] md:h-[400px] overflow-y-auto rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] p-2.5 space-y-1.5 touch-pan-y">
                  {isLoadingLyrics ? (
                    <div className="flex flex-col items-center justify-center h-full gap-2 text-xs font-mono text-white/70">
                      <Loader2 className="w-5 h-5 animate-spin text-[var(--accent)]" />
                      <span>{t('shareCard.loadingLyrics')}</span>
                    </div>
                  ) : availableLines.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-full px-4 text-center space-y-2">
                      <p className="text-xs font-display font-bold text-white/75">
                        {t('shareCard.noLyricsTitle')}
                      </p>
                      <p className="text-xs font-mono text-white/65">
                        {t('shareCard.noLyricsDesc')}
                      </p>
                    </div>
                  ) : (
                    availableLines.map((line, idx) => {
                      const isPicked = selectedIndices.includes(idx);
                      return (
                        <button
                          key={`${idx}-${line.slice(0, 12)}`}
                          type="button"
                          onClick={() => toggleLineSelection(idx)}
                          className={`w-full text-left px-3 py-2 rounded-[var(--radius-sm)] text-xs font-sans transition-all border flex items-center justify-between gap-2 ${
                            isPicked
                              ? 'bg-[var(--accent)]/20 border-[var(--accent)] text-white font-semibold'
                              : 'bg-white/[0.02] border-transparent hover:bg-white/[0.06] text-white/65 hover:text-white'
                          }`}
                        >
                          <span className="leading-snug">{line}</span>
                          {isPicked && (
                            <span className="w-4 h-4 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold flex items-center justify-center shrink-0">
                              ✓
                            </span>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </motion.div>
        </motion.div>
  );
};

export default ShareCardModal;
