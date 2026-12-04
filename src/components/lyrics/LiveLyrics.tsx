'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  RotateCcw,
  Languages,
} from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import audioEngine from '@/lib/audioEngine';
import {
  cacheTrackLyricsSelection,
  fetchTrackLyrics,
  LyricsCandidate,
  normalizeTrackQuery,
  searchLyricsCandidates,
  SyncedLyricLine,
} from '@/lib/lyricsProvider';
import { resolveApiUrl } from '@/lib/streamNode';
import { formatTime } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';

interface LiveLyricsProps {
  compact?: boolean;
}

const LYRICS_OFFSET_PREFIX = 'monolith_lyrics_offset_';
const LYRICS_TR_PREFIX = 'monolith_lyrics_tr_';

interface StoredLyricsTranslation {
  lines: string[];
  detectedLang?: string;
}

function readStoredTranslation(trackId: string, lang: string): StoredLyricsTranslation | null {
  if (typeof window === 'undefined' || !trackId) return null;
  try {
    const raw = localStorage.getItem(`${LYRICS_TR_PREFIX}${trackId}_${lang}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredLyricsTranslation;
    if (Array.isArray(parsed?.lines)) return parsed;
  } catch {}
  return null;
}

function writeStoredTranslation(
  trackId: string,
  lang: string,
  value: StoredLyricsTranslation
): void {
  if (typeof window === 'undefined' || !trackId) return;
  try {
    localStorage.setItem(`${LYRICS_TR_PREFIX}${trackId}_${lang}`, JSON.stringify(value));
  } catch {}
}

function readStoredOffset(trackId: string): number {
  if (typeof window === 'undefined' || !trackId) return 0;
  try {
    const raw = localStorage.getItem(`${LYRICS_OFFSET_PREFIX}${trackId}`);
    if (!raw) return 0;
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return 0;
    return Math.max(-15, Math.min(15, Math.round(parsed * 2) / 2));
  } catch {
    return 0;
  }
}

function writeStoredOffset(trackId: string, val: number): void {
  if (typeof window === 'undefined' || !trackId) return;
  const effective = Math.abs(val) < 0.01 ? 0 : val;
  try {
    if (effective === 0) {
      localStorage.removeItem(`${LYRICS_OFFSET_PREFIX}${trackId}`);
    } else {
      localStorage.setItem(`${LYRICS_OFFSET_PREFIX}${trackId}`, String(effective));
    }
  } catch {}
  try {
    window.dispatchEvent(
      new CustomEvent('monolith-lyrics-offset-changed', {
        detail: { trackId, offset: effective },
      })
    );
  } catch {}
}

function computeSyncedActiveIndex(
  syncedLines: SyncedLyricLine[] | null,
  timeSec: number,
  syncOffsetSec: number
): number {
  if (!syncedLines || syncedLines.length === 0) return -1;
  const effectiveTime = Math.max(0, timeSec + 0.18 + syncOffsetSec);
  let found = -1;
  for (let i = 0; i < syncedLines.length; i++) {
    if (syncedLines[i].time <= effectiveTime) {
      found = i;
    } else {
      break;
    }
  }
  return found;
}

function computeApproxPlainIndex(
  hasSynced: boolean,
  nonEmptyPlainIndices: number[],
  timeSec: number,
  durationSec: number
): number {
  if (hasSynced || nonEmptyPlainIndices.length === 0) return -1;
  if (durationSec <= 5) return nonEmptyPlainIndices[0];
  const spanRatio =
    durationSec > 12 ? (timeSec / durationSec - 0.05) / (1 - 0.05 - 0.07) : timeSec / durationSec;
  const clamped = Math.max(0, Math.min(1, spanRatio));
  const bucketIdx = Math.round(clamped * (nonEmptyPlainIndices.length - 1));
  return nonEmptyPlainIndices[bucketIdx] ?? -1;
}

export const LiveLyrics: React.FC<LiveLyricsProps> = ({ compact = false }) => {
  const { currentTrack, isPlaying, isPanelActive, setCurrentTime, setShareCardModalOpen } =
    useMonolithStore(
      useShallow((s) => ({
        currentTrack: s.currentTrack,
        isPlaying: s.isPlaying,
        isPanelActive: compact ? s.isTheaterMode : s.rightPanel === 'lyrics',
        setCurrentTime: s.setCurrentTime,
        setShareCardModalOpen: s.setShareCardModalOpen,
      }))
    );
  const { t, locale } = useTranslation();

  const [syncedLines, setSyncedLines] = useState<SyncedLyricLine[] | null>(null);
  const [plainLyrics, setPlainLyrics] = useState<string | null>(null);
  const [instrumental, setInstrumental] = useState(false);
  const [resolvedMeta, setResolvedMeta] = useState<{ artist?: string; title?: string } | null>(
    null
  );
  const [isLoading, setIsLoading] = useState(false);
  const [notFound, setNotFound] = useState(false);

  // Line-index-only state (re-renders only when the active line actually changes, not every tick)
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const [approxPlainIndex, setApproxPlainIndex] = useState<number>(-1);
  const [syncOffsetSec, setSyncOffsetSec] = useState<number>(0);

  // Manual scroll pause (5s) + quick Return pill
  const [isAutoScrollPaused, setIsAutoScrollPaused] = useState(false);

  // Candidate Search Drawer state
  const [showRefineForm, setShowRefineForm] = useState(false);
  const [candidateQuery, setCandidateQuery] = useState('');
  const [candidates, setCandidates] = useState<LyricsCandidate[]>([]);
  const [isSearchingCandidates, setIsSearchingCandidates] = useState(false);
  const [hasSearchedCandidates, setHasSearchedCandidates] = useState(false);

  // Inline Translation state
  const [showTranslation, setShowTranslation] = useState(false);
  const [translatedLines, setTranslatedLines] = useState<string[] | null>(null);
  const [isTranslating, setIsTranslating] = useState(false);
  const [translateNotice, setTranslateNotice] = useState<string | null>(null);
  const translateNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showTranslateToast = (msg: string) => {
    setTranslateNotice(msg);
    if (translateNoticeTimerRef.current) clearTimeout(translateNoticeTimerRef.current);
    translateNoticeTimerRef.current = setTimeout(() => {
      setTranslateNotice(null);
      translateNoticeTimerRef.current = null;
    }, 3200);
  };

  const activeLineRef = useRef<HTMLButtonElement | null>(null);
  const activePlainLineRef = useRef<HTMLParagraphElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const manualPauseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestSeqRef = useRef<number>(0);
  const candidateSeqRef = useRef<number>(0);
  const translateSeqRef = useRef<number>(0);
  const translateAbortRef = useRef<AbortController | null>(null);
  const loadedTrackIdRef = useRef<string | null>(null);

  const cancelTranslationInFlight = () => {
    translateSeqRef.current += 1;
    if (translateAbortRef.current) {
      translateAbortRef.current.abort();
      translateAbortRef.current = null;
    }
    setIsTranslating(false);
  };

  const clearManualPause = () => {
    if (manualPauseTimerRef.current) {
      clearTimeout(manualPauseTimerRef.current);
      manualPauseTimerRef.current = null;
    }
    setIsAutoScrollPaused(false);
  };

  const pauseAutoScrollTemporarily = () => {
    if (manualPauseTimerRef.current) {
      clearTimeout(manualPauseTimerRef.current);
    }
    setIsAutoScrollPaused(true);
    manualPauseTimerRef.current = setTimeout(() => {
      manualPauseTimerRef.current = null;
      setIsAutoScrollPaused(false);
    }, 5000);
  };

  useEffect(() => {
    return () => {
      if (manualPauseTimerRef.current) {
        clearTimeout(manualPauseTimerRef.current);
      }
      if (translateNoticeTimerRef.current) {
        clearTimeout(translateNoticeTimerRef.current);
      }
      if (translateAbortRef.current) {
        translateAbortRef.current.abort();
        translateAbortRef.current = null;
      }
    };
  }, []);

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
    requestSeqRef.current += 1;
    candidateSeqRef.current += 1;
    cancelTranslationInFlight();
    loadedTrackIdRef.current = null;
    setIsLoading(false);
    setIsSearchingCandidates(false);
    setShowRefineForm(false);
    setCandidates([]);
    setHasSearchedCandidates(false);
    setShowTranslation(false);
    setTranslatedLines(null);
    setTranslateNotice(null);
    clearManualPause();
    setSyncedLines(null);
    setPlainLyrics(null);
    setInstrumental(false);
    setResolvedMeta(null);
    setNotFound(false);
    setActiveIndex(-1);
    setApproxPlainIndex(-1);

    if (!currentTrack) {
      setSyncOffsetSec(0);
      setCandidateQuery('');
      return;
    }

    setSyncOffsetSec(readStoredOffset(currentTrack.id));

    const cleaned = normalizeTrackQuery(currentTrack.title, currentTrack.artist);
    setCandidateQuery(`${cleaned.artist} ${cleaned.title}`.trim() || currentTrack.title);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrack?.id]);

  // Synchronize lyrics timing offset across RightPanel and TheaterMode instances
  useEffect(() => {
    const trackId = currentTrack?.id;
    if (!trackId || typeof window === 'undefined') return;
    const handleOffsetChanged = (e: Event) => {
      const detail = (e as CustomEvent<{ trackId?: string; offset?: number }>).detail;
      if (!detail || detail.trackId !== trackId || typeof detail.offset !== 'number') return;
      const nextOffset = detail.offset;
      setSyncOffsetSec((prev) => (Math.abs(prev - nextOffset) < 0.01 ? prev : nextOffset));
    };
    window.addEventListener('monolith-lyrics-offset-changed', handleOffsetChanged);
    return () => window.removeEventListener('monolith-lyrics-offset-changed', handleOffsetChanged);
  }, [currentTrack?.id]);

  // Fetch lyrics lazily only when the lyrics panel is actually open/visible
  useEffect(() => {
    if (!isPanelActive || !currentTrack) return;
    if (loadedTrackIdRef.current === currentTrack.id) return;
    loadedTrackIdRef.current = currentTrack.id;
    void loadLyrics();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrack?.id, isPanelActive]);

  const updateSyncOffset = (nextVal: number) => {
    if (!currentTrack) return;
    const clamped = Math.max(-15, Math.min(15, Math.round(nextVal * 2) / 2));
    setSyncOffsetSec(clamped);
    writeStoredOffset(currentTrack.id, clamped);
    clearManualPause();
  };

  const runCandidateSearch = async (queryStr: string) => {
    const cleanQ = queryStr.trim();
    if (!cleanQ) return;
    const seq = ++candidateSeqRef.current;
    setIsSearchingCandidates(true);
    try {
      const list = await searchLyricsCandidates(
        cleanQ,
        currentTrack?.duration || audioEngine.duration || undefined
      );
      if (seq !== candidateSeqRef.current) return;
      setCandidates(list);
      setHasSearchedCandidates(true);
    } catch {
      if (seq !== candidateSeqRef.current) return;
      setCandidates([]);
      setHasSearchedCandidates(true);
    } finally {
      if (seq === candidateSeqRef.current) {
        setIsSearchingCandidates(false);
      }
    }
  };

  const handleToggleSearchPanel = () => {
    const nextOpen = !showRefineForm;
    setShowRefineForm(nextOpen);
    if (nextOpen && !hasSearchedCandidates && candidateQuery.trim()) {
      void runCandidateSearch(candidateQuery);
    }
  };

  const handleSelectCandidate = (candidate: LyricsCandidate) => {
    if (!currentTrack) return;
    requestSeqRef.current += 1;
    candidateSeqRef.current += 1;
    cancelTranslationInFlight();
    setIsLoading(false);
    setIsSearchingCandidates(false);
    const applied = cacheTrackLyricsSelection(currentTrack.id, candidate);
    setSyncedLines(applied.syncedLyrics);
    setPlainLyrics(applied.plainLyrics);
    setInstrumental(false);
    setResolvedMeta({
      artist: applied.resolvedArtist || candidate.artistName,
      title: applied.resolvedTitle || candidate.trackName,
    });
    setNotFound(!applied.success);
    setShowRefineForm(false);
    setShowTranslation(false);
    setTranslatedLines(null);
    clearManualPause();
  };

  useEffect(() => {
    cancelTranslationInFlight();
    setShowTranslation(false);
    setTranslatedLines(null);
  }, [locale]);

  const handleToggleTranslate = async () => {
    if (!currentTrack || isTranslating) return;
    if (showTranslation) {
      setShowTranslation(false);
      return;
    }

    const sourceLines =
      syncedLines && syncedLines.length > 0
        ? syncedLines.map((l) => l.text)
        : plainLines;
    if (sourceLines.length === 0) return;

    // 1. Check already loaded in memory
    if (translatedLines && translatedLines.length === sourceLines.length) {
      setShowTranslation(true);
      return;
    }

    // 2. Check localStorage cache
    const cached = readStoredTranslation(currentTrack.id, locale);
    if (cached && cached.lines.length === sourceLines.length) {
      if (cached.detectedLang && cached.detectedLang.startsWith(locale)) {
        showTranslateToast(t('lyrics.alreadyInLang'));
        return;
      }
      setTranslatedLines(cached.lines);
      setShowTranslation(true);
      return;
    }

    // 3. Request server translation proxy with sequence & AbortController guards
    const seq = ++translateSeqRef.current;
    if (translateAbortRef.current) {
      translateAbortRef.current.abort();
    }
    const controller = new AbortController();
    translateAbortRef.current = controller;
    const reqTrackId = currentTrack.id;
    const reqLocale = locale;

    setIsTranslating(true);
    try {
      const res = await fetch(resolveApiUrl('/api/lyrics/translate'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          lines: sourceLines.slice(0, 180),
          targetLang: reqLocale,
          trackKey: reqTrackId,
        }),
      });
      if (seq !== translateSeqRef.current || controller.signal.aborted) return;
      const data = await res.json().catch(() => ({}));
      if (seq !== translateSeqRef.current || controller.signal.aborted) return;
      if (!res.ok || !Array.isArray(data?.translatedLines)) {
        throw new Error(data?.error || t('lyrics.translateError'));
      }

      const detected =
        typeof data.detectedLang === 'string' ? data.detectedLang.toLowerCase() : undefined;

      // Pad if lyrics had >180 lines
      const padded = sourceLines.map((_, idx) =>
        typeof data.translatedLines[idx] === 'string' ? data.translatedLines[idx] : ''
      );

      writeStoredTranslation(reqTrackId, reqLocale, {
        lines: padded,
        detectedLang: detected,
      });

      if (detected && detected.startsWith(reqLocale)) {
        showTranslateToast(t('lyrics.alreadyInLang'));
        return;
      }

      setTranslatedLines(padded);
      setShowTranslation(true);
    } catch (err) {
      if (
        controller.signal.aborted ||
        seq !== translateSeqRef.current ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      showTranslateToast(t('lyrics.translateError'));
    } finally {
      if (translateAbortRef.current === controller) {
        translateAbortRef.current = null;
      }
      if (seq === translateSeqRef.current) {
        setIsTranslating(false);
      }
    }
  };

  const plainLines = useMemo(
    () => (plainLyrics ? plainLyrics.split(/\r?\n/) : []),
    [plainLyrics]
  );

  const nonEmptyPlainIndices = useMemo(() => {
    const indices: number[] = [];
    plainLines.forEach((line, i) => {
      if (line.trim().length > 0) indices.push(i);
    });
    return indices;
  }, [plainLines]);

  // Active-line tracker: 0 work when lyrics panel is hidden/collapsed or tab is hidden;
  // only updates React state when the highlighted line index actually changes.
  useEffect(() => {
    if (!isPanelActive) return;

    const hasSynced = Boolean(syncedLines && syncedLines.length > 0);
    if (!hasSynced && nonEmptyPlainIndices.length === 0) {
      setActiveIndex(-1);
      setApproxPlainIndex(-1);
      return;
    }

    let timer: ReturnType<typeof setInterval> | null = null;

    const syncLineIndex = (overrideTime?: number) => {
      const nowTime =
        typeof overrideTime === 'number'
          ? overrideTime
          : audioEngine.isPlaying
          ? audioEngine.getCurrentTime()
          : useMonolithStore.getState().currentTime;

      if (hasSynced) {
        const nextActive = computeSyncedActiveIndex(syncedLines, nowTime, syncOffsetSec);
        setActiveIndex((prev) => (prev === nextActive ? prev : nextActive));
        setApproxPlainIndex((prev) => (prev === -1 ? prev : -1));
      } else {
        const dur = currentTrack?.duration || audioEngine.duration || 0;
        const nextPlain = computeApproxPlainIndex(false, nonEmptyPlainIndices, nowTime, dur);
        setApproxPlainIndex((prev) => (prev === nextPlain ? prev : nextPlain));
        setActiveIndex((prev) => (prev === -1 ? prev : -1));
      }
    };

    const stopTimer = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };

    const startTimer = () => {
      if (!isPlaying || document.hidden || timer !== null) return;
      syncLineIndex();
      timer = setInterval(() => {
        if (!document.hidden) {
          syncLineIndex();
        }
      }, 150);
    };

    const handleVisibility = () => {
      if (document.hidden) {
        stopTimer();
      } else if (isPlaying) {
        startTimer();
      } else {
        syncLineIndex();
      }
    };

    syncLineIndex();
    startTimer();
    document.addEventListener('visibilitychange', handleVisibility);

    // Sync immediately on manual seeks while paused (without subscribing whole component to currentTime)
    const unsubSeek = useMonolithStore.subscribe((state, prev) => {
      if (!state.isPlaying && state.currentTime !== prev.currentTime && !document.hidden) {
        syncLineIndex(state.currentTime);
      }
    });

    return () => {
      stopTimer();
      unsubSeek();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [isPanelActive, isPlaying, syncedLines, nonEmptyPlainIndices, syncOffsetSec, currentTrack?.duration]);

  // Smooth auto-scroll on active line change (paused for 5s if user scrolled manually)
  useEffect(() => {
    if (!isPanelActive || isAutoScrollPaused) return;
    if (syncedLines && syncedLines.length > 0 && activeIndex >= 0) {
      activeLineRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    } else if (
      (!syncedLines || syncedLines.length === 0) &&
      plainLines.length > 0 &&
      approxPlainIndex >= 0 &&
      isPlaying
    ) {
      activePlainLineRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }
  }, [isPanelActive, activeIndex, approxPlainIndex, isPlaying, isAutoScrollPaused, syncedLines, plainLines.length]);

  const handleReturnToActive = () => {
    clearManualPause();
    requestAnimationFrame(() => {
      if (syncedLines?.length) {
        activeLineRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else {
        activePlainLineRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  };

  const handleSeekToLine = (time: number) => {
    if (!currentTrack) return;
    const targetAudioTime = Math.max(0, time - syncOffsetSec);
    audioEngine.seek(targetAudioTime, currentTrack.buffer);
    setCurrentTime(targetAudioTime);
    setActiveIndex(computeSyncedActiveIndex(syncedLines, targetAudioTime, syncOffsetSec));
    clearManualPause();
  };

  const handleRefineSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!candidateQuery.trim()) return;
    void runCandidateSearch(candidateQuery);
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

  const canReturnToActive =
    isAutoScrollPaused &&
    ((Boolean(syncedLines?.length) && activeIndex >= 0) ||
      (!syncedLines?.length && plainLines.length > 0 && approxPlainIndex >= 0));

  return (
    <div className="flex flex-col h-full select-none">
      {/* Header Toolbar (Two-row layout: full-width metadata on Row 1, clean actions on Row 2) */}
      <div
        className={`@container ${
          compact ? 'px-3 py-2.5' : 'px-4 py-3'
        } border-b border-[var(--border-subtle)] flex flex-col gap-2.5 shrink-0`}
      >
        {/* Row 1: Source badge + full-width track title & artist (never squeezed by buttons) */}
        <div className="flex flex-col min-w-0 w-full">
          <div className="inline-flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-[var(--accent)] whitespace-nowrap shrink-0 max-w-full">
            <Sparkles className="w-3 h-3 shrink-0" />
            <span className="truncate">
              {syncedLines
                ? t('lyrics.syncedBadge')
                : plainLyrics
                ? t('lyrics.plainAutoScrollBadge')
                : t('lyrics.engineBadge')}
            </span>
          </div>
          <div className="text-xs font-semibold text-white truncate min-w-0 w-full mt-1">
            {resolvedMeta?.title || currentTrack.title}
          </div>
          <div className="text-[11px] text-white/45 truncate min-w-0 w-full">
            {resolvedMeta?.artist || currentTrack.artist}
          </div>
        </div>

        {/* Row 2: Actions toolbar (pill buttons on left, icon controls + sync offset on right) */}
        <div className="flex items-center justify-between gap-1.5 flex-wrap min-w-0">
          <div className="flex items-center gap-1.5 shrink-0">
            {(Boolean(syncedLines?.length) || Boolean(plainLyrics)) && !instrumental && (
              <button
                type="button"
                onClick={handleToggleTranslate}
                disabled={isTranslating}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 h-7 rounded-full border text-xs font-mono font-semibold whitespace-nowrap shrink-0 transition-colors disabled:opacity-50 ${
                  showTranslation
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] shadow-[var(--glow-shadow)]'
                    : 'bg-[var(--surface-2)] text-white/75 border-[var(--border-subtle)] hover:text-white hover:border-[var(--border-active)]'
                }`}
                title={t('lyrics.translateTooltip')}
              >
                {isTranslating ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <Languages className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{t('lyrics.translateBtn')}</span>
              </button>
            )}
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
              className="inline-flex items-center justify-center gap-1.5 h-7 min-w-7 px-2 @[440px]:px-2.5 rounded-full bg-[var(--accent)]/15 text-[var(--accent)] border border-[var(--border-active)] hover:bg-[var(--accent)] hover:text-[var(--accent-foreground)] text-xs font-mono font-semibold whitespace-nowrap shrink-0 transition-colors"
              title={t('lyrics.shareQuoteTooltip')}
              aria-label={t('lyrics.shareQuote')}
            >
              <ImageDown className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden @[440px]:inline">{t('lyrics.shareQuote')}</span>
            </button>
          </div>

          <div className="flex items-center gap-1 shrink-0 ml-auto">
            {syncedLines && syncedLines.length > 0 && (
              <div
                className="inline-flex items-center h-7 rounded-full bg-black/45 border border-[var(--border-subtle)] overflow-hidden text-[10px] font-mono shrink-0"
                title={t('lyrics.syncOffsetLabel')}
              >
                <button
                  type="button"
                  onClick={() => updateSyncOffset(syncOffsetSec - 0.5)}
                  disabled={syncOffsetSec <= -15}
                  className="px-1.5 h-full text-white/65 hover:text-white hover:bg-white/[0.08] disabled:opacity-30 transition-colors whitespace-nowrap"
                  title="-0.5s"
                >
                  -0.5s
                </button>
                <button
                  type="button"
                  onClick={() => updateSyncOffset(0)}
                  title={t('lyrics.syncOffsetResetTooltip')}
                  className={`px-1.5 h-full border-x border-[var(--border-subtle)] tabular-nums transition-colors whitespace-nowrap ${
                    Math.abs(syncOffsetSec) > 0.01
                      ? 'text-[var(--accent)] font-bold bg-[var(--accent)]/10'
                      : 'text-white/60 hover:text-white'
                  }`}
                >
                  {syncOffsetSec > 0
                    ? `+${syncOffsetSec.toFixed(1)}s`
                    : `${syncOffsetSec.toFixed(1)}s`}
                </button>
                <button
                  type="button"
                  onClick={() => updateSyncOffset(syncOffsetSec + 0.5)}
                  disabled={syncOffsetSec >= 15}
                  className="px-1.5 h-full text-white/65 hover:text-white hover:bg-white/[0.08] disabled:opacity-30 transition-colors whitespace-nowrap"
                  title="+0.5s"
                >
                  +0.5s
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={handleToggleSearchPanel}
              className={`w-7 h-7 rounded-full flex items-center justify-center border shrink-0 transition-colors ${
                showRefineForm
                  ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)]'
                  : 'bg-[var(--surface-2)] text-white/60 border-[var(--border-subtle)] hover:text-white hover:border-[var(--border-active)]'
              }`}
              title={t('lyrics.refineTooltip')}
              aria-label={t('lyrics.refineTooltip')}
            >
              {showRefineForm ? <X className="w-3.5 h-3.5" /> : <Search className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => loadLyrics({ bypassCache: true })}
              disabled={isLoading}
              className="w-7 h-7 rounded-full flex items-center justify-center bg-[var(--surface-2)] text-white/60 border border-[var(--border-subtle)] hover:text-white hover:border-[var(--border-active)] shrink-0 transition-colors disabled:opacity-40"
              title={t('lyrics.refetchTooltip')}
              aria-label={t('lyrics.refetchTooltip')}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Translate Status Toast */}
        <AnimatePresence>
          {translateNotice && (
            <motion.div
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              className="px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)]/12 border border-[var(--border-active)] text-[11px] font-mono text-white/85"
            >
              {translateNotice}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Candidate Version Selector Panel */}
        <AnimatePresence>
          {showRefineForm && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="overflow-hidden pt-1.5 space-y-2"
            >
              <form onSubmit={handleRefineSubmit} className="flex gap-1.5">
                <input
                  type="text"
                  value={candidateQuery}
                  onChange={(e) => setCandidateQuery(e.target.value)}
                  placeholder={t('lyrics.searchQueryPlaceholder')}
                  className="flex-1 min-w-0 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white placeholder-white/30 focus:outline-none font-mono"
                />
                <button
                  type="submit"
                  disabled={isSearchingCandidates || !candidateQuery.trim()}
                  className="px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 disabled:opacity-45 shrink-0"
                >
                  {isSearchingCandidates ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    t('lyrics.searchCandidatesBtn')
                  )}
                </button>
              </form>

              {isSearchingCandidates ? (
                <div className="py-2 text-center text-[11px] font-mono text-white/45">
                  {t('lyrics.searchingCandidates')}
                </div>
              ) : candidates.length > 0 ? (
                <div className="max-h-48 overflow-y-auto rounded-[var(--radius-sm)] bg-black/55 border border-[var(--border-subtle)] divide-y divide-white/[0.05]">
                  {candidates.map((cand) => (
                    <button
                      key={`cand-${cand.id}`}
                      type="button"
                      onClick={() => handleSelectCandidate(cand)}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-2 text-left hover:bg-white/[0.06] transition-colors"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold text-white truncate">
                          {cand.trackName}
                        </div>
                        <div className="text-[10px] font-mono text-white/45 truncate">
                          {cand.artistName}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {cand.duration > 0 && (
                          <span className="text-[10px] font-mono text-white/40 tabular-nums">
                            {formatTime(cand.duration)}
                          </span>
                        )}
                        <span
                          className={`px-1.5 py-0.5 rounded font-mono text-[9px] font-bold border ${
                            cand.hasSynced
                              ? 'bg-[var(--accent)]/15 border-[var(--border-active)] text-[var(--accent)]'
                              : 'bg-white/[0.06] border-[var(--border-subtle)] text-white/55'
                          }`}
                        >
                          {cand.hasSynced
                            ? t('lyrics.candidateSyncBadge')
                            : t('lyrics.candidatePlainBadge')}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              ) : hasSearchedCandidates ? (
                <div className="py-2 text-center text-[11px] font-mono text-white/45">
                  {t('lyrics.noCandidatesFound')}
                </div>
              ) : null}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Main Scrollable Lyrics Stage */}
      <div className="relative flex-1 min-h-0 flex flex-col">
        <div
          ref={scrollContainerRef}
          onWheel={pauseAutoScrollTemporarily}
          onTouchStart={pauseAutoScrollTemporarily}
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
                    <span className="block">{line.text || '♪'}</span>
                    {showTranslation &&
                      translatedLines?.[idx] &&
                      translatedLines[idx].trim().toLowerCase() !==
                        (line.text || '').trim().toLowerCase() && (
                        <span
                          className={`block font-sans font-normal leading-snug mt-0.5 ${
                            isActive ? 'text-xs sm:text-sm text-white/75' : 'text-xs text-white/40'
                          }`}
                        >
                          {translatedLines[idx]}
                        </span>
                      )}
                  </button>
                );
              })}
            </div>
          ) : plainLyrics ? (
            <div className="space-y-1.5 py-6">
              {plainLines.map((line, idx) => {
                if (!line.trim()) {
                  return <div key={`plain-gap-${idx}`} className="h-3" />;
                }
                const isApproxActive = idx === approxPlainIndex;
                const isNearActive =
                  approxPlainIndex >= 0 && Math.abs(idx - approxPlainIndex) <= 2;
                return (
                  <p
                    key={`plain-line-${idx}`}
                    ref={isApproxActive ? activePlainLineRef : undefined}
                    className={`font-sans text-sm leading-relaxed rounded-[var(--radius-sm)] px-2 py-0.5 transition-colors duration-300 ${
                      isApproxActive
                        ? 'text-white font-semibold bg-white/[0.05]'
                        : isNearActive
                        ? 'text-white/85'
                        : 'text-white/60'
                    }`}
                  >
                    <span className="block">{line}</span>
                    {showTranslation &&
                      translatedLines?.[idx] &&
                      translatedLines[idx].trim().toLowerCase() !== line.trim().toLowerCase() && (
                        <span className="block text-xs text-white/45 mt-0.5 leading-snug">
                          {translatedLines[idx]}
                        </span>
                      )}
                  </p>
                );
              })}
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
                onClick={handleToggleSearchPanel}
                className="px-3.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-semibold hover:opacity-90 transition-opacity shadow-[var(--glow-shadow)]"
              >
                {t('lyrics.refineSearchBtn')}
              </button>
            </div>
          ) : null}
        </div>

        {/* Return to active synced/auto-scrolled line button */}
        <AnimatePresence>
          {canReturnToActive && (
            <motion.button
              type="button"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              onClick={handleReturnToActive}
              className="absolute bottom-3 right-3 z-20 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--bg-surface)]/95 border border-[var(--border-active)] text-[var(--accent)] text-[11px] font-mono font-semibold shadow-xl hover:bg-[var(--accent)] hover:text-[var(--accent-foreground)] transition-colors"
            >
              <RotateCcw className="w-3 h-3" />
              <span>{t('lyrics.returnToActiveBtn')}</span>
            </motion.button>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};

export default LiveLyrics;
