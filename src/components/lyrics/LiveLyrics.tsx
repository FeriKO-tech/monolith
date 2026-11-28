'use client';

import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  AlignLeft,
  Disc3,
  Loader2,
  Sparkles,
  Music2,
  Search,
  RefreshCw,
  X,
  ImageDown,
} from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import audioEngine from '@/lib/audioEngine';
import {
  fetchTrackLyrics,
  parseTrackLyricsQuery,
  SyncedLyricLine,
} from '@/lib/lyricsProvider';
import { useTranslation } from '@/lib/i18n';

interface LiveLyricsProps {
  compact?: boolean;
}

export const LiveLyrics: React.FC<LiveLyricsProps> = ({ compact = false }) => {
  const { currentTrack, currentTime, setCurrentTime, setShareCardModalOpen } = useMonolithStore(
    useShallow((s) => ({
      currentTrack: s.currentTrack,
      currentTime: s.currentTime,
      setCurrentTime: s.setCurrentTime,
      setShareCardModalOpen: s.setShareCardModalOpen,
    }))
  );
  const { t } = useTranslation();

  const [syncedLines, setSyncedLines] = useState<SyncedLyricLine[] | null>(null);
  const [plainLyrics, setPlainLyrics] = useState<string | null>(null);
  const [instrumental, setInstrumental] = useState(false);
  const [resolvedMeta, setResolvedMeta] = useState<{ artist?: string; title?: string } | null>(
    null
  );
  const [isLoading, setIsLoading] = useState(false);
  const [notFound, setNotFound] = useState(false);

  // Manual query refinement state
  const [showRefineForm, setShowRefineForm] = useState(false);
  const [customArtist, setCustomArtist] = useState('');
  const [customTitle, setCustomTitle] = useState('');

  const activeLineRef = useRef<HTMLButtonElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const manualScrollUntilRef = useRef<number>(0);
  const requestSeqRef = useRef<number>(0);

  const loadLyrics = async (opts?: {
    bypassCache?: boolean;
    artistOverride?: string;
    titleOverride?: string;
  }) => {
    if (!currentTrack) return;
    const seq = ++requestSeqRef.current;

    if (
      !opts?.bypassCache &&
      !opts?.artistOverride &&
      !opts?.titleOverride &&
      currentTrack.syncedLyrics &&
      currentTrack.syncedLyrics.length > 0
    ) {
      setSyncedLines(currentTrack.syncedLyrics);
      setPlainLyrics(currentTrack.plainLyrics || null);
      setInstrumental(false);
      setResolvedMeta({ artist: currentTrack.artist, title: currentTrack.title });
      setNotFound(false);
      setIsLoading(false);
      return;
    }

    if (
      !opts?.bypassCache &&
      !opts?.artistOverride &&
      !opts?.titleOverride &&
      currentTrack.plainLyrics
    ) {
      setSyncedLines(null);
      setPlainLyrics(currentTrack.plainLyrics);
      setInstrumental(false);
      setResolvedMeta({ artist: currentTrack.artist, title: currentTrack.title });
      setNotFound(false);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setNotFound(false);

    try {
      const result = await fetchTrackLyrics(currentTrack, {
        bypassCache: opts?.bypassCache,
        customArtist: opts?.artistOverride,
        customTitle: opts?.titleOverride,
      });

      if (seq !== requestSeqRef.current) return;

      if (!result.success) {
        setSyncedLines(null);
        setPlainLyrics(null);
        setInstrumental(false);
        setResolvedMeta(null);
        setNotFound(true);
      } else {
        setSyncedLines(result.syncedLyrics);
        setPlainLyrics(result.plainLyrics);
        setInstrumental(result.instrumental);
        setResolvedMeta({
          artist: result.resolvedArtist || currentTrack.artist,
          title: result.resolvedTitle || currentTrack.title,
        });
        setNotFound(false);
      }
    } catch {
      if (seq !== requestSeqRef.current) return;
      setSyncedLines(null);
      setPlainLyrics(null);
      setInstrumental(false);
      setNotFound(true);
    } finally {
      if (seq === requestSeqRef.current) {
        setIsLoading(false);
      }
    }
  };

  useEffect(() => {
    setShowRefineForm(false);
    setSyncedLines(null);
    setPlainLyrics(null);
    setInstrumental(false);
    setResolvedMeta(null);
    setNotFound(false);

    if (!currentTrack) return;

    const cleaned = parseTrackLyricsQuery(currentTrack.title, currentTrack.artist);
    setCustomArtist(cleaned.artist);
    setCustomTitle(cleaned.title);

    loadLyrics();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrack?.id]);

  // Determine current active synced line index
  const activeIndex = React.useMemo(() => {
    if (!syncedLines || syncedLines.length === 0) return -1;
    let found = -1;
    for (let i = 0; i < syncedLines.length; i++) {
      if (syncedLines[i].time <= currentTime + 0.18) {
        found = i;
      } else {
        break;
      }
    }
    return found;
  }, [syncedLines, currentTime]);

  // Smooth auto-scroll on active line change (paused briefly when user scrolls manually)
  useEffect(() => {
    if (activeIndex < 0 || !activeLineRef.current) return;
    if (Date.now() < manualScrollUntilRef.current) return;
    activeLineRef.current.scrollIntoView({
      behavior: 'smooth',
      block: 'center',
    });
  }, [activeIndex]);

  const handleSeekToLine = (time: number) => {
    if (!currentTrack) return;
    audioEngine.seek(time, currentTrack.buffer);
    setCurrentTime(time);
    manualScrollUntilRef.current = 0;
  };

  const handleRefineSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customTitle.trim() && !customArtist.trim()) return;
    loadLyrics({
      bypassCache: true,
      artistOverride: customArtist.trim(),
      titleOverride: customTitle.trim(),
    });
    setShowRefineForm(false);
  };

  if (!currentTrack) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center space-y-3 select-none">
        <div className="w-12 h-12 rounded-full bg-[var(--surface-2)] border border-[var(--border-subtle)] flex items-center justify-center text-white/30">
          <AlignLeft className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <p className="font-display font-bold text-sm text-white/80">
            {t('lyrics.noActiveStream')}
          </p>
          <p className="text-xs font-mono text-white/40">{t('lyrics.playAnyTrackHint')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full select-none">
      {/* Header Toolbar */}
      <div
        className={`${
          compact ? 'px-3 py-2.5' : 'px-4 py-3'
        } border-b border-[var(--border-subtle)] space-y-2 shrink-0`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-widest text-[var(--accent)]">
              <Sparkles className="w-3 h-3 shrink-0" />
              <span>
                {syncedLines
                  ? t('lyrics.syncedBadge')
                  : plainLyrics
                  ? t('lyrics.textLyricsBadge')
                  : t('lyrics.engineBadge')}
              </span>
            </div>
            <div className="text-xs font-semibold text-white truncate mt-0.5">
              {resolvedMeta?.title || currentTrack.title}
            </div>
            <div className="text-[11px] text-white/45 truncate">
              {resolvedMeta?.artist || currentTrack.artist}
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                const lines = syncedLines?.length
                  ? syncedLines.map((l) => l.text.trim()).filter(Boolean)
                  : plainLyrics
                  ? plainLyrics
                      .split(/\r?\n/)
                      .map((s) => s.trim())
                      .filter(Boolean)
                  : [];
                const preset =
                  syncedLines?.length && activeIndex >= 0
                    ? syncedLines
                        .slice(activeIndex, activeIndex + 2)
                        .map((l) => l.text.trim())
                        .filter(Boolean)
                    : lines.slice(0, 2);
                setShareCardModalOpen(true, preset.length > 0 ? preset : undefined);
              }}
              className="flex items-center gap-1 px-2 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)]/15 text-[var(--accent)] border border-[var(--border-active)] hover:bg-[var(--accent)] hover:text-[var(--accent-foreground)] text-[10px] font-mono font-semibold transition-colors"
              title={t('lyrics.shareQuoteTooltip')}
            >
              <ImageDown className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{t('lyrics.shareQuote')}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowRefineForm((v) => !v)}
              className={`p-1.5 rounded-[var(--radius-sm)] border text-xs transition-colors ${
                showRefineForm
                  ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)]'
                  : 'bg-[var(--surface-2)] text-white/60 border-[var(--border-subtle)] hover:text-white hover:border-[var(--border-active)]'
              }`}
              title={t('lyrics.refineTooltip')}
            >
              {showRefineForm ? <X className="w-3.5 h-3.5" /> : <Search className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={() =>
                loadLyrics({
                  bypassCache: true,
                  artistOverride: customArtist.trim() || undefined,
                  titleOverride: customTitle.trim() || undefined,
                })
              }
              disabled={isLoading}
              className="p-1.5 rounded-[var(--radius-sm)] bg-[var(--surface-2)] text-white/60 border border-[var(--border-subtle)] hover:text-white hover:border-[var(--border-active)] transition-colors disabled:opacity-40"
              title={t('lyrics.refetchTooltip')}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Manual Query Refinement Form */}
        <AnimatePresence>
          {showRefineForm && (
            <motion.form
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              onSubmit={handleRefineSubmit}
              className="overflow-hidden pt-1.5 space-y-2"
            >
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={customArtist}
                  onChange={(e) => setCustomArtist(e.target.value)}
                  placeholder={t('lyrics.artistPlaceholder')}
                  className="px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white placeholder-white/30 focus:outline-none font-mono"
                />
                <input
                  type="text"
                  value={customTitle}
                  onChange={(e) => setCustomTitle(e.target.value)}
                  placeholder={t('lyrics.trackTitlePlaceholder')}
                  className="px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white placeholder-white/30 focus:outline-none font-mono"
                />
              </div>
              <button
                type="submit"
                disabled={isLoading}
                className="w-full py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 transition-opacity"
              >
                {t('lyrics.searchMatchBtn')}
              </button>
            </motion.form>
          )}
        </AnimatePresence>
      </div>

      {/* Main Scrollable Lyrics Stage */}
      <div
        ref={scrollContainerRef}
        onWheel={() => {
          manualScrollUntilRef.current = Date.now() + 4000;
        }}
        onTouchStart={() => {
          manualScrollUntilRef.current = Date.now() + 4000;
        }}
        style={{
          maskImage:
            'linear-gradient(to bottom, transparent 0%, black 12%, black 88%, transparent 100%)',
          WebkitMaskImage:
            'linear-gradient(to bottom, transparent 0%, black 12%, black 88%, transparent 100%)',
        }}
        className="flex-1 overflow-y-auto px-4 py-8 scroll-smooth"
      >
        {isLoading ? (
          <div className="flex flex-col items-center justify-center h-48 space-y-3">
            <Loader2 className="w-6 h-6 text-[var(--accent)] animate-spin" />
            <p className="text-xs font-mono text-white/45 tracking-wider">
              {t('lyrics.syncingStream')}
            </p>
          </div>
        ) : instrumental ? (
          <div className="flex flex-col items-center justify-center h-56 text-center space-y-3">
            <div className="w-12 h-12 rounded-full bg-[var(--accent)]/15 border border-[var(--border-active)] flex items-center justify-center text-[var(--accent)]">
              <Music2 className="w-5 h-5" />
            </div>
            <div>
              <p className="font-display font-bold text-sm text-white">
                {t('lyrics.instrumentalTitle')}
              </p>
              <p className="text-xs font-mono text-white/45 mt-1">
                {t('lyrics.instrumentalDesc')}
              </p>
            </div>
          </div>
        ) : syncedLines && syncedLines.length > 0 ? (
          <div className="space-y-4 py-10">
            {syncedLines.map((line, idx) => {
              const isActive = idx === activeIndex;
              const isPast = activeIndex >= 0 && idx < activeIndex;
              return (
                <button
                  key={`${line.time}-${idx}`}
                  ref={isActive ? activeLineRef : undefined}
                  type="button"
                  onClick={() => handleSeekToLine(line.time)}
                  className={`block w-full text-left font-display leading-snug transition-[color,transform,background-color] duration-200 cursor-pointer rounded-[var(--radius-sm)] px-2 py-1 ${
                    isActive
                      ? 'text-lg sm:text-xl font-extrabold text-[var(--accent)] scale-[1.02] origin-left bg-white/[0.04]'
                      : isPast
                      ? 'text-sm sm:text-base font-semibold text-white/30 hover:text-white/80'
                      : 'text-sm sm:text-base font-semibold text-white/45 hover:text-white/85'
                  }`}
                  style={
                    isActive
                      ? { textShadow: '0 0 16px rgba(var(--accent-rgb), 0.35)' }
                      : undefined
                  }
                  title={t('lyrics.jumpToTooltip', {
                    time: `${Math.floor(line.time / 60)}:${String(
                      Math.floor(line.time % 60)
                    ).padStart(2, '0')}`,
                  })}
                >
                  {line.text || '♪'}
                </button>
              );
            })}
          </div>
        ) : plainLyrics ? (
          <div className="space-y-2 py-2">
            <div className="text-[10px] font-mono uppercase tracking-wider text-white/40 pb-2 border-b border-[var(--border-subtle)]">
              {t('lyrics.unsyncedPlain')}
            </div>
            <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-white/80">
              {plainLyrics}
            </pre>
          </div>
        ) : notFound ? (
          <div className="flex flex-col items-center justify-center h-56 text-center space-y-3 px-4">
            <Disc3 className="w-8 h-8 text-white/25" />
            <div className="space-y-1">
              <p className="font-display font-bold text-sm text-white/80">
                {t('lyrics.unavailableTitle')}
              </p>
              <p className="text-xs font-mono text-white/40 max-w-xs">
                {t('lyrics.unavailableDesc')}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowRefineForm(true)}
              className="px-3.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-semibold hover:opacity-90 transition-opacity shadow-[var(--glow-shadow)]"
            >
              {t('lyrics.refineSearchBtn')}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
};

export default LiveLyrics;
