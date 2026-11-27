'use client';

import React from 'react';
import { motion } from 'framer-motion';
import {
  Compass,
  Activity,
  Library,
  ListMusic,
  HardDriveDownload,
  ChevronLeft,
  ChevronRight,
  Disc3,
  Cloud,
  LogOut,
  LogIn,
  RefreshCw,
  Server,
  Palette,
  Radio,
  Globe,
} from 'lucide-react';
import { useMonolithStore, Page } from '@/lib/store';
import { getPresetById } from '@/lib/themeEngine';
import { signOutUser } from '@/lib/firebase';
import { useTranslation, SUPPORTED_LOCALES, LOCALE_BUTTON_LABELS } from '@/lib/i18n';

export const Sidebar: React.FC = () => {
  const {
    activePage,
    setActivePage,
    sidebarCollapsed,
    toggleSidebar,
    playlists,
    themeConfig,
    setThemeStudioOpen,
    setPulseModalOpen,
    authUser,
    cloudSyncStatus,
    setAuthModalOpen,
    streamNodeStatus,
    setNodeModalOpen,
    setAdminModalOpen,
    jamRoom,
    setJamModalOpen,
    currentTrack,
    isPlaying,
    offlineTrackIds,
    activeAudioMeta,
    eqGains,
    reverbWet,
    is8D,
    autoGain,
    playbackRate,
  } = useMonolithStore();
  const { locale, setLocale, t } = useTranslation();

  const cycleCollapsedLocale = () => {
    const idx = SUPPORTED_LOCALES.indexOf(locale);
    const next = SUPPORTED_LOCALES[(idx + 1) % SUPPORTED_LOCALES.length];
    setLocale(next);
  };

  const brandClickRef = React.useRef<{ count: number; lastAt: number }>({
    count: 0,
    lastAt: 0,
  });

  const handleBrandSecretClick = () => {
    const now = Date.now();
    if (now - brandClickRef.current.lastAt > 2000) {
      brandClickRef.current = { count: 1, lastAt: now };
      return;
    }
    const next = brandClickRef.current.count + 1;
    brandClickRef.current = { count: next, lastAt: now };
    if (next >= 5) {
      brandClickRef.current = { count: 0, lastAt: 0 };
      setAdminModalOpen(true);
    }
  };

  // Compute honest stream source, real format telemetry, and active DSP flags
  const telemetry = React.useMemo(() => {
    if (!currentTrack) {
      return {
        sourceLabel: t('sidebar.idle'),
        detailLabel: t('sidebar.awaitingSignal'),
        dspFlags: [] as string[],
      };
    }

    const isOfflineCached = offlineTrackIds.includes(currentTrack.id);
    const isLocalFile = Boolean(currentTrack.isLocal || currentTrack.source === 'local');
    const isYoutube = currentTrack.source === 'youtube' || currentTrack.id.startsWith('yt-');

    const sourceLabel = isOfflineCached
      ? t('sidebar.offlineVaultSource')
      : isLocalFile
      ? t('sidebar.localAudioSource')
      : isYoutube
      ? 'YT STREAM'
      : currentTrack.source === 'audius'
      ? 'AUDIUS'
      : 'WEB STREAM';

    const formatMimeShort = (mime?: string): string => {
      if (!mime) return '';
      const low = mime.toLowerCase();
      if (low.includes('webm') || low.includes('opus')) return 'WEBM/OPUS';
      if (low.includes('mp4') || low.includes('m4a') || low.includes('aac')) return 'AAC/MP4';
      if (low.includes('mpeg') || low.includes('mp3')) return 'MP3';
      if (low.includes('flac')) return 'FLAC';
      if (low.includes('wav')) return 'WAV';
      if (low.includes('ogg')) return 'OGG';
      return low.replace('audio/', '').toUpperCase();
    };

    const sizeLabel =
      activeAudioMeta?.sizeBytes && activeAudioMeta.sizeBytes > 0
        ? `${(activeAudioMeta.sizeBytes / (1024 * 1024)).toFixed(1)} MB`
        : '';
    const srLabel = activeAudioMeta?.sampleRateHz
      ? `${(activeAudioMeta.sampleRateHz / 1000).toFixed(1)} kHz`
      : currentTrack.sampleRate || '';

    let detailLabel = 'OPUS / AAC • STREAM';
    if (isLocalFile) {
      const mimeShort = activeAudioMeta?.fileExt || formatMimeShort(activeAudioMeta?.mimeType);
      const parts = [mimeShort || 'LOCAL', sizeLabel, srLabel].filter(Boolean);
      detailLabel = parts.length > 0 ? parts.join(' • ') : currentTrack.bitrate || 'LOCAL MASTER';
    } else if (isOfflineCached) {
      const mimeShort = formatMimeShort(activeAudioMeta?.mimeType) || (isYoutube ? 'OPUS/AAC' : 'MP3');
      const parts = [mimeShort, sizeLabel || 'INDEXEDDB'].filter(Boolean);
      detailLabel = parts.join(' • ');
    } else if (isYoutube) {
      detailLabel = srLabel ? `OPUS / AAC • ${srLabel}` : 'OPUS / AAC • STREAM';
    } else if (currentTrack.source === 'audius') {
      detailLabel = srLabel ? `MP3 320 • ${srLabel}` : 'MP3 320 • STREAM';
    }

    const dspFlags: string[] = [];
    if (eqGains.some((g) => Math.abs(g) > 0.1)) dspFlags.push('EQ');
    if (reverbWet > 0.01) dspFlags.push(`REV ${Math.round(reverbWet * 100)}%`);
    if (is8D) dspFlags.push('8D');
    if (autoGain) dspFlags.push('AUTO-GAIN');
    if (Math.abs(playbackRate - 1) > 0.005) dspFlags.push(`${playbackRate.toFixed(2)}x`);

    return { sourceLabel, detailLabel, dspFlags };
  }, [
    currentTrack,
    offlineTrackIds,
    activeAudioMeta,
    eqGains,
    reverbWet,
    is8D,
    autoGain,
    playbackRate,
    t,
  ]);

  const currentThemeName =
    themeConfig.presetId === 'custom'
      ? t('sidebar.customTheme')
      : getPresetById(themeConfig.presetId)?.name || 'Pure Noir';

  const nodeStatusText =
    streamNodeStatus === 'local'
      ? t('sidebar.nodeLocal')
      : streamNodeStatus === 'online'
      ? t('sidebar.nodeOnline')
      : streamNodeStatus === 'checking'
      ? t('sidebar.nodeChecking')
      : t('sidebar.nodeOffline');

  const navItems: {
    id: Page;
    label: string;
    icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  }[] = [
    { id: 'discover', label: t('nav.discover'), icon: Compass },
    { id: 'sonic-radar', label: t('nav.sonicRadar'), icon: Activity },
    { id: 'library', label: t('nav.library'), icon: Library },
    { id: 'playlists', label: t('nav.playlists'), icon: ListMusic },
    { id: 'local-drop', label: t('nav.localDrop'), icon: HardDriveDownload },
  ];

  const userInitial =
    (authUser?.displayName || authUser?.email || 'M').charAt(0).toUpperCase();

  return (
    <motion.aside
      initial={false}
      animate={{ width: sidebarCollapsed ? 72 : 240 }}
      transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
      className="hidden md:flex relative z-30 flex-col h-screen bg-[var(--bg-surface)] border-r border-[var(--border-subtle)] select-none shrink-0 transition-colors duration-300"
    >
      {/* Brand Header */}
      <div className="flex items-center justify-between h-18 px-3.5 border-b border-[var(--border-subtle)]">
        {!sidebarCollapsed ? (
          <button
            type="button"
            onClick={handleBrandSecretClick}
            className="flex items-center gap-2 min-w-0 text-left focus:outline-none"
            title="MONOLITH Audio Lab"
          >
            <div className="w-6 h-6 rounded-[var(--radius-sm)] bg-[var(--accent)] flex items-center justify-center text-[var(--accent-foreground)] font-black text-xs shrink-0 shadow-[var(--glow-shadow)]">
              M
            </div>
            <span className="font-display font-black text-base tracking-wide text-white whitespace-nowrap">
              MONOLITH
            </span>
          </button>
        ) : (
          <button
            type="button"
            onClick={handleBrandSecretClick}
            className="w-7 h-7 mx-auto rounded-[var(--radius-sm)] bg-[var(--accent)] flex items-center justify-center text-[var(--accent-foreground)] font-black text-xs shrink-0 shadow-[var(--glow-shadow)] focus:outline-none"
            title="MONOLITH Audio Lab"
          >
            M
          </button>
        )}

        <button
          onClick={toggleSidebar}
          aria-label={sidebarCollapsed ? t('nav.expandSidebar') : t('nav.collapseSidebar')}
          className="p-1.5 rounded-md text-white/50 hover:text-white hover:bg-white/[0.06] transition-colors shrink-0 ml-1"
        >
          {sidebarCollapsed ? (
            <ChevronRight className="w-4 h-4" strokeWidth={1.5} />
          ) : (
            <ChevronLeft className="w-4 h-4" strokeWidth={1.5} />
          )}
        </button>
      </div>

      {/* Main Navigation */}
      <div className="flex-1 py-4 px-2 space-y-1 overflow-y-auto">
        <div className="px-3 mb-2 text-[10px] font-mono-num font-semibold uppercase tracking-widest text-white/40">
          {!sidebarCollapsed && t('nav.navigation')}
        </div>

        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activePage === item.id;

          return (
            <button
              key={item.id}
              onClick={() => setActivePage(item.id)}
              title={sidebarCollapsed ? item.label : undefined}
              className={`w-full flex items-center gap-3.5 px-3 py-2.5 rounded-[var(--radius-md)] text-sm transition-all duration-200 group ${
                isActive
                  ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold shadow-[var(--glow-shadow)]'
                  : 'text-white/60 hover:text-white hover:bg-white/[0.04]'
              }`}
            >
              <Icon
                className={`w-4 h-4 shrink-0 transition-transform group-hover:scale-110 ${
                  isActive ? 'text-[var(--accent-foreground)]' : 'text-white/70'
                }`}
                strokeWidth={1.5}
              />
              {!sidebarCollapsed && (
                <span className="truncate tracking-tight">{item.label}</span>
              )}
            </button>
          );
        })}

        {/* Pinned Playlists Section */}
        {!sidebarCollapsed && (
          <div className="pt-6">
            <div className="px-3 mb-2 text-[10px] font-mono-num font-semibold uppercase tracking-widest text-white/40 truncate">
              {t('nav.playlists')} ({playlists.length})
            </div>
            <div className="space-y-0.5">
              {playlists.length === 0 ? (
                <div className="px-3 py-2 text-xs text-white/30 italic">
                  {t('nav.noSavedPlaylists')}
                </div>
              ) : (
                playlists.map((pl) => (
                  <button
                    key={pl.id}
                    onClick={() => setActivePage('playlists')}
                    className="w-full flex items-center gap-2 px-3 py-1.5 rounded-md text-xs text-white/60 hover:text-white hover:bg-white/[0.04] transition-colors truncate text-left"
                  >
                    <Disc3 className="w-3.5 h-3.5 shrink-0 text-white/40" />
                    <span className="truncate">{pl.name}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* MONOLITH Jam Listen Together Launcher */}
      <div className="px-3 py-2 border-t border-[var(--border-subtle)]">
        <button
          type="button"
          onClick={() => setJamModalOpen(true)}
          title={t('sidebar.jamTooltip')}
          className={`w-full flex items-center ${
            sidebarCollapsed ? 'justify-center p-2' : 'justify-between px-2.5 py-2'
          } rounded-[var(--radius-md)] border transition-all text-xs ${
            jamRoom
              ? 'bg-[var(--accent)]/15 border-[var(--border-active)]'
              : 'bg-white/[0.03] hover:bg-white/[0.07] border-[var(--border-subtle)] hover:border-[var(--border-active)]'
          }`}
        >
          <span className="flex items-center gap-2 min-w-0">
            <Radio
              className={`w-3.5 h-3.5 text-[var(--accent)] shrink-0 ${
                jamRoom ? 'animate-pulse' : ''
              }`}
            />
            {!sidebarCollapsed && (
              <span className="text-white/85 font-medium truncate">
                {jamRoom ? `Jam · ${jamRoom.roomId}` : 'MONOLITH Jam'}
              </span>
            )}
          </span>
          {!sidebarCollapsed && (
            <span className="font-mono text-[10px] text-[var(--accent)] shrink-0 whitespace-nowrap">
              {jamRoom
                ? `${Object.keys(jamRoom.participants || {}).length} ${t('sidebar.jamLiveBadge')}`
                : t('sidebar.jamSyncBadge')}
            </span>
          )}
        </button>
      </div>

      {/* MONOLITH Pulse Stats Launcher */}
      <div className="px-3 py-2 border-t border-[var(--border-subtle)]">
        <button
          type="button"
          onClick={() => setPulseModalOpen(true)}
          title={t('sidebar.pulseTooltip')}
          className={`w-full flex items-center ${
            sidebarCollapsed ? 'justify-center p-2' : 'justify-between px-2.5 py-2'
          } rounded-[var(--radius-md)] bg-white/[0.03] hover:bg-white/[0.07] border border-[var(--border-subtle)] hover:border-[var(--border-active)] transition-all text-xs`}
        >
          <span className="flex items-center gap-2 min-w-0">
            <Activity className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            {!sidebarCollapsed && (
              <span className="text-white/85 font-medium truncate">MONOLITH Pulse</span>
            )}
          </span>
          {!sidebarCollapsed && (
            <span className="font-mono text-[10px] text-[var(--accent)] shrink-0 whitespace-nowrap">
              {t('sidebar.pulseStatsBadge')}
            </span>
          )}
        </button>
      </div>

      {/* Theme Studio Launcher */}
      <div className="px-3 py-2 border-t border-[var(--border-subtle)]">
        <button
          type="button"
          onClick={() => setThemeStudioOpen(true)}
          title={`Theme Studio: ${currentThemeName}`}
          className={`w-full flex items-center ${
            sidebarCollapsed ? 'justify-center p-2' : 'justify-between px-2.5 py-2'
          } rounded-[var(--radius-md)] bg-white/[0.03] hover:bg-white/[0.07] border border-[var(--border-subtle)] hover:border-[var(--border-active)] transition-all text-xs`}
        >
          <span className="flex items-center gap-2 min-w-0">
            <span
              className="w-3 h-3 rounded-full shrink-0 border border-white/25"
              style={{
                backgroundColor: 'var(--accent)',
                boxShadow: '0 0 8px var(--accent)',
              }}
            />
            {!sidebarCollapsed && (
              <span className="text-white/85 font-medium truncate">
                {currentThemeName}
              </span>
            )}
          </span>
          {!sidebarCollapsed && (
            <span className="flex items-center gap-1 font-mono text-[10px] text-white/45 shrink-0 whitespace-nowrap">
              <Palette className="w-3 h-3 text-[var(--accent)]" />
              <span>{t('sidebar.studioBadge')}</span>
            </span>
          )}
        </button>
      </div>

      {/* Compact Language Switcher (EN / UA / RU) */}
      <div className="px-3 py-2 border-t border-[var(--border-subtle)]">
        {!sidebarCollapsed ? (
          <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)]">
            <span className="flex items-center gap-1.5 text-[10px] font-mono text-white/55 min-w-0 truncate">
              <Globe className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span className="truncate">{t('sidebar.language')}</span>
            </span>
            <div className="flex items-center gap-0.5 bg-black/45 p-0.5 rounded-[var(--radius-sm)] border border-white/[0.06] shrink-0">
              {SUPPORTED_LOCALES.map((loc) => {
                const isSelected = locale === loc;
                return (
                  <button
                    key={loc}
                    type="button"
                    onClick={() => setLocale(loc)}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono transition-colors ${
                      isSelected
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-sm'
                        : 'text-white/50 hover:text-white'
                    }`}
                  >
                    {LOCALE_BUTTON_LABELS[loc]}
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={cycleCollapsedLocale}
            title={`${t('sidebar.language')}: ${LOCALE_BUTTON_LABELS[locale]}`}
            className="w-full flex items-center justify-center gap-1 p-1.5 rounded-[var(--radius-md)] bg-white/[0.03] hover:bg-white/[0.07] border border-[var(--border-subtle)] text-[10px] font-mono text-white/80 transition-colors"
          >
            <Globe className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span>{LOCALE_BUTTON_LABELS[locale]}</span>
          </button>
        )}
      </div>

      {/* Home Stream Node Status Indicator */}
      <div className="px-3 py-2 border-t border-[var(--border-subtle)]">
        <button
          type="button"
          onClick={() => setNodeModalOpen(true)}
          title={t('sidebar.nodeTooltip', { status: nodeStatusText })}
          className={`w-full flex items-center ${
            sidebarCollapsed ? 'justify-center p-2' : 'justify-between px-2.5 py-1.5'
          } rounded-lg bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.06] transition-colors text-[10px] font-mono`}
        >
          <span className="flex items-center gap-2 min-w-0">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                streamNodeStatus === 'local' || streamNodeStatus === 'online'
                  ? 'bg-white shadow-[0_0_8px_rgba(255,255,255,0.9)]'
                  : streamNodeStatus === 'checking'
                  ? 'bg-white/60 animate-ping'
                  : 'bg-white/25'
              }`}
            />
            {!sidebarCollapsed && (
              <span className="text-white/80 uppercase tracking-wider truncate">
                {t('sidebar.nodeLabel')}: {nodeStatusText}
              </span>
            )}
          </span>
          {!sidebarCollapsed && <Server className="w-3 h-3 text-white/40 shrink-0" />}
        </button>
      </div>

      {/* Account & Cloud Sync Block */}
      <div className="px-3 py-2.5 border-t border-white/[0.06]">
        {authUser ? (
          !sidebarCollapsed ? (
            <div className="flex items-center justify-between gap-2 p-2 rounded-lg bg-white/[0.03] border border-white/[0.08]">
              <div className="flex items-center gap-2.5 min-w-0">
                {authUser.photoURL ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={authUser.photoURL}
                    alt="Profile"
                    className="w-7 h-7 rounded-full object-cover grayscale contrast-125 border border-white/20 shrink-0"
                  />
                ) : (
                  <div className="w-7 h-7 rounded-full bg-white text-black font-bold text-xs flex items-center justify-center shrink-0">
                    {userInitial}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="text-xs font-medium text-white truncate">
                    {authUser.displayName || authUser.email?.split('@')[0]}
                  </div>
                  <div className="flex items-center gap-1 text-[9px] font-mono uppercase tracking-wider text-white/50 truncate">
                    {cloudSyncStatus === 'syncing' ? (
                      <RefreshCw className="w-2.5 h-2.5 animate-spin text-white shrink-0" />
                    ) : (
                      <Cloud className="w-2.5 h-2.5 text-white/80 shrink-0" />
                    )}
                    <span className="truncate">
                      {cloudSyncStatus === 'syncing'
                        ? t('sidebar.cloudSyncing')
                        : t('sidebar.cloudSynced')}
                    </span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => signOutUser()}
                className="p-1.5 rounded-md text-white/40 hover:text-white hover:bg-white/[0.08] transition-colors shrink-0"
                title={t('sidebar.signOut')}
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => signOutUser()}
              title={`${authUser.email} — ${t('sidebar.signOut')}`}
              className="w-9 h-9 mx-auto rounded-full bg-white/[0.08] border border-white/20 flex items-center justify-center text-white text-xs font-bold hover:bg-white/20 transition-colors"
            >
              {userInitial}
            </button>
          )
        ) : !sidebarCollapsed ? (
          <button
            type="button"
            onClick={() => setAuthModalOpen(true)}
            className="w-full flex items-center justify-between px-3 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 active:scale-[0.98] transition-all shadow-[var(--glow-shadow)]"
          >
            <span className="flex items-center gap-2 truncate">
              <Cloud className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{t('sidebar.signInSync')}</span>
            </span>
            <LogIn className="w-3.5 h-3.5 shrink-0" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setAuthModalOpen(true)}
            title={t('sidebar.signInSyncTooltip')}
            className="w-9 h-9 mx-auto rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center hover:opacity-90 transition-colors shadow-[var(--glow-shadow)]"
          >
            <Cloud className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Bottom Stream Telemetry Badge */}
      <div className="p-3 border-t border-[var(--border-subtle)] bg-black/30">
        {!sidebarCollapsed ? (
          <div className="flex flex-col gap-1.5 p-2.5 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)]">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-mono uppercase tracking-wider text-white/50 truncate">
                {t('sidebar.telemetry')}
              </span>
              <span
                className={`inline-block w-1.5 h-1.5 rounded-full ${
                  currentTrack && isPlaying ? 'animate-pulse' : ''
                }`}
                style={{
                  backgroundColor: currentTrack ? 'var(--accent)' : 'rgba(255,255,255,0.25)',
                  boxShadow: currentTrack ? '0 0 8px var(--accent)' : 'none',
                }}
              />
            </div>
            <span className="font-mono text-xs font-semibold text-white tracking-tight truncate">
              {telemetry.sourceLabel}
            </span>
            <span className="font-mono text-[10px] text-white/45 truncate">
              {telemetry.detailLabel}
            </span>
            {telemetry.dspFlags.length > 0 && (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {telemetry.dspFlags.map((flag) => (
                  <span
                    key={flag}
                    className="px-1.5 py-0.2 rounded bg-[var(--accent)]/15 border border-[var(--border-active)] font-mono text-[9px] text-[var(--accent)] font-semibold"
                  >
                    {flag}
                  </span>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div
            title={`${telemetry.sourceLabel} — ${telemetry.detailLabel}${
              telemetry.dspFlags.length > 0 ? ` [${telemetry.dspFlags.join(', ')}]` : ''
            }`}
            className="w-8 h-8 mx-auto rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] flex items-center justify-center"
          >
            <span
              className="w-2 h-2 rounded-full"
              style={{
                backgroundColor: currentTrack ? 'var(--accent)' : 'rgba(255,255,255,0.25)',
                boxShadow: currentTrack ? '0 0 6px var(--accent)' : 'none',
              }}
            />
          </div>
        )}
      </div>
    </motion.aside>
  );
};

export default Sidebar;
