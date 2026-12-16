'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  X,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Search,
  Waves,
  BarChart2,
  Orbit,
  Box,
  Sliders,
  Library,
  Radio,
  Palette,
  Sparkles,
  Check,
  ArrowUpRight,
  Compass,
  Command,
  Activity,
  Heart,
  Disc3,
  Play,
  Maximize2,
  Video,
  Car,
  Monitor,
  CloudRain,
  AlignLeft,
  ListMusic,
  Download,
  WifiOff,
  UploadCloud,
  Users,
  Share2,
  Cloud,
  Laptop,
  Server,
  Keyboard,
  Globe,
  Smartphone,
  MessageSquarePlus,
  BookOpen,
  MapPin,
  RotateCcw,
} from 'lucide-react';
import { useMonolithStore, VisualizerMode } from '@/lib/store';
import {
  LOCALE_BUTTON_LABELS,
  SUPPORTED_LOCALES,
  useTranslation,
} from '@/lib/i18n';
import { isNativeApp } from '@/lib/platform';
import { BrandLogo } from '@/components/ui/BrandLogo';
import {
  GUIDE_CATEGORY_ORDER,
  GuideActionId,
  GuideActionSpec,
  GuideFilterId,
  GuideIconId,
  MONOLITIK_CATALOG,
  MonolitikMood,
  filterMonolitikCatalog,
  getLocalizedText,
} from './monolitikCatalog';

export const MONOLITIK_SEEN_STORAGE_KEY = 'monolith_guide_v1_seen';

type GuideTab = 'tour' | 'directory';

const ARTICLE_ICONS: Record<
  GuideIconId,
  React.ComponentType<{ className?: string }>
> = {
  compass: Compass,
  command: Command,
  sparkles: Sparkles,
  activity: Activity,
  heart: Heart,
  disc: Disc3,
  play: Play,
  maximize: Maximize2,
  waves: Waves,
  video: Video,
  car: Car,
  monitor: Monitor,
  sliders: Sliders,
  'cloud-rain': CloudRain,
  lyrics: AlignLeft,
  queue: ListMusic,
  library: Library,
  playlists: ListMusic,
  download: Download,
  'wifi-off': WifiOff,
  upload: UploadCloud,
  radio: Radio,
  users: Users,
  pulse: Activity,
  share: Share2,
  cloud: Cloud,
  laptop: Laptop,
  palette: Palette,
  scrobble: Radio,
  server: Server,
  keyboard: Keyboard,
  globe: Globe,
  smartphone: Smartphone,
  message: MessageSquarePlus,
};

