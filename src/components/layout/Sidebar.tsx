'use client';

import React, { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { AnimatePresence, motion } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  Compass,
  Activity,
  Library,
  ListMusic,
  HardDriveDownload,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Disc3,
  Cloud,
  LogOut,
  LogIn,
  RefreshCw,
  Server,
  Palette,
  Radio,
  Globe,
  Settings,
  User,
  Users,
  Heart,
  MessageSquarePlus,
  Smartphone,
  ExternalLink,
} from 'lucide-react';
import { useMonolithStore, Page } from '@/lib/store';
import { SupporterBadge } from '@/components/support/SupporterBadge';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { DiscordIcon } from '@/components/ui/DiscordIcon';
import { TelegramIcon } from '@/components/ui/TelegramIcon';
import { ECHOLITH_DISCORD_URL } from '@/lib/siteMeta';
import { resolveActiveTelegramChatUrl } from '@/lib/supportTypes';
import { isNativeApp } from '@/lib/platform';
import { useClientValue, useIsDesktopViewport } from '@/hooks/useClientEnv';
import {
  formatVersionBadge,
  resolveInstalledAppVersion,
  subscribeAppUpdater,
  triggerManualUpdateCheck,
} from '@/lib/appUpdater';
import audioEngine from '@/lib/audioEngine';
import { useTranslation, SUPPORTED_LOCALES, LOCALE_BUTTON_LABELS } from '@/lib/i18n';

const InstallAppModal = dynamic(
  () => import('./InstallAppModal').then((m) => m.InstallAppModal),
  { ssr: false }
);

