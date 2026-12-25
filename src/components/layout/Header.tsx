'use client';

import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import { useShallow } from 'zustand/react/shallow';
import {
  Search,
  Sliders,
  Waves,
  BarChart2,
  Orbit,
  Box,
  LogOut,
  Palette,
  Activity,
  WifiOff,
  Radio,
  Volume2,
  Globe,
  Menu,
  X,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Smartphone,
  Users,
  Heart,
  MessageSquarePlus,
  Car,
  ScanLine,
  Settings,
  RefreshCw,
  Shield,
} from 'lucide-react';
import { useMonolithStore, VisualizerMode } from '@/lib/store';
import {
  DISMISS_MOBILE_MODAL_EVENT,
  DISMISS_MOBILE_OVERLAY_EVENT,
  isMobileEdgeSupported,
  isNativeApp,
} from '@/lib/platform';
import { useTranslation, LOCALE_BUTTON_LABELS, SUPPORTED_LOCALES } from '@/lib/i18n';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { DiscordIcon } from '@/components/ui/DiscordIcon';
import { TelegramIcon } from '@/components/ui/TelegramIcon';
import { ECHOLITH_DISCORD_URL } from '@/lib/siteMeta';
import { resolveActiveTelegramChatUrl } from '@/lib/supportTypes';
import { ConnectDevicesButton } from '@/components/player/ConnectDevicesTrigger';

const InstallAppModal = dynamic(
  () => import('./InstallAppModal').then((m) => m.InstallAppModal),
  { ssr: false }
);
import {
  formatVersionBadge,
  resolveInstalledAppVersion,
  subscribeAppUpdater,
  triggerManualUpdateCheck,
} from '@/lib/appUpdater';
import { useClientValue } from '@/hooks/useClientEnv';

const subscribeWindowResize = (cb: () => void) => {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('resize', cb, { passive: true });
  return () => window.removeEventListener('resize', cb);
};

const readIsMacPlatform = () =>
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

