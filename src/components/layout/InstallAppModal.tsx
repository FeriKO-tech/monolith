'use client';

import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  X,
  Monitor,
  Smartphone,
  Share,
  PlusSquare,
  ExternalLink,
  Download,
} from 'lucide-react';
import { isIOSBrowser } from '@/lib/platform';
import { useTranslation } from '@/lib/i18n';

interface InstallAppModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const RELEASES_LATEST_URL = 'https://github.com/FeriKO-tech/monolith/releases/latest';

export const InstallAppModal: React.FC<InstallAppModalProps> = ({ isOpen, onClose }) => {
  const { t } = useTranslation();
  const [iosSafariDetected, setIosSafariDetected] = useState(false);

  useEffect(() => {
    setIosSafariDetected(isIOSBrowser());
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  return (
    <AnimatePresence>
      {isOpen && (
        <div
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md select-none"
        >
          <motion.div
            initial={{ scale: 0.95, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.95, opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-[var(--glow-shadow)] overflow-hidden max-h-[88dvh] flex flex-col"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3 px-6 py-4 border-b border-[var(--border-subtle)] bg-black/30 shrink-0">
              <div className="space-y-0.5 min-w-0">
                <div className="flex items-center gap-2">
                  <Download className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  <h2 className="font-display font-black tracking-tight text-base text-white truncate">
                    {t('install.modalTitle')}
                  </h2>
                </div>
                <p className="text-[11px] font-mono text-white/50">
                  {t('install.modalSubtitle')}
                </p>
              </div>

              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-[var(--radius-sm)] text-white/50 hover:text-white hover:bg-white/[0.08] transition-colors shrink-0"
                aria-label={t('common.close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="p-5 sm:p-6 space-y-4 overflow-y-auto">
              {iosSafariDetected && (
                <div className="p-3 rounded-[var(--radius-md)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-xs font-mono text-[var(--accent)]">
                  {t('install.detectedIosBanner')}
                </div>
              )}

              {/* Windows + Android Direct Release Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-4 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] flex flex-col justify-between gap-3">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <Monitor className="w-4 h-4 text-[var(--accent)] shrink-0" />
                      <h3 className="font-display font-bold text-sm text-white">
                        {t('install.windowsTitle')}
                      </h3>
                    </div>
                    <p className="text-[11px] text-white/60 leading-relaxed">
                      {t('install.windowsDesc')}
                    </p>
                  </div>
                  <a
                    href={RELEASES_LATEST_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs hover:opacity-90 active:scale-[0.98] transition-all shadow-[var(--glow-shadow)]"
                  >
                    <Download className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('install.windowsBtn')}</span>
                    <ExternalLink className="w-3 h-3 opacity-75 shrink-0" />
                  </a>
                </div>

                <div className="p-4 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)] flex flex-col justify-between gap-3">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <Smartphone className="w-4 h-4 text-[var(--accent)] shrink-0" />
                      <h3 className="font-display font-bold text-sm text-white">
                        {t('install.androidTitle')}
                      </h3>
                    </div>
                    <p className="text-[11px] text-white/60 leading-relaxed">
                      {t('install.androidDesc')}
                    </p>
                  </div>
                  <a
                    href={RELEASES_LATEST_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs hover:opacity-90 active:scale-[0.98] transition-all shadow-[var(--glow-shadow)]"
                  >
                    <Download className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('install.androidBtn')}</span>
                    <ExternalLink className="w-3 h-3 opacity-75 shrink-0" />
                  </a>
                </div>
              </div>

              {/* iPhone / iPad 2-Step PWA Card + AltStore IPA */}
              <div
                className={`p-4 rounded-[var(--radius-md)] border space-y-3 ${
                  iosSafariDetected
                    ? 'bg-black/45 border-[var(--border-active)]'
                    : 'bg-[var(--surface-2)] border-[var(--border-subtle)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Smartphone className="w-4 h-4 text-[var(--accent)] shrink-0" />
                    <h3 className="font-display font-bold text-sm text-white">
                      {t('install.iosTitle')}
                    </h3>
                  </div>
                  <span className="px-2 py-0.5 rounded-full bg-[var(--accent)]/15 border border-[var(--border-active)] font-mono text-[9px] text-[var(--accent)] uppercase tracking-wider font-semibold">
                    {t('install.iosPwaBadge')}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="flex items-start gap-2.5 p-2.5 rounded-[var(--radius-sm)] bg-black/40 border border-[var(--border-subtle)]">
                    <span className="w-5 h-5 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] font-mono text-[10px] font-bold flex items-center justify-center shrink-0">
                      1
                    </span>
                    <div className="flex items-start gap-1.5 text-xs text-white/85 leading-snug">
                      <Share className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                      <span>{t('install.iosStep1')}</span>
                    </div>
                  </div>

                  <div className="flex items-start gap-2.5 p-2.5 rounded-[var(--radius-sm)] bg-black/40 border border-[var(--border-subtle)]">
                    <span className="w-5 h-5 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] font-mono text-[10px] font-bold flex items-center justify-center shrink-0">
                      2
                    </span>
                    <div className="flex items-start gap-1.5 text-xs text-white/85 leading-snug">
                      <PlusSquare className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                      <span>{t('install.iosStep2')}</span>
                    </div>
                  </div>
                </div>

                <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <p className="text-[10px] font-mono text-white/45 leading-relaxed">
                    {t('install.iosSideloadNote')}
                  </p>
                  <a
                    href={RELEASES_LATEST_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-xs font-mono text-white transition-colors shrink-0"
                  >
                    <span>{t('install.iosIpaBtn')}</span>
                    <ExternalLink className="w-3 h-3 text-[var(--accent)] shrink-0" />
                  </a>
                </div>
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};

export default InstallAppModal;