export const Sidebar: React.FC = () => {
  const {
    activePage,
    setActivePage,
    sidebarCollapsed,
    toggleSidebar,
    playlists,
    setThemeStudioOpen,
    setPulseModalOpen,
    authUser,
    cloudSyncStatus,
    setAuthModalOpen,
    streamNodeStatus,
    setNodeModalOpen,
    setAdminModalOpen,
    setFriendsModalOpen,
    friendUids,
    incomingFriendRequestCount,
    supporterTier,
    supportConfig,
    setSupportModalOpen,
    setFeedbackModalOpen,
    setScrobbleModalOpen,
    currentTrack,
    isPlaying,
    offlineTrackIds,
    activeAudioMeta,
    eqGains,
    reverbWet,
    is8D,
    autoGain,
    vocalCutEnabled,
    playbackRate,
    standbyReady,
    audioSampleRate,
  } = useMonolithStore(
    useShallow((s) => ({
      activePage: s.activePage,
      setActivePage: s.setActivePage,
      sidebarCollapsed: s.sidebarCollapsed,
      toggleSidebar: s.toggleSidebar,
      playlists: s.playlists,
      setThemeStudioOpen: s.setThemeStudioOpen,
      setPulseModalOpen: s.setPulseModalOpen,
      authUser: s.authUser,
      cloudSyncStatus: s.cloudSyncStatus,
      setAuthModalOpen: s.setAuthModalOpen,
      streamNodeStatus: s.streamNodeStatus,
      setNodeModalOpen: s.setNodeModalOpen,
      setAdminModalOpen: s.setAdminModalOpen,
      setFriendsModalOpen: s.setFriendsModalOpen,
      friendUids: s.friendUids,
      incomingFriendRequestCount: s.incomingFriendRequests.length,
      supporterTier: s.supporterTier,
      supportConfig: s.supportConfig,
      setSupportModalOpen: s.setSupportModalOpen,
      setFeedbackModalOpen: s.setFeedbackModalOpen,
      setScrobbleModalOpen: s.setScrobbleModalOpen,
      currentTrack: s.currentTrack,
      isPlaying: s.isPlaying,
      offlineTrackIds: s.offlineTrackIds,
      activeAudioMeta: s.activeAudioMeta,
      eqGains: s.eqGains,
      reverbWet: s.reverbWet,
      is8D: s.is8D,
      autoGain: s.autoGain,
      vocalCutEnabled: s.vocalCutEnabled,
      playbackRate: s.playbackRate,
      standbyReady: s.standbyReady,
      audioSampleRate: s.audioSampleRate,
    }))
  );
  const { locale, setLocale, t } = useTranslation();
  const telegramChatUrl = resolveActiveTelegramChatUrl(supportConfig);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [isInstallModalOpen, setIsInstallModalOpen] = useState(false);
  const isNative = useClientValue(isNativeApp, false);
  const isDesktop = useIsDesktopViewport();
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
  const profileContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!profileMenuOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setProfileMenuOpen(false);
      }
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (
        profileContainerRef.current &&
        !profileContainerRef.current.contains(e.target as Node)
      ) {
        setProfileMenuOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [profileMenuOpen]);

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

  // Compute honest real-time audio telemetry from AudioEngine & store state
  const telemetry = React.useMemo(() => {
    const engineTel = audioEngine.getStreamTelemetry();
    const dspActiveNow =
      engineTel.dspActive ||
      eqGains.some((g) => Math.abs(g) > 0.1) ||
      reverbWet > 0.01 ||
      is8D ||
      autoGain ||
      vocalCutEnabled ||
      Math.abs(playbackRate - 1) > 0.005;
    const isStandbyReady = standbyReady || engineTel.standbyReady;

    if (!currentTrack) {
      return {
        sourceLabel: t('sidebar.idle'),
        detailLabel: t('sidebar.awaitingSignal'),
        dspActive: dspActiveNow,
        standbyReady: isStandbyReady,
        dspFlags: [] as string[],
      };
    }

    const isOfflineCached =
      engineTel.sourceType === 'OFFLINE VAULT' || offlineTrackIds.includes(currentTrack.id);
    const isLocalFile =
      engineTel.sourceType === 'LOCAL FILE' ||
      Boolean(currentTrack.isLocal || currentTrack.source === 'local');
    const isYoutube = currentTrack.source === 'youtube' || currentTrack.id.startsWith('yt-');
    const isSoundcloud =
      currentTrack.source === 'soundcloud' || currentTrack.id.startsWith('sc-');

    const sourceLabel = isOfflineCached
      ? t('sidebar.offlineVaultSource')
      : isLocalFile
      ? t('sidebar.localAudioSource')
      : engineTel.sourceType === 'AUDIUS' || currentTrack.source === 'audius'
      ? 'AUDIUS'
      : engineTel.sourceType === 'SOUNDCLOUD' || isSoundcloud
      ? 'SOUNDCLOUD'
      : isYoutube || engineTel.sourceType === 'YT STREAM'
      ? 'YT STREAM'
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

    const effectiveHz = activeAudioMeta?.sampleRateHz || audioSampleRate || engineTel.sampleRateHz;
    const srLabel = effectiveHz
      ? `${(effectiveHz / 1000).toFixed(1)} kHz`
      : currentTrack.sampleRate || '';
    const sizeLabel =
      activeAudioMeta?.sizeBytes && activeAudioMeta.sizeBytes > 0
        ? `${(activeAudioMeta.sizeBytes / (1024 * 1024)).toFixed(1)} MB`
        : '';

    let detailLabel = 'OPUS / AAC • 48.0 kHz';
    if (isLocalFile) {
      const mimeShort = activeAudioMeta?.fileExt || formatMimeShort(activeAudioMeta?.mimeType);
      const parts = [mimeShort || 'LOCAL', sizeLabel, srLabel].filter(Boolean);
      detailLabel = parts.length > 0 ? parts.join(' • ') : currentTrack.bitrate || 'LOCAL MASTER';
    } else if (isOfflineCached) {
      const mimeShort = formatMimeShort(activeAudioMeta?.mimeType) || (isYoutube ? 'OPUS/AAC' : 'MP3');
      const parts = [mimeShort, srLabel, sizeLabel || 'INDEXEDDB'].filter(Boolean);
      detailLabel = parts.join(' • ');
    } else if (isYoutube) {
      detailLabel = srLabel ? `OPUS / AAC • ${srLabel}` : 'OPUS / AAC • STREAM';
    } else if (isSoundcloud) {
      detailLabel = srLabel ? `MP3 SC • ${srLabel}` : 'MP3 SC • STREAM';
    } else if (currentTrack.source === 'audius') {
      detailLabel = srLabel ? `MP3 320 • ${srLabel}` : 'MP3 320 • STREAM';
    } else if (srLabel) {
      detailLabel = srLabel;
    }

    const dspFlags: string[] = [];
    if (eqGains.some((g) => Math.abs(g) > 0.1)) dspFlags.push('EQ');
    if (reverbWet > 0.01) dspFlags.push(`REV ${Math.round(reverbWet * 100)}%`);
    if (is8D) dspFlags.push('8D');
    if (autoGain) dspFlags.push(t('sidebar.autoGainFlag'));
    if (vocalCutEnabled) dspFlags.push(t('sidebar.vocalCutFlag'));
    if (Math.abs(playbackRate - 1) > 0.005) dspFlags.push(`${playbackRate.toFixed(2)}x`);

    return {
      sourceLabel,
      detailLabel,
      dspActive: dspActiveNow,
      standbyReady: isStandbyReady,
      dspFlags,
    };
  }, [
    currentTrack,
    offlineTrackIds,
    activeAudioMeta,
    eqGains,
    reverbWet,
    is8D,
    autoGain,
    vocalCutEnabled,
    playbackRate,
    standbyReady,
    audioSampleRate,
    t,
  ]);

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
    (authUser?.displayName || authUser?.email || 'E').charAt(0).toUpperCase();

  const nodeDotColorClass =
    streamNodeStatus === 'local' || streamNodeStatus === 'online'
      ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]'
      : streamNodeStatus === 'checking'
      ? 'bg-amber-300 animate-pulse'
      : 'bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.85)]';

  if (!isDesktop) return null;

  return (
    <>
    <motion.aside
      initial={false}
      animate={{ width: sidebarCollapsed ? 72 : 240 }}
      transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
      className={`hidden md:flex relative ${
        profileMenuOpen ? 'z-[60]' : 'z-30'
      } flex-col h-full glass-panel border-0 border-r border-[var(--border-subtle)] hover:border-[var(--border-subtle)] select-none shrink-0`}
    >
      {/* Brand Header */}
      <div className="flex items-center justify-between h-18 px-3.5 border-b border-[var(--border-subtle)]">
        {!sidebarCollapsed ? (
          <button
            type="button"
            onClick={handleBrandSecretClick}
            className="flex items-center gap-2 min-w-0 text-left rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            aria-label="ECHOLITH"
          >
            <div className="w-6 h-6 rounded-[var(--radius-sm)] bg-[var(--accent)] flex items-center justify-center text-[var(--accent-foreground)] shrink-0 shadow-[var(--glow-shadow)]">
              <BrandLogo className="w-4 h-4" />
            </div>
            <span className="font-display font-black text-base tracking-wide text-white whitespace-nowrap">
              ECHOLITH
            </span>
          </button>
        ) : (
          <button
            type="button"
            onClick={handleBrandSecretClick}
            className="w-7 h-7 mx-auto rounded-[var(--radius-sm)] bg-[var(--accent)] flex items-center justify-center text-[var(--accent-foreground)] shrink-0 shadow-[var(--glow-shadow)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            aria-label="ECHOLITH"
          >
            <BrandLogo className="w-4 h-4" />
          </button>
        )}

        <button
          type="button"
          onClick={toggleSidebar}
          aria-label={sidebarCollapsed ? t('nav.expandSidebar') : t('nav.collapseSidebar')}
          className="p-1.5 rounded-md text-white/70 hover:text-white hover:bg-white/[0.06] transition-colors shrink-0 ml-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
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
        <div className="px-3 mb-2 text-xs font-mono-num font-semibold uppercase tracking-widest text-white/65">
          {!sidebarCollapsed && t('nav.navigation')}
        </div>

        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activePage === item.id;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActivePage(item.id)}
              title={sidebarCollapsed ? item.label : undefined}
              className={`w-full flex items-center gap-3.5 px-3 py-2.5 rounded-[var(--radius-md)] text-sm transition-colors duration-150 group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                isActive
                  ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold shadow-[var(--glow-shadow)]'
                  : 'text-white/75 hover:text-white hover:bg-white/[0.04]'
              }`}
            >
              <Icon
                className={`w-4 h-4 shrink-0 transition-transform group-hover:scale-110 ${
                  isActive ? 'text-[var(--accent-foreground)]' : 'text-white/80'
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
            <div className="px-3 mb-2 text-xs font-mono-num font-semibold uppercase tracking-widest text-white/65 truncate">
              {t('nav.playlists')} ({playlists.length})
            </div>
            <div className="space-y-0.5">
              {playlists.length === 0 ? (
                <div className="px-3 py-2 text-xs text-white/65 italic">
                  {t('nav.noSavedPlaylists')}
                </div>
              ) : (
                playlists.map((pl) => (
                  <button
                    key={pl.id}
                    type="button"
                    onClick={() => {
                      try {
                        sessionStorage.setItem('monolith_open_playlist_id', pl.id);
                      } catch {}
                      if (typeof window !== 'undefined') {
                        window.dispatchEvent(
                          new CustomEvent('monolith-open-playlist', { detail: pl.id })
                        );
                      }
                      setActivePage('playlists');
                    }}
                    className="w-full flex items-center gap-2 px-3 py-1.5 rounded-md text-xs text-white/75 hover:text-white hover:bg-white/[0.04] transition-colors truncate text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  >
                    <Disc3 className="w-3.5 h-3.5 shrink-0 text-white/65" />
                    <span className="truncate">{pl.name}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* Account & Settings Popover Footer */}
      <div className="px-3 py-2.5 border-t border-white/[0.06]">
        <div ref={profileContainerRef} className="relative">
          {/* Popover Menu */}
          <AnimatePresence>
            {profileMenuOpen && (
              <motion.div
                role="menu"
                aria-label={t('header.menuLabel')}
                initial={
                  sidebarCollapsed
                    ? { opacity: 0, x: -8, scale: 0.97 }
                    : { opacity: 0, y: 8, scale: 0.97 }
                }
                animate={{ opacity: 1, x: 0, y: 0, scale: 1 }}
                exit={
                  sidebarCollapsed
                    ? { opacity: 0, x: -6, scale: 0.97 }
                    : { opacity: 0, y: 6, scale: 0.97 }
                }
                transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                style={{ backgroundColor: 'color-mix(in srgb, var(--bg-surface) 97%, #050507)' }}
                className={`absolute z-[80] rounded-[var(--radius-lg)] border border-[var(--border-active)] shadow-2xl p-1.5 space-y-0.5 text-xs overflow-y-auto ${
                  sidebarCollapsed
                    ? 'left-full ml-2 bottom-0 w-64 max-h-[min(calc(100dvh-2rem),calc(100dvh-7.5rem))]'
                    : 'bottom-full mb-2 left-0 right-0 max-h-[min(calc(100dvh-2rem),calc(100dvh-11.5rem))]'
                }`}
              >
                {/* === BLOCK 1: Account & Features === */}

                {/* 1. Friends & Blend */}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    setFriendsModalOpen(true);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.06] text-white/90 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Users className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span className="font-medium truncate">{t('friends.navLabel')}</span>
                  </span>
                  <span className="font-mono text-xs uppercase text-[var(--accent)] shrink-0 whitespace-nowrap flex items-center gap-1.5">
                    {incomingFriendRequestCount > 0 ? (
                      <span className="inline-flex items-center justify-center min-w-[18px] h-4 px-1 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] font-black text-xs shadow-[0_0_8px_var(--accent)] leading-none">
                        {incomingFriendRequestCount}
                      </span>
                    ) : friendUids.length > 0 ? (
                      `${friendUids.length}`
                    ) : (
                      'BLEND'
                    )}
                  </span>
                </button>

                {/* 2. Pulse */}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    setPulseModalOpen(true);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.06] text-white/90 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Activity className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span className="font-medium truncate">{t('header.pulseLabel')}</span>
                  </span>
                  <span className="font-mono text-xs uppercase text-[var(--accent)] shrink-0 whitespace-nowrap">
                    {t('sidebar.pulseStatsBadge')}
                  </span>
                </button>

                {/* 3. Theme Studio / Appearance */}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    setThemeStudioOpen(true);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.06] text-white/90 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Palette className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span className="font-medium truncate">{t('header.themeStudio')}</span>
                  </span>
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0 border border-white/25"
                    style={{
                      backgroundColor: 'var(--accent)',
                      boxShadow: '0 0 6px var(--accent)',
                    }}
                  />
                </button>

                {/* 4. Scrobbling */}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    setScrobbleModalOpen(true);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.06] text-white/90 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Radio className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span className="font-medium truncate">{t('scrobble.navLabel')}</span>
                  </span>
                </button>

                {/* Divider 1 */}
                <div className="my-1 border-t border-[var(--border-subtle)]" />

                {/* === BLOCK 2: Project & System === */}

                {/* 5. Support */}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    setSupportModalOpen(true);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.06] text-white/90 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Heart className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span className="font-medium truncate">{t('support.navLabel')}</span>
                  </span>
                  {supporterTier !== 'none' && <SupporterBadge tier={supporterTier} compact />}
                </button>

                {/* 6. Install Apps (Web only) */}
                {!isNative && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      setIsInstallModalOpen(true);
                    }}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.06] text-white/90 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Smartphone className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                      <span className="font-medium truncate">{t('install.appsBtn')}</span>
                    </span>
                  </button>
                )}

                {/* 7. Bug / Idea */}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    setFeedbackModalOpen(true);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.06] text-white/90 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <MessageSquarePlus className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span className="font-medium truncate">{t('feedback.navLabel')}</span>
                  </span>
                </button>

                {/* 8. Discord Community */}
                <a
                  href={ECHOLITH_DISCORD_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  role="menuitem"
                  data-discord-link="profile-menu"
                  onClick={() => setProfileMenuOpen(false)}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.06] text-white/90 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <DiscordIcon className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span className="font-medium truncate">{t('support.discordNavLabel')}</span>
                  </span>
                  <ExternalLink className="w-3.5 h-3.5 text-white/65 shrink-0" />
                </a>

                {/* 9. Telegram Community Chat */}
                {telegramChatUrl && (
                  <a
                    href={telegramChatUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    role="menuitem"
                    data-telegram-link="profile-menu"
                    onClick={() => setProfileMenuOpen(false)}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.06] text-white/90 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <TelegramIcon className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                      <span className="font-medium truncate">{t('support.telegramNavLabel')}</span>
                    </span>
                    <ExternalLink className="w-3.5 h-3.5 text-white/65 shrink-0" />
                  </a>
                )}

                {/* 8. Inline Language Switcher (EN | UA | RU) */}
                <div className="flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-white/[0.05]">
                  <span className="flex items-center gap-1.5 text-xs font-mono text-white/75 min-w-0 truncate">
                    <Globe className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span className="truncate">{t('sidebar.language')}</span>
                  </span>
                  <div className="flex items-center gap-0.5 bg-black/50 p-0.5 rounded-[var(--radius-sm)] border border-white/[0.08] shrink-0">
                    {SUPPORTED_LOCALES.map((loc) => {
                      const isSelected = locale === loc;
                      return (
                        <button
                          key={loc}
                          type="button"
                          onClick={() => setLocale(loc)}
                          className={`px-1.5 py-0.5 rounded text-xs font-mono transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                            isSelected
                              ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-sm'
                              : 'text-white/75 hover:text-white'
                          }`}
                        >
                          {LOCALE_BUTTON_LABELS[loc]}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 6. Stream Node Status */}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    setNodeModalOpen(true);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.06] text-white/85 transition-colors duration-150 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span className={`w-2 h-2 rounded-full shrink-0 ${nodeDotColorClass}`} />
                    <span className="uppercase tracking-wider truncate">
                      {t('sidebar.nodeLabel')}: {nodeStatusText}
                    </span>
                  </span>
                  <Server className="w-3.5 h-3.5 text-white/65 shrink-0" />
                </button>

                {/* 7. Check for Updates (Desktop / Mobile Native + Web UI) */}
                <button
                  type="button"
                  role="menuitem"
                  disabled={isCheckingUpdates}
                  onClick={() => {
                    void triggerManualUpdateCheck().then((res) => {
                      if (
                        res.status === 'update-available' ||
                        res.status === 'web-update-available'
                      ) {
                        setProfileMenuOpen(false);
                      }
                    });
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-md)] hover:bg-white/[0.06] text-white/85 transition-colors duration-150 disabled:opacity-65 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <RefreshCw
                      className={`w-3.5 h-3.5 text-[var(--accent)] shrink-0 ${
                        isCheckingUpdates ? 'animate-spin' : ''
                      }`}
                    />
                    <span className="font-medium truncate">
                      {isCheckingUpdates ? t('update.checkingStatus') : t('update.checkUpdatesBtn')}
                    </span>
                  </span>
                  <span className="font-mono text-xs text-white/70 shrink-0">
                    {appVersionLabel}
                  </span>
                </button>

                {/* 8. Sign Out (when authenticated) or Sign In (collapsed guest quick access) */}
                {authUser ? (
                  <>
                    <div className="my-1 border-t border-[var(--border-subtle)]" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setProfileMenuOpen(false);
                        void import('@/lib/firebase').then((m) => m.signOutUser());
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-[var(--radius-md)] text-rose-300 hover:text-rose-200 hover:bg-rose-500/15 transition-colors duration-150 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    >
                      <LogOut className="w-3.5 h-3.5 shrink-0" />
                      <span>{t('sidebar.signOut')}</span>
                    </button>
                  </>
                ) : (
                  sidebarCollapsed && (
                    <>
                      <div className="my-1 border-t border-[var(--border-subtle)]" />
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setProfileMenuOpen(false);
                          setAuthModalOpen(true);
                        }}
                        title={t('sidebar.signInSyncTooltip')}
                        className="w-full flex items-center justify-between px-2.5 py-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] hover:bg-white/[0.08] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-white/85 hover:text-white font-mono text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      >
                        <span className="flex items-center gap-2 truncate">
                          <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0" />
                          <span className="truncate">{t('sidebar.localSignIn')}</span>
                        </span>
                        <LogIn className="w-3.5 h-3.5 text-white/70 shrink-0" />
                      </button>
                    </>
                  )
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {/* Compact Profile / Guest Trigger */}
          {authUser ? (
            !sidebarCollapsed ? (
              <button
                type="button"
                onClick={() => setProfileMenuOpen((v) => !v)}
                aria-expanded={profileMenuOpen}
                aria-haspopup="menu"
                aria-label={t('header.menuLabel')}
                className={`w-full flex items-center justify-between gap-2 p-2 rounded-[var(--radius-md)] border transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                  profileMenuOpen
                    ? 'bg-white/[0.08] border-[var(--border-active)]'
                    : 'bg-white/[0.03] hover:bg-white/[0.06] border-white/[0.08]'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="relative shrink-0">
                    {authUser.photoURL ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={authUser.photoURL}
                        alt="Profile"
                        className="w-8 h-8 rounded-full object-cover grayscale contrast-125 border border-white/20"
                      />
                    ) : (
                      <div className="w-8 h-8 rounded-full bg-white text-black font-bold text-xs flex items-center justify-center">
                        {userInitial}
                      </div>
                    )}
                    <span
                      className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-[var(--bg-surface)] ${nodeDotColorClass}`}
                    />
                    {incomingFriendRequestCount > 0 && (
                      <span
                        aria-hidden="true"
                        className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[var(--accent)] border-2 border-[var(--bg-surface)] animate-pulse"
                      />
                    )}
                  </div>

                  <div className="min-w-0 text-left">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-xs font-medium text-white truncate">
                        {authUser.displayName || authUser.email?.split('@')[0]}
                      </span>
                      <SupporterBadge tier={supporterTier} compact />
                    </div>
                    <div className="flex items-center gap-1 text-xs font-mono uppercase tracking-wider text-white/70 truncate">
                      {cloudSyncStatus === 'syncing' ? (
                        <RefreshCw className="w-3 h-3 animate-spin text-white shrink-0" />
                      ) : (
                        <Cloud className="w-3 h-3 text-white/80 shrink-0" />
                      )}
                      <span className="truncate">
                        {cloudSyncStatus === 'syncing'
                          ? t('sidebar.cloudSyncing')
                          : t('sidebar.cloudSynced')}
                      </span>
                    </div>
                  </div>
                </div>

                <ChevronUp
                  className={`w-4 h-4 text-white/70 shrink-0 transition-transform duration-200 ${
                    profileMenuOpen ? 'rotate-180 text-white' : ''
                  }`}
                />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setProfileMenuOpen((v) => !v)}
                aria-expanded={profileMenuOpen}
                aria-haspopup="menu"
                aria-label={t('header.menuLabel')}
                className={`relative w-9 h-9 mx-auto rounded-full border flex items-center justify-center transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                  profileMenuOpen
                    ? 'bg-white/[0.16] border-[var(--border-active)]'
                    : 'bg-white/[0.08] border-white/20 hover:bg-white/[0.15]'
                }`}
              >
                {authUser.photoURL ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={authUser.photoURL}
                    alt="Profile"
                    className="w-full h-full rounded-full object-cover grayscale contrast-125"
                  />
                ) : (
                  <span className="text-white text-xs font-bold">{userInitial}</span>
                )}
                <span
                  className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-[var(--bg-surface)] ${nodeDotColorClass}`}
                />
                {incomingFriendRequestCount > 0 && (
                  <span
                    aria-hidden="true"
                    className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[var(--accent)] border-2 border-[var(--bg-surface)] animate-pulse"
                  />
                )}
              </button>
            )
          ) : !sidebarCollapsed ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                title={t('sidebar.signInSyncTooltip')}
                className="flex-1 min-w-0 flex items-center justify-between px-2.5 py-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] hover:bg-white/[0.08] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-white/85 hover:text-white font-mono text-xs active:scale-[0.98] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <span className="flex items-center gap-2 truncate">
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0" />
                  <span className="truncate">{t('sidebar.localSignIn')}</span>
                </span>
                <LogIn className="w-3.5 h-3.5 text-white/70 shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => setProfileMenuOpen((v) => !v)}
                aria-expanded={profileMenuOpen}
                aria-haspopup="menu"
                aria-label={t('header.menuLabel')}
                className={`relative w-9 h-9 rounded-[var(--radius-md)] border flex items-center justify-center shrink-0 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                  profileMenuOpen
                    ? 'bg-white/[0.12] border-[var(--border-active)] text-white'
                    : 'bg-white/[0.04] hover:bg-white/[0.09] border-[var(--border-subtle)] text-white/80 hover:text-white'
                }`}
              >
                <Settings className="w-4 h-4" />
                <span
                  className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-[var(--bg-surface)] ${nodeDotColorClass}`}
                />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setProfileMenuOpen((v) => !v)}
              aria-expanded={profileMenuOpen}
              aria-haspopup="menu"
              aria-label={t('header.menuLabel')}
              className={`relative w-9 h-9 mx-auto rounded-[var(--radius-md)] border flex items-center justify-center transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                profileMenuOpen
                  ? 'bg-white/[0.14] border-[var(--border-active)] text-white'
                  : 'bg-white/[0.04] hover:bg-white/[0.1] border-[var(--border-subtle)] text-white/85 hover:text-white'
              }`}
            >
              <User className="w-4 h-4" />
              <span
                className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-[var(--bg-surface)] ${nodeDotColorClass}`}
              />
            </button>
          )}
        </div>
      </div>

      {/* Bottom Stream Telemetry Badge */}
      <div className="p-3 border-t border-[var(--border-subtle)] bg-black/30">
        {!sidebarCollapsed ? (
          <div className="flex flex-col gap-1.5 p-2.5 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-mono uppercase tracking-wider text-white/70 truncate">
                {t('sidebar.telemetry')}
              </span>
              <span
                className={`inline-block w-1.5 h-1.5 rounded-full shrink-0 ${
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
            <span className="font-mono text-xs text-white/70 truncate">
              {telemetry.detailLabel}
            </span>
            {currentTrack && (
              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                <span
                  className={`px-1.5 py-0.5 rounded font-mono text-xs font-semibold border leading-none ${
                    telemetry.dspActive
                      ? 'bg-[var(--accent)]/15 border-[var(--border-active)] text-[var(--accent)]'
                      : 'bg-black/35 border-[var(--border-subtle)] text-white/70'
                  }`}
                >
                  {telemetry.dspActive ? t('sidebar.dspActiveOn') : t('sidebar.dspActiveOff')}
                </span>
                {telemetry.standbyReady && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-400/35 font-mono text-xs text-emerald-300 font-semibold leading-none">
                    {t('sidebar.standbyReady')}
                  </span>
                )}
                {telemetry.dspFlags.map((flag) => (
                  <span
                    key={flag}
                    className="px-1.5 py-0.5 rounded bg-[var(--accent)]/15 border border-[var(--border-active)] font-mono text-xs text-[var(--accent)] font-semibold leading-none"
                  >
                    {flag}
                  </span>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div
            title={`${telemetry.sourceLabel} - ${telemetry.detailLabel}${
              telemetry.standbyReady ? ` • ${t('sidebar.standbyReady')}` : ''
            }${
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
    {!isNative && isInstallModalOpen && (
      <InstallAppModal
        isOpen={isInstallModalOpen}
        onClose={() => setIsInstallModalOpen(false)}
      />
    )}
    </>
  );
};

export default Sidebar;
