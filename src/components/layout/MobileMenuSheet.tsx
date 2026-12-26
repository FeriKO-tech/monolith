'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  Sliders,
  LogOut,
  Palette,
  Activity,
  WifiOff,
  Radio,
  Volume2,
  X,
  ChevronRight,
  Users,
  Heart,
  MessageSquarePlus,
  Car,
  ScanLine,
  Settings,
} from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import { useTranslation } from '@/lib/i18n';
import { DiscordIcon } from '@/components/ui/DiscordIcon';
import { TelegramIcon } from '@/components/ui/TelegramIcon';
import { ECHOLITH_DISCORD_URL } from '@/lib/siteMeta';
import { resolveActiveTelegramChatUrl } from '@/lib/supportTypes';
import {
  formatVersionBadge,
  resolveInstalledAppVersion,
  subscribeAppUpdater,
} from '@/lib/appUpdater';
import { MobileMenuSettingsView } from './MobileMenuSettingsView';

export interface MobileMenuSheetProps {
  view: 'main' | 'settings';
  onChangeView: (view: 'main' | 'settings') => void;
  onClose: () => void;
  onOpenInstallModal: () => void;
  isNative: boolean;
  canUseEdgeMode: boolean;
}

export const MobileMenuSheet: React.FC<MobileMenuSheetProps> = ({
  view,
  onChangeView,
  onClose,
  onOpenInstallModal,
  isNative,
  canUseEdgeMode,
}) => {
  const {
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
    setGuideModalOpen,
    incomingFriendRequestCount,
    supportConfig,
  } = useMonolithStore(
    useShallow((s) => ({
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
      setGuideModalOpen: s.setGuideModalOpen,
      incomingFriendRequestCount: s.incomingFriendRequests.length,
      supportConfig: s.supportConfig,
    }))
  );

  const { t, locale, setLocale } = useTranslation();
  const telegramChatUrl = resolveActiveTelegramChatUrl(supportConfig);

  const [appVersionLabel, setAppVersionLabel] = useState<string>(() => formatVersionBadge(null));
  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false);
  const [sheetDragY, setSheetDragY] = useState(0);
  const sheetDragRef = useRef<{ pointerId: number; startY: number; startAt: number } | null>(null);
  const sheetScrollRef = useRef<HTMLDivElement | null>(null);
  const sheetSwipeStartRef = useRef<{ x: number; y: number } | null>(null);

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

  const nodeStatusText =
    streamNodeStatus === 'local'
      ? t('sidebar.nodeLocal')
      : streamNodeStatus === 'online'
      ? t('sidebar.nodeOnline')
      : streamNodeStatus === 'checking'
      ? t('sidebar.nodeChecking')
      : t('sidebar.nodeOffline');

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
    <div className="md:hidden">
      <div
        className="fixed inset-0 z-[85] bg-black/70 ui-fade-in"
        onClick={onClose}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label={view === 'settings' ? t('header.settingsLabel') : t('header.menuLabel')}
        data-mobile-bento-sheet={view}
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
              onClose();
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
              onClose();
            }
          }}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))]"
        >
          {view === 'main' ? (
            <div className="space-y-3">
              {/* BLOCK 1: Profile & Stream Node Status */}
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
                      onClose();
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
                      onClose();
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
                        onClose();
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

              {/* Contextual Compact Status Strips */}
              {!isOnline && (
                <button
                  type="button"
                  onClick={() => {
                    setLibraryFilterTab('offline');
                    setActivePage('library');
                    onClose();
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
                      onClose();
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
                    onClose();
                  }}
                  className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] font-mono font-bold text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <Volume2 className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{t('header.tapToSyncAudio')}</span>
                </button>
              )}

              {/* BLOCK 2: Quick Modes Bento Grid 3x2 */}
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    setRightPanel(rightPanel === 'dsp' ? null : 'dsp');
                  }}
                  className={`relative h-16 px-2 rounded-xl border flex flex-col items-center justify-center gap-1.5 active:scale-[0.97] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                    rightPanel === 'dsp'
                      ? 'bg-[var(--accent)]/18 border-[var(--accent)] text-[var(--accent)] shadow-[var(--glow-shadow)]'
                      : 'bg-white/[0.04] border-white/[0.08] text-white/90 active:bg-white/[0.08]'
                  }`}
                >
                  <Sliders className="w-[18px] h-[18px] text-[var(--accent)] shrink-0" />
                  <span className="text-xs font-medium leading-none truncate max-w-full">
                    {t('header.tileDsp')}
                  </span>
                </button>

                {canUseEdgeMode && (
                  <button
                    type="button"
                    data-mobile-menu-edge-btn="true"
                    onClick={() => {
                      onClose();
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

                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    setCarModeOpen(true);
                  }}
                  className="relative h-16 px-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-white/90 active:bg-white/[0.08] active:scale-[0.97] flex flex-col items-center justify-center gap-1.5 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <Car className="w-[18px] h-[18px] text-[var(--accent)] shrink-0" />
                  <span className="text-xs font-medium leading-none truncate max-w-full">
                    {t('header.tileCar')}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onClose();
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

                <button
                  type="button"
                  onClick={() => {
                    onClose();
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

                <button
                  type="button"
                  onClick={() => {
                    onClose();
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

              {/* BLOCK 3: Customization & Settings */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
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
                  onClick={() => onChangeView('settings')}
                  className="h-11 px-3 rounded-xl bg-white/[0.04] border border-white/[0.08] active:bg-white/[0.08] active:scale-[0.98] flex items-center justify-between gap-2 text-xs font-medium text-white/90 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Settings className="w-4 h-4 text-[var(--accent)] shrink-0" />
                    <span className="truncate">{t('header.settingsLabel')}</span>
                  </span>
                  <ChevronRight className="w-4 h-4 text-white/65 shrink-0" />
                </button>
              </div>

              {/* BLOCK 4: Community & Support */}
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
                    onClick={onClose}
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
                  onClick={onClose}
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
                    onClose();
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
                    onClose();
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
            <MobileMenuSettingsView
              t={t}
              locale={locale}
              setLocale={setLocale}
              visualizerMode={visualizerMode}
              setVisualizerMode={setVisualizerMode}
              nodeDotClass={nodeDotClass}
              nodeStatusText={nodeStatusText}
              isCheckingUpdates={isCheckingUpdates}
              appVersionLabel={appVersionLabel}
              isAuthenticated={Boolean(authUser)}
              isNative={isNative}
              onBack={() => onChangeView('main')}
              onClose={onClose}
              onOpenScrobble={() => setScrobbleModalOpen(true)}
              onOpenNode={() => setNodeModalOpen(true)}
              onOpenGuide={() => setGuideModalOpen(true)}
              onOpenAuth={() => setAuthModalOpen(true)}
              onOpenInstall={onOpenInstallModal}
            />
          )}
        </div>
      </div>
    </div>
  );
};

export default MobileMenuSheet;
