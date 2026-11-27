'use client';

import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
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
} from 'lucide-react';
import { useMonolithStore, VisualizerMode } from '@/lib/store';
import { signOutUser } from '@/lib/firebase';
import { useTranslation, LOCALE_BUTTON_LABELS, SUPPORTED_LOCALES } from '@/lib/i18n';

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
    setJamModalOpen,
    tapToSyncJamAudio,
  } = useMonolithStore();
  const { t, locale, setLocale } = useTranslation();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

  const cycleMobileLocale = () => {
    const idx = SUPPORTED_LOCALES.indexOf(locale);
    const next = SUPPORTED_LOCALES[(idx + 1) % SUPPORTED_LOCALES.length];
    setLocale(next);
  };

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
        return 'MONOLITH';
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
    { id: 'wave', label: 'Oscilloscope', icon: Waves },
    { id: 'bars', label: 'Spectrum', icon: BarChart2 },
    { id: 'particles', label: 'Kinetic Mesh', icon: Orbit },
    { id: 'monolith3d', label: 'Monolith 3D (WebGL)', icon: Box },
  ];

  const userInitial =
    (authUser?.displayName || authUser?.email || 'M').charAt(0).toUpperCase();

  return (
    <header className="sticky top-0 z-30 flex items-center justify-between gap-2 h-14 md:h-18 px-3 sm:px-6 bg-[var(--surface-header)] backdrop-blur-[var(--glass-blur)] border-b border-[var(--border-subtle)] shrink-0 transition-colors duration-300">
      {/* LEFT: Mobile (Logo M + Node Status Dot + optional sm title) / Desktop (Page Title) */}
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <button
          type="button"
          onClick={() => setActivePage('discover')}
          className="md:hidden w-7 h-7 rounded-[var(--radius-sm)] bg-[var(--accent)] flex items-center justify-center text-[var(--accent-foreground)] font-black text-xs shrink-0 shadow-[var(--glow-shadow)]"
          title="MONOLITH"
        >
          M
        </button>

        {/* Mobile Compact Stream Node Dot + Status (< md) */}
        <button
          type="button"
          onClick={() => setNodeModalOpen(true)}
          title={t('sidebar.nodeTooltip', { status: nodeStatusText })}
          className="md:hidden flex items-center gap-1.5 px-2 py-1 rounded-[var(--radius-pill)] bg-white/[0.04] border border-white/[0.1] text-[10px] font-mono text-white/80 shrink-0 whitespace-nowrap"
        >
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              streamNodeStatus === 'local' || streamNodeStatus === 'online'
                ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]'
                : streamNodeStatus === 'checking'
                ? 'bg-amber-300 animate-ping'
                : 'bg-white/30'
            }`}
          />
          <span className="uppercase">{nodeStatusText}</span>
        </button>

        <h1 className="hidden sm:flex font-display text-sm md:text-lg font-bold tracking-tight text-white items-center gap-2 min-w-0 truncate">
          <span className="truncate">{getPageTitle()}</span>
          <span className="hidden lg:inline-block px-2 py-0.5 text-[9px] font-mono tracking-widest uppercase rounded-full bg-white/[0.08] text-white/60 shrink-0">
            {t('header.audioLab')}
          </span>
        </h1>
      </div>

      {/* RIGHT CONTROL CLUSTER */}
      <div className="flex items-center gap-1.5 md:gap-3 shrink-0">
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
            <span className="hidden lg:inline opacity-85">{t('header.offlineVaultShort')}</span>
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

        {/* Desktop Quick Command Palette Launcher */}
        <button
          onClick={() => setCommandPaletteOpen(true)}
          className="hidden md:flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] border border-white/[0.08] hover:border-white/[0.2] transition-all duration-200 group"
          title={t('header.quickCommandTooltip')}
        >
          <Search
            className="w-3.5 h-3.5 text-white/60 group-hover:text-white transition-colors"
            strokeWidth={1.5}
          />
          <span className="text-xs text-white/50 group-hover:text-white/90 transition-colors">
            {t('header.quickCommand')}
          </span>
          <kbd className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono bg-white/[0.08] text-white/60 border border-white/[0.1]">
            ⌘K
          </kbd>
        </button>

        {/* Visualizer Mode Switcher (desktop >= md) */}
        <div className="hidden md:flex items-center p-0.5 rounded-[var(--radius-md)] bg-white/[0.04] border border-[var(--border-subtle)]">
          {visualizerModes.map((mode) => {
            const Icon = mode.icon;
            const isSelected = visualizerMode === mode.id;

            return (
              <button
                key={mode.id}
                onClick={() => setVisualizerMode(mode.id)}
                title={`Visualizer: ${mode.label}`}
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

        {/* Desktop MONOLITH Pulse Stats Launcher */}
        <button
          type="button"
          onClick={() => setPulseModalOpen(true)}
          title={t('header.openPulse')}
          className="hidden md:flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-md)] bg-white/[0.04] hover:bg-white/[0.08] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-white/75 hover:text-white transition-all"
        >
          <Activity className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
          <span className="hidden lg:inline text-[11px] font-mono text-white/75">
            {t('header.pulseLabel')}
          </span>
        </button>

        {/* Desktop Theme Studio Launcher */}
        <button
          type="button"
          onClick={() => setThemeStudioOpen(true)}
          title={t('header.openThemeStudio')}
          className="hidden md:flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-md)] bg-white/[0.04] hover:bg-white/[0.08] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-white/75 hover:text-white transition-all"
        >
          <span
            className="w-2.5 h-2.5 rounded-full shrink-0 border border-white/25"
            style={{ backgroundColor: 'var(--accent)', boxShadow: '0 0 6px var(--accent)' }}
          />
          <Palette className="w-3.5 h-3.5" strokeWidth={1.5} />
        </button>

        {/* Mobile Compact Language Switcher (< md) */}
        <button
          type="button"
          onClick={cycleMobileLocale}
          title={`${t('sidebar.language')}: ${LOCALE_BUTTON_LABELS[locale]}`}
          className="md:hidden flex items-center gap-1 px-2 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.04] border border-white/[0.1] text-[11px] font-mono font-semibold text-white/85 hover:text-white shrink-0 whitespace-nowrap"
        >
          <Globe className="w-3 h-3 text-[var(--accent)] shrink-0" />
          <span>{LOCALE_BUTTON_LABELS[locale]}</span>
        </button>

        {/* Quick DSP Studio Toggle */}
        <button
          type="button"
          onClick={() => setRightPanel(rightPanel === 'dsp' ? null : 'dsp')}
          className={`flex items-center gap-1 md:gap-1.5 px-2 md:px-3 py-1.5 rounded-[var(--radius-md)] text-[11px] md:text-xs font-mono transition-all border whitespace-nowrap shrink-0 ${
            rightPanel === 'dsp'
              ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold border-[var(--accent)] shadow-[var(--glow-shadow)]'
              : 'bg-white/[0.04] text-white/80 border-[var(--border-subtle)] hover:text-white hover:bg-white/[0.08]'
          }`}
        >
          <Sliders className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
          <span className="md:hidden">{t('header.dspShort')}</span>
          <span className="hidden md:inline">{t('header.dspFx')}</span>
        </button>

        {/* Mobile Compact Menu & Profile Popover Trigger (< md) */}
        <div className="relative md:hidden shrink-0">
          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            title={t('header.menuLabel')}
            aria-label={t('header.menuLabel')}
            aria-expanded={mobileMenuOpen}
            className={`relative flex items-center justify-center gap-1 px-2 py-1.5 rounded-[var(--radius-md)] border transition-colors ${
              mobileMenuOpen
                ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)]'
                : 'bg-white/[0.04] border-white/[0.1] text-white/85 hover:text-white'
            }`}
          >
            {authUser ? (
              <span className="w-4 h-4 rounded-full bg-white text-black font-bold text-[10px] flex items-center justify-center shrink-0">
                {userInitial}
              </span>
            ) : (
              <Menu className="w-3.5 h-3.5 shrink-0" />
            )}
            {(!isOnline || jamRoom) && (
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  !isOnline ? 'bg-amber-400' : 'bg-[var(--accent)] animate-pulse'
                }`}
              />
            )}
          </button>

          <AnimatePresence>
            {mobileMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[2px]"
                  onClick={() => setMobileMenuOpen(false)}
                />
                <motion.div
                  initial={{ opacity: 0, y: -8, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.96 }}
                  transition={{ duration: 0.16 }}
                  className="fixed top-15 right-3 z-50 w-64 rounded-[var(--radius-lg)] bg-[#101018]/[0.98] backdrop-blur-xl border border-[var(--border-active)] shadow-2xl p-2 space-y-1 text-xs"
                >
                  <div className="flex items-center justify-between px-2.5 py-1.5 border-b border-white/[0.08]">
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

                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      setThemeStudioOpen(true);
                    }}
                    className="w-full flex items-center justify-between px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.07] text-white/85"
                  >
                    <span className="flex items-center gap-2.5">
                      <Palette className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>Theme Studio</span>
                    </span>
                    <span
                      className="w-2.5 h-2.5 rounded-full border border-white/30"
                      style={{ backgroundColor: 'var(--accent)' }}
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      setPulseModalOpen(true);
                    }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.07] text-white/85"
                  >
                    <Activity className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>MONOLITH Pulse</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      setJamModalOpen(true);
                    }}
                    className="w-full flex items-center justify-between px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.07] text-white/85"
                  >
                    <span className="flex items-center gap-2.5">
                      <Radio
                        className={`w-3.5 h-3.5 text-[var(--accent)] ${
                          jamRoom ? 'animate-pulse' : ''
                        }`}
                      />
                      <span>MONOLITH Jam</span>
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
                      setCommandPaletteOpen(true);
                    }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.07] text-white/85"
                  >
                    <Search className="w-3.5 h-3.5 text-white/65" />
                    <span className="truncate">{t('header.quickCommand')}</span>
                  </button>

                  <div className="pt-1.5 mt-1.5 border-t border-white/[0.08]">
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
              </>
            )}
          </AnimatePresence>
        </div>
      </div>
    </header>
  );
};

export default Header;
