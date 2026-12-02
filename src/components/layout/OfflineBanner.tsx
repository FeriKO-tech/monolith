'use client';

import React, { useMemo } from 'react';
import { WifiOff, HardDriveDownload, ArrowRight } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useMonolithStore } from '@/lib/store';
import { useTranslation } from '@/lib/i18n';

export const OfflineBanner: React.FC = () => {
  const { t } = useTranslation();
  const {
    isOnline,
    offlineTrackIds,
    autoOfflineIds,
    library,
    activePage,
    libraryFilterTab,
    setActivePage,
    setLibraryFilterTab,
  } = useMonolithStore(
    useShallow((s) => ({
      isOnline: s.isOnline,
      offlineTrackIds: s.offlineTrackIds,
      autoOfflineIds: s.autoOfflineIds,
      library: s.library,
      activePage: s.activePage,
      libraryFilterTab: s.libraryFilterTab,
      setActivePage: s.setActivePage,
      setLibraryFilterTab: s.setLibraryFilterTab,
    }))
  );

  const availableCount = useMemo(() => {
    const idSet = new Set<string>([...offlineTrackIds, ...autoOfflineIds]);
    for (const tr of library) {
      if (tr.isLocal || tr.source === 'local' || tr.hasStoredAudio || Boolean(tr.buffer)) {
        idSet.add(tr.id);
      }
    }
    return idSet.size;
  }, [offlineTrackIds, autoOfflineIds, library]);

  if (isOnline) return null;

  const alreadyViewingOffline = activePage === 'library' && libraryFilterTab === 'offline';

  return (
    <div
      role="status"
      aria-live="polite"
      className="shrink-0 z-20 px-3 sm:px-6 md:px-10 py-2 bg-[var(--bg-surface)] border-b border-[var(--border-active)] flex items-center justify-between gap-2.5"
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <span className="inline-flex items-center justify-center w-6 h-6 rounded-[var(--radius-sm)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-[var(--accent)] shrink-0">
          <WifiOff className="w-3.5 h-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-white truncate">
              {t('header.offlineBannerTitle')}
            </span>
            <span className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-white/[0.06] border border-[var(--border-subtle)] text-[10px] font-mono text-white/70 shrink-0">
              <HardDriveDownload className="w-3 h-3 text-[var(--accent)]" />
              <span>{t('header.offlineAvailableCount', { count: availableCount })}</span>
            </span>
          </div>
          <p className="text-[10px] font-mono text-white/55 truncate">
            {t('header.offlineBannerDesc', { count: availableCount })}
          </p>
        </div>
      </div>

      {!alreadyViewingOffline && (
        <button
          type="button"
          onClick={() => {
            setLibraryFilterTab('offline');
            setActivePage('library');
          }}
          className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] text-[11px] font-mono font-bold shadow-[var(--glow-shadow)] hover:opacity-90 active:scale-[0.98] transition-all shrink-0 whitespace-nowrap"
        >
          <span>{t('header.openSavedOfflineBtn')}</span>
          <ArrowRight className="w-3 h-3 shrink-0" />
        </button>
      )}
    </div>
  );
};

export default OfflineBanner;
