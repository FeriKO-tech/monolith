'use client';

import React, { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { useShallow } from 'zustand/react/shallow';
import { Laptop } from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import { useTranslation } from '@/lib/i18n';
import { useClockTick } from '@/hooks/useClientEnv';

const ONLINE_WINDOW_MS = 60_000;

const ConnectDevicesDialog = dynamic(
  () => import('./ConnectDevicesPopover').then((m) => m.ConnectDevicesDialog),
  { ssr: false }
);

interface ConnectDevicesButtonProps {
  variant?: 'dock' | 'header';
}

export const ConnectDevicesButton: React.FC<ConnectDevicesButtonProps> = ({
  variant = 'dock',
}) => {
  const { t } = useTranslation();
  const {
    authUser,
    connectDevices,
    remoteTargetDeviceId,
    promptAuthForAction,
    handoffCandidate,
    isPlaying,
  } = useMonolithStore(
    useShallow((s) => ({
      authUser: s.authUser,
      connectDevices: s.connectDevices,
      remoteTargetDeviceId: s.remoteTargetDeviceId,
      promptAuthForAction: s.promptAuthForAction,
      handoffCandidate: s.handoffCandidate,
      isPlaying: s.isPlaying,
    }))
  );

  const [open, setOpen] = useState(false);
  const nowMs = useClockTick(Boolean(authUser), 15_000);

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

  const onlineDevicesCount = useMemo(() => {
    if (!nowMs || connectDevices.length === 0) return 0;
    return connectDevices.filter(
      (d) => typeof d.updatedAt === 'number' && nowMs - d.updatedAt <= ONLINE_WINDOW_MS
    ).length;
  }, [connectDevices, nowMs]);

  const hasMultiDevices = onlineDevicesCount >= 2;
  const isRemoteActive = Boolean(remoteTargetDeviceId);
  const hasHandoffAvailable = Boolean(handoffCandidate?.track?.id && !isPlaying);

  const handleOpenClick = () => {
    if (!authUser) {
      promptAuthForAction('auth.guestPromptConnect');
      return;
    }
    setOpen((v) => !v);
  };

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
              ? `md:hidden relative min-h-[44px] min-w-[44px] h-11 w-11 flex items-center justify-center rounded-[var(--radius-md)] border transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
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
      {open && <ConnectDevicesDialog onClose={() => setOpen(false)} />}
    </>
  );
};
