'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  Laptop,
  Smartphone,
  Speaker,
  X,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Volume2,
  ArrowDownToLine,
  Radio,
} from 'lucide-react';
import { useMonolithStore, TrackItem } from '@/lib/store';
import audioEngine from '@/lib/audioEngine';
import {
  getLocalDeviceId,
  isDeviceOnline,
  RemoteDeviceDoc,
  RemoteDeviceTrack,
  sendRemoteCommand,
} from '@/lib/remoteConnect';
import { formatTime } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';
import { MonolitikHelpButton } from '@/components/onboarding/MonolitikHelpButton';
import { useClockTick } from '@/hooks/useClientEnv';

interface ConnectDevicesButtonProps {
  variant?: 'dock' | 'header';
}

function getDeviceIcon(platform: string) {
  if (platform === 'android' || platform === 'ios' || platform === 'mobile-web') {
    return Smartphone;
  }
  if (platform === 'desktop') return Laptop;
  return Speaker;
}

function canTakeOverTrack(track?: RemoteDeviceTrack | null): boolean {
  if (!track || !track.id) return false;
  if (track.source === 'local') return false;
  if (
    typeof track.streamUrl === 'string' &&
    track.streamUrl.trim().toLowerCase().startsWith('blob:')
  ) {
    return false;
  }
  return true;
}

function computeTakeOverPositionSec(device: RemoteDeviceDoc): number {
  const baseSec = Math.max(0, Number(device.currentTime) || 0);
  const elapsedSec =
    device.isPlaying && typeof device.updatedAt === 'number'
      ? Math.max(0, (Date.now() - device.updatedAt) / 1000)
      : 0;
  const duration = Math.max(0, Number(device.track?.duration) || 0);
  const extrapolated = baseSec + elapsedSec;
  return duration > 2 ? Math.min(duration - 1, extrapolated) : extrapolated;
}

function buildTakeOverTrackItem(track: RemoteDeviceTrack): TrackItem {
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album || '',
    genre: 'Electronic',
    bpm: (track as { bpm?: number }).bpm || 0,
    duration: track.duration || 0,
    mood: { x: 0.5, y: 0.5 },
    tags: [],
    coverSeed: Number(track.coverSeed) || 42,
    coverUrl: track.coverUrl,
    waveform: [],
    source: (track.source as TrackItem['source']) || 'youtube',
    streamUrl: track.streamUrl,
  };
}

