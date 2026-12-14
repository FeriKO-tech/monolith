'use client';

import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import Link from 'next/link';
import {
  X,
  Monitor,
  Smartphone,
  Share,
  PlusSquare,
  ExternalLink,
  Download,
  Heart,
  Copy,
  Check,
  Sparkles,
  BookOpen,
  ArrowRight,
} from 'lucide-react';
import { isIOSBrowser } from '@/lib/platform';
import {
  ALTSTORE_ADD_URL,
  ALTSTORE_SOURCE_URL,
  FALLBACK_DOWNLOAD_LINKS,
  RELEASES_LATEST_URL,
  SIDESTORE_ADD_URL,
  ReleaseDownloadLinks,
  copyTextToClipboard,
  fetchLatestReleaseLinks,
  getCachedReleaseLinks,
} from '@/lib/installReleases';
import { useMonolithStore } from '@/lib/store';
import { useTranslation } from '@/lib/i18n';
import { BrandLogo } from '@/components/ui/BrandLogo';

interface InstallAppModalProps {
  isOpen: boolean;
  onClose: () => void;
}

let openInstallModalCount = 0;
const installModalListeners = new Set<(open: boolean) => void>();

function notifyInstallModalState(): void {
  const open = openInstallModalCount > 0;
  installModalListeners.forEach((listener) => {
    try {
      listener(open);
    } catch {}
  });
}

export function isInstallModalCurrentlyOpen(): boolean {
  return openInstallModalCount > 0;
}

export function subscribeInstallModalOpen(listener: (open: boolean) => void): () => void {
  installModalListeners.add(listener);
  listener(openInstallModalCount > 0);
  return () => {
    installModalListeners.delete(listener);
  };
}

