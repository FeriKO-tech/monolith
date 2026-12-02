'use client';

import React, { useEffect } from 'react';
import { WifiOff, RotateCcw, HardDriveDownload } from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import { t } from '@/lib/i18n';

export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('[MONOLITH RootError]', error);
  }, [error]);

  const locale = useMonolithStore((s) => s.locale);

  const handleGoOffline = () => {
    try {
      const store = useMonolithStore.getState();
      store.setLibraryFilterTab('offline');
      store.setActivePage('library');
    } catch {}
    reset();
  };

  return (
    <div className="min-h-screen w-screen bg-[#09090d] text-white flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-[var(--radius-lg)] bg-[#0b0c12] border border-[var(--border-active)] p-6 space-y-4 shadow-2xl">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-full bg-amber-500/15 border border-amber-400/35 flex items-center justify-center text-amber-300 shrink-0">
            <WifiOff className="w-4 h-4" />
          </div>
          <div className="min-w-0 space-y-1">
            <h2 className="font-display font-bold text-sm text-white">
              {t(locale, 'entity.chunkLoadOfflineTitle')}
            </h2>
            <p className="text-xs text-white/60 leading-relaxed">
              {t(locale, 'entity.chunkLoadOfflineDesc')}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleGoOffline}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 transition-opacity shadow-[var(--glow-shadow)]"
          >
            <HardDriveDownload className="w-3.5 h-3.5 shrink-0" />
            <span>{t(locale, 'entity.goToOfflineTracksBtn')}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (typeof window !== 'undefined') {
                window.location.reload();
              } else {
                reset();
              }
            }}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] text-white font-semibold text-xs transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" />
            <span>{t(locale, 'entity.reloadPageBtn')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
