'use client';

import React from 'react';
import { AlertTriangle, RotateCcw, WifiOff, HardDriveDownload } from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import { t } from '@/lib/i18n';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  moduleName?: string;
  className?: string;
  fullScreen?: boolean;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

function isChunkLoadOrOfflineError(error: Error | null): boolean {
  const msg = `${error?.name || ''} ${error?.message || ''}`.toLowerCase();
  if (
    msg.includes('chunkloaderror') ||
    msg.includes('loading chunk') ||
    msg.includes('failed to fetch dynamically imported module') ||
    msg.includes('importing a module script failed') ||
    msg.includes('load failed')
  ) {
    return true;
  }
  return typeof navigator !== 'undefined' && !navigator.onLine;
}

/**
 * Root & module boundary protecting MONOLITH from black-screen crashes or offline lazy-chunk load errors.
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[MONOLITH ErrorBoundary]', this.props.moduleName || 'module', error, info);
  }

  handleReload = (): void => {
    const chunkOrOffline = isChunkLoadOrOfflineError(this.state.error);
    if (this.props.fullScreen || chunkOrOffline) {
      if (typeof window !== 'undefined') {
        window.location.reload();
        return;
      }
    }
    this.setState({ hasError: false, error: null });
  };

  handleGoToOfflineTracks = (): void => {
    try {
      const store = useMonolithStore.getState();
      store.setLibraryFilterTab('offline');
      store.setActivePage('library');
    } catch {}
    this.setState({ hasError: false, error: null });
  };

  render(): React.ReactNode {
    if (this.state.hasError) {
      const locale = useMonolithStore.getState().locale;
      const chunkOrOffline = isChunkLoadOrOfflineError(this.state.error);
      const card = (
        <div
          className={`w-full max-w-xl rounded-[var(--radius-lg)] bg-[#0b0c12]/95 border border-[var(--border-active)] p-5 sm:p-6 flex flex-col gap-4 shadow-xl ${
            this.props.className || ''
          }`}
        >
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-full bg-amber-500/15 border border-amber-400/35 flex items-center justify-center text-amber-300 shrink-0">
              {chunkOrOffline ? (
                <WifiOff className="w-4 h-4" />
              ) : (
                <AlertTriangle className="w-4 h-4" />
              )}
            </div>
            <div className="min-w-0 space-y-1 flex-1">
              <div className="font-display font-bold text-sm text-white">
                {chunkOrOffline
                  ? t(locale, 'entity.chunkLoadOfflineTitle')
                  : this.props.moduleName
                  ? t(locale, 'entity.moduleErrorNamed', { name: this.props.moduleName })
                  : t(locale, 'entity.moduleErrorGeneric')}
              </div>
              <p className="text-xs text-white/60 leading-relaxed">
                {chunkOrOffline
                  ? t(locale, 'entity.chunkLoadOfflineDesc')
                  : this.state.error?.message || t(locale, 'entity.chunkLoadOfflineDesc')}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={this.handleGoToOfflineTracks}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 transition-opacity shadow-[var(--glow-shadow)]"
            >
              <HardDriveDownload className="w-3.5 h-3.5 shrink-0" />
              <span>{t(locale, 'entity.goToOfflineTracksBtn')}</span>
            </button>

            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] text-white font-semibold text-xs transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" />
              <span>
                {this.props.fullScreen || chunkOrOffline
                  ? t(locale, 'entity.reloadPageBtn')
                  : t(locale, 'entity.reloadModuleBtn')}
              </span>
            </button>
          </div>
        </div>
      );

      if (this.props.fullScreen) {
        return (
          <div className="min-h-screen w-screen bg-[#09090d] text-white flex items-center justify-center p-4">
            {card}
          </div>
        );
      }

      return card;
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
