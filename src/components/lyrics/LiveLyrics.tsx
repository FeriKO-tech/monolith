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
  Copy,
  Check,
} from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import audioEngine from '@/lib/audioEngine';
import {
  AutoFlowAnchor,
  buildAutoFlowLines,
  cacheTrackLyricsSelection,
  computeAutoFlowActiveIndex,
  fetchTrackLyrics,
  isSectionHeaderLine,
  LyricsCandidate,
  LyricsSource,
  normalizeTrackQuery,
  searchLyricsCandidates,
  SyncedLyricLine,
} from '@/lib/lyricsProvider';
import { resolveApiUrl } from '@/lib/streamNode';
import { formatTime } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';

interface LiveLyricsProps {
  compact?: boolean;
  /** Optional explicit visibility override when hosted inside Zen Theater. */
  isActiveOverride?: boolean;
  /** Frameless, airy layout used inline inside mobile TheaterMode (replaces cover art without heavy chrome). */
  variant?: 'default' | 'theater-mobile';
  /** Hides the duplicate track title & artist lines when already shown prominently beside the card in Zen Theater. */
  hideTrackMeta?: boolean;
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

function formatSourceTag(source?: LyricsSource): string {
  switch (source) {
    case 'lrclib':
      return 'LRCLIB';
    case 'ytmusic':
      return 'YT MUSIC';
    case 'netease':
      return 'NETEASE';
    case 'lyrics_ovh':
      return 'LYRICS.OVH';
    case 'genius':
      return 'GENIUS';
    case 'custom':
      return 'CUSTOM';
    default:
      return '';
  }
}

export const LiveLyrics: React.FC<LiveLyricsProps> = ({
  compact = false,
  isActiveOverride,
  variant = 'default',
  hideTrackMeta = false,
}) => {
  const isTheaterMobile = variant === 'theater-mobile';
  const { currentTrack, isPlaying, isPanelActive, setCurrentTime, setShareCardModalOpen } =
    useMonolithStore(
      useShallow((s) => ({
        currentTrack: s.currentTrack,
        isPlaying: s.isPlaying,
        isPanelActive:
          typeof isActiveOverride === 'boolean'
            ? isActiveOverride && s.isTheaterMode
            : compact
            ? s.isTheaterMode
            : s.rightPanel === 'lyrics',
        setCurrentTime: s.setCurrentTime,
        setShareCardModalOpen: s.setShareCardModalOpen,
      }))
    );
  const { t, locale } = useTranslation();

  const [syncedLines, setSyncedLines] = useState<SyncedLyricLine[] | null>(null);
  const [plainLyrics, setPlainLyrics] = useState<string | null>(null);
  const [lyricsSource, setLyricsSource] = useState<LyricsSource | undefined>(undefined);
  const [instrumental, setInstrumental] = useState(false);
  const [resolvedMeta, setResolvedMeta] = useState<{ artist?: string; title?: string } | null>(
    null
  );
  const [isLoading, setIsLoading] = useState(false);
  const [notFound, setNotFound] = useState(false);

  // AUTO-FLOW vs Static mode + Tap-to-Sync anchor for plain lyrics
  const [plainDisplayMode, setPlainDisplayMode] = useState<'auto-flow' | 'static'>('auto-flow');
  const [autoFlowAnchor, setAutoFlowAnchor] = useState<AutoFlowAnchor | null>(null);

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

  // Inline Translation / Notice state
  const [showTranslation, setShowTranslation] = useState(false);
  const [translatedLines, setTranslatedLines] = useState<string[] | null>(null);
  const [isTranslating, setIsTranslating] = useState(false);
  const [copiedLyrics, setCopiedLyrics] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const statusNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showNoticeToast = (msg: string, durationMs = 2800) => {
    setStatusNotice(msg);
    if (statusNoticeTimerRef.current) clearTimeout(statusNoticeTimerRef.current);
    statusNoticeTimerRef.current = setTimeout(() => {
      setStatusNotice(null);
      statusNoticeTimerRef.current = null;
    }, durationMs);
  };

  const activeLineRef = useRef<HTMLButtonElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const manualPauseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestSeqRef = useRef<number>(0);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const candidateSeqRef = useRef<number>(0);
  const translateSeqRef = useRef<number>(0);
  const translateAbortRef = useRef<AbortController | null>(null);
  const loadedTrackIdRef = useRef<string | null>(null);

  const cancelLyricsFetchInFlight = () => {
    if (fetchAbortRef.current) {
      fetchAbortRef.current.abort();
      fetchAbortRef.current = null;
    }
  };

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
      cancelLyricsFetchInFlight();
      if (manualPauseTimerRef.current) {
        clearTimeout(manualPauseTimerRef.current);
      }
      if (statusNoticeTimerRef.current) {
        clearTimeout(statusNoticeTimerRef.current);
      }
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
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
    cancelLyricsFetchInFlight();

    if (
      !opts?.bypassCache &&
      !opts?.artistOverride &&
      !opts?.titleOverride &&
      currentTrack.syncedLyrics &&
      currentTrack.syncedLyrics.length > 0
    ) {
      setSyncedLines(currentTrack.syncedLyrics);
      setPlainLyrics(currentTrack.plainLyrics || null);
      setLyricsSource('lrclib');
      setInstrumental(false);
      setResolvedMeta({ artist: currentTrack.artist, title: currentTrack.title });
      setAutoFlowAnchor(null);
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
      setLyricsSource('lrclib');
      setInstrumental(false);
      setResolvedMeta({ artist: currentTrack.artist, title: currentTrack.title });
      setAutoFlowAnchor(null);
      setNotFound(false);
      setIsLoading(false);
      return;
    }

    const controller = new AbortController();
    fetchAbortRef.current = controller;
    setIsLoading(true);
    setNotFound(false);

    try {
      const result = await fetchTrackLyrics(currentTrack, {
        bypassCache: opts?.bypassCache,
        customArtist: opts?.artistOverride,
        customTitle: opts?.titleOverride,
        signal: controller.signal,
      });

      if (seq !== requestSeqRef.current || controller.signal.aborted) return;

      if (result.candidates && result.candidates.length > 0) {
        setCandidates(result.candidates);
      }

      if (!result.success) {
        setSyncedLines(null);
        setPlainLyrics(null);
        setLyricsSource(undefined);
        setInstrumental(false);
        setResolvedMeta(null);
        setAutoFlowAnchor(null);
        setNotFound(true);
      } else {
        setSyncedLines(result.syncedLyrics);
        setPlainLyrics(result.plainLyrics);
        setLyricsSource(result.source);
        setInstrumental(result.instrumental);
        setResolvedMeta({
          artist: result.resolvedArtist || currentTrack.artist,
          title: result.resolvedTitle || currentTrack.title,
        });
        setAutoFlowAnchor(null);
        setNotFound(false);
      }
    } catch {
      if (seq !== requestSeqRef.current || controller.signal.aborted) return;
      setSyncedLines(null);
      setPlainLyrics(null);
      setLyricsSource(undefined);
      setInstrumental(false);
      setAutoFlowAnchor(null);
      setNotFound(true);
    } finally {
      if (fetchAbortRef.current === controller) {
        fetchAbortRef.current = null;
      }
      if (seq === requestSeqRef.current) {
        setIsLoading(false);
      }
    }
  };

