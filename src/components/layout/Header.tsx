'use client';

import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  Search,
  Sliders,
  Waves,
  BarChart2,
  Orbit,
  Box,
  Cloud,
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
  ChevronRight,
  Smartphone,
  Users,
  Heart,
  MessageSquarePlus,
  Car,
  ScanLine,
  ExternalLink,
} from 'lucide-react';
import { useMonolithStore, VisualizerMode } from '@/lib/store';
import { signOutUser } from '@/lib/firebase';
import { isMobileEdgeSupported, isNativeApp } from '@/lib/platform';
import { useTranslation, LOCALE_BUTTON_LABELS, SUPPORTED_LOCALES } from '@/lib/i18n';
import { InstallAppModal } from './InstallAppModal';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { DiscordIcon } from '@/components/ui/DiscordIcon';
import { TelegramIcon } from '@/components/ui/TelegramIcon';
import { ECHOLITH_DISCORD_URL } from '@/lib/siteMeta';
import { resolveActiveTelegramChatUrl } from '@/lib/supportTypes';
import { ConnectDevicesButton } from '@/components/player/ConnectDevicesPopover';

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
  const tasteOnboardingDone = useMonolithStore((s) => s.tasteOnboardingDone);
  const isAuthModalOpen = useMonolithStore((s) => s.isAuthModalOpen);
  const isTheaterMode = useMonolithStore((s) => s.isTheaterMode);
  const incomingFriendRequestCount = useMonolithStore((s) => s.incomingFriendRequests.length);
  const supportConfig = useMonolithStore((s) => s.supportConfig);
  const telegramChatUrl = resolveActiveTelegramChatUrl(supportConfig);

  // Auto-launch Monolitik interactive tour once for newcomers (never overlapping Taste Onboarding or Auth)
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    if ((authUser && !tasteOnboardingDone) || isAuthModalOpen || isTheaterMode) return;
    let seen = false;
    try {
      seen = localStorage.getItem('monolith_guide_v1_seen') === '1';
    } catch {
      seen = true;
    }
    if (seen) return;

    const timer = window.setTimeout(() => {
      try {
        if (localStorage.getItem('monolith_guide_v1_seen') === '1') return;
      } catch {
        return;
      }
      const st = useMonolithStore.getState();
      if ((st.authUser && !st.tasteOnboardingDone) || st.isAuthModalOpen || st.isTheaterMode) {
        return;
      }
      st.setGuideModalOpen(true);
    }, 1400);

    return () => window.clearTimeout(timer);
  }, [authUser, tasteOnboardingDone, isAuthModalOpen, isTheaterMode]);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isInstallModalOpen, setIsInstallModalOpen] = useState(false);
  const [isNative, setIsNative] = useState(false);
  const [canUseEdgeMode, setCanUseEdgeMode] = useState(false);
  const [isMac, setIsMac] = useState(false);

  useEffect(() => {
    setIsNative(isNativeApp());
    const syncEdgeSupport = () => setCanUseEdgeMode(isMobileEdgeSupported());
    syncEdgeSupport();
    if (typeof navigator !== 'undefined') {
      setIsMac(/Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent));
    }
    const handleOpenInstall = () => {
      if (!isNativeApp()) {
        setIsInstallModalOpen(true);
      }
    };
    window.addEventListener('resize', syncEdgeSupport, { passive: true });
    window.addEventListener('monolith-open-install-modal', handleOpenInstall);
    return () => {
      window.removeEventListener('resize', syncEdgeSupport);
      window.removeEventListener('monolith-open-install-modal', handleOpenInstall);
    };
  }, []);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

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

  return (
    <>
      <header
        style={{ transform: 'translateZ(0)', willChange: 'transform' }}
        className="sticky top-0 z-30 w-full max-w-full pt-[env(safe-area-inset-top)] h-[calc(3.5rem+env(safe-area-inset-top))] md:h-18 px-3 sm:px-6 flex items-center justify-between gap-2 overflow-hidden glass-panel border-0 border-b border-[var(--border-subtle)] hover:border-[var(--border-subtle)] shrink-0 transition-colors duration-200"
      >
        {/* LEFT: Mobile (Logo + ECHOLITH + Status Dot) / Desktop (Page Title) */}
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
          <button
            type="button"
            onClick={() => setActivePage('discover')}
            className="md:hidden flex items-center gap-2 min-w-0"
            aria-label="ECHOLITH"
          >
            <span className="w-7 h-7 rounded-[var(--radius-sm)] bg-[var(--accent)] flex items-center justify-center text-[var(--accent-foreground)] shrink-0 shadow-[var(--glow-shadow)]">
              <BrandLogo className="w-4 h-4" />
            </span>
            <span className="font-display font-black text-xs sm:text-sm tracking-[0.16em] text-white truncate">
              ECHOLITH
            </span>
          </button>

          {/* Mobile Compact Node Status Dot only (< md, no ONLINE text) */}
          <button
            type="button"
            onClick={() => setNodeModalOpen(true)}
            title={t('sidebar.nodeTooltip', { status: nodeStatusText })}
            aria-label={t('sidebar.nodeTooltip', { status: nodeStatusText })}
            className="md:hidden w-7 h-7 flex items-center justify-center rounded-full hover:bg-white/[0.08] transition-colors shrink-0"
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

          <h1 className="hidden md:flex font-display text-lg font-bold tracking-tight text-white items-center gap-2 min-w-0 truncate">
            <span className="truncate">{getPageTitle()}</span>
            <span className="hidden xl:inline-block px-2 py-0.5 text-[9px] font-mono tracking-widest uppercase rounded-full bg-white/[0.08] text-white/60 shrink-0">
              {t('header.audioLab')}
            </span>
          </h1>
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
              className="hidden md:flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-pill)] bg-amber-500/15 border border-amber-400/40 text-amber-200 font-mono text-[10px] font-bold hover:bg-amber-500/25 transition-colors"
              title={t('header.offlineModeTooltip')}
            >
              <WifiOff className="w-3 h-3 shrink-0" />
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
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-[var(--radius-pill)] bg-[var(--accent)] text-[var(--accent-foreground)] font-mono text-[10px] font-bold shadow-[var(--glow-shadow)] animate-pulse"
                >
                  <Volume2 className="w-3 h-3" />
                  <span>{t('header.tapToSyncAudio')}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setJamModalOpen(true)}
                title={t('header.jamTooltip', { roomId: jamRoom.roomId })}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-pill)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-[var(--accent)] font-mono text-[10px] font-bold hover:bg-[var(--accent)]/25 transition-colors"
              >
                <Radio className="w-3 h-3 animate-pulse shrink-0" />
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
                className="flex items-center gap-1.5 text-[10px] font-mono font-bold text-[var(--accent)] hover:text-white transition-colors whitespace-nowrap"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                <span>{t('jam.returnToJamBtn')}</span>
                <span className="hidden xl:inline text-white/60">({rejoinableJamRoom.roomId})</span>
              </button>
              <button
                type="button"
                onClick={dismissRejoinJam}
                className="p-1 rounded-full text-white/45 hover:text-white transition-colors"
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
              className="hidden md:flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-md)] bg-white/[0.04] hover:bg-white/[0.08] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-white/75 hover:text-white transition-all"
            >
              <Radio className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
              <span className="hidden lg:inline text-[11px] font-mono text-white/75">
                {t('header.jamLabel')}
              </span>
            </button>
          )}

          {/* Mobile Connect Devices Button (< md, signed-in users only) */}
          {authUser && <ConnectDevicesButton variant="header" />}

          {/* Mobile Quick Search / Command Icon (< md) */}
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            title={t('header.quickCommandTooltip')}
            aria-label={t('header.quickCommand')}
            className="md:hidden h-9 w-9 flex items-center justify-center rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.1] text-white/80 hover:text-white transition-colors shrink-0"
          >
            <Search className="w-4 h-4 shrink-0" strokeWidth={1.75} />
          </button>

          {/* Desktop Quick Command Palette Launcher */}
          <button
            onClick={() => setCommandPaletteOpen(true)}
            className="hidden md:flex items-center gap-1.5 lg:gap-2 px-2.5 lg:px-3.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] border border-white/[0.08] hover:border-white/[0.2] transition-all duration-200 group shrink-0"
            title={t('header.quickCommandTooltip')}
            aria-label={t('header.quickCommand')}
          >
            <Search
              className="w-3.5 h-3.5 text-white/60 group-hover:text-white transition-colors"
              strokeWidth={1.5}
            />
            <span className="hidden xl:inline text-xs text-white/50 group-hover:text-white/90 transition-colors">
              {t('header.quickCommand')}
            </span>
            <kbd className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono bg-white/[0.08] text-white/60 border border-white/[0.1]">
              {isMac ? '⌘K' : 'Ctrl+K'}
            </kbd>
          </button>

          {/* Visualizer Mode Switcher (desktop >= lg so 768px-1023px never clips) */}
          <div className="hidden lg:flex items-center p-0.5 rounded-[var(--radius-md)] bg-white/[0.04] border border-[var(--border-subtle)] shrink-0">
            {visualizerModes.map((mode) => {
              const Icon = mode.icon;
              const isSelected =
                visualizerMode === mode.id ||
                (mode.id === 'particles' && visualizerMode === 'mesh');

              return (
                <button
                  key={mode.id}
                  onClick={() => setVisualizerMode(mode.id)}
                  title={mode.label}
                  className={`p-1.5 rounded-[var(--radius-sm)] transition-all ${
                    isSelected
                      ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                      : 'text-white/40 hover:text-white/80'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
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
            className="hidden md:flex items-center justify-center h-8 w-8 rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-[var(--accent)]/15 border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-white/80 hover:text-[var(--accent)] transition-all shrink-0"
          >
            <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" aria-hidden="true">
              <path d="M7.5 4h9l2 2.5v11l-2 2.5h-9l-2-2.5v-11L7.5 4Z" stroke="currentColor" strokeWidth="1.6" />
              <path d="M9.5 10.5v2.5M14.5 10.5v2.5M9.5 15.5h5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
              <path d="M4 9.5v4M20 9.5v4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity="0.7" />
            </svg>
          </button>

          {/* Desktop Quick DSP Studio Toggle (mobile accesses FX inside Menu drawer) */}
          <button
            type="button"
            onClick={() => setRightPanel(rightPanel === 'dsp' ? null : 'dsp')}
            title={t('header.dspFx')}
            aria-label={t('header.dspFx')}
            className={`hidden md:flex items-center justify-center gap-1.5 px-2 lg:px-3 py-1.5 rounded-[var(--radius-md)] text-xs font-mono transition-all border whitespace-nowrap shrink-0 ${
              rightPanel === 'dsp'
                ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold border-[var(--accent)] shadow-[var(--glow-shadow)]'
                : 'bg-white/[0.05] text-white/80 border-[var(--border-subtle)] hover:text-white hover:bg-white/[0.08]'
            }`}
          >
            <Sliders className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
            <span className="hidden lg:inline">{t('header.dspFx')}</span>
          </button>

          {/* Desktop Guest Sign In button (only when not signed in) */}
          {!authUser && (
            <button
              type="button"
              onClick={() => setAuthModalOpen(true)}
              className="hidden md:flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 transition-opacity shadow-[var(--glow-shadow)] whitespace-nowrap shrink-0"
            >
              <Cloud className="w-3.5 h-3.5 shrink-0" />
              <span>{t('auth.signInTab')}</span>
            </button>
          )}

          {/* Mobile Compact Avatar / Menu Popover Trigger (< md) */}
          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            title={t('header.menuLabel')}
            aria-label={t('header.menuLabel')}
            aria-expanded={mobileMenuOpen}
            className={`relative md:hidden h-9 px-2.5 flex items-center justify-center gap-1 rounded-[var(--radius-md)] border transition-colors shrink-0 ${
              mobileMenuOpen
                ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)]'
                : 'bg-white/[0.05] border-white/[0.1] text-white/85 hover:text-white'
            }`}
          >
            {authUser ? (
              <span className="w-5 h-5 rounded-full bg-white text-black font-bold text-[10px] flex items-center justify-center shrink-0">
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

      {/* Mobile Compact Menu Popover (rendered outside overflow-hidden header) */}
      <AnimatePresence>
        {mobileMenuOpen && (
          <div className="md:hidden">
            <div
              className="fixed inset-0 z-[85] bg-black/70"
              onClick={() => setMobileMenuOpen(false)}
            />
            <motion.div
              initial={{ opacity: 0, y: -8, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.96 }}
              transition={{ duration: 0.16 }}
              className="fixed top-[calc(3.75rem+env(safe-area-inset-top))] right-3 z-[90] w-68 max-w-[calc(100vw-24px)] max-h-[calc(100vh-96px)] overflow-y-auto rounded-[var(--radius-lg)] bg-[#0a0a0e]/[0.98] border border-[var(--border-active)] shadow-2xl p-2.5 space-y-1 text-xs"
            >
              <div className="flex items-center justify-between px-2 py-1 border-b border-white/[0.08]">
                <span className="font-mono text-[10px] uppercase tracking-widest text-white/45">
                  {t('header.menuLabel')}
                </span>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="p-1 rounded text-white/50 hover:text-white"
                  aria-label={t('common.close')}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {!isOnline && (
                <button
                  type="button"
                  onClick={() => {
                    setLibraryFilterTab('offline');
                    setActivePage('library');
                    setMobileMenuOpen(false);
                  }}
                  className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[var(--radius-md)] bg-amber-500/15 border border-amber-400/35 text-amber-200 font-mono text-[11px]"
                >
                  <WifiOff className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">
                    {t('header.offlineMode')} {t('header.offlineVaultShort')}
                  </span>
                </button>
              )}

              {!jamRoom && rejoinableJamRoom && authUser && (
                <div className="flex items-center gap-1.5 px-2 py-1.5 rounded-[var(--radius-md)] bg-[var(--accent)]/15 border border-[var(--border-active)]">
                  <button
                    type="button"
                    onClick={() => {
                      void rejoinLastJamRoom();
                      setMobileMenuOpen(false);
                    }}
                    className="flex-1 flex items-center gap-2 min-w-0 text-left text-[11px] font-mono font-bold text-[var(--accent)]"
                  >
                    <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                    <span className="truncate">
                      {t('jam.returnToJamBtn')} ({rejoinableJamRoom.roomId})
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={dismissRejoinJam}
                    className="p-1 text-white/50 hover:text-white shrink-0"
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
                    setMobileMenuOpen(false);
                  }}
                  className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-mono font-bold text-[11px]"
                >
                  <Volume2 className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{t('header.tapToSyncAudio')}</span>
                </button>
              )}

              {/* Segmented Language Switcher EN | UA | RU */}
              <div className="flex items-center justify-between px-2.5 py-1.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-white/[0.06]">
                <span className="flex items-center gap-2 text-white/65">
                  <Globe className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                  <span className="font-mono text-[10px] uppercase tracking-wider">
                    {t('sidebar.language')}
                  </span>
                </span>
                <div className="flex items-center p-0.5 rounded-[var(--radius-sm)] bg-black/50 border border-white/[0.08] gap-0.5">
                  {SUPPORTED_LOCALES.map((loc) => {
                    const active = locale === loc;
                    return (
                      <button
                        key={loc}
                        type="button"
                        onClick={() => setLocale(loc)}
                        className={`px-2 py-0.5 rounded-[4px] font-mono text-[10px] font-bold transition-all ${
                          active
                            ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                            : 'text-white/55 hover:text-white'
                        }`}
                      >
                        {LOCALE_BUTTON_LABELS[loc]}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Mobile Visualizer Mode Switcher (4-mode pill) */}
              <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-white/[0.06]">
                <span className="flex items-center gap-2 text-white/65 min-w-0">
                  <Waves className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                  <span className="font-mono text-[10px] uppercase tracking-wider truncate">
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
                        className={`w-7 h-7 flex items-center justify-center rounded-full transition-all ${
                          isSelected
                            ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                            : 'text-white/50 hover:text-white'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Mobile Monolitik Interactive Guide Trigger */}
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setGuideModalOpen(true);
                }}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)]/10 hover:bg-[var(--accent)]/18 border border-[var(--border-active)] text-white font-mono text-[11px] transition-colors"
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" fill="none" aria-hidden="true">
                    <path d="M7.5 4h9l2 2.5v11l-2 2.5h-9l-2-2.5v-11L7.5 4Z" stroke="currentColor" strokeWidth="1.8" />
                    <path d="M9.5 10.5v2.5M14.5 10.5v2.5M9.5 15.5h5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                  </svg>
                  <span className="truncate font-semibold">{t('guide.navLabel')}</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setFriendsModalOpen(true);
                  setMobileMenuOpen(false);
                }}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.08] text-white/85 font-mono text-[11px]"
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Users className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                  <span className="truncate">{t('friends.navLabel')}</span>
                </span>
                {incomingFriendRequestCount > 0 && (
                  <span className="inline-flex items-center justify-center min-w-[18px] h-4 px-1.5 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] font-mono text-[9px] font-black shrink-0">
                    {incomingFriendRequestCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setThemeStudioOpen(true);
                }}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.07] text-white/90"
              >
                <span className="flex items-center gap-2.5">
                  <Palette className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>{t('header.themeStudio')}</span>
                </span>
                <span
                  className="w-2.5 h-2.5 rounded-full border border-white/30"
                  style={{ backgroundColor: 'var(--accent)', boxShadow: '0 0 6px var(--accent)' }}
                />
              </button>

              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setRightPanel(rightPanel === 'dsp' ? null : 'dsp');
                }}
                className={`w-full flex items-center justify-between px-2.5 py-2 rounded-[var(--radius-md)] transition-colors ${
                  rightPanel === 'dsp'
                    ? 'bg-[var(--accent)]/15 text-[var(--accent)] border border-[var(--border-active)]'
                    : 'hover:bg-white/[0.07] text-white/90'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Sliders className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>{t('header.dspFx')}</span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setPulseModalOpen(true);
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.07] text-white/90"
              >
                <Activity className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>{t('header.pulseLabel')}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setJamModalOpen(true);
                }}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.07] text-white/90"
              >
                <span className="flex items-center gap-2.5">
                  <Radio
                    className={`w-3.5 h-3.5 text-[var(--accent)] ${
                      jamRoom ? 'animate-pulse' : ''
                    }`}
                  />
                  <span>{t('header.jamLabel')}</span>
                </span>
                {jamRoom && (
                  <span className="text-[10px] font-mono text-[var(--accent)] font-bold">
                    {Object.keys(jamRoom.participants || {}).length}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setCarModeOpen(true);
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.07] text-white/90"
              >
                <Car className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>{t('carMode.navLabel')}</span>
              </button>

              {canUseEdgeMode && (
                <button
                  type="button"
                  data-mobile-menu-edge-btn="true"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setEdgeModeOpen(true);
                  }}
                  className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.07] text-white/90"
                >
                  <ScanLine className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>{t('edgeMode.navLabel')}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setScrobbleModalOpen(true);
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.07] text-white/90"
              >
                <Radio className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>{t('scrobble.navLabel')}</span>
              </button>

              <div className="my-1 border-t border-white/[0.08]" />

              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setSupportModalOpen(true);
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.07] text-white/90"
              >
                <Heart className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>{t('support.navLabel')}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setFeedbackModalOpen(true);
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.07] text-white/90"
              >
                <MessageSquarePlus className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>{t('feedback.navLabel')}</span>
              </button>

              <a
                href={ECHOLITH_DISCORD_URL}
                target="_blank"
                rel="noopener noreferrer"
                data-discord-link="mobile-menu"
                onClick={() => setMobileMenuOpen(false)}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.07] text-white/90 transition-colors"
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <DiscordIcon className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                  <span className="truncate">{t('support.discordNavLabel')}</span>
                </span>
                <ExternalLink className="w-3 h-3 text-white/35 shrink-0" />
              </a>

              {telegramChatUrl && (
                <a
                  href={telegramChatUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-telegram-link="mobile-menu"
                  onClick={() => setMobileMenuOpen(false)}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.07] text-white/90 transition-colors"
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <TelegramIcon className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span className="truncate">{t('support.telegramNavLabel')}</span>
                  </span>
                  <ExternalLink className="w-3 h-3 text-white/35 shrink-0" />
                </a>
              )}

              {!isNative && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setIsInstallModalOpen(true);
                  }}
                  title={t('install.appsTooltip')}
                  className="w-full flex items-center justify-between px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.07] text-white/85"
                >
                  <span className="flex items-center gap-2.5">
                    <Smartphone className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span>{t('install.appsBtn')}</span>
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 text-white/40 shrink-0" />
                </button>
              )}

              {/* Node Status Badge with quick modal navigation */}
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setNodeModalOpen(true);
                }}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-[var(--radius-md)] bg-white/[0.03] hover:bg-white/[0.08] border border-white/[0.07] text-white/85 transition-colors"
              >
                <span className="flex items-center gap-2.5">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      streamNodeStatus === 'local' || streamNodeStatus === 'online'
                        ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]'
                        : streamNodeStatus === 'checking'
                        ? 'bg-amber-300 animate-ping'
                        : 'bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.85)]'
                    }`}
                  />
                  <span className="font-mono text-[11px] uppercase">
                    {t('header.nodePrefix')}: {nodeStatusText}
                  </span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 text-white/40 shrink-0" />
              </button>

              <div className="pt-1.5 mt-1 border-t border-white/[0.08]">
                {authUser ? (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2.5 px-2.5 py-1.5">
                      <span className="w-6 h-6 rounded-full bg-white text-black font-bold text-[11px] flex items-center justify-center shrink-0">
                        {userInitial}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold text-white truncate">
                          {authUser.displayName || authUser.email}
                        </div>
                        <div className="text-[10px] font-mono text-[var(--accent)]">
                          {cloudSyncStatus === 'syncing'
                            ? t('sidebar.cloudSyncing')
                            : t('sidebar.cloudSynced')}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setMobileMenuOpen(false);
                        signOutUser();
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-rose-500/15 text-rose-300 font-mono text-[11px]"
                    >
                      <LogOut className="w-3.5 h-3.5 shrink-0" />
                      <span>{t('sidebar.signOut')}</span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      setAuthModalOpen(true);
                    }}
                    className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs shadow-[var(--glow-shadow)]"
                  >
                    <Cloud className="w-3.5 h-3.5" />
                    <span>{t('sidebar.signInSync')}</span>
                  </button>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {!isNative && (
        <InstallAppModal
          isOpen={isInstallModalOpen}
          onClose={() => setIsInstallModalOpen(false)}
        />
      )}
    </>
  );
};

export default Header;