const MonolitikMascot: React.FC<{
  mood: MonolitikMood;
  bounceKey: number;
  compact?: boolean;
}> = ({ mood, bounceKey, compact = false }) => {
  const isWaving = mood === 'wave' || mood === 'party';
  const isCurious = mood === 'curious';
  const isSettings = mood === 'settings';
  const eyePulse =
    mood === 'vibe' || mood === 'studio'
      ? [0.6, 1.18, 0.78, 1.08, 0.68]
      : isCurious
      ? [1.1, 0.55, 1.1]
      : mood === 'search'
      ? [0.95, 1.12, 0.95]
      : [0.85, 1, 0.9, 1];

  const rightEyePulse = isCurious ? [0.6, 1.15, 0.6] : [...eyePulse].reverse();
  const bodyGradId = compact ? 'monoBodyGradSm' : 'monoBodyGrad';
  const screenGradId = compact ? 'monoScreenGradSm' : 'monoScreenGrad';

  return (
    <motion.div
      key={bounceKey}
      initial={{ scale: 0.92, rotate: isCurious ? -6 : -2 }}
      animate={{
        scale: [0.95, 1.05, 1],
        rotate: isCurious ? [0, -7, 4, -3] : isSettings ? [0, 3, -2, 0] : [0, -2, 1.5, 0],
      }}
      transition={{ duration: 0.45, ease: 'easeOut' }}
      className={`relative shrink-0 select-none ${
        compact ? 'w-14 h-14 sm:w-16 sm:h-16' : 'w-24 h-24 sm:w-28 sm:h-28'
      }`}
    >
      {/* Ambient orbital glow */}
      <motion.div
        animate={{ scale: [1, 1.08, 1], opacity: [0.32, 0.62, 0.32] }}
        transition={{ duration: 2.8, repeat: Infinity, ease: 'easeInOut' }}
        className={`absolute inset-1 rounded-full pointer-events-none ${
          compact ? 'blur-md' : 'blur-xl'
        }`}
        style={{ background: 'var(--accent)' }}
      />

      <motion.svg
        viewBox="0 0 140 140"
        className="relative z-10 w-full h-full drop-shadow-[0_0_16px_rgba(0,0,0,0.65)]"
        animate={{ y: [0, compact ? -2 : -3.5, 0] }}
        transition={{ duration: 3.2, repeat: Infinity, ease: 'easeInOut' }}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={bodyGradId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#262832" />
            <stop offset="55%" stopColor="#121319" />
            <stop offset="100%" stopColor="#090a0f" />
          </linearGradient>
          <linearGradient id={screenGradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#0e1017" />
            <stop offset="100%" stopColor="#05060a" />
          </linearGradient>
        </defs>

        {/* Orbital sonic ring */}
        <circle
          cx="70"
          cy="72"
          r="58"
          fill="none"
          stroke="var(--accent)"
          strokeOpacity="0.28"
          strokeWidth="1.5"
          strokeDasharray="6 5"
        />
        <ellipse
          cx="70"
          cy="74"
          rx="62"
          ry="24"
          transform={`rotate(${isCurious ? -8 : isSettings ? 14 : -18} 70 74)`}
          fill="none"
          stroke="var(--accent)"
          strokeOpacity="0.45"
          strokeWidth="1.4"
        />

        {/* Headphones headband */}
        <path
          d="M 33 60 C 33 24, 107 24, 107 60"
          fill="none"
          stroke="#2d303c"
          strokeWidth="7"
          strokeLinecap="round"
        />
        <path
          d="M 35 58 C 35 28, 105 28, 105 58"
          fill="none"
          stroke="var(--accent)"
          strokeOpacity="0.55"
          strokeWidth="1.5"
          strokeLinecap="round"
        />

        {/* Left & right earcups */}
        <rect x="25" y="52" width="13" height="24" rx="6" fill="#1a1c24" stroke="var(--accent)" strokeWidth="1.6" />
        <rect x="102" y="52" width="13" height="24" rx="6" fill="#1a1c24" stroke="var(--accent)" strokeWidth="1.6" />
        <line x1="29" y1="58" x2="29" y2="70" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" />
        <line x1="111" y1="58" x2="111" y2="70" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" />

        {/* Waving left hand */}
        <motion.g
          style={{ originX: '42px', originY: '88px' }}
          animate={
            isWaving
              ? { rotate: [0, -18, 12, -14, 0] }
              : isCurious
              ? { rotate: [0, -10, -6, 0] }
              : { rotate: [0, -4, 0] }
          }
          transition={{ duration: isWaving ? 1.6 : 3, repeat: Infinity, ease: 'easeInOut' }}
        >
          <path
            d="M 39 86 L 24 79"
            stroke="#2a2d38"
            strokeWidth="7"
            strokeLinecap="round"
          />
          <circle cx="21" cy="76" r="6" fill="#1a1c24" stroke="var(--accent)" strokeWidth="1.5" />
          <circle cx="21" cy="76" r="2" fill="var(--accent)" />
        </motion.g>

        {/* Right hand */}
        <path d="M 101 88 L 112 98" stroke="#2a2d38" strokeWidth="6.5" strokeLinecap="round" />
        <circle cx="114" cy="100" r="5" fill="#1a1c24" stroke="var(--accent)" strokeWidth="1.4" />

        {/* Beveled Monolith chassis */}
        <polygon
          points="48,34 92,34 101,44 101,106 92,116 48,116 39,106 39,44"
          fill={`url(#${bodyGradId})`}
          stroke="var(--accent)"
          strokeOpacity="0.85"
          strokeWidth="2"
        />

        {/* Inner obsidian glass face */}
        <polygon
          points="51,41 89,41 94,47 94,95 87,102 53,102 46,95 46,47"
          fill={`url(#${screenGradId})`}
          stroke="rgba(255,255,255,0.12)"
          strokeWidth="1"
        />

        {/* Neon chest trim */}
        <path
          d="M 42 86 L 54 98 L 54 113 M 98 86 L 86 98 L 86 113"
          fill="none"
          stroke="var(--accent)"
          strokeOpacity="0.7"
          strokeWidth="1.8"
          strokeLinecap="round"
        />

        {/* Equalizer Left Eye */}
        <motion.g
          animate={{ scaleY: eyePulse }}
          style={{ originY: '69px' }}
          transition={{ duration: 1.4, repeat: Infinity, ease: 'easeInOut' }}
        >
          <rect x="52" y="61" width="3.5" height="8" rx="1.5" fill="var(--accent)" />
          <rect x="57" y="55" width="3.5" height="14" rx="1.5" fill="var(--accent)" />
          <rect x="62" y="59" width="3.5" height="10" rx="1.5" fill="var(--accent)" />
        </motion.g>

        {/* Equalizer Right Eye */}
        <motion.g
          animate={{ scaleY: rightEyePulse }}
          style={{ originY: '69px' }}
          transition={{ duration: 1.4, repeat: Infinity, ease: 'easeInOut' }}
        >
          <rect x="74.5" y="59" width="3.5" height="10" rx="1.5" fill="var(--accent)" />
          <rect x="79.5" y="55" width="3.5" height="14" rx="1.5" fill="var(--accent)" />
          <rect x="84.5" y="61" width="3.5" height="8" rx="1.5" fill="var(--accent)" />
        </motion.g>

        {/* Glowing waveform smile (flat curious wave when nothing found) */}
        <g fill="var(--accent)">
          {isCurious ? (
            <>
              <rect x="57" y="81" width="2.2" height="3" rx="1" opacity="0.6" />
              <rect x="62" y="81" width="2.2" height="3" rx="1" opacity="0.8" />
              <rect x="67" y="80" width="6" height="3" rx="1.2" />
              <rect x="76" y="81" width="2.2" height="3" rx="1" opacity="0.8" />
              <rect x="81" y="81" width="2.2" height="3" rx="1" opacity="0.6" />
            </>
          ) : (
            <>
              <rect x="57" y="79" width="2.2" height="4" rx="1" opacity="0.6" />
              <rect x="61" y="77" width="2.2" height="8" rx="1" opacity="0.85" />
              <rect x="65" y="75" width="2.2" height="12" rx="1" />
              <rect x="69" y="76" width="2.2" height="10" rx="1" />
              <rect x="73" y="75" width="2.2" height="12" rx="1" />
              <rect x="77" y="77" width="2.2" height="8" rx="1" opacity="0.85" />
              <rect x="81" y="79" width="2.2" height="4" rx="1" opacity="0.6" />
            </>
          )}
        </g>

        {/* Subtle MONOLITH core bar */}
        <rect x="58" y="107" width="24" height="3" rx="1.5" fill="var(--accent)" opacity="0.75" />
      </motion.svg>
    </motion.div>
  );
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/**
 * Dismiss conflicting overlay modals before jumping directly to a new deep-link target.
 * Regular close (X / Esc / backdrop) does NOT call this, keeping background modals intact.
 */
function closeOtherOverlays(): void {
  const s = useMonolithStore.getState();
  if (s.commandPaletteOpen) s.setCommandPaletteOpen(false);
  if (s.isAuthModalOpen) s.setAuthModalOpen(false);
  if (s.isNodeModalOpen) s.setNodeModalOpen(false);
  if (s.isThemeStudioOpen) s.setThemeStudioOpen(false);
  if (s.isPulseModalOpen) s.setPulseModalOpen(false);
  if (s.isShortcutsModalOpen) s.setShortcutsModalOpen(false);
  if (s.isShareCardModalOpen) s.setShareCardModalOpen(false);
  if (s.isJamModalOpen) s.setJamModalOpen(false);
  if (s.isFriendsModalOpen) s.setFriendsModalOpen(false);
  if (s.isSupportModalOpen) s.setSupportModalOpen(false);
  if (s.isFeedbackModalOpen) s.setFeedbackModalOpen(false);
  if (s.isScrobbleModalOpen) s.setScrobbleModalOpen(false);
  if (s.isCarModeOpen) s.setCarModeOpen(false);
  if (s.isTheaterMode) s.setTheaterMode(false);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('monolith-close-connect-modal'));
  }
}

export const MonolitikGuideModal: React.FC = () => {
  const { t, locale, setLocale } = useTranslation();
  const {
    isGuideModalOpen,
    guideTopicId,
    setGuideModalOpen,
    visualizerMode,
    setVisualizerMode,
    hasCurrentTrack,
    isSignedIn,
  } = useMonolithStore(
    useShallow((s) => ({
      isGuideModalOpen: s.isGuideModalOpen,
      guideTopicId: s.guideTopicId,
      setGuideModalOpen: s.setGuideModalOpen,
      visualizerMode: s.visualizerMode,
      setVisualizerMode: s.setVisualizerMode,
      hasCurrentTrack: Boolean(s.currentTrack),
      isSignedIn: Boolean(s.authUser),
    }))
  );

  const [isMounted, setIsMounted] = useState(false);
  const [isNative, setIsNative] = useState(false);
  const [activeTab, setActiveTab] = useState<GuideTab>(() =>
    guideTopicId ? 'directory' : 'tour'
  );
  const [stepIndex, setStepIndex] = useState(0);
  const [bounceKey, setBounceKey] = useState(0);
  const [quipIndex, setQuipIndex] = useState<number | null>(null);

  // Directory state
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<GuideFilterId>('all');
  const [expandedId, setExpandedId] = useState<string | null>(
    guideTopicId || MONOLITIK_CATALOG[0]?.id || null
  );
  const [highlightedId, setHighlightedId] = useState<string | null>(guideTopicId);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const articleRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const categoryScrollRef = useRef<HTMLDivElement | null>(null);
  const categoryDragRef = useRef<{
    active: boolean;
    startX: number;
    startScrollLeft: number;
    moved: boolean;
  }>({ active: false, startX: 0, startScrollLeft: 0, moved: false });
  const [canScrollCatsLeft, setCanScrollCatsLeft] = useState(false);
  const [canScrollCatsRight, setCanScrollCatsRight] = useState(false);
  const [isDraggingCats, setIsDraggingCats] = useState(false);

  // Interactive draggable mobile bottom sheet state (compact 78dvh <-> expanded 94dvh, swipe down to close)
  const COMPACT_SHEET_VH = 78;
  const EXPANDED_SHEET_VH = 94;
  const [isDesktopSheet, setIsDesktopSheet] = useState(false);
  const [sheetExpanded, setSheetExpanded] = useState(false);
  const [isSheetDragging, setIsSheetDragging] = useState(false);
  const [sheetDragDeltaY, setSheetDragDeltaY] = useState(0);
  const sheetDragRef = useRef<{
    active: boolean;
    startY: number;
    startTime: number;
    lastY: number;
    fromHandleOnly: boolean;
    startExpanded: boolean;
  }>({
    active: false,
    startY: 0,
    startTime: 0,
    lastY: 0,
    fromHandleOnly: false,
    startExpanded: false,
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 640px)');
    const sync = () => setIsDesktopSheet(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (!isGuideModalOpen) {
      sheetDragRef.current.active = false;
      setSheetExpanded(false);
      setIsSheetDragging(false);
      setSheetDragDeltaY(0);
    }
  }, [isGuideModalOpen]);

  const updateCategoryScrollButtons = useCallback(() => {
    const el = categoryScrollRef.current;
    if (!el) {
      setCanScrollCatsLeft(false);
      setCanScrollCatsRight(false);
      return;
    }
    const maxScroll = el.scrollWidth - el.clientWidth;
    setCanScrollCatsLeft(el.scrollLeft > 2);
    setCanScrollCatsRight(maxScroll - el.scrollLeft > 2);
  }, []);

  // Enable vertical mouse wheel -> horizontal scroll + arrow visibility on category chip bar
  useEffect(() => {
    if (!isMounted || !isGuideModalOpen || activeTab !== 'directory') return;
    const el = categoryScrollRef.current;
    if (!el) return;

    const rafId = window.requestAnimationFrame(updateCategoryScrollButtons);
    const onScroll = () => updateCategoryScrollButtons();
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (delta === 0) return;
      const prev = el.scrollLeft;
      el.scrollLeft += delta;
      if (el.scrollLeft !== prev || Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
      }
      updateCategoryScrollButtons();
    };

    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: false });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateCategoryScrollButtons);
      ro.observe(el);
    }
    window.addEventListener('resize', updateCategoryScrollButtons);

    return () => {
      window.cancelAnimationFrame(rafId);
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('wheel', onWheel);
      ro?.disconnect();
      window.removeEventListener('resize', updateCategoryScrollButtons);
    };
  }, [isMounted, isGuideModalOpen, activeTab, locale, updateCategoryScrollButtons]);

  const handleCategoryPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const el = categoryScrollRef.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;

    categoryDragRef.current = {
      active: true,
      startX: e.clientX,
      startScrollLeft: el.scrollLeft,
      moved: false,
    };

    const onMove = (moveEvent: PointerEvent) => {
      const drag = categoryDragRef.current;
      if (!drag.active) return;
      const dx = moveEvent.clientX - drag.startX;
      if (!drag.moved && Math.abs(dx) > 5) {
        drag.moved = true;
        setIsDraggingCats(true);
      }
      if (drag.moved) {
        el.scrollLeft = drag.startScrollLeft - dx;
      }
    };

    const onEnd = () => {
      categoryDragRef.current.active = false;
      setIsDraggingCats(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      if (categoryDragRef.current.moved) {
        window.setTimeout(() => {
          categoryDragRef.current.moved = false;
        }, 0);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  }, []);

  const scrollCategoriesBy = useCallback((offset: number) => {
    const el = categoryScrollRef.current;
    if (!el) return;
    el.scrollBy({ left: offset, behavior: 'smooth' });
  }, []);

  useEffect(() => {
    setIsMounted(true);
    setIsNative(isNativeApp());
  }, []);

  const markSeenAndClose = useCallback(() => {
    try {
      localStorage.setItem(MONOLITIK_SEEN_STORAGE_KEY, '1');
    } catch {}
    setGuideModalOpen(false);
  }, [setGuideModalOpen]);

  const handleSheetDragStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, fromHandleOnly: boolean) => {
      if (isDesktopSheet) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const targetEl = e.target as HTMLElement | null;
      if (!fromHandleOnly && targetEl?.closest('button, a, input, [role="tab"]')) {
        return;
      }

      const startY = e.clientY;
      const startExpanded = sheetExpanded;
      sheetDragRef.current = {
        active: true,
        startY,
        startTime: performance.now(),
        lastY: startY,
        fromHandleOnly,
        startExpanded,
      };
      setIsSheetDragging(true);
      setSheetDragDeltaY(0);

      const onMove = (moveEv: PointerEvent) => {
        if (!sheetDragRef.current.active) return;
        sheetDragRef.current.lastY = moveEv.clientY;
        setSheetDragDeltaY(moveEv.clientY - sheetDragRef.current.startY);
      };

      const onTouchMove = (touchEv: TouchEvent) => {
        if (sheetDragRef.current.active && touchEv.cancelable) {
          touchEv.preventDefault();
        }
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onEnd);
        window.removeEventListener('pointercancel', onEnd);
        window.removeEventListener('touchmove', onTouchMove);
      };

      const onEnd = () => {
        const drag = sheetDragRef.current;
        if (!drag.active) {
          cleanup();
          return;
        }
        drag.active = false;
        cleanup();

        const dy = drag.lastY - drag.startY;
        const dtMs = Math.max(16, performance.now() - drag.startTime);
        const velocityY = dy / dtMs; // px per ms (+ downward, - upward)
        const vh = typeof window !== 'undefined' ? window.innerHeight || 800 : 800;
        const collapseSpanPx = Math.max(80, ((EXPANDED_SHEET_VH - COMPACT_SHEET_VH) / 100) * vh);

        setIsSheetDragging(false);
        setSheetDragDeltaY(0);

        if (drag.fromHandleOnly && Math.abs(dy) < 6) {
          setSheetExpanded(!drag.startExpanded);
          return;
        }

        if (drag.startExpanded) {
          if (dy > collapseSpanPx + 100 || (velocityY > 1.05 && dy > 130)) {
            markSeenAndClose();
          } else if (dy > 55 || (velocityY > 0.45 && dy > 24)) {
            setSheetExpanded(false);
          } else {
            setSheetExpanded(true);
          }
        } else {
          if (dy < -55 || (velocityY < -0.45 && dy < -24)) {
            setSheetExpanded(true);
          } else if (dy > 100 || (velocityY > 0.55 && dy > 42)) {
            markSeenAndClose();
          } else {
            setSheetExpanded(false);
          }
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onEnd);
      window.addEventListener('pointercancel', onEnd);
      window.addEventListener('touchmove', onTouchMove, { passive: false });
    },
    [isDesktopSheet, sheetExpanded, markSeenAndClose]
  );

  const mobileSheetStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (isDesktopSheet) return undefined;
    const vh = typeof window !== 'undefined' ? window.innerHeight || 800 : 800;
    const compactPx = (COMPACT_SHEET_VH / 100) * vh;
    const expandedPx = (EXPANDED_SHEET_VH / 100) * vh;
    const maxPx = 0.96 * vh;
    const basePx = sheetExpanded ? expandedPx : compactPx;

    let heightValue: string = `${sheetExpanded ? EXPANDED_SHEET_VH : COMPACT_SHEET_VH}dvh`;
    let translateY = 0;

    if (isSheetDragging) {
      if (sheetDragDeltaY < 0) {
        const nextHeight = Math.min(maxPx, basePx - sheetDragDeltaY);
        heightValue = `${Math.round(nextHeight)}px`;
      } else if (sheetDragDeltaY > 0) {
        if (sheetExpanded) {
          const shrunk = basePx - sheetDragDeltaY;
          if (shrunk >= compactPx) {
            heightValue = `${Math.round(shrunk)}px`;
          } else {
            heightValue = `${Math.round(compactPx)}px`;
            translateY = Math.round(compactPx - shrunk);
          }
        } else {
          translateY = Math.round(sheetDragDeltaY);
        }
      }
    }

    return {
      height: heightValue,
      maxHeight: '96dvh',
      transform: `translate3d(0, ${translateY}px, 0)`,
      transition: isSheetDragging
        ? 'none'
        : 'height 240ms cubic-bezier(0.22, 1, 0.36, 1), transform 240ms cubic-bezier(0.22, 1, 0.36, 1)',
    };
  }, [isDesktopSheet, sheetExpanded, isSheetDragging, sheetDragDeltaY]);

  // React to contextual deep-link openGuideTopic(topicId)
  useEffect(() => {
    if (!isMounted || !isGuideModalOpen || !guideTopicId) return;
    const exists = MONOLITIK_CATALOG.some((a) => a.id === guideTopicId);
    setActiveTab('directory');
    setSearchQuery('');
    setSelectedCategory('all');
    setQuipIndex(null);
    if (!exists) return;

    setExpandedId(guideTopicId);
    setHighlightedId(guideTopicId);
    setBounceKey((k) => k + 1);

    const scrollTimer = window.setTimeout(() => {
      const node = articleRefs.current[guideTopicId];
      if (node) {
        node.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 110);

    const glowTimer = window.setTimeout(() => {
      setHighlightedId((curr) => (curr === guideTopicId ? null : curr));
    }, 2000);

    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(glowTimer);
    };
  }, [isMounted, isGuideModalOpen, guideTopicId]);

  const quips = useMemo(
    () => [
      t('guide.quips.q1'),
      t('guide.quips.q2'),
      t('guide.quips.q3'),
      t('guide.quips.q4'),
    ],
    [t]
  );

  const visualizerModes: {
    id: VisualizerMode;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = useMemo(
    () => [
      { id: 'wave', label: t('theater.waveMode'), icon: Waves },
      { id: 'bars', label: t('theater.barsMode'), icon: BarChart2 },
      { id: 'particles', label: t('theater.meshMode'), icon: Orbit },
      { id: 'monolith3d', label: t('theater.mode3d'), icon: Box },
    ],
    [t]
  );

  const executeAction = useCallback(
    (actionId: GuideActionId) => {
      const s = useMonolithStore.getState();
      try {
        localStorage.setItem(MONOLITIK_SEEN_STORAGE_KEY, '1');
      } catch {}
      s.setGuideModalOpen(false);
      closeOtherOverlays();

      switch (actionId) {
        case 'page:discover':
          s.setRightPanel(null);
          s.setActivePage('discover');
          break;
        case 'page:sonic-radar':
          s.setRightPanel(null);
          s.setActivePage('sonic-radar');
          break;
        case 'page:library':
          s.setRightPanel(null);
          s.setActivePage('library');
          break;
        case 'page:library-offline':
          s.setRightPanel(null);
          s.setLibraryFilterTab('offline');
          s.setActivePage('library');
          break;
        case 'page:playlists':
          s.setRightPanel(null);
          s.setActivePage('playlists');
          break;
        case 'page:local-drop':
          s.setRightPanel(null);
          s.setActivePage('local-drop');
          break;
        case 'panel:dsp':
          s.setRightPanel('dsp');
          break;
        case 'panel:lyrics':
          s.setRightPanel('lyrics');
          break;
        case 'panel:queue':
          s.setRightPanel('queue');
          break;
        case 'modal:command-palette':
          s.setCommandPaletteOpen(true);
          break;
        case 'modal:theater':
          if (s.currentTrack) {
            s.setTheaterMode(true);
          } else {
            s.setActivePage('discover');
          }
          break;
        case 'modal:car-mode':
          s.setCarModeOpen(true);
          break;
        case 'modal:jam':
          s.setJamModalOpen(true);
          break;
        case 'modal:friends':
          s.setFriendsModalOpen(true);
          break;
        case 'modal:pulse':
          s.setPulseModalOpen(true);
          break;
        case 'modal:share-card':
          if (s.currentTrack) {
            s.setShareCardModalOpen(true);
          } else {
            s.setActivePage('discover');
          }
          break;
        case 'modal:theme-studio':
          s.setThemeStudioOpen(true);
          break;
        case 'modal:scrobble':
          s.setScrobbleModalOpen(true);
          break;
        case 'modal:stream-node':
          s.setNodeModalOpen(true);
          break;
        case 'modal:shortcuts':
          s.setShortcutsModalOpen(true);
          break;
        case 'modal:auth':
          s.setAuthModalOpen(true);
          break;
        case 'modal:feedback':
          s.setFeedbackModalOpen(true);
          break;
        case 'modal:support':
          s.setSupportModalOpen(true);
          break;
        case 'action:install-app':
          if (typeof window !== 'undefined' && !isNativeApp()) {
            window.dispatchEvent(new CustomEvent('monolith-open-install-modal'));
          }
          break;
        case 'action:taste-onboarding':
          if (s.authUser) {
            s.setTasteOnboardingDone(false);
          } else {
            s.setAuthModalOpen(true);
          }
          break;
        case 'action:connect':
          if (s.authUser) {
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('monolith-open-connect-modal'));
            }
          } else {
            s.promptAuthForAction('auth.guestPromptConnect');
          }
          break;
      }
    },
    []
  );

  const steps: {
    id: string;
    mood: MonolitikMood;
    icon: React.ComponentType<{ className?: string }>;
    title: string;
    desc: string;
    tip: string;
    showVisualizerDemo?: boolean;
    actionLabel?: string;
    onAction?: () => void;
  }[] = useMemo(
    () => [
      {
        id: 'welcome',
        mood: 'wave',
        icon: Sparkles,
        title: t('guide.steps.welcomeTitle'),
        desc: t('guide.steps.welcomeDesc'),
        tip: t('guide.steps.welcomeTip'),
      },
      {
        id: 'discover',
        mood: 'search',
        icon: Search,
        title: t('guide.steps.discoverTitle'),
        desc: t('guide.steps.discoverDesc'),
        tip: t('guide.steps.discoverTip'),
        actionLabel: t('guide.steps.discoverAction'),
        onAction: () => executeAction('modal:command-palette'),
      },
      {
        id: 'player',
        mood: 'vibe',
        icon: Waves,
        title: t('guide.steps.playerTitle'),
        desc: t('guide.steps.playerDesc'),
        tip: t('guide.steps.playerTip'),
        showVisualizerDemo: true,
      },
      {
        id: 'dsp',
        mood: 'studio',
        icon: Sliders,
        title: t('guide.steps.dspTitle'),
        desc: t('guide.steps.dspDesc'),
        tip: t('guide.steps.dspTip'),
        actionLabel: t('guide.steps.dspAction'),
        onAction: () => executeAction('panel:dsp'),
      },
      {
        id: 'library',
        mood: 'vault',
        icon: Library,
        title: t('guide.steps.libraryTitle'),
        desc: t('guide.steps.libraryDesc'),
        tip: t('guide.steps.libraryTip'),
        actionLabel: t('guide.steps.libraryAction'),
        onAction: () => executeAction('page:library'),
      },
      {
        id: 'social',
        mood: 'party',
        icon: Radio,
        title: t('guide.steps.socialTitle'),
        desc: t('guide.steps.socialDesc'),
        tip: t('guide.steps.socialTip'),
        actionLabel: t('guide.steps.socialAction'),
        onAction: () => executeAction('modal:theme-studio'),
      },
    ],
    [t, executeAction]
  );

  const totalSteps = steps.length;
  const activeStep = steps[Math.min(stepIndex, totalSteps - 1)];
  const StepIcon = activeStep.icon;
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === totalSteps - 1;

  const filteredArticles = useMemo(
    () => filterMonolitikCatalog(searchQuery, selectedCategory),
    [searchQuery, selectedCategory]
  );

  // Auto-select first result when searching narrows expanded item out
  useEffect(() => {
    if (activeTab !== 'directory') return;
    if (filteredArticles.length === 0) return;
    if (expandedId && filteredArticles.some((a) => a.id === expandedId)) return;
    if (searchQuery.trim()) {
      setExpandedId(filteredArticles[0].id);
    }
  }, [activeTab, filteredArticles, expandedId, searchQuery]);

  const activeArticle = useMemo(
    () =>
      filteredArticles.find((a) => a.id === expandedId) ||
      (filteredArticles.length > 0 ? filteredArticles[0] : null),
    [filteredArticles, expandedId]
  );

  const directoryMood: MonolitikMood =
    filteredArticles.length === 0 ? 'curious' : activeArticle?.mood || 'wave';

  // Capture-phase keyboard handler: closes ONLY Monolitik Guide on Escape, never leaking to underlying modals
  useEffect(() => {
    if (!isGuideModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        markSeenAndClose();
        return;
      }

      if (activeTab === 'tour' && !isEditableTarget(e.target)) {
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          e.stopPropagation();
          setStepIndex((i) => Math.min(totalSteps - 1, i + 1));
          setBounceKey((k) => k + 1);
          setQuipIndex(null);
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          e.stopPropagation();
          setStepIndex((i) => Math.max(0, i - 1));
          setBounceKey((k) => k + 1);
          setQuipIndex(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isGuideModalOpen, activeTab, totalSteps, markSeenAndClose]);

  const goStep = (nextIdx: number) => {
    setStepIndex(Math.max(0, Math.min(totalSteps - 1, nextIdx)));
    setBounceKey((k) => k + 1);
    setQuipIndex(null);
  };

  const handleMascotTap = () => {
    setBounceKey((k) => k + 1);
    setQuipIndex((prev) => (prev === null ? 0 : (prev + 1) % quips.length));
  };

  const switchToDirectory = (focusSearch = false) => {
    setActiveTab('directory');
    setBounceKey((k) => k + 1);
    setQuipIndex(null);
    if (focusSearch) {
      window.setTimeout(() => searchInputRef.current?.focus(), 90);
    }
  };

  const resetDirectoryFilters = () => {
    setSearchQuery('');
    setSelectedCategory('all');
    setExpandedId(MONOLITIK_CATALOG[0]?.id || null);
    setBounceKey((k) => k + 1);
    searchInputRef.current?.focus();
  };

  const categoryLabel = (cat: GuideFilterId): string => {
    switch (cat) {
      case 'all':
        return t('guide.categories.all');
      case 'discover':
        return t('guide.categories.discover');
      case 'player':
        return t('guide.categories.player');
      case 'audio':
        return t('guide.categories.audio');
      case 'library':
        return t('guide.categories.library');
      case 'social':
        return t('guide.categories.social');
      case 'settings':
        return t('guide.categories.settings');
    }
  };

  const renderVisualizerDemo = () => (
    <div className="mt-3 pt-3 border-t border-white/[0.08]">
      <div className="text-[10px] font-mono uppercase tracking-wider text-white/50 mb-2">
        {t('guide.tryVisualizerHint')}
      </div>
      <div className="inline-flex flex-wrap items-center p-1 rounded-2xl sm:rounded-full bg-black/55 border border-[var(--border-active)] gap-1">
        {visualizerModes.map((mode) => {
          const Icon = mode.icon;
          const isSelected =
            visualizerMode === mode.id ||
            (mode.id === 'particles' && visualizerMode === 'mesh');
          return (
            <button
              key={mode.id}
              type="button"
              onClick={() => {
                setVisualizerMode(mode.id);
                setBounceKey((k) => k + 1);
              }}
              title={mode.label}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-[11px] font-mono transition-all ${
                isSelected
                  ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                  : 'text-white/55 hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{mode.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );

  const renderLanguageDemo = () => (
    <div className="mt-3 pt-3 border-t border-white/[0.08] flex items-center justify-between gap-2 flex-wrap">
      <span className="text-[10px] font-mono uppercase tracking-wider text-white/50">
        {t('sidebar.language')}
      </span>
      <div className="inline-flex items-center p-1 rounded-full bg-black/55 border border-[var(--border-active)] gap-1">
        {SUPPORTED_LOCALES.map((loc) => {
          const selected = locale === loc;
          return (
            <button
              key={loc}
              type="button"
              onClick={() => {
                setLocale(loc);
                setBounceKey((k) => k + 1);
              }}
              className={`px-3 py-1 rounded-full text-[11px] font-mono font-bold transition-all ${
                selected
                  ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                  : 'text-white/60 hover:text-white'
              }`}
            >
              {LOCALE_BUTTON_LABELS[loc]}
            </button>
          );
        })}
      </div>
    </div>
  );

  const renderActionButton = (spec: GuideActionSpec, variant: 'primary' | 'secondary') => {
    if (spec.id === 'action:install-app' && isNative) {
      return (
        <span
          key={spec.id}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-[11px] font-mono text-white/55"
        >
          <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span>{t('guide.alreadyNativeHint')}</span>
        </span>
      );
    }

    const needsTrack = Boolean(spec.requiresTrack && !hasCurrentTrack);
    const needsAuth = Boolean(spec.requiresAuth && !isSignedIn);

    const btnText = needsTrack
      ? t('guide.goDiscoverBtn')
      : needsAuth
      ? t('guide.signInBtn')
      : getLocalizedText(spec.label, locale);

    const targetAction: GuideActionId = needsTrack
      ? 'page:discover'
      : needsAuth
      ? 'modal:auth'
      : spec.id;

    return (
      <button
        key={spec.id}
        type="button"
        onClick={() => executeAction(targetAction)}
        className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-[11px] font-mono transition-colors ${
          variant === 'primary'
            ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)] hover:opacity-90'
            : 'bg-white/[0.06] hover:bg-[var(--accent)]/20 border border-white/[0.12] hover:border-[var(--border-active)] text-white/90'
        }`}
      >
        <span>{btnText}</span>
        <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
      </button>
    );
  };

  if (!isMounted || typeof document === 'undefined') return null;

  const isDirectory = activeTab === 'directory';

  const content = (
    <AnimatePresence>
      {isGuideModalOpen && (
        <div
          key="monolitik-guide-modal"
          className="fixed inset-0 z-[140] flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          {/* Backdrop (blocks background click & scroll) */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={markSeenAndClose}
            className="fixed inset-0 bg-black/80 backdrop-blur-md touch-none"
          />

          {/* Guide Card / Mobile Interactive Bottom Sheet */}
          <motion.div
            initial={{ opacity: 0, y: 28, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.96 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className={`relative z-10 w-full flex justify-center transition-[max-width] duration-200 ${
              isDirectory ? 'sm:max-w-2xl' : 'sm:max-w-lg'
            }`}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
              aria-label={t('guide.navLabel')}
              data-guide-sheet="true"
              data-sheet-state={sheetExpanded ? 'expanded' : 'compact'}
              style={mobileSheetStyle}
              className={`relative w-full flex flex-col overflow-hidden rounded-t-[24px] sm:rounded-[22px] bg-[#0b0c12]/[0.98] border border-b-0 sm:border-b border-[var(--border-active)] shadow-[0_24px_80px_rgba(0,0,0,0.85)] text-white ${
                isDirectory ? 'sm:h-auto sm:max-h-[86dvh]' : 'sm:h-auto sm:max-h-[90dvh]'
              }`}
            >
            {/* Subtle top accent glow bar */}
            <div
              className="absolute inset-x-10 top-0 h-[2px] rounded-full opacity-80 pointer-events-none"
              style={{
                background: 'linear-gradient(90deg, transparent, var(--accent), transparent)',
              }}
            />

            {/* Interactive Mobile bottom-sheet drag handle */}
            <div
              data-guide-drag-handle="true"
              onPointerDown={(e) => handleSheetDragStart(e, true)}
              className="sm:hidden flex justify-center items-center pt-3 pb-2 shrink-0 touch-none select-none cursor-grab active:cursor-grabbing"
              aria-hidden="true"
            >
              <div
                className={`w-11 h-1.5 rounded-full transition-colors ${
                  isSheetDragging ? 'bg-white/55' : 'bg-white/25'
                }`}
              />
            </div>

            {/* Sticky Top Header + Mode Tabs (top area also drags sheet on mobile; buttons stay clickable) */}
            <div
              onPointerDown={(e) => handleSheetDragStart(e, false)}
              className="px-4 sm:px-6 pt-1 sm:pt-5 pb-3 border-b border-white/[0.08] space-y-3 shrink-0 touch-none sm:touch-auto"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase tracking-widest border shrink-0"
                    style={{
                      backgroundColor: 'rgba(var(--accent-rgb, 255, 255, 255), 0.16)',
                      borderColor: 'var(--border-active)',
                      color: 'var(--accent)',
                    }}
                  >
                    <BrandLogo className="w-3 h-3 shrink-0" />
                    {t('guide.mascotName')}
                  </span>
                  <span className="text-[11px] font-mono text-white/45 truncate">
                    {isDirectory
                      ? t('guide.articlesCount', {
                          shown: filteredArticles.length,
                          total: MONOLITIK_CATALOG.length,
                        })
                      : t('guide.stepOf', { current: stepIndex + 1, total: totalSteps })}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {!isDirectory && (
                    <button
                      type="button"
                      onClick={markSeenAndClose}
                      className="px-2 py-1 rounded-md text-[11px] font-mono text-white/45 hover:text-white/85 hover:bg-white/[0.06] transition-colors"
                    >
                      {t('guide.skip')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={markSeenAndClose}
                    aria-label={t('common.close')}
                    className="p-2 sm:p-1.5 rounded-lg text-white/55 hover:text-white hover:bg-white/[0.08] transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Segmented Tab Switcher: Quick Tour | All Features */}
              <div
                role="tablist"
                aria-label={t('guide.navLabel')}
                className="grid grid-cols-2 p-1 rounded-xl bg-black/50 border border-white/[0.09] gap-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={!isDirectory}
                  data-guide-tab="tour"
                  onClick={() => {
                    setActiveTab('tour');
                    setBounceKey((k) => k + 1);
                    setQuipIndex(null);
                  }}
                  className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-mono transition-all ${
                    !isDirectory
                      ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                      : 'text-white/60 hover:text-white hover:bg-white/[0.04]'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{t('guide.tabTour')}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={isDirectory}
                  data-guide-tab="directory"
                  onClick={() => switchToDirectory(false)}
                  className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-mono transition-all ${
                    isDirectory
                      ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                      : 'text-white/60 hover:text-white hover:bg-white/[0.04]'
                  }`}
                >
                  <BookOpen className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{t('guide.tabDirectory')}</span>
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${
                      isDirectory
                        ? 'bg-black/20 text-[var(--accent-foreground)]'
                        : 'bg-white/[0.08] text-white/55'
                    }`}
                  >
                    {MONOLITIK_CATALOG.length}
                  </span>
                </button>
              </div>
            </div>

            {/* ===================== TAB 1: QUICK TOUR ===================== */}
            {!isDirectory ? (
              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-6 pb-[max(1rem,env(safe-area-inset-bottom))]">
                {/* Mascot + Speech Bubble */}
                <div className="flex flex-col sm:flex-row items-center sm:items-start gap-3 sm:gap-4 mb-4">
                  <button
                    type="button"
                    onClick={handleMascotTap}
                    title={t('guide.tapHint')}
                    className="group relative flex flex-col items-center focus:outline-none shrink-0"
                  >
                    <MonolitikMascot mood={activeStep.mood} bounceKey={bounceKey} />
                    <span className="mt-0.5 text-[10px] font-mono text-white/35 group-hover:text-[var(--accent)] transition-colors">
                      {t('guide.tapHint')}
                    </span>
                  </button>

                  <div className="flex-1 min-w-0 w-full">
                    <AnimatePresence mode="wait">
                      <motion.div
                        key={activeStep.id}
                        initial={{ opacity: 0, x: 10 }}
                        animate={{ opacity: 1, x: 0 }}
                        exit={{ opacity: 0, x: -10 }}
                        transition={{ duration: 0.18 }}
                        className="rounded-2xl bg-white/[0.04] border border-white/[0.09] p-3.5 sm:p-4"
                      >
                        <div className="flex items-center gap-2 mb-1.5">
                          <span
                            className="w-6 h-6 rounded-lg border border-[var(--border-active)] flex items-center justify-center text-[var(--accent)] shrink-0"
                            style={{
                              backgroundColor: 'rgba(var(--accent-rgb, 255, 255, 255), 0.14)',
                            }}
                          >
                            <StepIcon className="w-3.5 h-3.5" />
                          </span>
                          <h2 className="font-display font-bold text-base sm:text-lg leading-snug text-white">
                            {activeStep.title}
                          </h2>
                        </div>

                        <p className="text-xs sm:text-[13px] leading-relaxed text-white/80">
                          {activeStep.desc}
                        </p>

                        {/* Live 4-mode Visualizer Demo inside Step 3 */}
                        {activeStep.showVisualizerDemo && renderVisualizerDemo()}

                        {/* Tip box */}
                        <div className="mt-3 flex items-start gap-2 rounded-xl bg-black/40 border border-white/[0.06] px-3 py-2 text-[11px] text-white/65">
                          <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                          <span>{activeStep.tip}</span>
                        </div>

                        {/* Interactive deep-link button(s) */}
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          {activeStep.actionLabel && activeStep.onAction && (
                            <button
                              type="button"
                              onClick={activeStep.onAction}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-[var(--accent)]/20 border border-white/[0.12] hover:border-[var(--border-active)] text-[11px] font-mono text-white/90 transition-colors"
                            >
                              <span>{activeStep.actionLabel}</span>
                              <ArrowUpRight className="w-3.5 h-3.5 text-[var(--accent)]" />
                            </button>
                          )}

                          {isLast && (
                            <button
                              type="button"
                              onClick={() => switchToDirectory(true)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-active)] text-[11px] font-mono text-[var(--accent)] hover:bg-[var(--accent)]/15 transition-colors"
                              style={{
                                backgroundColor: 'rgba(var(--accent-rgb, 255, 255, 255), 0.1)',
                              }}
                            >
                              <BookOpen className="w-3.5 h-3.5" />
                              <span>{t('guide.browseAllBtn')}</span>
                            </button>
                          )}
                        </div>
                      </motion.div>
                    </AnimatePresence>

                    {/* Easter-egg speech quip when tapping Monolitik */}
                    <AnimatePresence>
                      {quipIndex !== null && (
                        <motion.div
                          initial={{ opacity: 0, y: -4 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -4 }}
                          className="mt-2 px-3 py-1.5 rounded-xl border border-[var(--border-active)] text-[11px] font-mono text-[var(--accent)]"
                          style={{
                            backgroundColor: 'rgba(var(--accent-rgb, 255, 255, 255), 0.12)',
                          }}
                        >
                          {quips[quipIndex]}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                </div>

                {/* Progress Dots + Navigation Footer */}
                <div className="flex items-center justify-between gap-2 pt-3 border-t border-white/[0.08]">
                  <button
                    type="button"
                    disabled={isFirst}
                    onClick={() => goStep(stepIndex - 1)}
                    className={`inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-mono border transition-colors ${
                      isFirst
                        ? 'opacity-30 cursor-not-allowed border-white/[0.06] text-white/40'
                        : 'border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.1] text-white/85'
                    }`}
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>{t('guide.prev')}</span>
                  </button>

                  <div className="flex items-center gap-1.5">
                    {steps.map((s, idx) => {
                      const active = idx === stepIndex;
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => goStep(idx)}
                          aria-label={s.title}
                          className={`h-2 rounded-full transition-all ${
                            active
                              ? 'w-6 bg-[var(--accent)] shadow-[var(--glow-shadow)]'
                              : 'w-2 bg-white/20 hover:bg-white/45'
                          }`}
                        />
                      );
                    })}
                  </div>

                  {isLast ? (
                    <button
                      type="button"
                      onClick={markSeenAndClose}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs shadow-[var(--glow-shadow)] hover:opacity-95 transition-opacity"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>{t('guide.finish')}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => goStep(stepIndex + 1)}
                      className="inline-flex items-center gap-1 px-4 py-2 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs shadow-[var(--glow-shadow)] hover:opacity-95 transition-opacity"
                    >
                      <span>{t('guide.next')}</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ) : (
              /* ==================== TAB 2: FULL DIRECTORY ==================== */
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                {/* Fixed Search + Compact Mascot + Category Chips */}
                <div className="px-4 sm:px-6 pt-3 pb-3 border-b border-white/[0.07] space-y-2.5 shrink-0 bg-white/[0.015]">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={handleMascotTap}
                      title={t('guide.tapHint')}
                      className="focus:outline-none shrink-0"
                    >
                      <MonolitikMascot mood={directoryMood} bounceKey={bounceKey} compact />
                    </button>

                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="text-[11px] font-mono text-white/60 truncate">
                        {quipIndex !== null
                          ? quips[quipIndex]
                          : filteredArticles.length === 0
                          ? t('guide.noResultsTitle')
                          : activeArticle
                          ? getLocalizedText(activeArticle.title, locale)
                          : t('guide.mascotRole')}
                      </div>

                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-white/40 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          ref={searchInputRef}
                          type="text"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          placeholder={t('guide.searchPlaceholder')}
                          aria-label={t('guide.searchPlaceholder')}
                          className="w-full pl-9 pr-9 py-2 rounded-xl bg-black/60 border border-white/[0.12] focus:border-[var(--accent)] text-xs text-white placeholder-white/35 focus:outline-none transition-colors"
                        />
                        {searchQuery && (
                          <button
                            type="button"
                            onClick={() => {
                              setSearchQuery('');
                              searchInputRef.current?.focus();
                            }}
                            aria-label={t('guide.clearSearch')}
                            className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md text-white/45 hover:text-white hover:bg-white/[0.08] transition-colors"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Horizontal Category Filter Chips (wheel, mouse-drag, touch-swipe & arrow buttons) */}
                  <div className="relative min-w-0">
                    {canScrollCatsLeft && (
                      <div className="absolute left-0 top-0 bottom-0.5 z-10 flex items-center pr-4 bg-gradient-to-r from-[#0d0e15] via-[#0d0e15]/90 to-transparent pointer-events-none">
                        <button
                          type="button"
                          onClick={() => scrollCategoriesBy(-220)}
                          aria-label={t('guide.prev')}
                          className="pointer-events-auto w-6 h-6 rounded-full bg-white/[0.1] hover:bg-white/[0.2] border border-white/[0.16] text-white/85 hover:text-white flex items-center justify-center transition-colors shadow-md"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}

                    <div
                      ref={categoryScrollRef}
                      onPointerDown={handleCategoryPointerDown}
                      onClickCapture={(e) => {
                        if (categoryDragRef.current.moved) {
                          e.preventDefault();
                          e.stopPropagation();
                          categoryDragRef.current.moved = false;
                        }
                      }}
                      className={`flex items-center gap-1.5 overflow-x-auto overscroll-x-contain touch-pan-x scrollbar-none select-none pb-0.5 px-0.5 ${
                        isDraggingCats ? 'cursor-grabbing' : 'cursor-grab'
                      }`}
                    >
                      {GUIDE_CATEGORY_ORDER.map((cat) => {
                        const active = selectedCategory === cat;
                        return (
                          <button
                            key={cat}
                            type="button"
                            draggable={false}
                            data-guide-category={cat}
                            onClick={(e) => {
                              setSelectedCategory(cat);
                              setBounceKey((k) => k + 1);
                              e.currentTarget.scrollIntoView({
                                behavior: 'smooth',
                                block: 'nearest',
                                inline: 'nearest',
                              });
                            }}
                            className={`px-3 py-1.5 rounded-full text-[11px] font-mono whitespace-nowrap transition-all border shrink-0 ${
                              active
                                ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] font-bold shadow-[var(--glow-shadow)]'
                                : 'bg-white/[0.04] border-white/[0.09] text-white/65 hover:text-white hover:bg-white/[0.08]'
                            }`}
                          >
                            {categoryLabel(cat)}
                          </button>
                        );
                      })}
                    </div>

                    {canScrollCatsRight && (
                      <div className="absolute right-0 top-0 bottom-0.5 z-10 flex items-center pl-4 bg-gradient-to-l from-[#0d0e15] via-[#0d0e15]/90 to-transparent pointer-events-none">
                        <button
                          type="button"
                          onClick={() => scrollCategoriesBy(220)}
                          aria-label={t('guide.next')}
                          className="pointer-events-auto w-6 h-6 rounded-full bg-white/[0.1] hover:bg-white/[0.2] border border-white/[0.16] text-white/85 hover:text-white flex items-center justify-center transition-colors shadow-md"
                        >
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Scrollable Articles List (overscroll-contain prevents background scrolling) */}
                <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-6 py-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-2">
                  {filteredArticles.length === 0 ? (
                    <div className="py-10 px-4 text-center rounded-2xl bg-white/[0.03] border border-white/[0.08] space-y-3">
                      <div className="flex justify-center">
                        <MonolitikMascot mood="curious" bounceKey={bounceKey} compact />
                      </div>
                      <div className="space-y-1">
                        <h3 className="font-display font-bold text-sm text-white">
                          {t('guide.noResultsTitle')}
                        </h3>
                        <p className="text-xs text-white/55 max-w-sm mx-auto leading-relaxed">
                          {t('guide.noResultsDesc')}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={resetDirectoryFilters}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] hover:opacity-90 transition-opacity"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>{t('guide.resetFiltersBtn')}</span>
                      </button>
                    </div>
                  ) : (
                    filteredArticles.map((article) => {
                      const Icon = ARTICLE_ICONS[article.icon] || Sparkles;
                      const isExpanded = expandedId === article.id;
                      const isHighlighted = highlightedId === article.id;
                      const primaryNeedsTrack = Boolean(
                        article.action?.requiresTrack && !hasCurrentTrack
                      );
                      const primaryNeedsAuth = Boolean(
                        article.action?.requiresAuth && !isSignedIn
                      );

                      return (
                        <div
                          key={article.id}
                          ref={(el) => {
                            articleRefs.current[article.id] = el;
                          }}
                          data-guide-article={article.id}
                          className={`scroll-mt-3 rounded-2xl border transition-all overflow-hidden ${
                            isExpanded
                              ? 'bg-white/[0.05] border-[var(--border-active)]'
                              : 'bg-white/[0.025] border-white/[0.08] hover:border-white/[0.18] hover:bg-white/[0.04]'
                          } ${isHighlighted ? 'ring-2 ring-[var(--accent)]/70' : ''}`}
                        >
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            onClick={() => {
                              const nextOpen = isExpanded ? null : article.id;
                              setExpandedId(nextOpen);
                              if (nextOpen) {
                                setBounceKey((k) => k + 1);
                                setQuipIndex(null);
                              }
                            }}
                            className="w-full flex items-center justify-between gap-3 px-3.5 py-3 text-left"
                          >
                            <div className="flex items-center gap-3 min-w-0 flex-1">
                              <span
                                className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 transition-colors ${
                                  isExpanded
                                    ? 'border-[var(--border-active)] text-[var(--accent)]'
                                    : 'border-white/[0.1] bg-black/35 text-white/70'
                                }`}
                                style={
                                  isExpanded
                                    ? {
                                        backgroundColor:
                                          'rgba(var(--accent-rgb, 255, 255, 255), 0.16)',
                                      }
                                    : undefined
                                }
                              >
                                <Icon className="w-4 h-4" />
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-display font-bold text-[13px] sm:text-sm text-white leading-snug">
                                    {getLocalizedText(article.title, locale)}
                                  </span>
                                  {article.shortcut && (
                                    <kbd className="px-1.5 py-0.5 rounded bg-white/[0.08] border border-white/[0.12] font-mono text-[10px] text-white/70 shrink-0">
                                      {article.shortcut}
                                    </kbd>
                                  )}
                                </div>
                                <p className="text-[11px] text-white/55 line-clamp-1 mt-0.5">
                                  {getLocalizedText(article.summary, locale)}
                                </p>
                              </div>
                            </div>

                            <ChevronDown
                              className={`w-4 h-4 text-white/45 shrink-0 transition-transform duration-200 ${
                                isExpanded ? 'rotate-180 text-[var(--accent)]' : ''
                              }`}
                            />
                          </button>

                          <AnimatePresence initial={false}>
                            {isExpanded && (
                              <motion.div
                                key="body"
                                initial={{ height: 0, opacity: 0 }}
                                animate={{ height: 'auto', opacity: 1 }}
                                exit={{ height: 0, opacity: 0 }}
                                transition={{ duration: 0.18, ease: 'easeOut' }}
                                className="overflow-hidden"
                              >
                                <div className="px-3.5 sm:px-4 pb-4 pt-1 border-t border-white/[0.06] space-y-3">
                                  {/* 1. Plain-language explanation */}
                                  <p className="text-xs sm:text-[13px] leading-relaxed text-white/85 pt-2 whitespace-pre-line">
                                    {getLocalizedText(article.description, locale)}
                                  </p>

                                  {/* 2. Where to find (PC + Mobile) */}
                                  <div className="rounded-xl bg-black/40 border border-white/[0.07] p-2.5 sm:p-3 space-y-1.5">
                                    <div className="flex items-center gap-1.5 text-[10px] font-mono font-bold uppercase tracking-wider text-white/50">
                                      <MapPin className="w-3 h-3 text-[var(--accent)] shrink-0" />
                                      <span>{t('guide.whereToFind')}</span>
                                    </div>
                                    {article.whereMobile ? (
                                      <div className="space-y-1 text-[11px] text-white/75 leading-snug">
                                        <div className="flex items-start gap-2">
                                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/[0.07] font-mono text-[9px] uppercase text-white/70 shrink-0 mt-0.5">
                                            <Monitor className="w-2.5 h-2.5" />
                                            {t('guide.desktopLabel')}
                                          </span>
                                          <span>{getLocalizedText(article.whereDesktop, locale)}</span>
                                        </div>
                                        <div className="flex items-start gap-2">
                                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/[0.07] font-mono text-[9px] uppercase text-white/70 shrink-0 mt-0.5">
                                            <Smartphone className="w-2.5 h-2.5" />
                                            {t('guide.mobileLabel')}
                                          </span>
                                          <span>{getLocalizedText(article.whereMobile, locale)}</span>
                                        </div>
                                      </div>
                                    ) : (
                                      <p className="text-[11px] text-white/75 leading-snug">
                                        {getLocalizedText(article.whereDesktop, locale)}
                                      </p>
                                    )}
                                  </div>

                                  {/* 3. Pro tip / Lifehack */}
                                  <div
                                    className="flex items-start gap-2 rounded-xl border border-[var(--border-subtle)] px-3 py-2 text-[11px] text-white/75 leading-snug"
                                    style={{
                                      backgroundColor:
                                        'rgba(var(--accent-rgb, 255, 255, 255), 0.06)',
                                    }}
                                  >
                                    <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                                    <div>
                                      <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--accent)] font-bold mr-1.5">
                                        {t('guide.tipLabel')}:
                                      </span>
                                      <span>{getLocalizedText(article.tip, locale)}</span>
                                    </div>
                                  </div>

                                  {/* Optional embedded interactive controls */}
                                  {article.showVisualizerDemo && renderVisualizerDemo()}
                                  {article.showLanguageSwitcher && renderLanguageDemo()}

                                  {/* 4. Deep-link Action Button(s) */}
                                  {(article.action || article.secondaryAction) && (
                                    <div className="pt-0.5 space-y-1.5">
                                      {(primaryNeedsTrack || primaryNeedsAuth) && (
                                        <p className="text-[10px] font-mono text-amber-300/85">
                                          {primaryNeedsTrack
                                            ? t('guide.requiresTrackHint')
                                            : t('guide.requiresAuthHint')}
                                        </p>
                                      )}
                                      <div className="flex flex-wrap items-center gap-2">
                                        {article.action &&
                                          renderActionButton(article.action, 'primary')}
                                        {article.secondaryAction &&
                                          renderActionButton(article.secondaryAction, 'secondary')}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      );
                    })
                  )}
                  <div className="pt-2 pb-1 flex items-center justify-between gap-2 border-t border-white/[0.06] text-[10px] font-mono text-white/40">
                    <span className="inline-flex items-center gap-1.5">
                      <BrandLogo className="w-3 h-3 shrink-0" />
                      ECHOLITH Audio Lab
                    </span>
                    <a
                      href="/about"
                      onClick={() => markSeenAndClose()}
                      className="inline-flex items-center gap-1 text-white/55 hover:text-[var(--accent)] transition-colors"
                    >
                      <span>
                        {locale === 'ru'
                          ? 'О платформе и FAQ'
                          : locale === 'uk'
                          ? 'Про платформу та FAQ'
                          : 'About & FAQ'}
                      </span>
                      <ArrowUpRight className="w-3 h-3" />
                    </a>
                  </div>
                </div>
              </div>
            )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );

  return createPortal(content, document.body);
};

export default MonolitikGuideModal;