  useEffect(() => {
    requestSeqRef.current += 1;
    candidateSeqRef.current += 1;
    cancelLyricsFetchInFlight();
    cancelTranslationInFlight();
    loadedTrackIdRef.current = null;
    setIsLoading(false);
    setIsSearchingCandidates(false);
    setShowRefineForm(false);
    setCandidates([]);
    setHasSearchedCandidates(false);
    setShowTranslation(false);
    setTranslatedLines(null);
    setStatusNotice(null);
    clearManualPause();
    setSyncedLines(null);
    setPlainLyrics(null);
    setLyricsSource(undefined);
    setInstrumental(false);
    setResolvedMeta(null);
    setAutoFlowAnchor(null);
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
    if (nextOpen && !hasSearchedCandidates && candidates.length === 0 && candidateQuery.trim()) {
      void runCandidateSearch(candidateQuery);
    }
  };

  const handleSelectCandidate = (candidate: LyricsCandidate) => {
    if (!currentTrack) return;
    requestSeqRef.current += 1;
    candidateSeqRef.current += 1;
    cancelLyricsFetchInFlight();
    cancelTranslationInFlight();
    setIsLoading(false);
    setIsSearchingCandidates(false);
    const applied = cacheTrackLyricsSelection(currentTrack.id, candidate);
    setSyncedLines(applied.syncedLyrics);
    setPlainLyrics(applied.plainLyrics);
    setLyricsSource(applied.source || candidate.source || 'lrclib');
    setInstrumental(false);
    setResolvedMeta({
      artist: applied.resolvedArtist || candidate.artistName,
      title: applied.resolvedTitle || candidate.trackName,
    });
    setAutoFlowAnchor(null);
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

  const hasSynced = Boolean(syncedLines && syncedLines.length > 0);
  const isAutoFlowActive = !hasSynced && Boolean(plainLyrics) && plainDisplayMode === 'auto-flow';

  const plainLines = useMemo(
    () => (plainLyrics ? plainLyrics.split(/\r?\n/) : []),
    [plainLyrics]
  );

  const effectiveDuration =
    (currentTrack?.duration && currentTrack.duration > 0 ? currentTrack.duration : 0) ||
    (audioEngine.duration && Number.isFinite(audioEngine.duration) ? audioEngine.duration : 0);

  const autoFlowLines = useMemo(() => {
    if (hasSynced || !plainLyrics) return [];
    return buildAutoFlowLines(plainLyrics, effectiveDuration, autoFlowAnchor);
  }, [hasSynced, plainLyrics, effectiveDuration, autoFlowAnchor]);

  const handleToggleTranslate = async () => {
    if (!currentTrack || isTranslating) return;
    if (showTranslation) {
      setShowTranslation(false);
      return;
    }

    const sourceLines = hasSynced
      ? syncedLines!.map((l) => l.text)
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
        showNoticeToast(t('lyrics.alreadyInLang'));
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
        showNoticeToast(t('lyrics.alreadyInLang'));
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
      showNoticeToast(t('lyrics.translateError'));
    } finally {
      if (translateAbortRef.current === controller) {
        translateAbortRef.current = null;
      }
      if (seq === translateSeqRef.current) {
        setIsTranslating(false);
      }
    }
  };

  // Active-line tracker: 0 work when lyrics panel is hidden/collapsed or tab is hidden;
  // only updates React state when the highlighted line index actually changes.
  useEffect(() => {
    if (!isPanelActive) return;

    if (!hasSynced && (!isAutoFlowActive || autoFlowLines.length === 0)) {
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
      } else if (isAutoFlowActive) {
        const nextPlain = computeAutoFlowActiveIndex(autoFlowLines, nowTime, syncOffsetSec);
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
  }, [
    isPanelActive,
    isPlaying,
    hasSynced,
    syncedLines,
    isAutoFlowActive,
    autoFlowLines,
    syncOffsetSec,
  ]);

  // Smooth auto-scroll on active line change (paused for 5s if user scrolled manually)
  useEffect(() => {
    if (!isPanelActive || isAutoScrollPaused) return;
    if (hasSynced && activeIndex >= 0) {
      activeLineRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    } else if (isAutoFlowActive && approxPlainIndex >= 0) {
      activeLineRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }
  }, [
    isPanelActive,
    activeIndex,
    approxPlainIndex,
    isAutoScrollPaused,
    hasSynced,
    isAutoFlowActive,
  ]);

  const handleReturnToActive = () => {
    clearManualPause();
    requestAnimationFrame(() => {
      activeLineRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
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

  /**
   * Tap-to-Sync (AUTO-FLOW mode): pins the tapped line strictly to currentTime
   * and proportionally recalibrates all remaining lines to the end of the track.
   */
  const handleTapToSyncAutoFlow = (lineIndex: number) => {
    if (!currentTrack) return;
    const liveTime = audioEngine.isPlaying
      ? audioEngine.getCurrentTime()
      : useMonolithStore.getState().currentTime;
    const safeTime = Math.max(0, Number.isFinite(liveTime) ? liveTime : 0);

    setAutoFlowAnchor({ lineIndex, anchorTimeSec: safeTime });
    if (Math.abs(syncOffsetSec) > 0.01) {
      setSyncOffsetSec(0);
      writeStoredOffset(currentTrack.id, 0);
    }
    setApproxPlainIndex(lineIndex);
    clearManualPause();
    showNoticeToast(t('lyrics.tapToSyncNotice'), 2000);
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
    ((hasSynced && activeIndex >= 0) || (isAutoFlowActive && approxPlainIndex >= 0));

  const showOffsetControls = hasSynced || isAutoFlowActive;

  const sourceTag = formatSourceTag(lyricsSource);
  const badgeLabel = hasSynced
    ? sourceTag
      ? `${t('lyrics.syncedBadge')} · ${sourceTag}`
      : t('lyrics.syncedBadge')
    : plainLyrics
    ? plainDisplayMode === 'auto-flow'
      ? `${t('lyrics.autoFlowBadge')}${sourceTag ? ` · ${sourceTag}` : ''}`
      : sourceTag
      ? `${t('lyrics.textLyricsBadge')} · ${sourceTag}`
      : t('lyrics.textLyricsBadge')
    : t('lyrics.engineBadge');

  const compactBadgeLabel = hasSynced
    ? t('lyrics.syncedBadge')
    : plainLyrics
    ? plainDisplayMode === 'auto-flow'
      ? t('lyrics.autoFlowBadge')
      : t('lyrics.staticToggle').toUpperCase()
    : t('lyrics.engineBadge');

  const handleCopyAllLyrics = async () => {
    const rawText = hasSynced
      ? syncedLines!.map((l) => l.text.trim()).filter(Boolean).join('\n')
      : plainLyrics?.trim() || '';
    if (!rawText) return;
    try {
      await navigator.clipboard.writeText(rawText);
      setCopiedLyrics(true);
      showNoticeToast(t('lyrics.copiedToast'), 1600);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedLyrics(false);
        copyTimerRef.current = null;
      }, 1500);
    } catch {}
  };

  const handleOpenShareCard = () => {
    const singablePlain = plainLines
      .map((s) => s.trim())
      .filter((s) => Boolean(s) && !isSectionHeaderLine(s));

    let preset: string[] = [];
    if (hasSynced && activeIndex >= 0) {
      preset = syncedLines!
        .slice(activeIndex, activeIndex + 2)
        .map((l) => l.text.trim())
        .filter(Boolean);
    } else if (isAutoFlowActive && approxPlainIndex >= 0) {
      preset = autoFlowLines
        .filter((l) => !l.isBlank && !l.isSectionHeader && l.index >= approxPlainIndex)
        .slice(0, 2)
        .map((l) => l.text.trim())
        .filter(Boolean);
    } else if (hasSynced) {
      preset = syncedLines!
        .slice(0, 2)
        .map((l) => l.text.trim())
        .filter(Boolean);
    } else {
      preset = singablePlain.slice(0, 2);
    }
    setShareCardModalOpen(true, preset.length > 0 ? preset : undefined);
  };

  return (
    <div className="flex flex-col h-full select-none">
      {/* Header Toolbar: ultra-compact floating strip in frameless mobile TheaterMode, full header elsewhere */}
      {isTheaterMobile ? (
        <div className="px-1.5 pt-0.5 pb-1.5 flex flex-col gap-1.5 shrink-0">
          <div className="flex items-center justify-between gap-1.5 px-2.5 py-1 rounded-full bg-black/35 backdrop-blur-sm border border-white/[0.08] min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              {!hasSynced && Boolean(plainLyrics) && !instrumental ? (
                <button
                  type="button"
                  onClick={() =>
                    setPlainDisplayMode((prev) => (prev === 'auto-flow' ? 'static' : 'auto-flow'))
                  }
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--accent)]/15 text-[var(--accent)] text-[10px] font-mono uppercase tracking-wider whitespace-nowrap shrink-0"
                  title={isAutoFlowActive ? t('lyrics.autoFlowHint') : t('lyrics.staticToggle')}
                >
                  <Sparkles className="w-2.5 h-2.5 shrink-0" />
                  <span>{compactBadgeLabel}</span>
                </button>
              ) : (
                <span
                  className="inline-flex items-center gap-1 text-[10px] font-mono uppercase tracking-wider text-[var(--accent)] whitespace-nowrap shrink-0"
                  title={badgeLabel}
                >
                  <Sparkles className="w-2.5 h-2.5 shrink-0" />
                  <span>{compactBadgeLabel}</span>
                </span>
              )}
              <span className="text-[11px] text-white/50 truncate min-w-0 hidden min-[400px]:inline">
                {resolvedMeta?.title || currentTrack.title}
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {(hasSynced || Boolean(plainLyrics)) && !instrumental && (
                <button
                  type="button"
                  onClick={handleToggleTranslate}
                  disabled={isTranslating}
                  className={`inline-flex items-center justify-center gap-1 h-7 px-2 rounded-full text-[10px] font-mono font-semibold whitespace-nowrap shrink-0 transition-colors disabled:opacity-50 ${
                    showTranslation
                      ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                      : 'bg-white/[0.08] text-white/80 hover:text-white'
                  }`}
                  title={t('lyrics.translateTooltip')}
                  aria-label={t('lyrics.translateBtn')}
                >
                  {isTranslating ? (
                    <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                  ) : (
                    <Languages className="w-3 h-3 shrink-0" />
                  )}
                  <span className="hidden min-[380px]:inline">{t('lyrics.translateBtn')}</span>
                </button>
              )}

              {(hasSynced || Boolean(plainLyrics)) && !instrumental && (
                <button
                  type="button"
                  onClick={() => void handleCopyAllLyrics()}
                  className="w-7 h-7 rounded-full flex items-center justify-center bg-white/[0.08] text-white/75 hover:text-white transition-colors shrink-0"
                  title={t('lyrics.copyAllTooltip')}
                  aria-label={t('lyrics.copyAllTooltip')}
                >
                  {copiedLyrics ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 shrink-0" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={handleOpenShareCard}
                className="w-7 h-7 rounded-full flex items-center justify-center bg-white/[0.08] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--accent-foreground)] transition-colors shrink-0"
                title={t('lyrics.shareQuoteTooltip')}
                aria-label={t('lyrics.shareQuote')}
              >
                <ImageDown className="w-3.5 h-3.5 shrink-0" />
              </button>

              {showOffsetControls && (
                <div
                  className="inline-flex items-center h-7 rounded-full bg-white/[0.07] overflow-hidden text-[10px] font-mono shrink-0"
                  title={t('lyrics.syncOffsetLabel')}
                >
                  <button
                    type="button"
                    onClick={() => updateSyncOffset(syncOffsetSec - 0.5)}
                    disabled={syncOffsetSec <= -15}
                    className="px-1.5 h-full text-white/75 hover:text-white disabled:opacity-30 transition-colors"
                    title="-0.5s"
                    aria-label="-0.5s"
                  >
                    -0.5
                  </button>
                  {Math.abs(syncOffsetSec) > 0.01 && (
                    <button
                      type="button"
                      onClick={() => updateSyncOffset(0)}
                      title={t('lyrics.syncOffsetResetTooltip')}
                      className="px-1 h-full text-[var(--accent)] font-bold tabular-nums"
                    >
                      {syncOffsetSec > 0 ? `+${syncOffsetSec.toFixed(1)}` : syncOffsetSec.toFixed(1)}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => updateSyncOffset(syncOffsetSec + 0.5)}
                    disabled={syncOffsetSec >= 15}
                    className="px-1.5 h-full text-white/75 hover:text-white disabled:opacity-30 transition-colors"
                    title="+0.5s"
                    aria-label="+0.5s"
                  >
                    +0.5
                  </button>
                </div>
              )}

              {(hasSynced || Boolean(plainLyrics)) && !instrumental && (
                <button
                  type="button"
                  onClick={() => void handleCopyAllLyrics()}
                  className="w-7 h-7 rounded-full flex items-center justify-center bg-[var(--surface-2)] text-white/65 border border-[var(--border-subtle)] hover:text-white hover:border-[var(--border-active)] shrink-0 transition-colors"
                  title={t('lyrics.copyAllTooltip')}
                  aria-label={t('lyrics.copyAllTooltip')}
                >
                  {copiedLyrics ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={handleToggleSearchPanel}
                className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                  showRefineForm
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)]'
                    : 'bg-white/[0.08] text-white/75 hover:text-white'
                }`}
                title={t('lyrics.refineTooltip')}
                aria-label={t('lyrics.refineTooltip')}
              >
                {showRefineForm ? <X className="w-3.5 h-3.5" /> : <Search className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          <AnimatePresence>
            {statusNotice && (
              <motion.div
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                className="px-3 py-1 rounded-full bg-black/55 backdrop-blur-sm border border-[var(--border-active)] text-[11px] font-mono text-white/90 text-center self-center max-w-full truncate"
              >
                {statusNotice}
              </motion.div>
            )}
          </AnimatePresence>

          <AnimatePresence>
            {showRefineForm && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                className="overflow-hidden rounded-2xl bg-black/75 backdrop-blur-md border border-white/[0.1] p-2.5 space-y-2"
              >
                <form onSubmit={handleRefineSubmit} className="flex gap-1.5">
                  <input
                    type="text"
                    value={candidateQuery}
                    onChange={(e) => setCandidateQuery(e.target.value)}
                    placeholder={t('lyrics.searchQueryPlaceholder')}
                    className="flex-1 min-w-0 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-black/55 border border-white/15 focus:border-[var(--accent)] text-xs text-white placeholder-white/35 focus:outline-none font-mono"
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
                  <button
                    type="button"
                    onClick={() => loadLyrics({ bypassCache: true })}
                    disabled={isLoading}
                    className="w-8 h-8 rounded-[var(--radius-sm)] flex items-center justify-center bg-white/[0.08] text-white/75 hover:text-white shrink-0 disabled:opacity-40"
                    title={t('lyrics.refetchTooltip')}
                    aria-label={t('lyrics.refetchTooltip')}
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                  </button>
                </form>

                {isSearchingCandidates ? (
                  <div className="py-2 text-center text-[11px] font-mono text-white/45">
                    {t('lyrics.searchingCandidates')}
                  </div>
                ) : candidates.length > 0 ? (
                  <div className="max-h-40 overflow-y-auto overscroll-contain scrollbar-none rounded-[var(--radius-sm)] bg-black/50 border border-white/[0.08] divide-y divide-white/[0.05]">
                    {candidates.map((cand) => (
                      <button
                        key={`cand-m-${cand.id}`}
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
      ) : (
        <div
          className={`@container ${
            compact ? 'px-3 py-2.5' : 'px-4 py-3'
          } border-b border-white/[0.06] flex flex-col gap-2 shrink-0`}
        >
          {/* Row 1: Source / AUTO-FLOW badge (+ optional track title & artist outside Zen Theater) */}
          <div className="flex flex-col min-w-0 w-full">
            <div className={`flex items-center justify-between gap-2 min-w-0 ${hideTrackMeta ? 'pr-8' : ''}`}>
              <div
                className="inline-flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-[var(--accent)] whitespace-nowrap shrink-0 max-w-full"
                title={isAutoFlowActive ? t('lyrics.autoFlowHint') : undefined}
              >
                <Sparkles className="w-3 h-3 shrink-0" />
                <span className="truncate">{badgeLabel}</span>
              </div>

              {!hasSynced && Boolean(plainLyrics) && !instrumental && (
                <div className="inline-flex items-center rounded-full bg-black/45 border border-[var(--border-subtle)] p-0.5 text-[9px] font-mono shrink-0">
                  <button
                    type="button"
                    onClick={() => setPlainDisplayMode('auto-flow')}
                    className={`px-2 py-0.5 rounded-full transition-colors whitespace-nowrap ${
                      plainDisplayMode === 'auto-flow'
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold'
                        : 'text-white/55 hover:text-white'
                    }`}
                  >
                    {t('lyrics.autoFlowToggle')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPlainDisplayMode('static')}
                    className={`px-2 py-0.5 rounded-full transition-colors whitespace-nowrap ${
                      plainDisplayMode === 'static'
                        ? 'bg-white/15 text-white font-bold'
                        : 'text-white/55 hover:text-white'
                    }`}
                  >
                    {t('lyrics.staticToggle')}
                  </button>
                </div>
              )}
            </div>

            {isAutoFlowActive && (
              <div className="text-[10px] font-mono text-white/45 truncate mt-0.5">
                {t('lyrics.autoFlowHint')}
              </div>
            )}

            {!hideTrackMeta && (
              <>
                <div className="text-xs font-semibold text-white truncate min-w-0 w-full mt-1">
                  {resolvedMeta?.title || currentTrack.title}
                </div>
                <div className="text-[11px] text-white/45 truncate min-w-0 w-full">
                  {resolvedMeta?.artist || currentTrack.artist}
                </div>
              </>
            )}
          </div>

          {/* Row 2: Actions toolbar */}
          <div className="flex items-center justify-between gap-1.5 flex-wrap min-w-0">
            <div className="flex items-center gap-1.5 shrink-0">
              {(hasSynced || Boolean(plainLyrics)) && !instrumental && (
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
              {(hasSynced || Boolean(plainLyrics)) && !instrumental && (
                <button
                  type="button"
                  onClick={() => void handleCopyAllLyrics()}
                  className="w-7 h-7 rounded-full flex items-center justify-center bg-white/[0.08] text-white/75 hover:text-white transition-colors shrink-0"
                  title={t('lyrics.copyAllTooltip')}
                  aria-label={t('lyrics.copyAllTooltip')}
                >
                  {copiedLyrics ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 shrink-0" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={handleOpenShareCard}
                className="inline-flex items-center justify-center gap-1.5 h-7 min-w-7 px-2 @[440px]:px-2.5 rounded-full bg-[var(--accent)]/15 text-[var(--accent)] border border-[var(--border-active)] hover:bg-[var(--accent)] hover:text-[var(--accent-foreground)] text-xs font-mono font-semibold whitespace-nowrap shrink-0 transition-colors"
                title={t('lyrics.shareQuoteTooltip')}
                aria-label={t('lyrics.shareQuote')}
              >
                <ImageDown className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden @[440px]:inline">{t('lyrics.shareQuote')}</span>
              </button>
            </div>

            <div className="flex items-center gap-1 shrink-0 ml-auto">
              {showOffsetControls && (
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
              {(hasSynced || Boolean(plainLyrics)) && !instrumental && (
                <button
                  type="button"
                  onClick={() => void handleCopyAllLyrics()}
                  className="w-7 h-7 rounded-full flex items-center justify-center bg-[var(--surface-2)] text-white/65 border border-[var(--border-subtle)] hover:text-white hover:border-[var(--border-active)] shrink-0 transition-colors"
                  title={t('lyrics.copyAllTooltip')}
                  aria-label={t('lyrics.copyAllTooltip')}
                >
                  {copiedLyrics ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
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

          {/* Status / Translate / Tap-to-Sync Toast */}
          <AnimatePresence>
            {statusNotice && (
              <motion.div
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                className="px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)]/12 border border-[var(--border-active)] text-[11px] font-mono text-white/85"
              >
                {statusNotice}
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
                  <div className="max-h-48 overflow-y-auto overscroll-contain rounded-[var(--radius-sm)] bg-black/55 border border-[var(--border-subtle)] divide-y divide-white/[0.05]">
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
      )}

      {/* Main Scrollable Lyrics Stage (no text-selection highlight on click/micro-drag; use Copy button) */}
      <div className="relative flex-1 min-h-0 flex flex-col">
        <div
          ref={scrollContainerRef}
          onWheel={pauseAutoScrollTemporarily}
          onTouchStart={pauseAutoScrollTemporarily}
          style={{
            maskImage: isTheaterMobile
              ? 'linear-gradient(to bottom, transparent 0%, black 14%, black 86%, transparent 100%)'
              : 'linear-gradient(to bottom, transparent 0%, black 12%, black 88%, transparent 100%)',
            WebkitMaskImage: isTheaterMobile
              ? 'linear-gradient(to bottom, transparent 0%, black 14%, black 86%, transparent 100%)'
              : 'linear-gradient(to bottom, transparent 0%, black 12%, black 88%, transparent 100%)',
          }}
          className={`flex-1 overflow-y-auto overscroll-contain select-none scroll-smooth ${
            isTheaterMobile ? 'scrollbar-none px-2.5 sm:px-5 py-10' : 'px-4 py-8'
          }`}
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
          ) : hasSynced ? (
            <div className="space-y-4 py-10">
              {syncedLines!.map((line, idx) => {
                const isActive = idx === activeIndex;
                const isPast = activeIndex >= 0 && idx < activeIndex;
                return (
                  <button
                    key={`${line.time}-${idx}`}
                    ref={isActive ? activeLineRef : undefined}
                    type="button"
                    onClick={() => handleSeekToLine(line.time)}
                    className={`block w-full font-display leading-snug transition-[color,transform,background-color] duration-200 cursor-pointer rounded-[var(--radius-sm)] px-2 py-1 ${
                      isTheaterMobile ? 'text-center origin-center' : 'text-left origin-left'
                    } ${
                      isActive
                        ? isTheaterMobile
                          ? 'text-xl sm:text-2xl font-extrabold text-[var(--accent)] scale-[1.03]'
                          : 'text-lg sm:text-xl font-extrabold text-[var(--accent)] scale-[1.02] bg-white/[0.04]'
                        : isPast
                        ? isTheaterMobile
                          ? 'text-base font-semibold text-white/35 hover:text-white/80'
                          : 'text-sm sm:text-base font-semibold text-white/30 hover:text-white/80'
                        : isTheaterMobile
                        ? 'text-base font-semibold text-white/55 hover:text-white/90'
                        : 'text-sm sm:text-base font-semibold text-white/45 hover:text-white/85'
                    }`}
                    style={
                      isActive
                        ? {
                            textShadow: isTheaterMobile
                              ? '0 2px 18px rgba(0, 0, 0, 0.9), 0 0 18px rgba(var(--accent-rgb), 0.45)'
                              : '0 0 16px rgba(var(--accent-rgb), 0.35)',
                          }
                        : isTheaterMobile
                        ? { textShadow: '0 1px 10px rgba(0, 0, 0, 0.85)' }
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
          ) : plainLyrics && isAutoFlowActive ? (
            <div className="space-y-3.5 py-10">
              {autoFlowLines.map((line) => {
                if (line.isBlank) {
                  return <div key={`af-gap-${line.index}`} className="h-2.5" />;
                }
                if (line.isSectionHeader) {
                  return (
                    <div
                      key={`af-sec-${line.index}`}
                      className={`pt-3 pb-0.5 px-2 text-[10px] font-mono uppercase tracking-[0.2em] text-white/35 select-none ${
                        isTheaterMobile ? 'text-center' : ''
                      }`}
                    >
                      {line.text}
                    </div>
                  );
                }
                const isActive = line.index === approxPlainIndex;
                const isPast = approxPlainIndex >= 0 && line.index < approxPlainIndex;
                return (
                  <button
                    key={`af-line-${line.index}`}
                    ref={isActive ? activeLineRef : undefined}
                    type="button"
                    onClick={() => handleTapToSyncAutoFlow(line.index)}
                    className={`block w-full font-display leading-snug transition-[color,transform,background-color] duration-200 cursor-pointer rounded-[var(--radius-sm)] px-2 py-1 ${
                      isTheaterMobile ? 'text-center origin-center' : 'text-left origin-left'
                    } ${
                      isActive
                        ? isTheaterMobile
                          ? 'text-xl sm:text-2xl font-extrabold text-[var(--accent)] scale-[1.03]'
                          : 'text-lg sm:text-xl font-extrabold text-[var(--accent)] scale-[1.02] bg-white/[0.04]'
                        : isPast
                        ? isTheaterMobile
                          ? 'text-base font-semibold text-white/35 hover:text-white/80'
                          : 'text-sm sm:text-base font-semibold text-white/30 hover:text-white/80'
                        : isTheaterMobile
                        ? 'text-base font-semibold text-white/55 hover:text-white/90'
                        : 'text-sm sm:text-base font-semibold text-white/45 hover:text-white/85'
                    }`}
                    style={
                      isActive
                        ? {
                            textShadow: isTheaterMobile
                              ? '0 2px 18px rgba(0, 0, 0, 0.9), 0 0 18px rgba(var(--accent-rgb), 0.45)'
                              : '0 0 16px rgba(var(--accent-rgb), 0.35)',
                          }
                        : isTheaterMobile
                        ? { textShadow: '0 1px 10px rgba(0, 0, 0, 0.85)' }
                        : undefined
                    }
                    title={t('lyrics.tapToSyncTooltip')}
                  >
                    <span className="block">{line.text}</span>
                    {showTranslation &&
                      translatedLines?.[line.index] &&
                      translatedLines[line.index].trim().toLowerCase() !==
                        line.text.trim().toLowerCase() && (
                        <span
                          className={`block font-sans font-normal leading-snug mt-0.5 ${
                            isActive ? 'text-xs sm:text-sm text-white/75' : 'text-xs text-white/40'
                          }`}
                        >
                          {translatedLines[line.index]}
                        </span>
                      )}
                  </button>
                );
              })}
            </div>
          ) : plainLyrics ? (
            <div className="space-y-1.5 py-6">
              {plainLines.map((line, idx) => {
                const trimmed = line.trim();
                if (!trimmed) {
                  return <div key={`plain-gap-${idx}`} className="h-3" />;
                }
                if (isSectionHeaderLine(trimmed)) {
                  return (
                    <div
                      key={`plain-sec-${idx}`}
                      className={`pt-3 pb-0.5 px-2 text-[10px] font-mono uppercase tracking-[0.2em] text-white/35 select-none ${
                        isTheaterMobile ? 'text-center' : ''
                      }`}
                    >
                      {trimmed}
                    </div>
                  );
                }
                return (
                  <p
                    key={`plain-line-${idx}`}
                    className={`font-sans text-sm leading-relaxed rounded-[var(--radius-sm)] px-2 py-0.5 ${
                      isTheaterMobile ? 'text-center text-white/85' : 'text-white/80'
                    }`}
                    style={isTheaterMobile ? { textShadow: '0 1px 10px rgba(0, 0, 0, 0.85)' } : undefined}
                  >
                    <span className="block">{trimmed}</span>
                    {showTranslation &&
                      translatedLines?.[idx] &&
                      translatedLines[idx].trim().toLowerCase() !== trimmed.toLowerCase() && (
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
              {(hasSynced || Boolean(plainLyrics)) && !instrumental && (
                <button
                  type="button"
                  onClick={() => void handleCopyAllLyrics()}
                  className="w-7 h-7 rounded-full flex items-center justify-center bg-[var(--surface-2)] text-white/65 border border-[var(--border-subtle)] hover:text-white hover:border-[var(--border-active)] shrink-0 transition-colors"
                  title={t('lyrics.copyAllTooltip')}
                  aria-label={t('lyrics.copyAllTooltip')}
                >
                  {copiedLyrics ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              )}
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

        {/* Return to active synced / AUTO-FLOW line button */}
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