export const Header: React.FC = () => {
  const {
    activePage,
    setCommandPaletteOpen,
    visualizerMode,
    setVisualizerMode,
    rightPanel,
    setRightPanel,
    authUser,
    cloudSyncStatus,
    setAuthModalOpen,
    streamNodeStatus,
    setNodeModalOpen,
    setThemeStudioOpen,
    setPulseModalOpen,
    isOnline,
    setActivePage,
    setLibraryFilterTab,
    jamRoom,
    jamAutoplayBlocked,
    rejoinableJamRoom,
    rejoinLastJamRoom,
    dismissRejoinJam,
    setJamModalOpen,
    setFriendsModalOpen,
    setScrobbleModalOpen,
    setSupportModalOpen,
    setFeedbackModalOpen,
    setCarModeOpen,
    setEdgeModeOpen,
    tapToSyncJamAudio,
  } = useMonolithStore(
    useShallow((s) => ({
      activePage: s.activePage,
      setCommandPaletteOpen: s.setCommandPaletteOpen,
      visualizerMode: s.visualizerMode,
      setVisualizerMode: s.setVisualizerMode,
      rightPanel: s.rightPanel,
      setRightPanel: s.setRightPanel,
      authUser: s.authUser,
      cloudSyncStatus: s.cloudSyncStatus,
      setAuthModalOpen: s.setAuthModalOpen,
      streamNodeStatus: s.streamNodeStatus,
      setNodeModalOpen: s.setNodeModalOpen,
      setThemeStudioOpen: s.setThemeStudioOpen,
      setPulseModalOpen: s.setPulseModalOpen,
      isOnline: s.isOnline,
      setActivePage: s.setActivePage,
      setLibraryFilterTab: s.setLibraryFilterTab,
      jamRoom: s.jamRoom,
      jamAutoplayBlocked: s.jamAutoplayBlocked,
      rejoinableJamRoom: s.rejoinableJamRoom,
      rejoinLastJamRoom: s.rejoinLastJamRoom,
      dismissRejoinJam: s.dismissRejoinJam,
      setJamModalOpen: s.setJamModalOpen,
      setFriendsModalOpen: s.setFriendsModalOpen,
      setScrobbleModalOpen: s.setScrobbleModalOpen,
      setSupportModalOpen: s.setSupportModalOpen,
      setFeedbackModalOpen: s.setFeedbackModalOpen,
      setCarModeOpen: s.setCarModeOpen,
      setEdgeModeOpen: s.setEdgeModeOpen,
      tapToSyncJamAudio: s.tapToSyncJamAudio,
    }))
  );
  const { t, locale, setLocale } = useTranslation();
  const setGuideModalOpen = useMonolithStore((s) => s.setGuideModalOpen);
  const incomingFriendRequestCount = useMonolithStore((s) => s.incomingFriendRequests.length);
  const supportConfig = useMonolithStore((s) => s.supportConfig);
  const telegramChatUrl = resolveActiveTelegramChatUrl(supportConfig);

  // Auto-launch Monolitik interactive tour gently once AFTER the user's first real track playback
  // (never on cold start, and never overlapping Taste Onboarding, Auth, Theater, or other modals)
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    let seen = false;
    try {
      seen = localStorage.getItem('monolith_guide_v1_seen') === '1';
    } catch {
      seen = true;
    }
    if (seen) return;

    let hasStartedFirstPlay = false;
    let triggerTimer: number | null = null;

    const canAutoShowGuide = (): boolean => {
      try {
        if (localStorage.getItem('monolith_guide_v1_seen') === '1') return false;
      } catch {
        return false;
      }
      const st = useMonolithStore.getState();
      if (st.isGuideModalOpen) return false;
      if (st.authUser && !st.tasteOnboardingDone) return false;
      if (
        st.isAuthModalOpen ||
        st.isTheaterMode ||
        st.isCarModeOpen ||
        st.edgeModeOpen ||
        st.commandPaletteOpen ||
        st.isNodeModalOpen ||
        st.isAdminModalOpen ||
        st.isThemeStudioOpen ||
        st.isPulseModalOpen ||
        st.isShortcutsModalOpen ||
        st.isShareCardModalOpen ||
        st.isJamModalOpen ||
        st.isFriendsModalOpen ||
        st.isSupportModalOpen ||
        st.isFeedbackModalOpen ||
        st.isScrobbleModalOpen ||
        st.isTasteMigrationOpen
      ) {
        return false;
      }
      return true;
    };

    const scheduleGuideLaunch = (delayMs: number) => {
      if (triggerTimer) {
        window.clearTimeout(triggerTimer);
      }
      triggerTimer = window.setTimeout(() => {
        triggerTimer = null;
        if (!canAutoShowGuide()) return;
        useMonolithStore.getState().setGuideModalOpen(true);
      }, delayMs);
    };

    const unsub = useMonolithStore.subscribe((state, prev) => {
      if (state.isGuideModalOpen) {
        if (triggerTimer) {
          window.clearTimeout(triggerTimer);
          triggerTimer = null;
        }
        return;
      }
      const startedRealPlayback = Boolean(state.currentTrack?.id && state.isPlaying);
      if (startedRealPlayback && !hasStartedFirstPlay) {
        hasStartedFirstPlay = true;
        scheduleGuideLaunch(6000);
        return;
      }
      if (hasStartedFirstPlay && prev.isPlaying && !state.isPlaying && !triggerTimer) {
        scheduleGuideLaunch(800);
      }
    });

    return () => {
      unsub();
      if (triggerTimer) {
        window.clearTimeout(triggerTimer);
        triggerTimer = null;
      }
    };
  }, []);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileMenuView, setMobileMenuView] = useState<'main' | 'settings'>('main');
  const [isInstallModalOpen, setIsInstallModalOpen] = useState(false);
  const isNative = useClientValue(isNativeApp, false);
  const canUseEdgeMode = useSyncExternalStore(
    subscribeWindowResize,
    isMobileEdgeSupported,
    () => false
  );
  const isMac = useClientValue(readIsMacPlatform, false);
  const [appVersionLabel, setAppVersionLabel] = useState<string>(() => formatVersionBadge(null));
  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false);

  useEffect(() => {
    let alive = true;
    void resolveInstalledAppVersion().then((ver) => {
      if (alive) setAppVersionLabel(formatVersionBadge(ver));
    });
    const unsub = subscribeAppUpdater((st) => {
      setIsCheckingUpdates(st.isChecking);
      if (st.installedVersion) {
        setAppVersionLabel(formatVersionBadge(st.installedVersion));
      }
    });
    return () => {
      alive = false;
      unsub();
    };
  }, []);
  const [sheetDragY, setSheetDragY] = useState(0);
  const sheetDragRef = useRef<{ pointerId: number; startY: number; startAt: number } | null>(null);
  const sheetScrollRef = useRef<HTMLDivElement | null>(null);
  const sheetSwipeStartRef = useRef<{ x: number; y: number } | null>(null);

  const closeMobileMenu = useCallback(() => {
    sheetDragRef.current = null;
    setSheetDragY(0);
    setMobileMenuOpen(false);
    setMobileMenuView('main');
  }, []);

  useEffect(() => {
    const handleOpenInstall = () => {
      if (!isNativeApp()) {
        setIsInstallModalOpen(true);
      }
    };
    window.addEventListener('monolith-open-install-modal', handleOpenInstall);
    return () => {
      window.removeEventListener('monolith-open-install-modal', handleOpenInstall);
    };
  }, []);

  useEffect(() => {
    if (!mobileMenuOpen) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMobileMenu();
    };
    const onDismissOverlay = (e: Event) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      closeMobileMenu();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener(DISMISS_MOBILE_OVERLAY_EVENT, onDismissOverlay);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener(DISMISS_MOBILE_OVERLAY_EVENT, onDismissOverlay);
    };
  }, [mobileMenuOpen, closeMobileMenu]);

  useEffect(() => {
    if (!isInstallModalOpen) return;
    const onDismissModal = (e: Event) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      setIsInstallModalOpen(false);
    };
    window.addEventListener(DISMISS_MOBILE_MODAL_EVENT, onDismissModal);
    return () => {
      window.removeEventListener(DISMISS_MOBILE_MODAL_EVENT, onDismissModal);
    };
  }, [isInstallModalOpen]);

  const getPageTitle = () => {
    switch (activePage) {
      case 'discover':
        return t('nav.discoveryTitle');
      case 'sonic-radar':
        return t('nav.sonicRadar');
      case 'library':
        return t('nav.vaultLibrary');
      case 'playlists':
        return t('nav.playlists');
      case 'local-drop':
        return t('nav.localDrop');
      case 'artist':
        return t('nav.artistProfile');
      case 'album':
        return t('nav.album');
      default:
        return 'ECHOLITH';
    }
  };

  const nodeStatusText =
    streamNodeStatus === 'local'
      ? t('sidebar.nodeLocal')
      : streamNodeStatus === 'online'
      ? t('sidebar.nodeOnline')
      : streamNodeStatus === 'checking'
      ? t('sidebar.nodeChecking')
      : t('sidebar.nodeOffline');

  const visualizerModes: {
    id: VisualizerMode;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'wave', label: t('theater.waveMode'), icon: Waves },
    { id: 'bars', label: t('theater.barsMode'), icon: BarChart2 },
    { id: 'particles', label: t('theater.meshMode'), icon: Orbit },
    { id: 'monolith3d', label: t('theater.mode3d'), icon: Box },
  ];

  const userInitial =
    (authUser?.displayName || authUser?.email || 'E').charAt(0).toUpperCase();

  const nodeDotClass =
    streamNodeStatus === 'local' || streamNodeStatus === 'online'
      ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]'
      : streamNodeStatus === 'checking'
      ? 'bg-amber-300 animate-ping'
      : 'bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.85)]';

  const jamParticipantCount = jamRoom ? Object.keys(jamRoom.participants || {}).length : 0;

  return (
    <>
      <header
        style={{ transform: 'translateZ(0)', willChange: 'transform' }}
        className="sticky top-0 z-30 w-full max-w-full pt-[env(safe-area-inset-top)] h-[calc(3.5rem+env(safe-area-inset-top))] md:h-18 px-3 sm:px-6 flex items-center justify-between gap-2 overflow-hidden glass-panel border-0 border-b border-[var(--border-subtle)] hover:border-[var(--border-subtle)] shrink-0"
      >
        {/* LEFT: Mobile (Logo + ECHOLITH + Status Dot) / Desktop (Page Title) */}
        <div className="flex items-center gap-1 sm:gap-2 min-w-0 flex-1">
          <button
            type="button"
            onClick={() => setActivePage('discover')}
            className="md:hidden min-h-[44px] py-1 pr-1 flex items-center gap-2 min-w-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            aria-label="ECHOLITH"
          >
            <span className="w-7 h-7 rounded-[var(--radius-sm)] bg-[var(--accent)] flex items-center justify-center text-[var(--accent-foreground)] shrink-0 shadow-[var(--glow-shadow)]">
              <BrandLogo className="w-4 h-4" />
            </span>
            <span className="font-display font-black text-xs sm:text-sm tracking-[0.14em] text-white truncate">
              ECHOLITH
            </span>
          </button>

          {/* Mobile Compact Node Status Dot only (< md, 44x44px hit target) */}
          <button
            type="button"
            onClick={() => setNodeModalOpen(true)}
            title={t('sidebar.nodeTooltip', { status: nodeStatusText })}
            aria-label={t('sidebar.nodeTooltip', { status: nodeStatusText })}
            className="md:hidden min-w-[44px] min-h-[44px] w-11 h-11 -mx-1.5 flex items-center justify-center rounded-full hover:bg-white/[0.08] transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                streamNodeStatus === 'local' || streamNodeStatus === 'online'
                  ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.95)]'
                  : streamNodeStatus === 'checking'
                  ? 'bg-amber-300 animate-ping'
                  : 'bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.85)]'
              }`}
            />
          </button>

          {activePage === 'library' ||
          activePage === 'playlists' ||
          activePage === 'sonic-radar' ? (
            <span className="hidden md:flex font-display text-lg font-bold tracking-tight text-white items-center gap-2 min-w-0 truncate">
              <span className="truncate">{getPageTitle()}</span>
            </span>
          ) : (
            <h1 className="hidden md:flex font-display text-lg font-bold tracking-tight text-white items-center gap-2 min-w-0 truncate">
              <span className="truncate">{getPageTitle()}</span>
            </h1>
          )}
        </div>

        {/* RIGHT CONTROL CLUSTER */}
        <div className="flex items-center gap-1.5 md:gap-2 lg:gap-3 shrink-0">
          {/* Desktop-only Global Network Offline Mode Indicator */}
          {!isOnline && (
            <button
              type="button"
              onClick={() => {
                setLibraryFilterTab('offline');
                setActivePage('library');
              }}
              className="hidden md:flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-pill)] bg-amber-500/15 border border-amber-400/40 text-amber-200 font-mono text-xs font-bold hover:bg-amber-500/25 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              title={t('header.offlineModeTooltip')}
            >
              <WifiOff className="w-3.5 h-3.5 shrink-0" />
              <span>{t('header.offlineMode')}</span>
              <span className="hidden xl:inline opacity-85">{t('header.offlineVaultShort')}</span>
            </button>
          )}

          {/* Desktop-only MONOLITH Jam Indicator Pill / Launcher */}
          {jamRoom ? (
            <div className="hidden md:flex items-center gap-1.5">
              {jamAutoplayBlocked && (
                <button
                  type="button"
                  onClick={tapToSyncJamAudio}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-[var(--radius-pill)] bg-[var(--accent)] text-[var(--accent-foreground)] font-mono text-xs font-bold shadow-[var(--glow-shadow)] animate-pulse focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>{t('header.tapToSyncAudio')}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setJamModalOpen(true)}
                title={t('header.jamTooltip', { roomId: jamRoom.roomId })}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-pill)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-[var(--accent)] font-mono text-xs font-bold hover:bg-[var(--accent)]/25 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <Radio className="w-3.5 h-3.5 animate-pulse shrink-0" />
                <span>
                  {t('header.listeningCount', {
                    count: Object.keys(jamRoom.participants || {}).length,
                  })}
                </span>
              </button>
            </div>
          ) : rejoinableJamRoom && authUser ? (
            <div className="hidden md:flex items-center gap-1 rounded-[var(--radius-pill)] bg-[var(--accent)]/12 border border-[var(--border-active)] pl-2.5 pr-1 py-1">
              <button
                type="button"
                onClick={() => void rejoinLastJamRoom()}
                title={t('jam.rejoinCardTitle', { roomId: rejoinableJamRoom.roomId })}
                className="flex items-center gap-1.5 text-xs font-mono font-bold text-[var(--accent)] hover:text-white transition-colors whitespace-nowrap rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                <span>{t('jam.returnToJamBtn')}</span>
                <span className="hidden xl:inline text-white/70">({rejoinableJamRoom.roomId})</span>
              </button>
              <button
                type="button"
                onClick={dismissRejoinJam}
                className="p-1 rounded-full text-white/70 hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                aria-label={t('common.close')}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setJamModalOpen(true)}
              title={t('sidebar.jamTooltip')}
              className="hidden md:flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-md)] bg-white/[0.04] hover:bg-white/[0.08] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-white/85 hover:text-white transition-[background-color,color] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            >
              <Radio className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
              <span className="hidden lg:inline text-xs font-mono text-white/85">
                {t('header.jamLabel')}
              </span>
            </button>
          )}

          {/* Global Connect Devices modal listener + mobile header button (< md when signed in) */}
          <ConnectDevicesButton variant="header" />

          {/* Mobile Quick Search / Command Icon (< md, 44x44px hit target) */}
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            title={t('header.quickCommandTooltip')}
            aria-label={t('header.quickCommand')}
            className="md:hidden min-h-[44px] min-w-[44px] h-11 w-11 flex items-center justify-center rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.1] text-white/85 hover:text-white transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            <Search className="w-4 h-4 shrink-0" strokeWidth={1.75} />
          </button>

          {/* Desktop Quick Command Palette Launcher */}
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            className="hidden md:flex items-center gap-1.5 lg:gap-2 px-2.5 lg:px-3.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] border border-white/[0.08] hover:border-white/[0.2] transition-[background-color] duration-200 group shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            title={t('header.quickCommandTooltip')}
            aria-label={t('header.quickCommand')}
          >
            <Search
              className="w-3.5 h-3.5 text-white/75 group-hover:text-white transition-colors"
              strokeWidth={1.5}
            />
            <span className="hidden xl:inline text-xs text-white/75 group-hover:text-white transition-colors">
              {t('header.quickCommand')}
            </span>
            <kbd className="inline-flex items-center px-1.5 py-0.5 rounded text-xs font-mono bg-white/[0.08] text-white/80 border border-white/[0.12] leading-none">
              {isMac ? '⌘K' : 'Ctrl+K'}
            </kbd>
          </button>

          {/* Visualizer Mode Switcher (desktop >= lg so 768px-1023px never clips) */}
          <div
            role="group"
            aria-label={t('guide.visualizerLabel')}
            className="hidden lg:flex items-center p-0.5 rounded-[var(--radius-md)] bg-white/[0.04] border border-[var(--border-subtle)] shrink-0"
          >
            {visualizerModes.map((mode) => {
              const Icon = mode.icon;
              const isSelected =
                visualizerMode === mode.id ||
                (mode.id === 'particles' && visualizerMode === 'mesh');
              const accessibleLabel = `${t('guide.visualizerLabel')}: ${mode.label}`;

              return (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => setVisualizerMode(mode.id)}
                  title={accessibleLabel}
                  aria-label={accessibleLabel}
                  aria-pressed={isSelected}
                  className={`flex items-center gap-1 px-1.5 py-1.5 rounded-[var(--radius-sm)] transition-[background-color,color] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                    isSelected
                      ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                      : 'text-white/80 hover:text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="hidden xl:inline text-xs font-mono leading-none">
                    {mode.label}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Desktop Monolitik Interactive Guide Trigger */}
          <button
            type="button"
            onClick={() => setGuideModalOpen(true)}
            title={t('guide.navTooltip')}
            aria-label={t('guide.navLabel')}
            className="hidden md:flex items-center justify-center h-8 w-8 rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-[var(--accent)]/15 border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-white/85 hover:text-[var(--accent)] transition-[background-color,color] shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" aria-hidden="true">
              <path d="M7.5 4h9l2 2.5v11l-2 2.5h-9l-2-2.5v-11L7.5 4Z" stroke="currentColor" strokeWidth="1.6" />
              <path d="M9.5 10.5v2.5M14.5 10.5v2.5M9.5 15.5h5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
              <path d="M4 9.5v4M20 9.5v4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity="0.7" />
            </svg>
          </button>

          {/* Desktop Primary DSP Studio Toggle (single desktop entry; mobile accesses FX in Menu sheet) */}
          <button
            type="button"
            data-header-dsp-btn="true"
            onClick={() => setRightPanel(rightPanel === 'dsp' ? null : 'dsp')}
            title={t('header.dspFx')}
            aria-label={t('header.dspFx')}
            aria-pressed={rightPanel === 'dsp'}
            className={`hidden md:flex items-center justify-center gap-1.5 px-2.5 lg:px-3 py-1.5 rounded-[var(--radius-md)] text-xs font-mono transition-[background-color,color] border whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
              rightPanel === 'dsp'
                ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold border-[var(--accent)] shadow-[var(--glow-shadow)]'
                : 'bg-white/[0.05] text-white/85 border-[var(--border-subtle)] hover:text-white hover:bg-white/[0.08]'
            }`}
          >
            <Sliders className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
            <span className="hidden lg:inline">{t('header.dspFx')}</span>
          </button>

          {/* Mobile Compact Avatar / Menu Popover Trigger (< md) */}
          <button
            type="button"
            onClick={() => {
              if (mobileMenuOpen) {
                closeMobileMenu();
              } else {
                setMobileMenuView('main');
                setMobileMenuOpen(true);
              }
            }}
            title={t('header.menuLabel')}
            aria-label={t('header.menuLabel')}
            aria-expanded={mobileMenuOpen}
            className={`relative md:hidden min-h-[44px] min-w-[44px] h-11 px-2.5 flex items-center justify-center gap-1 rounded-[var(--radius-md)] border transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
              mobileMenuOpen
                ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)]'
                : 'bg-white/[0.05] border-white/[0.1] text-white/85 hover:text-white'
            }`}
          >
            {authUser ? (
              <span className="w-5 h-5 rounded-full bg-white text-black font-bold text-xs flex items-center justify-center shrink-0">
                {userInitial}
              </span>
            ) : (
              <Menu className="w-4 h-4 shrink-0" />
            )}
            <ChevronDown
              className={`w-3 h-3 shrink-0 transition-transform ${
                mobileMenuOpen ? 'rotate-180 opacity-100' : 'opacity-65'
              }`}
            />
            {(!isOnline ||
              jamRoom ||
              Boolean(rejoinableJamRoom && authUser) ||
              incomingFriendRequestCount > 0) && (
              <span
                className={`absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full border border-[#0a0b10] ${
                  !isOnline
                    ? 'bg-amber-400'
                    : jamRoom || incomingFriendRequestCount > 0
                    ? 'bg-[var(--accent)] animate-pulse'
                    : 'bg-emerald-400 animate-pulse'
                }`}
              />
            )}
          </button>
        </div>
      </header>

      {/* Mobile Native Bento Bottom Sheet (< md, rendered outside overflow-hidden header) */}
      {mobileMenuOpen && (
        <div className="md:hidden">
          <div
            className="fixed inset-0 z-[85] bg-black/70 ui-fade-in"
            onClick={closeMobileMenu}
          />

          <div
            role="dialog"
            aria-modal="true"
            aria-label={
              mobileMenuView === 'settings' ? t('header.settingsLabel') : t('header.menuLabel')
            }
            data-mobile-bento-sheet={mobileMenuView}
            data-mobile-sheet="true"
            style={
              sheetDragY > 0
                ? { transform: `translate3d(0, ${sheetDragY}px, 0)`, transition: 'none' }
                : { transition: 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)' }
            }
            className="fixed inset-x-0 bottom-0 z-[90] flex flex-col max-h-[82dvh] rounded-t-[24px] bg-[#0a0a0e]/[0.98] border-t border-white/[0.12] shadow-[0_-18px_48px_rgba(0,0,0,0.85)] overflow-hidden ui-sheet-up"
          >
            {/* Drag Handle Hit Zone (touch-none so dragging never conflicts with inner scroll) */}
            <div
              onPointerDown={(e) => {
                sheetDragRef.current = {
                  pointerId: e.pointerId,
                  startY: e.clientY,
                  startAt: Date.now(),
                };
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {}
              }}
              onPointerMove={(e) => {
                const drag = sheetDragRef.current;
                if (!drag || drag.pointerId !== e.pointerId) return;
                const dy = Math.max(0, e.clientY - drag.startY);
                setSheetDragY(dy);
              }}
              onPointerUp={(e) => {
                const drag = sheetDragRef.current;
                if (!drag || drag.pointerId !== e.pointerId) return;
                sheetDragRef.current = null;
                try {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                } catch {}
                const dy = Math.max(0, e.clientY - drag.startY);
                const elapsedMs = Math.max(16, Date.now() - drag.startAt);
                const velocityPxPerSec = (dy / elapsedMs) * 1000;
                if (dy > 80 || velocityPxPerSec > 400) {
                  closeMobileMenu();
                } else {
                  setSheetDragY(0);
                }
              }}
              onPointerCancel={() => {
                sheetDragRef.current = null;
                setSheetDragY(0);
              }}
              className="shrink-0 pt-2.5 pb-2 px-4 flex items-center justify-center touch-none cursor-grab active:cursor-grabbing"
            >
              <span className="w-10 h-1 rounded-full bg-white/20" aria-hidden="true" />
            </div>

              {/* Scrollable Sheet Body with generous Android/iOS safe-area bottom clearance */}
              <div
                ref={sheetScrollRef}
                onTouchStart={(e) => {
                  if (e.touches.length !== 1) return;
                  if ((sheetScrollRef.current?.scrollTop ?? 0) > 2) {
                    sheetSwipeStartRef.current = null;
                    return;
                  }
                  sheetSwipeStartRef.current = {
                    x: e.touches[0].clientX,
                    y: e.touches[0].clientY,
                  };
                }}
                onTouchEnd={(e) => {
                  const start = sheetSwipeStartRef.current;
                  sheetSwipeStartRef.current = null;
                  if (!start || e.changedTouches.length === 0) return;
                  if ((sheetScrollRef.current?.scrollTop ?? 0) > 2) return;
                  const dx = e.changedTouches[0].clientX - start.x;
                  const dy = e.changedTouches[0].clientY - start.y;
                  if (dy > 80 && Math.abs(dy) > Math.abs(dx) * 1.35) {
                    closeMobileMenu();
                  }
                }}
                className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))]"
              >
                {mobileMenuView === 'main' ? (
                  <div className="space-y-3">
                    {/* BLOCK 1: Profile & Stream Node Status (single compact row) */}
                    <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-white/[0.08]">
                      {authUser ? (
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          {authUser.photoURL ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={authUser.photoURL}
                              alt="Profile"
                              className="w-9 h-9 rounded-full object-cover grayscale contrast-125 border border-white/20 shrink-0"
                            />
                          ) : (
                            <span className="w-9 h-9 rounded-full bg-white text-black font-bold text-xs flex items-center justify-center shrink-0">
                              {userInitial}
                            </span>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-semibold text-white truncate">
                              {authUser.displayName || authUser.email}
                            </div>
                            <div className="text-xs font-mono uppercase tracking-wider text-[var(--accent)] truncate">
                              {cloudSyncStatus === 'syncing'
                                ? t('sidebar.cloudSyncing')
                                : t('sidebar.cloudSynced')}
                            </div>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            closeMobileMenu();
                            setAuthModalOpen(true);
                          }}
                          className="flex-1 min-w-0 h-10 px-3 rounded-xl bg-white/[0.05] active:bg-white/[0.1] border border-[var(--border-subtle)] text-white/90 font-mono text-xs flex items-center justify-center gap-2 active:scale-[0.98] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        >
                          <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0" />
                          <span className="truncate">{t('header.localSignIn')}</span>
                        </button>
                      )}

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            closeMobileMenu();
                            setNodeModalOpen(true);
                          }}
                          title={t('sidebar.nodeTooltip', { status: nodeStatusText })}
                          aria-label={`${t('header.nodePrefix')}: ${nodeStatusText}`}
                          className="h-10 px-2.5 rounded-xl bg-white/[0.05] active:bg-white/[0.1] border border-white/[0.09] flex items-center gap-1.5 text-xs font-mono uppercase tracking-wider text-white/85 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        >
                          <span className={`w-2 h-2 rounded-full shrink-0 ${nodeDotClass}`} />
                          <span>{t('header.nodePrefix')}</span>
                        </button>

                        {authUser && (
                          <button
                            type="button"
                            onClick={() => {
                              closeMobileMenu();
                              void import('@/lib/firebase').then((m) => m.signOutUser());
                            }}
                            title={t('sidebar.signOut')}
                            aria-label={t('sidebar.signOut')}
                            className="h-10 w-10 rounded-xl bg-white/[0.04] hover:bg-rose-500/15 active:bg-rose-500/20 border border-white/[0.08] active:border-rose-400/35 text-white/75 hover:text-rose-300 active:text-rose-300 flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                          >
                            <LogOut className="w-4 h-4 shrink-0" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Contextual Compact Status Strips (Offline / Rejoin Jam / Audio Unlock) */}
                    {!isOnline && (
                      <button
                        type="button"
                        onClick={() => {
                          setLibraryFilterTab('offline');
                          setActivePage('library');
                          closeMobileMenu();
                        }}
                        className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-amber-500/15 border border-amber-400/35 text-amber-200 font-mono text-xs active:scale-[0.99] transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <WifiOff className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">
                            {t('header.offlineMode')} {t('header.offlineVaultShort')}
                          </span>
                        </span>
                        <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-80" />
                      </button>
                    )}

                    {!jamRoom && rejoinableJamRoom && authUser && (
                      <div className="flex items-center gap-1.5 px-2.5 py-2 rounded-xl bg-[var(--accent)]/15 border border-[var(--border-active)]">
                        <button
                          type="button"
                          onClick={() => {
                            void rejoinLastJamRoom();
                            closeMobileMenu();
                          }}
                          className="flex-1 flex items-center gap-2 min-w-0 text-left text-xs font-mono font-bold text-[var(--accent)] rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        >
                          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                          <span className="truncate">
                            {t('jam.returnToJamBtn')} ({rejoinableJamRoom.roomId})
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={dismissRejoinJam}
                          className="p-1 rounded text-white/70 hover:text-white shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                          aria-label={t('common.close')}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}

                    {jamAutoplayBlocked && jamRoom && (
                      <button
                        type="button"
                        onClick={() => {
                          tapToSyncJamAudio();
                          closeMobileMenu();
                        }}
                        className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] font-mono font-bold text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      >
                        <Volume2 className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{t('header.tapToSyncAudio')}</span>
                      </button>
                    )}

                    {/* BLOCK 2: Quick Modes Bento Grid 3x2 */}
                    <div className="grid grid-cols-3 gap-2">
                      {/* 1. DSP / FX */}
                      <button
                        type="button"
                        onClick={() => {
                          closeMobileMenu();
                          setRightPanel(rightPanel === 'dsp' ? null : 'dsp');
                        }}
                        className={`relative h-16 px-2 rounded-xl border flex flex-col items-center justify-center gap-1.5 active:scale-[0.97] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                          rightPanel === 'dsp'
                            ? 'bg-[var(--accent)]/18 border-[var(--accent)] text-[var(--accent)] shadow-[var(--glow-shadow)]'
                            : 'bg-white/[0.04] border-white/[0.08] text-white/90 active:bg-white/[0.08]'
                        }`}
                      >
                        <Sliders
                          className={`w-[18px] h-[18px] shrink-0 ${
                            rightPanel === 'dsp' ? 'text-[var(--accent)]' : 'text-[var(--accent)]'
                          }`}
                        />
                        <span className="text-xs font-medium leading-none truncate max-w-full">
                          {t('header.tileDsp')}
                        </span>
                      </button>

                      {/* 2. OLED Edge (mobile-only) */}
                      {canUseEdgeMode && (
                        <button
                          type="button"
                          data-mobile-menu-edge-btn="true"
                          onClick={() => {
                            closeMobileMenu();
                            setEdgeModeOpen(true);
                          }}
                          className="relative h-16 px-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-white/90 active:bg-white/[0.08] active:scale-[0.97] flex flex-col items-center justify-center gap-1.5 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        >
                          <ScanLine className="w-[18px] h-[18px] text-[var(--accent)] shrink-0" />
                          <span className="text-xs font-medium leading-none truncate max-w-full">
                            {t('header.tileEdge')}
                          </span>
                        </button>
                      )}

                      {/* 3. Car Mode */}
                      <button
                        type="button"
                        onClick={() => {
                          closeMobileMenu();
                          setCarModeOpen(true);
                        }}
                        className="relative h-16 px-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-white/90 active:bg-white/[0.08] active:scale-[0.97] flex flex-col items-center justify-center gap-1.5 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      >
                        <Car className="w-[18px] h-[18px] text-[var(--accent)] shrink-0" />
                        <span className="text-xs font-medium leading-none truncate max-w-full">
                          {t('header.tileCar')}
                        </span>
                      </button>

                      {/* 4. Jam */}
                      <button
                        type="button"
                        onClick={() => {
                          closeMobileMenu();
                          setJamModalOpen(true);
                        }}
                        className={`relative h-16 px-2 rounded-xl border flex flex-col items-center justify-center gap-1.5 active:scale-[0.97] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                          jamRoom
                            ? 'bg-[var(--accent)]/14 border-[var(--border-active)] text-white'
                            : 'bg-white/[0.04] border-white/[0.08] text-white/90 active:bg-white/[0.08]'
                        }`}
                      >
                        {jamRoom && (
                          <span className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 px-1.5 h-4 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] font-mono text-xs font-black leading-none">
                            <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" />
                            <span>{jamParticipantCount}</span>
                          </span>
                        )}
                        <Radio
                          className={`w-[18px] h-[18px] text-[var(--accent)] shrink-0 ${
                            jamRoom ? 'animate-pulse' : ''
                          }`}
                        />
                        <span className="text-xs font-medium leading-none truncate max-w-full">
                          {t('header.jamLabel')}
                        </span>
                      </button>

                      {/* 5. Friends */}
                      <button
                        type="button"
                        onClick={() => {
                          closeMobileMenu();
                          setFriendsModalOpen(true);
                        }}
                        className="relative h-16 px-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-white/90 active:bg-white/[0.08] active:scale-[0.97] flex flex-col items-center justify-center gap-1.5 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      >
                        {incomingFriendRequestCount > 0 && (
                          <span className="absolute top-1.5 right-1.5 inline-flex items-center justify-center min-w-[18px] h-4 px-1 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] font-mono text-xs font-black leading-none">
                            {incomingFriendRequestCount}
                          </span>
                        )}
                        <Users className="w-[18px] h-[18px] text-[var(--accent)] shrink-0" />
                        <span className="text-xs font-medium leading-none truncate max-w-full">
                          {t('header.tileFriends')}
                        </span>
                      </button>

                      {/* 6. Pulse */}
                      <button
                        type="button"
                        onClick={() => {
                          closeMobileMenu();
                          setPulseModalOpen(true);
                        }}
                        className="relative h-16 px-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-white/90 active:bg-white/[0.08] active:scale-[0.97] flex flex-col items-center justify-center gap-1.5 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      >
                        <Activity className="w-[18px] h-[18px] text-[var(--accent)] shrink-0" />
                        <span className="text-xs font-medium leading-none truncate max-w-full">
                          {t('header.pulseLabel')}
                        </span>
                      </button>
                    </div>

                    {/* BLOCK 3: Customization & Settings (2 columns) */}
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          closeMobileMenu();
                          setThemeStudioOpen(true);
                        }}
                        className="h-11 px-3 rounded-xl bg-white/[0.04] border border-white/[0.08] active:bg-white/[0.08] active:scale-[0.98] flex items-center justify-between gap-2 text-xs font-medium text-white/90 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <Palette className="w-4 h-4 text-[var(--accent)] shrink-0" />
                          <span className="truncate">{t('header.themeStudio')}</span>
                        </span>
                        <span
                          className="w-2.5 h-2.5 rounded-full border border-white/30 shrink-0"
                          style={{
                            backgroundColor: 'var(--accent)',
                            boxShadow: '0 0 6px var(--accent)',
                          }}
                        />
                      </button>

                      <button
                        type="button"
                        data-mobile-menu-settings-btn="true"
                        onClick={() => setMobileMenuView('settings')}
                        className="h-11 px-3 rounded-xl bg-white/[0.04] border border-white/[0.08] active:bg-white/[0.08] active:scale-[0.98] flex items-center justify-between gap-2 text-xs font-medium text-white/90 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <Settings className="w-4 h-4 text-[var(--accent)] shrink-0" />
                          <span className="truncate">{t('header.settingsLabel')}</span>
                        </span>
                        <ChevronRight className="w-4 h-4 text-white/65 shrink-0" />
                      </button>
                    </div>

                    {/* BLOCK 4: Community & Support (single compact horizontal strip) */}
                    <div
                      className={`grid gap-1.5 pt-0.5 ${
                        telegramChatUrl ? 'grid-cols-4' : 'grid-cols-3'
                      }`}
                    >
                      {telegramChatUrl && (
                        <a
                          href={telegramChatUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-telegram-link="mobile-menu"
                          onClick={closeMobileMenu}
                          className="h-[52px] px-1 rounded-xl bg-white/[0.03] border border-white/[0.07] active:bg-white/[0.08] active:scale-[0.97] flex flex-col items-center justify-center gap-1 text-white/85 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        >
                          <TelegramIcon className="w-4 h-4 text-[var(--accent)] shrink-0" />
                          <span className="text-xs font-mono leading-none truncate max-w-full">
                            {t('header.telegramShort')}
                          </span>
                        </a>
                      )}

                      <a
                        href={ECHOLITH_DISCORD_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-discord-link="mobile-menu"
                        onClick={closeMobileMenu}
                        className="h-[52px] px-1 rounded-xl bg-white/[0.03] border border-white/[0.07] active:bg-white/[0.08] active:scale-[0.97] flex flex-col items-center justify-center gap-1 text-white/85 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      >
                        <DiscordIcon className="w-4 h-4 text-[var(--accent)] shrink-0" />
                        <span className="text-xs font-mono leading-none truncate max-w-full">
                          {t('header.discordShort')}
                        </span>
                      </a>

                      <button
                        type="button"
                        onClick={() => {
                          closeMobileMenu();
                          setFeedbackModalOpen(true);
                        }}
                        className="h-[52px] px-1 rounded-xl bg-white/[0.03] border border-white/[0.07] active:bg-white/[0.08] active:scale-[0.97] flex flex-col items-center justify-center gap-1 text-white/85 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      >
                        <MessageSquarePlus className="w-4 h-4 text-[var(--accent)] shrink-0" />
                        <span className="text-xs font-mono leading-none truncate max-w-full">
                          {t('feedback.navLabel')}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          closeMobileMenu();
                          setSupportModalOpen(true);
                        }}
                        className="h-[52px] px-1 rounded-xl bg-white/[0.03] border border-white/[0.07] active:bg-white/[0.08] active:scale-[0.97] flex flex-col items-center justify-center gap-1 text-white/85 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      >
                        <Heart className="w-4 h-4 text-[var(--accent)] shrink-0" />
                        <span className="text-xs font-mono leading-none truncate max-w-full">
                          {t('header.supportShort')}
                        </span>
                      </button>
                    </div>
                  </div>
                ) : (
                  /* SETTINGS SUB-VIEW INSIDE SHEET */
                  <div className="space-y-2.5">
                    {/* Sub-view Header */}
                    <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/[0.08]">
                      <button
                        type="button"
                        onClick={() => setMobileMenuView('main')}
                        className="inline-flex items-center gap-1 px-2 py-1 -ml-2 rounded-lg text-xs font-mono text-white/80 hover:text-white active:bg-white/[0.08] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      >
                        <ChevronLeft className="w-4 h-4 shrink-0" />
                        <span>{t('common.back')}</span>
                      </button>

                      <span className="font-display font-bold text-xs tracking-wide uppercase text-white">
                        {t('header.settingsLabel')}
                      </span>

                      <button
                        type="button"
                        onClick={closeMobileMenu}
                        className="p-1.5 -mr-1 rounded-lg text-white/70 hover:text-white active:bg-white/[0.08] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        aria-label={t('common.close')}
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    {/* 1. Language Switcher */}
                    <div className="flex items-center justify-between px-3 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08]">
                      <span className="flex items-center gap-2.5 text-white/85">
                        <Globe className="w-4 h-4 text-[var(--accent)] shrink-0" />
                        <span className="font-mono text-xs uppercase tracking-wider">
                          {t('sidebar.language')}
                        </span>
                      </span>
                      <div className="flex items-center p-0.5 rounded-lg bg-black/55 border border-white/[0.09] gap-0.5">
                        {SUPPORTED_LOCALES.map((loc) => {
                          const active = locale === loc;
                          return (
                            <button
                              key={loc}
                              type="button"
                              onClick={() => setLocale(loc)}
                              className={`px-2.5 py-1 rounded-md font-mono text-xs font-bold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                                active
                                  ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                                  : 'text-white/75 hover:text-white'
                              }`}
                            >
                              {LOCALE_BUTTON_LABELS[loc]}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* 2. Visualizer Mode Switcher */}
                    <div className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08]">
                      <span className="flex items-center gap-2.5 text-white/85 min-w-0">
                        <Waves className="w-4 h-4 text-[var(--accent)] shrink-0" />
                        <span className="font-mono text-xs uppercase tracking-wider truncate">
                          {t('guide.visualizerLabel')}
                        </span>
                      </span>
                      <div className="flex items-center p-0.5 rounded-full bg-black/55 border border-[var(--border-subtle)] gap-0.5 shrink-0">
                        {visualizerModes.map((mode) => {
                          const Icon = mode.icon;
                          const isSelected =
                            visualizerMode === mode.id ||
                            (mode.id === 'particles' && visualizerMode === 'mesh');
                          return (
                            <button
                              key={mode.id}
                              type="button"
                              onClick={() => setVisualizerMode(mode.id)}
                              title={mode.label}
                              aria-label={mode.label}
                              className={`w-8 h-8 flex items-center justify-center rounded-full transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                                isSelected
                                  ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                                  : 'text-white/70 hover:text-white'
                              }`}
                            >
                              <Icon className="w-4 h-4" />
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* 3. Scrobbling */}
                    <button
                      type="button"
                      onClick={() => {
                        closeMobileMenu();
                        setScrobbleModalOpen(true);
                      }}
                      className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08] active:bg-white/[0.08] text-xs font-medium text-white/90 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Radio className="w-4 h-4 text-[var(--accent)] shrink-0" />
                        <span className="truncate">{t('scrobble.navLabel')}</span>
                      </span>
                      <ChevronRight className="w-4 h-4 text-white/65 shrink-0" />
                    </button>

                    {/* 4. Stream Node */}
                    <button
                      type="button"
                      onClick={() => {
                        closeMobileMenu();
                        setNodeModalOpen(true);
                      }}
                      className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08] active:bg-white/[0.08] text-white/90 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${nodeDotClass}`} />
                        <span className="font-mono text-xs uppercase tracking-wider truncate">
                          {t('header.nodePrefix')}: {nodeStatusText}
                        </span>
                      </span>
                      <ChevronRight className="w-4 h-4 text-white/65 shrink-0" />
                    </button>

                    {/* 5. Check for Updates (Android APK / Mobile Web UI) */}
                    <button
                      type="button"
                      disabled={isCheckingUpdates}
                      onClick={() => {
                        void triggerManualUpdateCheck().then((res) => {
                          if (
                            res.status === 'update-available' ||
                            res.status === 'web-update-available'
                          ) {
                            closeMobileMenu();
                          }
                        });
                      }}
                      className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08] active:bg-white/[0.08] text-xs font-medium text-white/90 transition-colors disabled:opacity-65 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <RefreshCw
                          className={`w-4 h-4 text-[var(--accent)] shrink-0 ${
                            isCheckingUpdates ? 'animate-spin' : ''
                          }`}
                        />
                        <span className="truncate">
                          {isCheckingUpdates
                            ? t('update.checkingStatus')
                            : t('update.checkUpdatesBtn')}
                        </span>
                      </span>
                      <span className="font-mono text-xs text-white/70 shrink-0">
                        {appVersionLabel}
                      </span>
                    </button>

                    {/* 6. Echolitik Guide */}
                    <button
                      type="button"
                      onClick={() => {
                        closeMobileMenu();
                        setGuideModalOpen(true);
                      }}
                      className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl bg-[var(--accent)]/10 border border-[var(--border-active)] active:bg-[var(--accent)]/18 text-xs font-medium text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <svg
                          viewBox="0 0 24 24"
                          className="w-4 h-4 text-[var(--accent)] shrink-0"
                          fill="none"
                          aria-hidden="true"
                        >
                          <path
                            d="M7.5 4h9l2 2.5v11l-2 2.5h-9l-2-2.5v-11L7.5 4Z"
                            stroke="currentColor"
                            strokeWidth="1.8"
                          />
                          <path
                            d="M9.5 10.5v2.5M14.5 10.5v2.5M9.5 15.5h5"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                          />
                        </svg>
                        <span className="truncate font-semibold">{t('guide.navLabel')}</span>
                      </span>
                      <ChevronRight className="w-4 h-4 text-[var(--accent)] shrink-0" />
                    </button>

                    {/* 7. Account & Data (Authenticated only) */}
                    {authUser && (
                      <button
                        type="button"
                        onClick={() => {
                          closeMobileMenu();
                          setAuthModalOpen(true);
                        }}
                        className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08] active:bg-white/[0.08] text-xs font-medium text-white/90 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Shield className="w-4 h-4 text-[var(--accent)] shrink-0" />
                          <span className="truncate">{t('auth.accountMenuBtn')}</span>
                        </span>
                        <ChevronRight className="w-4 h-4 text-white/65 shrink-0" />
                      </button>
                    )}

                    {/* 8. Install App (Web only) */}
                    {!isNative && (
                      <button
                        type="button"
                        onClick={() => {
                          closeMobileMenu();
                          setIsInstallModalOpen(true);
                        }}
                        title={t('install.appsTooltip')}
                        className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08] active:bg-white/[0.08] text-xs font-medium text-white/90 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Smartphone className="w-4 h-4 text-[var(--accent)] shrink-0" />
                          <span className="truncate">{t('install.appsBtn')}</span>
                        </span>
                        <ChevronRight className="w-4 h-4 text-white/65 shrink-0" />
                      </button>
                    )}
                  </div>
                )}
              </div>
          </div>
        </div>
      )}

      {!isNative && isInstallModalOpen && (
        <InstallAppModal
          isOpen={isInstallModalOpen}
          onClose={() => setIsInstallModalOpen(false)}
        />
      )}
    </>
  );
};

export default Header;
