'use client';

import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import { Laptop, Play, X } from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import { formatTime } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';

const HANDOFF_AUTO_HIDE_MS = 12_000;

export const HandoffBanner: React.FC = () => {
  const { t } = useTranslation();
  const {
    handoffCandidate,
    currentTrackId,
    isPlaying,
    isTheaterMode,
    resumeFromHandoff,
    dismissHandoff,
  } = useMonolithStore(
    useShallow((s) => ({
      handoffCandidate: s.handoffCandidate,
      currentTrackId: s.currentTrack?.id ?? null,
      isPlaying: s.isPlaying,
      isTheaterMode: s.isTheaterMode,
      resumeFromHandoff: s.resumeFromHandoff,
      dismissHandoff: s.dismissHandoff,
    }))
  );

  const [autoHidden, setAutoHidden] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const candidateKey = handoffCandidate?.track?.id
    ? `${handoffCandidate.track.id}:${handoffCandidate.updatedAt}`
    : '';
  const lastCandidateKeyRef = useRef<string>('');

  // Reset local auto-hide whenever a fresh handoff candidate arrives
  useEffect(() => {
    if (candidateKey && candidateKey !== lastCandidateKeyRef.current) {
      lastCandidateKeyRef.current = candidateKey;
      setAutoHidden(false);
    } else if (!candidateKey) {
      lastCandidateKeyRef.current = '';
      setAutoHidden(false);
    }
  }, [candidateKey]);

  const baseVisible = Boolean(handoffCandidate?.track?.id && !isPlaying && !isTheaterMode);

  // Auto-hide the floating toast after 12s while keeping handoffCandidate in Connect Devices
  useEffect(() => {
    if (!baseVisible || autoHidden || isPaused) return;
    const timer = window.setTimeout(() => {
      setAutoHidden(true);
    }, HANDOFF_AUTO_HIDE_MS);
    return () => window.clearTimeout(timer);
  }, [baseVisible, autoHidden, isPaused, candidateKey]);

  const visible = baseVisible && !autoHidden;

  // Dock cleanly right above the mobile mini-player (or above MobileNav when idle)
  const positionClass = currentTrackId
    ? 'bottom-[calc(8.1rem+env(safe-area-inset-bottom))] md:bottom-24'
    : 'bottom-[calc(4.35rem+env(safe-area-inset-bottom))] md:bottom-5';

  return (
    <AnimatePresence>
      {visible && handoffCandidate && (
        <motion.div
          role="status"
          data-handoff-banner="true"
          initial={{ opacity: 0, y: 10, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 8, scale: 0.97 }}
          transition={{ duration: 0.18 }}
          onMouseEnter={() => setIsPaused(true)}
          onMouseLeave={() => setIsPaused(false)}
          onFocus={() => setIsPaused(true)}
          onBlur={() => setIsPaused(false)}
          className={`fixed md:absolute ${positionClass} left-1/2 -translate-x-1/2 z-[39] w-[calc(100%-1rem)] max-w-lg`}
        >
          <div className="flex items-center justify-between gap-2 px-2.5 sm:px-3 py-1.5 rounded-[var(--radius-md)] bg-[#12121a]/[0.96] backdrop-blur-md border border-[var(--border-active)] shadow-xl">
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <div className="w-7 h-7 rounded-[var(--radius-sm)] bg-[var(--accent)]/15 border border-[var(--border-active)] flex items-center justify-center text-[var(--accent)] shrink-0">
                <Laptop className="w-3.5 h-3.5" />
              </div>
              <div className="min-w-0 flex-1 flex items-center gap-1.5 text-xs">
                <span className="hidden sm:inline font-mono font-semibold text-[var(--accent)] whitespace-nowrap shrink-0">
                  {t('player.handoffTitle')}:
                </span>
                <span className="font-semibold text-white truncate">
                  {handoffCandidate.track.artist} - {handoffCandidate.track.title}
                </span>
                <span className="font-mono text-xs text-white/70 shrink-0 tabular-nums">
                  {formatTime(handoffCandidate.positionSec)}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => resumeFromHandoff()}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)] whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <Play className="w-3 h-3 fill-current" />
                <span>{t('player.handoffResume')}</span>
              </button>
              <button
                type="button"
                onClick={dismissHandoff}
                className="p-1.5 rounded-[var(--radius-sm)] text-white/70 hover:text-white hover:bg-white/[0.08] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                aria-label={t('player.handoffDismiss')}
                title={t('player.handoffDismiss')}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default HandoffBanner;
