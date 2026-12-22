'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  buildKaraokeWordSegments,
  cacheTrackLyricsSelection,
  computeAutoFlowActiveIndex,
  computeKaraokeLineProgress,
  computeLyricsScrollTarget,
  computeScrollDampingStep,
  computeSyncedLineSweepWindow,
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
  heardClockSec: number
): number {
  if (!syncedLines || syncedLines.length === 0) return -1;
  const effectiveTime = Math.max(0, Number.isFinite(heardClockSec) ? heardClockSec : 0);
  // Binary search for O(log n) 144Hz per-frame accuracy
  let lo = 0;
  let hi = syncedLines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (syncedLines[mid].time <= effectiveTime) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

function getHeardLyricClockSec(syncOffsetSec: number, overrideAudioTime?: number): number {
  const isLive = typeof overrideAudioTime !== 'number' && audioEngine.isPlaying;
  const rawAudioTime =
    typeof overrideAudioTime === 'number'
      ? overrideAudioTime
      : isLive
      ? audioEngine.getPreciseCurrentTime()
      : useMonolithStore.getState().currentTime;
  const outputLatencySec = isLive ? audioEngine.getOutputLatencySec() : 0;
  const rate = Math.max(0.5, Math.min(2.0, audioEngine.playbackRate || 1));
  // Compensate real hardware output latency (WASAPI/Bluetooth) + crisp 90ms vocal read-ahead scaled by playbackRate
  return Math.max(0, rawAudioTime - outputLatencySec + 0.09 * rate + syncOffsetSec);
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

export const LiveLyrics: React.FC<LiveLyricsProps> = (props) => {
  const trackId = useMonolithStore((s) => s.currentTrack?.id ?? 'none');
  const [plainDisplayMode, setPlainDisplayMode] = useState<'auto-flow' | 'static'>('auto-flow');
  return (
    <LiveLyricsInner
      key={trackId}
      {...props}
      plainDisplayMode={plainDisplayMode}
      setPlainDisplayMode={setPlainDisplayMode}
    />
  );
};

interface LiveLyricsInnerProps extends LiveLyricsProps {
  plainDisplayMode: 'auto-flow' | 'static';
  setPlainDisplayMode: React.Dispatch<React.SetStateAction<'auto-flow' | 'static'>>;
}

const LiveLyricsInner: React.FC<LiveLyricsInnerProps> = ({
  compact = false,
  isActiveOverride,
  variant = 'default',
  hideTrackMeta = false,
  plainDisplayMode,
  setPlainDisplayMode,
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

  // AUTO-FLOW Tap-to-Sync anchor for plain lyrics
  const [autoFlowAnchor, setAutoFlowAnchor] = useState<AutoFlowAnchor | null>(null);

  // Line-index-only state (re-renders only when the active line actually changes, not every tick)
  const [rawActiveIndex, setActiveIndex] = useState<number>(-1);
  const [rawApproxPlainIndex, setApproxPlainIndex] = useState<number>(-1);
  const [syncOffsetSec, setSyncOffsetSec] = useState<number>(() =>
    currentTrack ? readStoredOffset(currentTrack.id) : 0
  );

  // Manual scroll pause (5s) + quick Return pill
  const [isAutoScrollPaused, setIsAutoScrollPaused] = useState(false);

  // Candidate Search Drawer state
  const [showRefineForm, setShowRefineForm] = useState(false);
  const [candidateQuery, setCandidateQuery] = useState(() => {
    if (!currentTrack) return '';
    const cleaned = normalizeTrackQuery(currentTrack.title, currentTrack.artist);
    return `${cleaned.artist} ${cleaned.title}`.trim() || currentTrack.title;
  });
  const [candidates, setCandidates] = useState<LyricsCandidate[]>([]);
  const [isSearchingCandidates, setIsSearchingCandidates] = useState(false);
  const [hasSearchedCandidates, setHasSearchedCandidates] = useState(false);

  // Inline Translation / Notice state (keyed by active locale so locale switch clears cleanly without sync setState in effect)
  const [translationState, setTranslationState] = useState<{
    locale: string;
    show: boolean;
    lines: string[] | null;
    translating: boolean;
  }>({ locale, show: false, lines: null, translating: false });
  const showTranslation = translationState.locale === locale && translationState.show;
  const translatedLines = translationState.locale === locale ? translationState.lines : null;
  const isTranslating = translationState.locale === locale && translationState.translating;

  const setShowTranslation = (show: boolean) => {
    setTranslationState((prev) => ({
      locale,
      show,
      lines: prev.locale === locale ? prev.lines : null,
      translating: prev.locale === locale ? prev.translating : false,
    }));
  };
  const setTranslatedLines = (lines: string[] | null) => {
    setTranslationState((prev) => ({
      locale,
      show: prev.locale === locale ? prev.show : false,
      lines,
      translating: prev.locale === locale ? prev.translating : false,
    }));
  };
  const setIsTranslating = (translating: boolean) => {
    setTranslationState((prev) => ({
      locale,
      show: prev.locale === locale ? prev.show : false,
      lines: prev.locale === locale ? prev.lines : null,
      translating,
    }));
  };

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
  const activeLineTextRef = useRef<HTMLSpanElement | null>(null);
  const activeGlowRef = useRef<HTMLDivElement | null>(null);
  const lyricsListRef = useRef<HTMLDivElement | null>(null);
  const glowInitializedRef = useRef<boolean>(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const fetchedWithDurationRef = useRef<number>(0);
  const syncedDurationSecRef = useRef<number | undefined>(undefined);
  const durationResyncDoneRef = useRef<boolean>(false);
  const manualPauseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollPausedRef = useRef<boolean>(false);
  const scrollRafRef = useRef<number | null>(null);
  const scrollTargetRef = useRef<number>(0);
  const scrollLastTsRef = useRef<number>(0);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [enableBlurEffect, setEnableBlurEffect] = useState(true);
  const requestSeqRef = useRef<number>(0);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const candidateSeqRef = useRef<number>(0);
  const translateSeqRef = useRef<number>(0);
  const translateAbortRef = useRef<AbortController | null>(null);
  const loadedTrackIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const nav = navigator as Navigator & { deviceMemory?: number };
    const isCoarsePointer = Boolean(window.matchMedia?.('(pointer: coarse)').matches);
    const lowCores = typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency <= 4;
    const lowMemory = typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 3;
    const isWeakMobileGpu = isCoarsePointer && (lowCores || lowMemory);

    const updatePrefs = () => {
      const reduced = Boolean(mq?.matches);
      setPrefersReducedMotion(reduced);
      setEnableBlurEffect(!reduced && !isWeakMobileGpu);
    };
    updatePrefs();
    mq?.addEventListener?.('change', updatePrefs);
    return () => {
      mq?.removeEventListener?.('change', updatePrefs);
    };
  }, []);

  const stopScrollAnimation = useCallback(() => {
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    scrollLastTsRef.current = 0;
  }, []);

  const animateScrollToActiveLine = useCallback(
    (immediate = false) => {
      const container = scrollContainerRef.current;
      const lineEl = activeLineRef.current;
      if (!container || !lineEl) return;

      const containerRect = container.getBoundingClientRect();
      const lineRect = lineEl.getBoundingClientRect();
      if (containerRect.height <= 0) return;

      const lineOffsetTop = container.scrollTop + (lineRect.top - containerRect.top);
      const target = computeLyricsScrollTarget({
        containerHeight: container.clientHeight,
        scrollHeight: container.scrollHeight,
        lineOffsetTop,
        lineHeight: lineRect.height,
        anchorRatio: isTheaterMobile ? 0.42 : 0.38,
      });

      if (immediate || prefersReducedMotion) {
        stopScrollAnimation();
        container.scrollTop = target;
        return;
      }

      scrollTargetRef.current = target;
      if (scrollRafRef.current !== null) return;

      const tick = (now: number) => {
        if (scrollPausedRef.current || !scrollContainerRef.current) {
          scrollRafRef.current = null;
          scrollLastTsRef.current = 0;
          return;
        }
        const dtSec = scrollLastTsRef.current ? (now - scrollLastTsRef.current) / 1000 : 0.016;
        scrollLastTsRef.current = now;
        const { nextScrollTop, settled } = computeScrollDampingStep(
          scrollContainerRef.current.scrollTop,
          scrollTargetRef.current,
          dtSec,
          7.5
        );
        scrollContainerRef.current.scrollTop = nextScrollTop;
        if (settled) {
          scrollRafRef.current = null;
          scrollLastTsRef.current = 0;
          return;
        }
        scrollRafRef.current = requestAnimationFrame(tick);
      };

      scrollLastTsRef.current = performance.now();
      scrollRafRef.current = requestAnimationFrame(tick);
    },
    [isTheaterMobile, prefersReducedMotion, stopScrollAnimation]
  );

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
    scrollPausedRef.current = false;
    setIsAutoScrollPaused(false);
  };

  const pauseAutoScrollTemporarily = () => {
    stopScrollAnimation();
    scrollPausedRef.current = true;
    if (manualPauseTimerRef.current) {
      clearTimeout(manualPauseTimerRef.current);
    }
    setIsAutoScrollPaused(true);
    manualPauseTimerRef.current = setTimeout(() => {
      manualPauseTimerRef.current = null;
      scrollPausedRef.current = false;
      setIsAutoScrollPaused(false);
    }, 3800);
  };

  useEffect(() => {
    return () => {
      stopScrollAnimation();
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
  }, [stopScrollAnimation]);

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
    const targetTrackId = currentTrack.id;
    setIsLoading(true);
    setNotFound(false);

    try {
      const liveDur =
        (currentTrack.duration && currentTrack.duration > 0 ? currentTrack.duration : 0) ||
        (audioEngine.duration && Number.isFinite(audioEngine.duration) ? Math.round(audioEngine.duration) : 0);
      fetchedWithDurationRef.current = liveDur;
      const trackForQuery =
        liveDur > 0 && currentTrack.duration !== liveDur
          ? { ...currentTrack, duration: liveDur }
          : currentTrack;

      const result = await fetchTrackLyrics(trackForQuery, {
        bypassCache: opts?.bypassCache,
        customArtist: opts?.artistOverride,
        customTitle: opts?.titleOverride,
        signal: controller.signal,
      });

      const activeStoreTrackId = useMonolithStore.getState().currentTrack?.id;
      if (
        seq !== requestSeqRef.current ||
        controller.signal.aborted ||
        activeStoreTrackId !== targetTrackId
      ) {
        return;
      }

      if (result.candidates && result.candidates.length > 0) {
        setCandidates(result.candidates);
      }

      if (!result.success) {
        setSyncedLines(null);
        setPlainLyrics(null);
        setLyricsSource(undefined);
        syncedDurationSecRef.current = undefined;
        setInstrumental(false);
        setResolvedMeta(null);
        setAutoFlowAnchor(null);
        setNotFound(true);
      } else {
        setSyncedLines(result.syncedLyrics);
        setPlainLyrics(result.plainLyrics);
        setLyricsSource(result.source);
        syncedDurationSecRef.current = result.syncedDurationSec;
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
    const applied = cacheTrackLyricsSelection(currentTrack, candidate);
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
    translateSeqRef.current += 1;
    if (translateAbortRef.current) {
      translateAbortRef.current.abort();
      translateAbortRef.current = null;
    }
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

  const activeIndex = hasSynced ? rawActiveIndex : -1;
  const approxPlainIndex =
    !hasSynced && isAutoFlowActive && autoFlowLines.length > 0 ? rawApproxPlainIndex : -1;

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

  // If lyrics were initially fetched while track duration was 0 (before audio metadata loaded)
  // and the LRCLIB match differs from actual audio duration by > 3s, re-query once with exact duration
  useEffect(() => {
    if (
      !isPanelActive ||
      !currentTrack ||
      isLoading ||
      durationResyncDoneRef.current ||
      fetchedWithDurationRef.current > 0 ||
      effectiveDuration < 20 ||
      lyricsSource === 'ytmusic'
    ) {
      return;
    }
    const matchedDur = syncedDurationSecRef.current;
    const needsDurationResync =
      !hasSynced || (typeof matchedDur === 'number' && Math.abs(matchedDur - effectiveDuration) > 3);
    if (needsDurationResync) {
      durationResyncDoneRef.current = true;
      void loadLyrics({ bypassCache: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPanelActive, currentTrack?.id, effectiveDuration, isLoading, hasSynced, lyricsSource]);

  // Map singable AUTO-FLOW line indices to dense ordinal positions so stanza breaks don't skew visual depth
  const autoFlowOrdinalByIndex = useMemo(() => {
    const map = new Map<number, number>();
    let ord = 0;
    for (const row of autoFlowLines) {
      if (!row.isBlank && !row.isSectionHeader) {
        map.set(row.index, ord++);
      }
    }
    return map;
  }, [autoFlowLines]);

  const activeAutoFlowOrdinal =
    approxPlainIndex >= 0 ? autoFlowOrdinalByIndex.get(approxPlainIndex) ?? -1 : -1;

  // Precompute sequential word segments for ONLY the active lyric line (zero reflow, sequential wrap)
  const activeLineText = useMemo(() => {
    if (hasSynced && syncedLines && activeIndex >= 0 && syncedLines[activeIndex]) {
      return syncedLines[activeIndex].text || '♪';
    }
    if (isAutoFlowActive && approxPlainIndex >= 0 && autoFlowLines.length > 0) {
      const hit = autoFlowLines.find((l) => l.index === approxPlainIndex);
      return hit?.text || '';
    }
    return '';
  }, [hasSynced, syncedLines, activeIndex, isAutoFlowActive, approxPlainIndex, autoFlowLines]);

  const activeWordSegments = useMemo(
    () => buildKaraokeWordSegments(activeLineText),
    [activeLineText]
  );

  // Compute natural vocal-paced [startSec, endSec] sweep window + optional word-level ELRC timings
  const activeLineWindow = useMemo<{
    startSec: number;
    endSec: number;
    words?: SyncedLyricLine['words'];
  } | null>(() => {
    if (hasSynced && syncedLines && activeIndex >= 0 && syncedLines[activeIndex]) {
      const line = syncedLines[activeIndex];
      const nextTime = syncedLines[activeIndex + 1]?.time;
      const win = computeSyncedLineSweepWindow({
        line,
        nextLineTime: nextTime,
        trackDurationSec: effectiveDuration,
      });
      return { ...win, words: line.words };
    }
    if (isAutoFlowActive && approxPlainIndex >= 0 && autoFlowLines.length > 0) {
      const currPos = autoFlowLines.findIndex((l) => l.index === approxPlainIndex);
      if (currPos >= 0) {
        const startSec = autoFlowLines[currPos].estimatedTime;
        const nextSingable = autoFlowLines
          .slice(currPos + 1)
          .find((l) => !l.isBlank && !l.isSectionHeader);
        const fallbackEnd =
          effectiveDuration > startSec + 0.5 ? Math.min(effectiveDuration, startSec + 5.5) : startSec + 3.6;
        const endSec =
          nextSingable && nextSingable.estimatedTime > startSec + 0.15
            ? nextSingable.estimatedTime
            : fallbackEnd;
        return { startSec, endSec };
      }
    }
    return null;
  }, [hasSynced, syncedLines, activeIndex, isAutoFlowActive, approxPlainIndex, autoFlowLines, effectiveDuration]);

  // Refs read inside the single 60-144Hz rAF loop so the loop stays stable with zero React re-renders per frame
  const activeIndexRef = useRef<number>(activeIndex);
  const approxPlainIndexRef = useRef<number>(approxPlainIndex);
  const activeLineWindowRef = useRef(activeLineWindow);
  const activeWordSegmentsRef = useRef(activeWordSegments);

  useEffect(() => {
    activeIndexRef.current = activeIndex;
    approxPlainIndexRef.current = approxPlainIndex;
    activeLineWindowRef.current = activeLineWindow;
    activeWordSegmentsRef.current = activeWordSegments;
  }, [activeIndex, approxPlainIndex, activeLineWindow, activeWordSegments]);

  // Unified 60-144Hz rAF lyrics clock: eliminates 150ms setInterval lag AND drives smooth per-word karaoke fill
  // from the exact same hardware-latency-compensated interpolated audio clock (zero React setState per frame).
  useEffect(() => {
    if (!isPanelActive) return;

    if (!hasSynced && (!isAutoFlowActive || autoFlowLines.length === 0)) {
      return;
    }

    let rafId: number | null = null;

    const syncFrame = (overrideAudioTime?: number) => {
      const heardClockSec = getHeardLyricClockSec(syncOffsetSec, overrideAudioTime);

      if (hasSynced) {
        const nextActive = computeSyncedActiveIndex(syncedLines, heardClockSec);
        if (nextActive !== activeIndexRef.current) {
          activeIndexRef.current = nextActive;
          setActiveIndex(nextActive);
        }
        if (approxPlainIndexRef.current !== -1) {
          approxPlainIndexRef.current = -1;
          setApproxPlainIndex(-1);
        }
      } else if (isAutoFlowActive) {
        // computeAutoFlowActiveIndex already adds +0.15 internally; subtract 0.15 so both modes share the exact heardClockSec
        const nextPlain = computeAutoFlowActiveIndex(autoFlowLines, heardClockSec - 0.15, 0);
        if (nextPlain !== approxPlainIndexRef.current) {
          approxPlainIndexRef.current = nextPlain;
          setApproxPlainIndex(nextPlain);
        }
        if (activeIndexRef.current !== -1) {
          activeIndexRef.current = -1;
          setActiveIndex(-1);
        }
      }

      const win = activeLineWindowRef.current;
      const el = activeLineTextRef.current;
      if (win && el && !prefersReducedMotion) {
        const progress = computeKaraokeLineProgress({
          nowSec: heardClockSec,
          startSec: win.startSec,
          endSec: win.endSec,
          lineWords: win.words,
          segments: activeWordSegmentsRef.current,
        });
        el.style.setProperty('--p', progress.toFixed(4));
      }
    };

    const stopLoop = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const loop = () => {
      if (document.hidden || !isPlaying) {
        rafId = null;
        return;
      }
      syncFrame();
      rafId = requestAnimationFrame(loop);
    };

    const startLoop = () => {
      if (!isPlaying || document.hidden || rafId !== null) return;
      rafId = requestAnimationFrame(loop);
    };

    const handleVisibility = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        syncFrame();
        startLoop();
      }
    };

    syncFrame();
    startLoop();
    document.addEventListener('visibilitychange', handleVisibility);

    // Sync immediately on manual seeks while paused
    const unsubSeek = useMonolithStore.subscribe((state, prev) => {
      if (!state.isPlaying && state.currentTime !== prev.currentTime && !document.hidden) {
        syncFrame(state.currentTime);
      }
    });

    return () => {
      stopLoop();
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
    prefersReducedMotion,
  ]);

  // Immediately paint the initial --p right after React commits a newly activated line
  useEffect(() => {
    if (!isPanelActive || !activeLineWindow || prefersReducedMotion) return;
    const el = activeLineTextRef.current;
    if (!el) return;
    const heardClockSec = getHeardLyricClockSec(syncOffsetSec);
    const progress = computeKaraokeLineProgress({
      nowSec: heardClockSec,
      startSec: activeLineWindow.startSec,
      endSec: activeLineWindow.endSec,
      lineWords: activeLineWindow.words,
      segments: activeWordSegments,
    });
    el.style.setProperty('--p', progress.toFixed(4));
  }, [isPanelActive, activeLineWindow, activeWordSegments, syncOffsetSec, prefersReducedMotion]);

  // Position & smoothly glide the translucent theme-tinted glow block behind the active line
  const syncActiveGlowBlock = useCallback(
    (snapImmediate = false) => {
      const glowEl = activeGlowRef.current;
      const lineEl = activeLineRef.current;
      if (!glowEl) return;

      const hasLine = Boolean(
        lineEl && ((hasSynced && activeIndex >= 0) || (isAutoFlowActive && approxPlainIndex >= 0))
      );
      if (!hasLine || !lineEl) {
        glowEl.style.opacity = '0';
        return;
      }

      const top = lineEl.offsetTop;
      const height = lineEl.offsetHeight;
      if (height <= 0) return;

      const shouldSnap = snapImmediate || prefersReducedMotion || !glowInitializedRef.current;
      if (shouldSnap) {
        const prevTransition = glowEl.style.transition;
        glowEl.style.transition = 'none';
        glowEl.style.transform = `translate3d(0, ${top}px, 0)`;
        glowEl.style.height = `${height}px`;
        // Flush layout once so subsequent line switches glide smoothly from this anchor
        void glowEl.offsetHeight;
        glowEl.style.transition = prevTransition;
        glowEl.style.opacity = '1';
        glowInitializedRef.current = true;
        return;
      }

      glowEl.style.transform = `translate3d(0, ${top}px, 0)`;
      glowEl.style.height = `${height}px`;
      glowEl.style.opacity = '1';
    },
    [hasSynced, activeIndex, isAutoFlowActive, approxPlainIndex, prefersReducedMotion]
  );

  // Reset glow anchor cleanly when switching tracks or display mode
  useEffect(() => {
    glowInitializedRef.current = false;
  }, [currentTrack?.id, hasSynced, isAutoFlowActive]);

  // Glide glow block whenever active line, translation visibility, or container width changes
  useEffect(() => {
    if (!isPanelActive) return;
    const rafId = requestAnimationFrame(() => {
      syncActiveGlowBlock(false);
    });
    const listEl = lyricsListRef.current;
    let observer: ResizeObserver | null = null;
    if (listEl && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        syncActiveGlowBlock(true);
      });
      observer.observe(listEl);
    }
    return () => {
      cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  }, [isPanelActive, syncActiveGlowBlock, showTranslation, translatedLines]);

  // Smooth exponential-damping rAF auto-scroll on active line change (paused for 3.8s on manual scroll)
  useEffect(() => {
    if (!isPanelActive || isAutoScrollPaused) return;
    if ((hasSynced && activeIndex >= 0) || (isAutoFlowActive && approxPlainIndex >= 0)) {
      const rafId = requestAnimationFrame(() => {
        animateScrollToActiveLine(false);
      });
      return () => cancelAnimationFrame(rafId);
    }
  }, [
    isPanelActive,
    activeIndex,
    approxPlainIndex,
    isAutoScrollPaused,
    hasSynced,
    isAutoFlowActive,
    animateScrollToActiveLine,
  ]);

  const handleReturnToActive = () => {
    clearManualPause();
    requestAnimationFrame(() => {
      animateScrollToActiveLine(false);
    });
  };

  const handleSeekToLine = (time: number) => {
    if (!currentTrack) return;
    const targetAudioTime = Math.max(0, time - syncOffsetSec);
    audioEngine.seek(targetAudioTime, currentTrack.buffer);
    setCurrentTime(targetAudioTime);
    setActiveIndex(
      computeSyncedActiveIndex(syncedLines, getHeardLyricClockSec(syncOffsetSec, targetAudioTime))
    );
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
        <div className="w-12 h-12 rounded-full bg-[var(--surface-2)] border border-[var(--border-subtle)] flex items-center justify-center text-white/65">
          <AlignLeft className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <p className="font-display font-bold text-sm text-white/80">
            {t('lyrics.noActiveStream')}
          </p>
          <p className="text-xs font-mono text-white/65">{t('lyrics.playAnyTrackHint')}</p>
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
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--accent)]/15 text-[var(--accent)] text-xs font-mono uppercase tracking-wider whitespace-nowrap shrink-0"
                  title={isAutoFlowActive ? t('lyrics.autoFlowHint') : t('lyrics.staticToggle')}
                >
                  <Sparkles className="w-2.5 h-2.5 shrink-0" />
                  <span>{compactBadgeLabel}</span>
                </button>
              ) : (
                <span
                  className="inline-flex items-center gap-1 text-xs font-mono uppercase tracking-wider text-[var(--accent)] whitespace-nowrap shrink-0"
                  title={badgeLabel}
                >
                  <Sparkles className="w-2.5 h-2.5 shrink-0" />
                  <span>{compactBadgeLabel}</span>
                </span>
              )}
              <span className="text-xs text-white/70 truncate min-w-0 hidden min-[400px]:inline">
                {resolvedMeta?.title || currentTrack.title}
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {(hasSynced || Boolean(plainLyrics)) && !instrumental && (
                <button
                  type="button"
                  onClick={handleToggleTranslate}
                  disabled={isTranslating}
                  className={`inline-flex items-center justify-center gap-1 h-7 px-2 rounded-full text-xs font-mono font-semibold whitespace-nowrap shrink-0 transition-colors disabled:opacity-50 ${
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
                  className="inline-flex items-center h-7 rounded-full bg-white/[0.07] overflow-hidden text-xs font-mono shrink-0"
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
                className="px-3 py-1 rounded-full bg-black/55 backdrop-blur-sm border border-[var(--border-active)] text-xs font-mono text-white/90 text-center self-center max-w-full truncate"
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
                    className="flex-1 min-w-0 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-black/55 border border-white/15 focus:border-[var(--accent)] text-xs text-white placeholder-white/65 focus:outline-none font-mono"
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
                  <div className="py-2 text-center text-xs font-mono text-white/65">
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
                          <div className="text-xs font-mono text-white/65 truncate">
                            {cand.artistName}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {cand.duration > 0 && (
                            <span className="text-xs font-mono text-white/65 tabular-nums">
                              {formatTime(cand.duration)}
                            </span>
                          )}
                          <span
                            className={`px-1.5 py-0.5 rounded font-mono text-xs font-bold border ${
                              cand.hasSynced
                                ? 'bg-[var(--accent)]/15 border-[var(--border-active)] text-[var(--accent)]'
                                : 'bg-white/[0.06] border-[var(--border-subtle)] text-white/70'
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
                  <div className="py-2 text-center text-xs font-mono text-white/65">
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
                className="inline-flex items-center gap-1.5 text-xs font-mono uppercase tracking-wider text-[var(--accent)] whitespace-nowrap shrink-0 max-w-full"
                title={isAutoFlowActive ? t('lyrics.autoFlowHint') : undefined}
              >
                <Sparkles className="w-3 h-3 shrink-0" />
                <span className="truncate">{badgeLabel}</span>
              </div>

              {!hasSynced && Boolean(plainLyrics) && !instrumental && (
                <div className="inline-flex items-center rounded-full bg-black/45 border border-[var(--border-subtle)] p-0.5 text-xs font-mono shrink-0">
                  <button
                    type="button"
                    onClick={() => setPlainDisplayMode('auto-flow')}
                    className={`px-2 py-0.5 rounded-full transition-colors whitespace-nowrap ${
                      plainDisplayMode === 'auto-flow'
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold'
                        : 'text-white/70 hover:text-white'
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
                        : 'text-white/70 hover:text-white'
                    }`}
                  >
                    {t('lyrics.staticToggle')}
                  </button>
                </div>
              )}
            </div>

            {isAutoFlowActive && (
              <div className="text-xs font-mono text-white/65 truncate mt-0.5">
                {t('lyrics.autoFlowHint')}
              </div>
            )}

            {!hideTrackMeta && (
              <>
                <div className="text-xs font-semibold text-white truncate min-w-0 w-full mt-1">
                  {resolvedMeta?.title || currentTrack.title}
                </div>
                <div className="text-xs text-white/65 truncate min-w-0 w-full">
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
                  className="inline-flex items-center h-7 rounded-full bg-black/45 border border-[var(--border-subtle)] overflow-hidden text-xs font-mono shrink-0"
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
                className="px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)]/12 border border-[var(--border-active)] text-xs font-mono text-white/85"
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
                    className="flex-1 min-w-0 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white placeholder-white/65 focus:outline-none font-mono"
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
                  <div className="py-2 text-center text-xs font-mono text-white/65">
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
                          <div className="text-xs font-mono text-white/65 truncate">
                            {cand.artistName}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {cand.duration > 0 && (
                            <span className="text-xs font-mono text-white/65 tabular-nums">
                              {formatTime(cand.duration)}
                            </span>
                          )}
                          <span
                            className={`px-1.5 py-0.5 rounded font-mono text-xs font-bold border ${
                              cand.hasSynced
                                ? 'bg-[var(--accent)]/15 border-[var(--border-active)] text-[var(--accent)]'
                                : 'bg-white/[0.06] border-[var(--border-subtle)] text-white/70'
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
                  <div className="py-2 text-center text-xs font-mono text-white/65">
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
          className={`flex-1 overflow-y-auto overscroll-contain select-none ${
            isTheaterMobile ? 'scrollbar-none px-3 sm:px-5 py-12' : 'px-4 py-10'
          }`}
        >
          {isLoading ? (
            <div className="flex flex-col items-center justify-center h-48 space-y-3">
              <Loader2 className="w-6 h-6 text-[var(--accent)] animate-spin" />
              <p className="text-xs font-mono text-white/65 tracking-wider">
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
                <p className="text-xs font-mono text-white/65 mt-1">
                  {t('lyrics.instrumentalDesc')}
                </p>
              </div>
            </div>
          ) : hasSynced ? (
            <div ref={lyricsListRef} className="relative py-14">
              <div
                ref={activeGlowRef}
                aria-hidden="true"
                className="lyrics-active-glow-pill pointer-events-none absolute left-0 right-0 top-0 z-0 rounded-2xl"
              />
              <div className="space-y-2.5">
                {syncedLines!.map((line, idx) => {
                  const isActive = idx === activeIndex;
                  const hasActive = activeIndex >= 0;
                  const distance = hasActive ? Math.abs(idx - activeIndex) : 0;
                  const sign = !hasActive ? 0 : idx < activeIndex ? -1 : idx > activeIndex ? 1 : 0;
                  const scale =
                    !hasActive || distance === 0
                      ? 1
                      : distance === 1
                      ? 0.955
                      : distance === 2
                      ? 0.925
                      : 0.9;
                  const opacity = !hasActive
                    ? 0.72
                    : distance === 0
                    ? 1
                    : distance === 1
                    ? 0.52
                    : distance === 2
                    ? 0.3
                    : 0.16;
                  const blurPx =
                    !enableBlurEffect || !hasActive || distance === 0
                      ? 0
                      : distance === 1
                      ? 0.45
                      : distance === 2
                      ? 1.0
                      : 1.6;
                  const translateY = sign * 2;
                  const lineStyle: React.CSSProperties = {
                    transform: `translate3d(0, ${translateY}px, 0) scale(${scale})`,
                    opacity,
                    ...(isActive
                      ? {
                          filter: isTheaterMobile
                            ? 'drop-shadow(0 2px 12px rgba(0, 0, 0, 0.85)) drop-shadow(0 0 10px rgba(var(--accent-rgb), 0.3))'
                            : 'drop-shadow(0 0 10px rgba(var(--accent-rgb), 0.26))',
                        }
                      : blurPx > 0
                      ? { filter: `blur(${blurPx}px)` }
                      : isTheaterMobile
                      ? { filter: 'drop-shadow(0 1px 8px rgba(0, 0, 0, 0.75))' }
                      : {}),
                  };
                  return (
                    <button
                      key={`${line.time}-${idx}`}
                      ref={isActive ? activeLineRef : undefined}
                      type="button"
                      onClick={() => handleSeekToLine(line.time)}
                      className={`lyrics-line relative z-10 block w-full font-display font-bold leading-snug cursor-pointer px-3.5 py-2.5 bg-transparent border-0 outline-none ${
                        isTheaterMobile
                          ? 'text-center origin-center text-xl sm:text-2xl'
                          : 'text-left origin-left text-lg sm:text-xl'
                      } ${isActive ? 'text-[var(--accent)]' : 'text-white'}`}
                      style={lineStyle}
                      title={t('lyrics.jumpToTooltip', {
                        time: `${Math.floor(line.time / 60)}:${String(
                          Math.floor(line.time % 60)
                        ).padStart(2, '0')}`,
                      })}
                    >
                      <span
                        ref={isActive ? activeLineTextRef : undefined}
                        className="block max-w-full"
                        style={
                          isActive
                            ? ({
                                '--lyrics-fill-active': 'var(--accent)',
                                '--lyrics-fill-muted': 'rgba(255, 255, 255, 0.44)',
                              } as React.CSSProperties)
                            : undefined
                        }
                      >
                        {isActive && activeWordSegments.length > 0
                          ? activeWordSegments.map((seg, wIdx) =>
                              seg.isSpace ? (
                                <React.Fragment key={`sp-${wIdx}`}>{seg.text}</React.Fragment>
                              ) : (
                                <span
                                  key={`wd-${wIdx}`}
                                  className="lyrics-karaoke-word"
                                  style={
                                    {
                                      '--w-start': String(seg.start),
                                      '--w-span': String(seg.span),
                                    } as React.CSSProperties
                                  }
                                >
                                  {seg.text}
                                </span>
                              )
                            )
                          : line.text || '♪'}
                      </span>
                      {showTranslation &&
                        translatedLines?.[idx] &&
                        translatedLines[idx].trim().toLowerCase() !==
                          (line.text || '').trim().toLowerCase() && (
                          <span
                            className={`block font-sans font-normal text-xs sm:text-sm leading-snug mt-0.5 transition-opacity duration-300 ${
                              isActive ? 'text-white/80' : 'text-white/70'
                            }`}
                          >
                            {translatedLines[idx]}
                          </span>
                        )}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : plainLyrics && isAutoFlowActive ? (
            <div ref={lyricsListRef} className="relative py-14">
              <div
                ref={activeGlowRef}
                aria-hidden="true"
                className="lyrics-active-glow-pill pointer-events-none absolute left-0 right-0 top-0 z-0 rounded-2xl"
              />
              <div className="space-y-2.5">
                {autoFlowLines.map((line) => {
                  if (line.isBlank) {
                    return <div key={`af-gap-${line.index}`} className="h-2.5" />;
                  }
                  if (line.isSectionHeader) {
                    return (
                      <div
                        key={`af-sec-${line.index}`}
                        className={`relative z-10 pt-3 pb-0.5 px-3.5 text-xs font-mono uppercase tracking-[0.2em] text-white/65 select-none ${
                          isTheaterMobile ? 'text-center' : ''
                        }`}
                      >
                        {line.text}
                      </div>
                    );
                  }
                  const isActive = line.index === approxPlainIndex;
                  const ord = autoFlowOrdinalByIndex.get(line.index) ?? -1;
                  const hasActive = activeAutoFlowOrdinal >= 0 && ord >= 0;
                  const distance = hasActive ? Math.abs(ord - activeAutoFlowOrdinal) : 0;
                  const sign = !hasActive
                    ? 0
                    : ord < activeAutoFlowOrdinal
                    ? -1
                    : ord > activeAutoFlowOrdinal
                    ? 1
                    : 0;
                  const scale =
                    !hasActive || distance === 0
                      ? 1
                      : distance === 1
                      ? 0.955
                      : distance === 2
                      ? 0.925
                      : 0.9;
                  const opacity = !hasActive
                    ? 0.72
                    : distance === 0
                    ? 1
                    : distance === 1
                    ? 0.52
                    : distance === 2
                    ? 0.3
                    : 0.16;
                  const blurPx =
                    !enableBlurEffect || !hasActive || distance === 0
                      ? 0
                      : distance === 1
                      ? 0.45
                      : distance === 2
                      ? 1.0
                      : 1.6;
                  const translateY = sign * 2;
                  const lineStyle: React.CSSProperties = {
                    transform: `translate3d(0, ${translateY}px, 0) scale(${scale})`,
                    opacity,
                    ...(isActive
                      ? {
                          filter: isTheaterMobile
                            ? 'drop-shadow(0 2px 12px rgba(0, 0, 0, 0.85)) drop-shadow(0 0 10px rgba(var(--accent-rgb), 0.3))'
                            : 'drop-shadow(0 0 10px rgba(var(--accent-rgb), 0.26))',
                        }
                      : blurPx > 0
                      ? { filter: `blur(${blurPx}px)` }
                      : isTheaterMobile
                      ? { filter: 'drop-shadow(0 1px 8px rgba(0, 0, 0, 0.75))' }
                      : {}),
                  };
                  return (
                    <button
                      key={`af-line-${line.index}`}
                      ref={isActive ? activeLineRef : undefined}
                      type="button"
                      onClick={() => handleTapToSyncAutoFlow(line.index)}
                      className={`lyrics-line relative z-10 block w-full font-display font-bold leading-snug cursor-pointer px-3.5 py-2.5 bg-transparent border-0 outline-none ${
                        isTheaterMobile
                          ? 'text-center origin-center text-xl sm:text-2xl'
                          : 'text-left origin-left text-lg sm:text-xl'
                      } ${isActive ? 'text-[var(--accent)]' : 'text-white'}`}
                      style={lineStyle}
                      title={t('lyrics.tapToSyncTooltip')}
                    >
                      <span
                        ref={isActive ? activeLineTextRef : undefined}
                        className="block max-w-full"
                        style={
                          isActive
                            ? ({
                                '--lyrics-fill-active': 'var(--accent)',
                                '--lyrics-fill-muted': 'rgba(255, 255, 255, 0.44)',
                              } as React.CSSProperties)
                            : undefined
                        }
                      >
                        {isActive && activeWordSegments.length > 0
                          ? activeWordSegments.map((seg, wIdx) =>
                              seg.isSpace ? (
                                <React.Fragment key={`af-sp-${wIdx}`}>{seg.text}</React.Fragment>
                              ) : (
                                <span
                                  key={`af-wd-${wIdx}`}
                                  className="lyrics-karaoke-word"
                                  style={
                                    {
                                      '--w-start': String(seg.start),
                                      '--w-span': String(seg.span),
                                    } as React.CSSProperties
                                  }
                                >
                                  {seg.text}
                                </span>
                              )
                            )
                          : line.text}
                      </span>
                      {showTranslation &&
                        translatedLines?.[line.index] &&
                        translatedLines[line.index].trim().toLowerCase() !==
                          line.text.trim().toLowerCase() && (
                          <span
                            className={`block font-sans font-normal text-xs sm:text-sm leading-snug mt-0.5 transition-opacity duration-300 ${
                              isActive ? 'text-white/80' : 'text-white/70'
                            }`}
                          >
                            {translatedLines[line.index]}
                          </span>
                        )}
                    </button>
                  );
                })}
              </div>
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
                      className={`pt-3 pb-0.5 px-2 text-xs font-mono uppercase tracking-[0.2em] text-white/65 select-none ${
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
                        <span className="block text-xs text-white/65 mt-0.5 leading-snug">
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
                <p className="text-xs font-mono text-white/65 max-w-xs">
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
              className="absolute bottom-3 right-3 z-20 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--bg-surface)]/95 border border-[var(--border-active)] text-[var(--accent)] text-xs font-mono font-semibold shadow-xl hover:bg-[var(--accent)] hover:text-[var(--accent-foreground)] transition-colors"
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
