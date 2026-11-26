'use client';

import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Laptop, Play, X } from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import { formatTime } from '@/lib/utils';

export const HandoffBanner: React.FC = () => {
  const {
    handoffCandidate,
    isPlaying,
    isTheaterMode,
    resumeFromHandoff,
    dismissHandoff,
  } = useMonolithStore();

  const visible = Boolean(handoffCandidate?.track?.id && !isPlaying && !isTheaterMode);

  return (
    <AnimatePresence>
      {visible && handoffCandidate && (
        <motion.div
          initial={{ opacity: 0, y: 14, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 10, scale: 0.96 }}
          transition={{ duration: 0.22 }}
          className="fixed md:absolute bottom-[calc(7.6rem+env(safe-area-inset-bottom))] md:bottom-25 left-1/2 -translate-x-1/2 z-30 w-[calc(100%-1.25rem)] max-w-xl"
        >
          <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-[var(--radius-lg)] bg-[var(--bg-surface)]/95 backdrop-blur-[var(--glass-blur)] border border-[var(--border-active)] shadow-[var(--glow-shadow)]">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <div className="w-8 h-8 rounded-[var(--radius-sm)] bg-[var(--accent)]/15 border border-[var(--border-active)] flex items-center justify-center text-[var(--accent)] shrink-0">
                <Laptop className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--accent)] truncate">
                  Continue on this device • {handoffCandidate.deviceLabel}
                </div>
                <div className="text-xs font-semibold text-white truncate">
                  {handoffCandidate.track.artist} — {handoffCandidate.track.title}{' '}
                  <span className="font-mono text-[11px] text-white/55">
                    ({formatTime(handoffCandidate.positionSec)})
                  </span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => resumeFromHandoff()}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)]"
              >
                <Play className="w-3 h-3 fill-current" />
                <span>Resume</span>
              </button>
              <button
                type="button"
                onClick={dismissHandoff}
                className="p-1.5 rounded-[var(--radius-sm)] text-white/45 hover:text-white hover:bg-white/[0.08] transition-colors"
                aria-label="Dismiss handoff suggestion"
                title="Dismiss"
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