export const InstallAppModal: React.FC<InstallAppModalProps> = ({ isOpen, onClose }) => {
  const { t } = useTranslation();
  const [iosSafariDetected, setIosSafariDetected] = useState(false);
  const [sourceCopied, setSourceCopied] = useState(false);
  const [releaseLinks, setReleaseLinks] = useState<ReleaseDownloadLinks>(
    () => getCachedReleaseLinks() || FALLBACK_DOWNLOAD_LINKS
  );

  useEffect(() => {
    setIosSafariDetected(isIOSBrowser());
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    openInstallModalCount += 1;
    notifyInstallModalState();
    return () => {
      openInstallModalCount = Math.max(0, openInstallModalCount - 1);
      notifyInstallModalState();
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const cached = getCachedReleaseLinks();
    if (cached) {
      setReleaseLinks(cached);
      return;
    }

    let cancelled = false;
    fetchLatestReleaseLinks().then((resolved) => {
      if (!cancelled && resolved) {
        setReleaseLinks(resolved);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  const handleCopySourceUrl = async () => {
    const ok = await copyTextToClipboard(ALTSTORE_SOURCE_URL);
    if (ok) {
      setSourceCopied(true);
      window.setTimeout(() => setSourceCopied(false), 2000);
    }
  };

  const hasDirectWindows = releaseLinks.windowsUrl !== RELEASES_LATEST_URL;
  const hasDirectAndroid = releaseLinks.androidUrl !== RELEASES_LATEST_URL;
  const hasDirectIos = releaseLinks.iosUrl !== RELEASES_LATEST_URL;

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
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="w-6 h-6 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shrink-0">
                    <BrandLogo className="w-4 h-4" />
                  </span>
                  <h2 className="font-display font-black tracking-tight text-base text-white truncate">
                    {t('install.modalTitle')}
                  </h2>
                  {releaseLinks.tag && (
                    <span className="px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[var(--accent)]/15 border border-[var(--border-active)] font-mono text-[10px] font-semibold text-[var(--accent)] shrink-0">
                      {releaseLinks.tag}
                    </span>
                  )}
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
                    href={releaseLinks.windowsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs hover:opacity-90 active:scale-[0.98] transition-all shadow-[var(--glow-shadow)]"
                  >
                    <Download className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('install.windowsBtn')}</span>
                    {!hasDirectWindows && <ExternalLink className="w-3 h-3 opacity-75 shrink-0" />}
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
                    href={releaseLinks.androidUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs hover:opacity-90 active:scale-[0.98] transition-all shadow-[var(--glow-shadow)]"
                  >
                    <Download className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('install.androidBtn')}</span>
                    {!hasDirectAndroid && <ExternalLink className="w-3 h-3 opacity-75 shrink-0" />}
                  </a>
                </div>
              </div>

              {/* iPhone / iPad 2-Step PWA Card + SideStore / AltStore Source + IPA */}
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

                <div className="pt-2.5 border-t border-[var(--border-subtle)] space-y-2.5">
                  <p className="text-[10px] font-mono text-white/50 leading-relaxed">
                    {t('install.iosSideloadNote')}
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <a
                      href={SIDESTORE_ADD_URL}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[#8B5CF6]/20 hover:bg-[#8B5CF6]/30 border border-[#8B5CF6]/45 text-xs font-mono text-white transition-colors"
                    >
                      <Sparkles className="w-3 h-3 text-[#c4b5fd] shrink-0" />
                      <span className="truncate">{t('install.iosAddSideStoreBtn')}</span>
                    </a>

                    <a
                      href={ALTSTORE_ADD_URL}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.07] hover:bg-white/[0.14] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-xs font-mono text-white transition-colors"
                    >
                      <ExternalLink className="w-3 h-3 text-[var(--accent)] shrink-0" />
                      <span className="truncate">{t('install.iosAddAltStoreBtn')}</span>
                    </a>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopySourceUrl()}
                      className="inline-flex flex-1 min-w-[140px] items-center justify-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-black/40 hover:bg-white/[0.08] border border-[var(--border-subtle)] text-[11px] font-mono text-white/85 hover:text-white transition-colors"
                    >
                      {sourceCopied ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-400 shrink-0" />
                          <span>{t('install.iosSourceUrlCopied')}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3 text-white/60 shrink-0" />
                          <span>{t('install.iosCopySourceUrlBtn')}</span>
                        </>
                      )}
                    </button>

                    <a
                      href={releaseLinks.iosUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-[11px] font-mono text-white transition-colors shrink-0"
                    >
                      {hasDirectIos && <Download className="w-3 h-3 text-[var(--accent)] shrink-0" />}
                      <span>{t('install.iosIpaBtn')}</span>
                      {!hasDirectIos && <ExternalLink className="w-3 h-3 text-[var(--accent)] shrink-0" />}
                    </a>
                  </div>

                  <Link
                    href="/install#ios-ipa-guide"
                    onClick={onClose}
                    className="w-full inline-flex items-center justify-between gap-2 px-3 py-2 rounded-[var(--radius-sm)] bg-[#8B5CF6]/15 hover:bg-[#8B5CF6]/25 border border-[#8B5CF6]/40 text-xs font-medium text-white transition-colors"
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <BookOpen className="w-3.5 h-3.5 text-[#c4b5fd] shrink-0" />
                      <span className="truncate">{t('install.modalIpaGuideLinkBtn')}</span>
                    </span>
                    <ArrowRight className="w-3.5 h-3.5 text-[#c4b5fd] shrink-0" />
                  </Link>
                </div>
              </div>

              {/* Footer: Dedicated /install page + Unobtrusive Support Link */}
              <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2">
                <Link
                  href="/install"
                  onClick={onClose}
                  className="text-[11px] font-mono text-white/55 hover:text-white underline underline-offset-4 transition-colors"
                >
                  {t('install.openInstallPageBtn')}
                </Link>
                <div className="flex items-center gap-2">
                  <span className="hidden sm:inline text-[11px] font-mono text-white/40">
                    {t('support.installFooterHint')}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      useMonolithStore.getState().setSupportModalOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.05] hover:bg-white/[0.11] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-xs font-mono text-white/85 hover:text-white transition-colors shrink-0"
                  >
                    <Heart className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>{t('support.navLabel')}</span>
                  </button>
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
