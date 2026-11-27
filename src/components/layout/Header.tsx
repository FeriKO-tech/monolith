'use client';

import React from 'react';
import { Search, Sliders, Waves, BarChart2, Orbit, Box, Cloud, LogOut, Palette, Activity, WifiOff, Radio, Volume2, Globe } from 'lucide-react';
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
    <header className="sticky top-0 z-20 flex items-center justify-between h-14 sm:h-18 px-3.5 sm:px-6 bg-[var(--surface-header)] backdrop-blur-[var(--glass-blur)] border-b border-[var(--border-subtle)] shrink-0 transition-colors duration-300">
      {/* Brand Badge (mobile) + Page Title */}
      <div className="flex items-center gap-2 min-w-0">
        <div className="md:hidden w-6 h-6 rounded-[var(--radius-sm)] bg-[var(--accent)] flex items-center justify-center text-[var(--accent-foreground)] font-black text-xs shrink-0 shadow-[var(--glow-shadow)]">
          M
        </div>
        <h1 className="font-display text-sm sm:text-lg font-bold tracking-tight text-white flex items-center gap-2 truncate">
          <span className="truncate">{getPageTitle()}</span>
          <span className="hidden lg:inline-block px-2 py-0.5 text-[9px] font-mono tracking-widest uppercase rounded-full bg-white/[0.08] text-white/60">
            {t('header.audioLab')}
          </span>
        </h1>
      </div>

      {/* Center / Right Control Cluster */}
      <div className="flex items-center gap-2 sm:gap-3 shrink-0">
        {/* Global Network Offline Mode Indicator */}
        {!isOnline && (
          <button
            type="button"
            onClick={() => {
              setLibraryFilterTab('offline');
              setActivePage('library');
            }}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-pill)] bg-amber-500/15 border border-amber-400/40 text-amber-200 font-mono text-[10px] font-bold hover:bg-amber-500/25 transition-colors"
            title={t('header.offlineModeTooltip')}
          >
            <WifiOff className="w-3 h-3 shrink-0" />
            <span>{t('header.offlineMode')}</span>
            <span className="hidden sm:inline opacity-85">{t('header.offlineVaultShort')}</span>
          </button>
        )}

        {/* MONOLITH Jam Indicator Pill / Launcher */}
        {jamRoom ? (
          <div className="flex items-center gap-1.5">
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
            className="hidden sm:flex items-center gap-1.5 p-2 sm:px-2.5 sm:py-1.5 rounded-[var(--radius-md)] bg-white/[0.04] hover:bg-white/[0.08] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-white/75 hover:text-white transition-all"
          >
            <Radio className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
            <span className="hidden lg:inline text-[11px] font-mono text-white/75">
              {t('header.jamLabel')}
            </span>
          </button>
        )}

        {/* Quick Command Palette Launcher */}
        <button
          onClick={() => setCommandPaletteOpen(true)}
          className="flex items-center gap-2 px-2.5 sm:px-3.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] border border-white/[0.08] hover:border-white/[0.2] transition-all duration-200 group"
          title={t('header.quickCommandTooltip')}
        >
          <Search
            className="w-3.5 h-3.5 text-white/60 group-hover:text-white transition-colors"
            strokeWidth={1.5}
          />
          <span className="hidden sm:inline text-xs text-white/50 group-hover:text-white/90 transition-colors">
            {t('header.quickCommand')}
          </span>
          <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono bg-white/[0.08] text-white/60 border border-white/[0.1]">
            ⌘K
          </kbd>
        </button>

        {/* Visualizer Mode Switcher (desktop / tablet) */}
        <div className="hidden sm:flex items-center p-0.5 rounded-[var(--radius-md)] bg-white/[0.04] border border-[var(--border-subtle)]">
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

        {/* MONOLITH Pulse Stats Launcher */}
        <button
          type="button"
          onClick={() => setPulseModalOpen(true)}
          title={t('header.openPulse')}
          className="flex items-center gap-1.5 p-2 sm:px-2.5 sm:py-1.5 rounded-[var(--radius-md)] bg-white/[0.04] hover:bg-white/[0.08] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-white/75 hover:text-white transition-all"
        >
          <Activity className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
          <span className="hidden lg:inline text-[11px] font-mono text-white/75">
            {t('header.pulseLabel')}
          </span>
        </button>

        {/* Theme Studio Launcher */}
        <button
          type="button"
          onClick={() => setThemeStudioOpen(true)}
          title={t('header.openThemeStudio')}
          className="flex items-center gap-1.5 p-2 sm:px-2.5 sm:py-1.5 rounded-[var(--radius-md)] bg-white/[0.04] hover:bg-white/[0.08] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-white/75 hover:text-white transition-all"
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
          className="md:hidden flex items-center gap-1 px-2 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-[10px] font-mono text-white/80 hover:text-white"
        >
          <Globe className="w-3 h-3 text-[var(--accent)] shrink-0" />
          <span>{LOCALE_BUTTON_LABELS[locale]}</span>
        </button>

        {/* Mobile Stream Node Status Dot Button (visible only on < md) */}
        <button
          type="button"
          onClick={() => setNodeModalOpen(true)}
          title={t('sidebar.nodeTooltip', { status: streamNodeStatus.toUpperCase() })}
          className="md:hidden flex items-center gap-1.5 px-2 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-[10px] font-mono text-white/70"
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              streamNodeStatus === 'local' || streamNodeStatus === 'online'
                ? 'bg-white shadow-[0_0_6px_rgba(255,255,255,0.9)]'
                : streamNodeStatus === 'checking'
                ? 'bg-white/60 animate-ping'
                : 'bg-white/25'
            }`}
          />
          <span className="uppercase">{streamNodeStatus}</span>
        </button>

        {/* Mobile Cloud Auth Action (visible only on < md) */}
        <div className="md:hidden">
          {authUser ? (
            <button
              type="button"
              onClick={() => signOutUser()}
              title={`${authUser.email} — ${t('sidebar.signOut')}`}
              className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-white/[0.06] border border-white/[0.12] text-[10px] font-mono text-white"
            >
              <span className="w-4 h-4 rounded-full bg-white text-black font-bold text-[10px] flex items-center justify-center">
                {userInitial}
              </span>
              <span className="hidden xs:inline">
                {cloudSyncStatus === 'syncing' ? t('header.syncLabel') : t('header.cloudLabel')}
              </span>
              <LogOut className="w-3 h-3 text-white/50" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setAuthModalOpen(true)}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] text-[11px] font-semibold shadow-[var(--glow-shadow)] whitespace-nowrap"
              title={t('header.signIn')}
            >
              <Cloud className="w-3 h-3" />
              <span>{t('header.signIn')}</span>
            </button>
          )}
        </div>

        {/* Quick DSP Studio Toggle */}
        <button
          onClick={() => setRightPanel(rightPanel === 'dsp' ? null : 'dsp')}
          className={`flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-[var(--radius-md)] text-xs font-mono transition-all border whitespace-nowrap ${
            rightPanel === 'dsp'
              ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold border-[var(--accent)] shadow-[var(--glow-shadow)]'
              : 'bg-white/[0.03] text-white/70 border-[var(--border-subtle)] hover:text-white hover:bg-white/[0.06]'
          }`}
        >
          <Sliders className="w-3.5 h-3.5" strokeWidth={1.5} />
          <span className="hidden xs:inline sm:inline">{t('header.dspFx')}</span>
        </button>
      </div>
    </header>
  );
};

export default Header;
