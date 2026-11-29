'use client';

import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import { t } from '@/lib/i18n';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  moduleName?: string;
  className?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

/**
 * Lightweight boundary protecting main MONOLITH sections from white-screen render crashes.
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

  handleReset = (): void => {
    this.setState({ hasError: false, error: null });
  };

  render(): React.ReactNode {
    if (this.state.hasError) {
      const locale = useMonolithStore.getState().locale;
      return (
        <div
          className={`rounded-[var(--radius-lg)] bg-[#0b0c12]/95 border border-[var(--border-active)] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xl ${
            this.props.className || ''
          }`}
        >
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-full bg-amber-500/15 border border-amber-400/35 flex items-center justify-center text-amber-300 shrink-0">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <div className="min-w-0 space-y-1">
              <div className="font-display font-bold text-sm text-white truncate">
                {this.props.moduleName
                  ? t(locale, 'entity.moduleErrorNamed', { name: this.props.moduleName })
                  : t(locale, 'entity.moduleErrorGeneric')}
              </div>
              {this.state.error?.message && (
                <div className="font-mono text-[11px] text-white/50 truncate">
                  {this.state.error.message}
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={this.handleReset}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 transition-opacity shadow-[var(--glow-shadow)] shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{t(locale, 'entity.reloadModuleBtn')}</span>
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