export const ConnectDevicesDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { t } = useTranslation();
  const {
    authUser,
    connectDevices,
    remoteTargetDeviceId,
    setRemoteTargetDeviceId,
    playTrack,
    setIsPlaying,
    handoffCandidate,
    isPlaying,
    resumeFromHandoff,
    dismissHandoff,
  } = useMonolithStore(
    useShallow((s) => ({
      authUser: s.authUser,
      connectDevices: s.connectDevices,
      remoteTargetDeviceId: s.remoteTargetDeviceId,
      setRemoteTargetDeviceId: s.setRemoteTargetDeviceId,
      playTrack: s.playTrack,
      setIsPlaying: s.setIsPlaying,
      handoffCandidate: s.handoffCandidate,
      isPlaying: s.isPlaying,
      resumeFromHandoff: s.resumeFromHandoff,
      dismissHandoff: s.dismissHandoff,
    }))
  );

  const nowMs = useClockTick(Boolean(authUser), 15_000);
  const myDeviceId = getLocalDeviceId();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const onlineDevices = useMemo(() => {
    if (!nowMs || connectDevices.length === 0) return [];
    return connectDevices.filter((d) => isDeviceOnline(d, nowMs));
  }, [connectDevices, nowMs]);

  const handleStartRemote = (device: RemoteDeviceDoc) => {
    if (audioEngine.isPlaying) {
      audioEngine.pause();
      setIsPlaying(false);
    }
    setRemoteTargetDeviceId(device.id);
    onClose();
  };

  const handleTakeOver = async (device: RemoteDeviceDoc) => {
    if (!authUser || !canTakeOverTrack(device.track) || !device.track) return;
    await sendRemoteCommand(authUser.uid, device.id, { type: 'pause' });
    setRemoteTargetDeviceId(null);
    onClose();

    const targetTrack = buildTakeOverTrackItem(device.track);
    const resumeSec = computeTakeOverPositionSec(device);
    await playTrack(
      targetTrack,
      undefined,
      undefined,
      resumeSec > 2 ? { startAtSec: resumeSec } : undefined
    );
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      <div
        className="fixed inset-0 z-[72] flex items-end sm:items-center justify-center p-4 bg-black/70"
        onClick={onClose}
      >
        <motion.div
          initial={{ opacity: 0, y: 12, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 12, scale: 0.96 }}
          transition={{ duration: 0.16 }}
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-sm rounded-[var(--radius-lg)] glass-panel border border-[var(--border-active)] shadow-[var(--glow-shadow)] overflow-hidden"
        >
          <div className="px-4 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Laptop className="w-4 h-4 text-[var(--accent)] shrink-0" />
              <div className="min-w-0">
                <div className="font-display font-bold text-sm text-white truncate">
                  {t('connect.title')}
                </div>
                <div className="text-xs font-mono text-white/70 truncate">
                  {t('connect.onlineCount', { count: onlineDevices.length })}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <MonolitikHelpButton topicId="connect-handoff" />
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded text-white/70 hover:text-white hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                aria-label={t('common.close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="p-3 space-y-2 max-h-[65vh] overflow-y-auto">
            {handoffCandidate?.track?.id && !isPlaying && (
              <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-active)] bg-[var(--accent)]/12 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-mono font-bold text-[var(--accent)]">
                    {t('player.handoffTitle')}
                  </span>
                  <span className="text-xs font-mono text-white/70 tabular-nums">
                    {formatTime(handoffCandidate.positionSec)}
                  </span>
                </div>
                <div className="text-sm font-semibold text-white truncate">
                  {handoffCandidate.track.artist} - {handoffCandidate.track.title}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      resumeFromHandoff();
                    }}
                    className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>{t('player.handoffResume')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={dismissHandoff}
                    className="px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-white/[0.12] text-xs font-mono text-white/80 hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  >
                    {t('player.handoffDismiss')}
                  </button>
                </div>
              </div>
            )}

            {onlineDevices.length === 0 ? (
              <div className="py-6 text-center text-xs font-mono text-white/70">
                {t('connect.noOtherDevices')}
              </div>
            ) : (
              onlineDevices.map((dev) => {
                const Icon = getDeviceIcon(dev.platform);
                const isSelf = dev.id === myDeviceId;
                const isControlled = remoteTargetDeviceId === dev.id;
                return (
                  <div
                    key={dev.id}
                    className={`p-3 rounded-[var(--radius-md)] border transition-colors space-y-2.5 ${
                      isControlled
                        ? 'bg-[var(--accent)]/12 border-[var(--border-active)]'
                        : 'bg-black/40 border-[var(--border-subtle)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-[var(--radius-sm)] bg-white/[0.06] border border-[var(--border-subtle)] flex items-center justify-center shrink-0 relative">
                          <Icon className="w-4 h-4 text-[var(--accent)]" />
                          <span className="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-400 border border-black" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-sm font-bold text-white truncate">
                              {dev.name}
                            </span>
                            {isSelf && (
                              <span className="px-1.5 py-0.5 rounded text-xs font-mono uppercase bg-[var(--accent)]/15 text-[var(--accent)] border border-[var(--border-active)] shrink-0">
                                {t('connect.thisDevice')}
                              </span>
                            )}
                          </div>
                          <div className="text-xs font-mono text-white/70 truncate mt-0.5">
                            {dev.track
                              ? `${dev.isPlaying ? '▶ ' : '⏸ '}${dev.track.artist} - ${dev.track.title}`
                              : t('connect.idleStatus')}
                          </div>
                        </div>
                      </div>
                    </div>

                    {!isSelf && (
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            isControlled
                              ? setRemoteTargetDeviceId(null)
                              : handleStartRemote(dev)
                          }
                          className={`flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs font-mono font-semibold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                            isControlled
                              ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)]'
                              : 'bg-[var(--surface-2)] text-white/90 border-[var(--border-subtle)] hover:border-[var(--border-active)]'
                          }`}
                        >
                          <Radio className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">
                            {isControlled
                              ? t('connect.stopRemoteBtn')
                              : t('connect.controlRemoteBtn')}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleTakeOver(dev)}
                          disabled={!canTakeOverTrack(dev.track)}
                          className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] text-xs font-mono text-white/90 disabled:opacity-40 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        >
                          <ArrowDownToLine className="w-3.5 h-3.5 shrink-0 text-[var(--accent)]" />
                          <span className="truncate">{t('connect.takeOverBtn')}</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </motion.div>
      </div>
    </AnimatePresence>,
    document.body
  );
};

export const ConnectDevicesButton: React.FC<ConnectDevicesButtonProps> = ({
  variant = 'dock',
}) => {
  const { t } = useTranslation();
  const {
    authUser,
    connectDevices,
    remoteTargetDeviceId,
    setRemoteTargetDeviceId,
    promptAuthForAction,
    playTrack,
    setIsPlaying,
    handoffCandidate,
    isPlaying,
    resumeFromHandoff,
    dismissHandoff,
  } = useMonolithStore(
    useShallow((s) => ({
      authUser: s.authUser,
      connectDevices: s.connectDevices,
      remoteTargetDeviceId: s.remoteTargetDeviceId,
      setRemoteTargetDeviceId: s.setRemoteTargetDeviceId,
      promptAuthForAction: s.promptAuthForAction,
      playTrack: s.playTrack,
      setIsPlaying: s.setIsPlaying,
      handoffCandidate: s.handoffCandidate,
      isPlaying: s.isPlaying,
      resumeFromHandoff: s.resumeFromHandoff,
      dismissHandoff: s.dismissHandoff,
    }))
  );

  const [open, setOpen] = useState(false);
  const nowMs = useClockTick(Boolean(authUser), 15_000);
  const myDeviceId = getLocalDeviceId();

  useEffect(() => {
    const handleClose = () => setOpen(false);
    const handleOpen = () => {
      if (variant !== 'header') return;
      if (!authUser) {
        promptAuthForAction('auth.guestPromptConnect');
        return;
      }
      setOpen(true);
    };
    window.addEventListener('monolith-close-connect-modal', handleClose);
    window.addEventListener('monolith-open-connect-modal', handleOpen);
    return () => {
      window.removeEventListener('monolith-close-connect-modal', handleClose);
      window.removeEventListener('monolith-open-connect-modal', handleOpen);
    };
  }, [variant, authUser, promptAuthForAction]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const onlineDevices = useMemo(() => {
    if (!nowMs || connectDevices.length === 0) return [];
    return connectDevices.filter((d) => isDeviceOnline(d, nowMs));
  }, [connectDevices, nowMs]);

  const hasMultiDevices = onlineDevices.length >= 2;
  const isRemoteActive = Boolean(remoteTargetDeviceId);

  const handleOpenClick = () => {
    if (!authUser) {
      promptAuthForAction('auth.guestPromptConnect');
      return;
    }
    setOpen((v) => !v);
  };

  const handleStartRemote = (device: RemoteDeviceDoc) => {
    // Pause local audio so we act strictly as a remote controller
    if (audioEngine.isPlaying) {
      audioEngine.pause();
      setIsPlaying(false);
    }
    setRemoteTargetDeviceId(device.id);
    setOpen(false);
  };

  const handleTakeOver = async (device: RemoteDeviceDoc) => {
    if (!authUser || !canTakeOverTrack(device.track) || !device.track) return;
    // Pause the remote device first
    await sendRemoteCommand(authUser.uid, device.id, { type: 'pause' });
    setRemoteTargetDeviceId(null);
    setOpen(false);

    const targetTrack = buildTakeOverTrackItem(device.track);
    const resumeSec = computeTakeOverPositionSec(device);
    await playTrack(
      targetTrack,
      undefined,
      undefined,
      resumeSec > 2 ? { startAtSec: resumeSec } : undefined
    );
  };

  const modalContent =
    open && typeof document !== 'undefined'
      ? createPortal(
          <AnimatePresence>
            <div
              className="fixed inset-0 z-[72] flex items-end sm:items-center justify-center p-4 bg-black/70"
              onClick={() => setOpen(false)}
            >
              <motion.div
                initial={{ opacity: 0, y: 12, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 12, scale: 0.96 }}
                transition={{ duration: 0.16 }}
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-sm rounded-[var(--radius-lg)] glass-panel border border-[var(--border-active)] shadow-[var(--glow-shadow)] overflow-hidden"
              >
                <div className="px-4 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Laptop className="w-4 h-4 text-[var(--accent)] shrink-0" />
                    <div className="min-w-0">
                      <div className="font-display font-bold text-sm text-white truncate">
                        {t('connect.title')}
                      </div>
                      <div className="text-xs font-mono text-white/70 truncate">
                        {t('connect.onlineCount', { count: onlineDevices.length })}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <MonolitikHelpButton topicId="connect-handoff" />
                    <button
                      type="button"
                      onClick={() => setOpen(false)}
                      className="p-1.5 rounded text-white/70 hover:text-white hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      aria-label={t('common.close')}
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="p-3 space-y-2 max-h-[65vh] overflow-y-auto">
                  {/* Re-openable Handoff resume card (stays accessible after 12s auto-hide) */}
                  {handoffCandidate?.track?.id && !isPlaying && (
                    <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-active)] bg-[var(--accent)]/12 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-mono font-bold text-[var(--accent)]">
                          {t('player.handoffTitle')}
                        </span>
                        <span className="text-xs font-mono text-white/70 tabular-nums">
                          {formatTime(handoffCandidate.positionSec)}
                        </span>
                      </div>
                      <div className="text-sm font-semibold text-white truncate">
                        {handoffCandidate.track.artist} - {handoffCandidate.track.title}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setOpen(false);
                            resumeFromHandoff();
                          }}
                          className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          <span>{t('player.handoffResume')}</span>
                        </button>
                        <button
                          type="button"
                          onClick={dismissHandoff}
                          className="px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-white/[0.12] text-xs font-mono text-white/80 hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        >
                          {t('player.handoffDismiss')}
                        </button>
                      </div>
                    </div>
                  )}

                  {onlineDevices.length === 0 ? (
                    <div className="py-6 text-center text-xs font-mono text-white/70">
                      {t('connect.noOtherDevices')}
                    </div>
                  ) : (
                    onlineDevices.map((dev) => {
                      const Icon = getDeviceIcon(dev.platform);
                      const isSelf = dev.id === myDeviceId;
                      const isControlled = remoteTargetDeviceId === dev.id;
                      return (
                        <div
                          key={dev.id}
                          className={`p-3 rounded-[var(--radius-md)] border transition-colors space-y-2.5 ${
                            isControlled
                              ? 'bg-[var(--accent)]/12 border-[var(--border-active)]'
                              : 'bg-black/40 border-[var(--border-subtle)]'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div className="w-8 h-8 rounded-[var(--radius-sm)] bg-white/[0.06] border border-[var(--border-subtle)] flex items-center justify-center shrink-0 relative">
                                <Icon className="w-4 h-4 text-[var(--accent)]" />
                                <span className="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-400 border border-black" />
                              </div>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="text-sm font-bold text-white truncate">
                                    {dev.name}
                                  </span>
                                  {isSelf && (
                                    <span className="px-1.5 py-0.5 rounded text-xs font-mono uppercase bg-[var(--accent)]/15 text-[var(--accent)] border border-[var(--border-active)] shrink-0">
                                      {t('connect.thisDevice')}
                                    </span>
                                  )}
                                </div>
                                <div className="text-xs font-mono text-white/70 truncate mt-0.5">
                                  {dev.track
                                    ? `${dev.isPlaying ? '▶ ' : '⏸ '}${dev.track.artist} - ${
                                        dev.track.title
                                      }`
                                    : t('connect.idleStatus')}
                                </div>
                              </div>
                            </div>
                          </div>

                          {!isSelf && (
                            <div className="grid grid-cols-2 gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  isControlled
                                    ? setRemoteTargetDeviceId(null)
                                    : handleStartRemote(dev)
                                }
                                className={`flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs font-mono font-semibold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                                  isControlled
                                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)]'
                                    : 'bg-[var(--surface-2)] text-white/90 border-[var(--border-subtle)] hover:border-[var(--border-active)]'
                                }`}
                              >
                                <Radio className="w-3.5 h-3.5 shrink-0" />
                                <span className="truncate">
                                  {isControlled
                                    ? t('connect.stopRemoteBtn')
                                    : t('connect.controlRemoteBtn')}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleTakeOver(dev)}
                                disabled={!canTakeOverTrack(dev.track)}
                                className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] text-xs font-mono text-white/90 disabled:opacity-40 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                              >
                                <ArrowDownToLine className="w-3.5 h-3.5 shrink-0 text-[var(--accent)]" />
                                <span className="truncate">{t('connect.takeOverBtn')}</span>
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </motion.div>
            </div>
          </AnimatePresence>,
          document.body
        )
      : null;

  const hasHandoffAvailable = Boolean(handoffCandidate?.track?.id && !isPlaying);

  return (
    <>
      {authUser && (
        <button
          type="button"
          onClick={handleOpenClick}
          title={t('connect.title')}
          aria-label={t('connect.title')}
          className={
            variant === 'header'
              ? `md:hidden relative h-9 w-9 flex items-center justify-center rounded-[var(--radius-md)] border transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                  isRemoteActive
                    ? 'bg-[var(--accent)]/20 border-[var(--border-active)] text-[var(--accent)]'
                    : 'bg-white/[0.05] hover:bg-white/[0.1] border-white/[0.1] text-white/85 hover:text-white'
                }`
              : `relative p-1.5 rounded-[var(--radius-sm)] transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                  isRemoteActive
                    ? 'bg-[var(--accent)]/20 text-[var(--accent)] border border-[var(--border-active)]'
                    : 'text-white/70 hover:text-white hover:bg-white/[0.06]'
                }`
          }
        >
          <Laptop className="w-4 h-4" />
          {(hasMultiDevices || hasHandoffAvailable) && (
            <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.95)]" />
          )}
        </button>
      )}
      {modalContent}
    </>
  );
};

