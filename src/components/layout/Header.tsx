'use client';

import React, { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import { useShallow } from 'zustand/react/shallow';
import {
  Search,
  Sliders,
  Waves,
  BarChart2,
  Orbit,
  Box,
  WifiOff,
  Radio,
  Volume2,
  Menu,
  X,
  ChevronDown,
} from 'lucide-react';
import { useMonolithStore, VisualizerMode } from '@/lib/store';
import {
  DISMISS_MOBILE_MODAL_EVENT,
  DISMISS_MOBILE_OVERLAY_EVENT,
  isMobileEdgeSupported,
  isNativeApp,
} from '@/lib/platform';
import { useTranslation } from '@/lib/i18n';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { ConnectDevicesButton } from '@/components/player/ConnectDevicesTrigger';
import { useClientValue } from '@/hooks/useClientEnv';

const InstallAppModal = dynamic(
  () => import('./InstallAppModal').then((m) => m.InstallAppModal),
  { ssr: false }
);

const MobileMenuSheet = dynamic(
  () => import('./MobileMenuSheet').then((m) => m.MobileMenuSheet),
  { ssr: false }
);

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
    streamNodeStatus,
    setNodeModalOpen,
    isOnline,
    setActivePage,
    setLibraryFilterTab,
    jamRoom,
    jamAutoplayBlocked,
    rejoinableJamRoom,
    rejoinLastJamRoom,
    dismissRejoinJam,
    setJamModalOpen,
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
      streamNodeStatus: s.streamNodeStatus,
      setNodeModalOpen: s.setNodeModalOpen,
      isOnline: s.isOnline,
      setActivePage: s.setActivePage,
      setLibraryFilterTab: s.setLibraryFilterTab,
      jamRoom: s.jamRoom,
      jamAutoplayBlocked: s.jamAutoplayBlocked,
      rejoinableJamRoom: s.rejoinableJamRoom,
      rejoinLastJamRoom: s.rejoinLastJamRoom,
      dismissRejoinJam: s.dismissRejoinJam,
      setJamModalOpen: s.setJamModalOpen,
      tapToSyncJamAudio: s.tapToSyncJamAudio,
    }))
  );
  const { t } = useTranslation();
  const setGuideModalOpen = useMonolithStore((s) => s.setGuideModalOpen);
  const incomingFriendRequestCount = useMonolithStore((s) => s.incomingFriendRequests.length);

  // Auto-launch Monolitik interactive tour gently once AFTER the user's first real track playback
  useEffect(() => {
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

  const closeMobileMenu = useCallback(() => {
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
    if (!mobileMenuOpen) return;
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

          <ConnectDevicesButton variant="header" />

          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            title={t('header.quickCommandTooltip')}
            aria-label={t('header.quickCommand')}
            className="md:hidden min-h-[44px] min-w-[44px] h-11 w-11 flex items-center justify-center rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.1] text-white/85 hover:text-white transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            <Search className="w-4 h-4 shrink-0" strokeWidth={1.75} />
          </button>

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

      {mobileMenuOpen && (
        <MobileMenuSheet
          view={mobileMenuView}
          onChangeView={setMobileMenuView}
          onClose={closeMobileMenu}
          onOpenInstallModal={() => setIsInstallModalOpen(true)}
          isNative={isNative}
          canUseEdgeMode={canUseEdgeMode}
        />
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
