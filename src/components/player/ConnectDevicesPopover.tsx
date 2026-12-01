'use client';

import React, { useEffect, useMemo, useState } from 'react';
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
  sendRemoteCommand,
} from '@/lib/remoteConnect';
import { formatTime } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';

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
    setCurrentTime,
  } = useMonolithStore(
    useShallow((s) => ({
      authUser: s.authUser,
      connectDevices: s.connectDevices,
      remoteTargetDeviceId: s.remoteTargetDeviceId,
      setRemoteTargetDeviceId: s.setRemoteTargetDeviceId,
      promptAuthForAction: s.promptAuthForAction,
      playTrack: s.playTrack,
      setIsPlaying: s.setIsPlaying,
      setCurrentTime: s.setCurrentTime,
    }))
  );

  const [open, setOpen] = useState(false);
  const [nowMs, setNowMs] = useState<number>(0);
  const myDeviceId = getLocalDeviceId();

  useEffect(() => {
    if (!authUser) {
      setNowMs(0);
      return;
    }
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [authUser, connectDevices.length]);

  const onlineDevices = useMemo(() => {
    if (!nowMs || connectDevices.length === 0) return [];
    return connectDevices.filter((d) => isDeviceOnline(d, nowMs));
  }, [connectDevices, nowMs]);

  const hasMultiDevices = onlineDevices.length >= 2;
  const isRemoteActive = Boolean(remoteTargetDeviceId);

  const handleOpenClick = () => {
    if (!authUser) {
      promptAuthForAction('auth.guestPromptDefault');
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
    if (!authUser) return;
    // Pause the remote device first
    await sendRemoteCommand(authUser.uid, device.id, { type: 'pause' });
    setRemoteTargetDeviceId(null);
    setOpen(false);

    if (device.track && device.track.id) {
      const targetTrack: TrackItem = {
        id: device.track.id,
        title: device.track.title,
        artist: device.track.artist,
        album: device.track.album || '',
        genre: 'Electronic',
        bpm: (device.track as { bpm?: number }).bpm || 0,
        duration: device.track.duration || 0,
        mood: { x: 0.5, y: 0.5 },
        tags: [],
        coverSeed: Number(device.track.coverSeed) || 42,
        coverUrl: device.track.coverUrl,
        waveform: [],
        source: (device.track.source as TrackItem['source']) || 'youtube',
        streamUrl: device.track.streamUrl,
      };
      const resumeSec = Math.max(0, device.currentTime || 0);
      await playTrack(targetTrack);
      if (resumeSec > 2) {
        setTimeout(() => {
          audioEngine.seek(resumeSec);
          setCurrentTime(resumeSec);
        }, 650);
      }
    }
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
                      <div className="text-[10px] font-mono text-white/45 truncate">
                        {t('connect.onlineCount', { count: onlineDevices.length })}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    className="p-1 rounded text-white/45 hover:text-white hover:bg-white/[0.08]"
                    aria-label={t('common.close')}
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="p-3 space-y-2 max-h-[65vh] overflow-y-auto">
                  {onlineDevices.length === 0 ? (
                    <div className="py-6 text-center text-xs font-mono text-white/45">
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
                                  <span className="text-xs font-bold text-white truncate">
                                    {dev.name}
                                  </span>
                                  {isSelf && (
                                    <span className="px-1.5 py-0.5 rounded text-[9px] font-mono uppercase bg-[var(--accent)]/15 text-[var(--accent)] border border-[var(--border-active)] shrink-0">
                                      {t('connect.thisDevice')}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] font-mono text-white/50 truncate mt-0.5">
                                  {dev.track
                                    ? `${dev.isPlaying ? '▶ ' : '⏸ '}${dev.track.artist} — ${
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
                                className={`flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-[11px] font-mono font-semibold border transition-colors ${
                                  isControlled
                                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)]'
                                    : 'bg-[var(--surface-2)] text-white/85 border-[var(--border-subtle)] hover:border-[var(--border-active)]'
                                }`}
                              >
                                <Radio className="w-3 h-3 shrink-0" />
                                <span className="truncate">
                                  {isControlled
                                    ? t('connect.stopRemoteBtn')
                                    : t('connect.controlRemoteBtn')}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleTakeOver(dev)}
                                disabled={!dev.track}
                                className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] text-[11px] font-mono text-white/85 disabled:opacity-40 transition-colors"
                              >
                                <ArrowDownToLine className="w-3 h-3 shrink-0 text-[var(--accent)]" />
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

  return (
    <>
      <button
        type="button"
        onClick={handleOpenClick}
        title={t('connect.title')}
        aria-label={t('connect.title')}
        className={
          variant === 'header'
            ? `md:hidden relative h-9 w-9 flex items-center justify-center rounded-[var(--radius-md)] border transition-colors shrink-0 ${
                isRemoteActive
                  ? 'bg-[var(--accent)]/20 border-[var(--border-active)] text-[var(--accent)]'
                  : 'bg-white/[0.05] hover:bg-white/[0.1] border-white/[0.1] text-white/80 hover:text-white'
              }`
            : `relative p-1.5 rounded-[var(--radius-sm)] transition-colors shrink-0 ${
                isRemoteActive
                  ? 'bg-[var(--accent)]/20 text-[var(--accent)] border border-[var(--border-active)]'
                  : 'text-white/55 hover:text-white hover:bg-white/[0.06]'
              }`
        }
      >
        <Laptop className="w-4 h-4" />
        {hasMultiDevices && (
          <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.95)]" />
        )}
      </button>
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
    setCurrentTime,
  } = useMonolithStore(
    useShallow((s) => ({
      authUser: s.authUser,
      connectDevices: s.connectDevices,
      remoteTargetDeviceId: s.remoteTargetDeviceId,
      setRemoteTargetDeviceId: s.setRemoteTargetDeviceId,
      playTrack: s.playTrack,
      setCurrentTime: s.setCurrentTime,
    }))
  );

  const targetDevice = useMemo(
    () => connectDevices.find((d) => d.id === remoteTargetDeviceId) || null,
    [connectDevices, remoteTargetDeviceId]
  );

  if (!authUser || !remoteTargetDeviceId || !targetDevice) return null;

  const duration = targetDevice.track?.duration || 0;
  const currentSec = Math.min(duration || targetDevice.currentTime, targetDevice.currentTime || 0);

  const send = (type: Parameters<typeof sendRemoteCommand>[2]['type'], value?: number) => {
    void sendRemoteCommand(authUser.uid, targetDevice.id, { type, value });
  };

  const handleTakeOver = async () => {
    await sendRemoteCommand(authUser.uid, targetDevice.id, { type: 'pause' });
    setRemoteTargetDeviceId(null);
    if (targetDevice.track?.id) {
      const targetTrack: TrackItem = {
        id: targetDevice.track.id,
        title: targetDevice.track.title,
        artist: targetDevice.track.artist,
        album: targetDevice.track.album || '',
        genre: 'Electronic',
        bpm: (targetDevice.track as { bpm?: number }).bpm || 0,
        duration: targetDevice.track.duration || 0,
        mood: { x: 0.5, y: 0.5 },
        tags: [],
        coverSeed: Number(targetDevice.track.coverSeed) || 42,
        coverUrl: targetDevice.track.coverUrl,
        waveform: [],
        source: (targetDevice.track.source as TrackItem['source']) || 'youtube',
        streamUrl: targetDevice.track.streamUrl,
      };
      const resumeSec = Math.max(0, targetDevice.currentTime || 0);
      await playTrack(targetTrack);
      if (resumeSec > 2) {
        setTimeout(() => {
          audioEngine.seek(resumeSec);
          setCurrentTime(resumeSec);
        }, 650);
      }
    }
  };

  return (
    <div className="fixed bottom-[126px] md:bottom-[92px] left-1/2 -translate-x-1/2 z-40 w-[calc(100%-1.5rem)] max-w-xl rounded-[var(--radius-lg)] glass-panel border border-[var(--border-active)] shadow-[var(--glow-shadow)] px-3.5 py-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
          <div className="min-w-0">
            <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--accent)] truncate">
              {t('connect.remoteBannerTitle', { device: targetDevice.name })}
            </div>
            <div className="text-xs font-semibold text-white truncate">
              {targetDevice.track
                ? `${targetDevice.track.artist} — ${targetDevice.track.title}`
                : t('connect.idleStatus')}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {targetDevice.track && (
            <button
              type="button"
              onClick={() => void handleTakeOver()}
              className="px-2 py-1 rounded-[var(--radius-sm)] bg-white/[0.08] hover:bg-white/[0.15] text-[10px] font-mono text-white transition-colors"
            >
              {t('connect.takeOverBtn')}
            </button>
          )}
          <button
            type="button"
            onClick={() => setRemoteTargetDeviceId(null)}
            className="p-1 rounded text-white/50 hover:text-white hover:bg-white/[0.08]"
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
            className="p-1.5 rounded text-white/75 hover:text-white hover:bg-white/[0.08]"
            aria-label={t('player.previous')}
          >
            <SkipBack className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => send(targetDevice.isPlaying ? 'pause' : 'play')}
            className="w-7 h-7 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shadow-[var(--glow-shadow)]"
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
            className="p-1.5 rounded text-white/75 hover:text-white hover:bg-white/[0.08]"
            aria-label={t('player.next')}
          >
            <SkipForward className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Remote Seek */}
        <div className="flex items-center gap-2 flex-1 min-w-[140px]">
          <span className="text-[10px] font-mono text-white/50 tabular-nums">
            {formatTime(currentSec)}
          </span>
          <input
            type="range"
            min={0}
            max={Math.max(1, duration)}
            step={1}
            value={Math.round(currentSec)}
            onChange={(e) => send('seek', Number(e.target.value))}
            className="flex-1 accent-[var(--accent)]"
          />
          <span className="text-[10px] font-mono text-white/50 tabular-nums">
            {formatTime(duration)}
          </span>
        </div>

        {/* Remote Volume */}
        <div className="flex items-center gap-1.5">
          <Volume2 className="w-3.5 h-3.5 text-white/55 shrink-0" />
          <input
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={targetDevice.volume}
            onChange={(e) => send('volume', Number(e.target.value))}
            className="w-16 accent-[var(--accent)]"
          />
        </div>
      </div>
    </div>
  );
};