/**
 * Compact Remote Control Bar displayed when the user is remotely controlling another device.
 */
export const RemoteControlBar: React.FC = () => {
  const { t } = useTranslation();
  const {
    authUser,
    connectDevices,
    remoteTargetDeviceId,
    setRemoteTargetDeviceId,
    playTrack,
  } = useMonolithStore(
    useShallow((s) => ({
      authUser: s.authUser,
      connectDevices: s.connectDevices,
      remoteTargetDeviceId: s.remoteTargetDeviceId,
      setRemoteTargetDeviceId: s.setRemoteTargetDeviceId,
      playTrack: s.playTrack,
    }))
  );

  const presenceNowMs = useClockTick(Boolean(remoteTargetDeviceId), 10_000);
  const [draftSeek, setDraftSeek] = useState<{ key: string; value: number } | null>(null);
  const [draftVol, setDraftVol] = useState<{ key: string; value: number } | null>(null);

  const isDraggingSeekRef = useRef(false);
  const isDraggingVolRef = useRef(false);
  const seekCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const volCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const targetDevice = useMemo(
    () => connectDevices.find((d) => d.id === remoteTargetDeviceId) || null,
    [connectDevices, remoteTargetDeviceId]
  );

  const deviceTrackKey = `${targetDevice?.id || ''}:${targetDevice?.track?.id || ''}`;
  const draftSeekSec = draftSeek?.key === deviceTrackKey ? draftSeek.value : null;
  const draftVolume = draftVol?.key === deviceTrackKey ? draftVol.value : null;
  const setDraftSeekSec = (val: number | null) =>
    setDraftSeek(val === null ? null : { key: deviceTrackKey, value: val });
  const setDraftVolume = (val: number | null) =>
    setDraftVol(val === null ? null : { key: deviceTrackKey, value: val });

  const isTargetOnline = Boolean(targetDevice && isDeviceOnline(targetDevice, presenceNowMs));

  // Automatically dismiss remote control bar if the target device goes offline or disappears
  useEffect(() => {
    if (!remoteTargetDeviceId) return;
    if ((targetDevice && !isTargetOnline) || (!targetDevice && connectDevices.length > 0)) {
      setRemoteTargetDeviceId(null);
    }
  }, [remoteTargetDeviceId, targetDevice, isTargetOnline, connectDevices.length, setRemoteTargetDeviceId]);

  // Reset drag refs when target device or track changes
  useEffect(() => {
    isDraggingSeekRef.current = false;
    isDraggingVolRef.current = false;
  }, [targetDevice?.id, targetDevice?.track?.id]);

  useEffect(() => {
    return () => {
      if (seekCommitTimerRef.current) clearTimeout(seekCommitTimerRef.current);
      if (volCommitTimerRef.current) clearTimeout(volCommitTimerRef.current);
    };
  }, []);

  const send = useCallback(
    (type: Parameters<typeof sendRemoteCommand>[2]['type'], value?: number) => {
      if (!authUser || !targetDevice) return;
      void sendRemoteCommand(authUser.uid, targetDevice.id, { type, value });
    },
    [authUser, targetDevice]
  );

  if (!authUser || !remoteTargetDeviceId || !targetDevice || !isTargetOnline) return null;

  const duration = targetDevice.track?.duration || 0;
  const currentSec = Math.min(duration || targetDevice.currentTime, targetDevice.currentTime || 0);
  const displayedSeekSec = draftSeekSec !== null ? draftSeekSec : currentSec;
  const displayedVolume = draftVolume !== null ? draftVolume : targetDevice.volume;

  const commitSeek = (valueOverride?: number) => {
    isDraggingSeekRef.current = false;
    if (seekCommitTimerRef.current) {
      clearTimeout(seekCommitTimerRef.current);
      seekCommitTimerRef.current = null;
    }
    const nextVal = valueOverride ?? draftSeekSec;
    if (nextVal !== null) {
      send('seek', nextVal);
      setDraftSeekSec(null);
    }
  };

  const commitVolume = (valueOverride?: number) => {
    isDraggingVolRef.current = false;
    if (volCommitTimerRef.current) {
      clearTimeout(volCommitTimerRef.current);
      volCommitTimerRef.current = null;
    }
    const nextVal = valueOverride ?? draftVolume;
    if (nextVal !== null) {
      send('volume', nextVal);
      setDraftVolume(null);
    }
  };

  const handleTakeOver = async () => {
    if (!canTakeOverTrack(targetDevice.track) || !targetDevice.track) return;
    await sendRemoteCommand(authUser.uid, targetDevice.id, { type: 'pause' });
    setRemoteTargetDeviceId(null);
    const targetTrack = buildTakeOverTrackItem(targetDevice.track);
    const resumeSec = computeTakeOverPositionSec(targetDevice);
    await playTrack(
      targetTrack,
      undefined,
      undefined,
      resumeSec > 2 ? { startAtSec: resumeSec } : undefined
    );
  };

  return (
    <div className="fixed bottom-[126px] md:bottom-[92px] left-1/2 -translate-x-1/2 z-40 w-[calc(100%-1.5rem)] max-w-xl rounded-[var(--radius-lg)] glass-panel border border-[var(--border-active)] shadow-[var(--glow-shadow)] px-3.5 py-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-mono uppercase tracking-wider text-[var(--accent)] truncate">
              {t('connect.remoteBannerTitle', { device: targetDevice.name })}
            </div>
            <div className="text-sm font-semibold text-white truncate">
              {targetDevice.track
                ? `${targetDevice.track.artist} - ${targetDevice.track.title}`
                : t('connect.idleStatus')}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {canTakeOverTrack(targetDevice.track) && (
            <button
              type="button"
              onClick={() => void handleTakeOver()}
              className="px-2.5 py-1 rounded-[var(--radius-sm)] bg-white/[0.08] hover:bg-white/[0.15] text-xs font-mono text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            >
              {t('connect.takeOverBtn')}
            </button>
          )}
          <button
            type="button"
            onClick={() => setRemoteTargetDeviceId(null)}
            className="p-1.5 rounded text-white/70 hover:text-white hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            aria-label={t('common.close')}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Transport + Seek + Volume */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => send('prev')}
            className="p-1.5 rounded text-white/80 hover:text-white hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            aria-label={t('player.previous')}
          >
            <SkipBack className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => send(targetDevice.isPlaying ? 'pause' : 'play')}
            className="w-8 h-8 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shadow-[var(--glow-shadow)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            aria-label={targetDevice.isPlaying ? t('player.pause') : t('player.play')}
          >
            {targetDevice.isPlaying ? (
              <Pause className="w-3.5 h-3.5 fill-current" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
            )}
          </button>
          <button
            type="button"
            onClick={() => send('next')}
            className="p-1.5 rounded text-white/80 hover:text-white hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            aria-label={t('player.next')}
          >
            <SkipForward className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Remote Seek */}
        <div className="flex items-center gap-2 flex-1 min-w-[140px]">
          <span className="text-xs font-mono text-white/70 tabular-nums">
            {formatTime(displayedSeekSec)}
          </span>
          <input
            type="range"
            min={0}
            max={Math.max(1, duration)}
            step={1}
            value={Math.round(displayedSeekSec)}
            onPointerDown={() => {
              isDraggingSeekRef.current = true;
            }}
            onChange={(e) => {
              const nextSec = Number(e.target.value);
              setDraftSeekSec(nextSec);
              if (!isDraggingSeekRef.current) {
                if (seekCommitTimerRef.current) clearTimeout(seekCommitTimerRef.current);
                seekCommitTimerRef.current = setTimeout(() => {
                  seekCommitTimerRef.current = null;
                  send('seek', nextSec);
                  setDraftSeekSec(null);
                }, 250);
              }
            }}
            onPointerUp={(e) => commitSeek(Number(e.currentTarget.value))}
            onPointerCancel={() => commitSeek()}
            onTouchEnd={(e) => commitSeek(Number(e.currentTarget.value))}
            onBlur={() => {
              if (isDraggingSeekRef.current) commitSeek();
            }}
            className="flex-1 accent-[var(--accent)]"
          />
          <span className="text-xs font-mono text-white/70 tabular-nums">
            {formatTime(duration)}
          </span>
        </div>

        {/* Remote Volume */}
        <div className="flex items-center gap-1.5">
          <Volume2 className="w-3.5 h-3.5 text-white/75 shrink-0" />
          <input
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={displayedVolume}
            onPointerDown={() => {
              isDraggingVolRef.current = true;
            }}
            onChange={(e) => {
              const nextVol = Number(e.target.value);
              setDraftVolume(nextVol);
              if (!isDraggingVolRef.current) {
                if (volCommitTimerRef.current) clearTimeout(volCommitTimerRef.current);
                volCommitTimerRef.current = setTimeout(() => {
                  volCommitTimerRef.current = null;
                  send('volume', nextVol);
                  setDraftVolume(null);
                }, 250);
              }
            }}
            onPointerUp={(e) => commitVolume(Number(e.currentTarget.value))}
            onPointerCancel={() => commitVolume()}
            onTouchEnd={(e) => commitVolume(Number(e.currentTarget.value))}
            onBlur={() => {
              if (isDraggingVolRef.current) commitVolume();
            }}
            className="w-16 accent-[var(--accent)]"
          />
        </div>
      </div>
    </div>
  );
};
