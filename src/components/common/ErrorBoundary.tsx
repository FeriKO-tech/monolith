'use client';

import React from 'react';
import { AlertTriangle, RotateCcw, WifiOff, HardDriveDownload } from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import { t } from '@/lib/i18n';
import { logger } from '@/lib/logger';

export type ErrorBoundaryVariant = 'card' | 'inline' | 'fullscreen';

export interface ErrorBoundaryProps {
  children: React.ReactNode;
  moduleName?: string;
  variant?: ErrorBoundaryVariant;
  title?: string;
  description?: string;
  resetKey?: string | number;
  onReset?: () => void;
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

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    logger.error('[ECHOLITH ErrorBoundary]', this.props.moduleName || 'section', error, info);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null });
    }
  }

  private resolveVariant(): ErrorBoundaryVariant {
    if (this.props.variant) return this.props.variant;
    return this.props.fullScreen ? 'fullscreen' : 'card';
  }

  handleReset = (): void => {
    const variant = this.resolveVariant();
    const chunkOrOffline = isChunkLoadOrOfflineError(this.state.error);
    if (this.props.onReset) {
      try {
        this.props.onReset();
      } catch {}
    }
    if ((variant === 'fullscreen' && !this.props.onReset) || chunkOrOffline) {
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
    if (!this.state.hasError) {
      return this.props.children;
    }

    const locale = useMonolithStore.getState().locale;
    const variant = this.resolveVariant();
    const chunkOrOffline = isChunkLoadOrOfflineError(this.state.error);

    if (variant === 'inline') {
      const heading = this.props.title || t(locale, 'errorBoundary.sectionTitle');
      const desc = this.props.description || t(locale, 'errorBoundary.sectionDesc');
      return (
        <div
          role="alert"
          className={`pointer-events-auto flex items-center justify-between gap-3 rounded-xl bg-[#0a0b11]/90 border border-white/10 backdrop-blur-md px-3.5 py-2.5 text-white shadow-lg ${
            this.props.className || ''
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-7 h-7 rounded-full bg-[var(--accent)]/15 border border-[var(--border-active)] flex items-center justify-center text-[var(--accent)] shrink-0">
              <AlertTriangle className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-white truncate">{heading}</div>
              <p className="text-[11px] text-white/55 truncate">{desc}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={this.handleReset}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] border border-white/10 text-[11px] font-medium text-white shrink-0 transition-colors"
          >
            <RotateCcw className="w-3 h-3 shrink-0" />
            <span>{t(locale, 'errorBoundary.retryBtn')}</span>
          </button>
        </div>
      );
    }

    const heading =
      this.props.title ||
      (chunkOrOffline
        ? t(locale, 'entity.chunkLoadOfflineTitle')
        : this.props.moduleName
        ? t(locale, 'entity.moduleErrorNamed', { name: this.props.moduleName })
        : t(locale, 'errorBoundary.sectionTitle'));

    const desc =
      this.props.description ||
      (chunkOrOffline
        ? t(locale, 'entity.chunkLoadOfflineDesc')
        : t(locale, 'errorBoundary.sectionDesc'));

    const card = (
      <div
        role="alert"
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
            <div className="font-display font-bold text-sm text-white">{heading}</div>
            <p className="text-xs text-white/60 leading-relaxed">{desc}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={this.handleReset}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 transition-opacity shadow-[var(--glow-shadow)]"
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" />
            <span>
              {chunkOrOffline
                ? t(locale, 'entity.reloadPageBtn')
                : t(locale, 'errorBoundary.retryBtn')}
            </span>
          </button>

          <button
            type="button"
            onClick={this.handleGoToOfflineTracks}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] text-white font-semibold text-xs transition-colors"
          >
            <HardDriveDownload className="w-3.5 h-3.5 shrink-0" />
            <span>{t(locale, 'entity.goToOfflineTracksBtn')}</span>
          </button>
        </div>
      </div>
    );

    if (variant === 'fullscreen') {
      return (
        <div className="fixed inset-0 z-50 bg-[#06060a]/98 backdrop-blur-md text-white flex items-center justify-center p-4">
          {card}
        </div>
      );
    }

    return card;
  }
}

export default ErrorBoundary;
