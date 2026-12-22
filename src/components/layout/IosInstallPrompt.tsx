'use client';

import React, { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, Compass, Copy, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import {
  IosBrowserKind,
  detectIosBrowser,
  isIosDevice,
  isNativeApp,
  isStandalonePwa,
} from '@/lib/platform';
import { copyTextToClipboard } from '@/lib/installReleases';
import { useMonolithStore } from '@/lib/store';
import { useTranslation } from '@/lib/i18n';
import { useClientValue } from '@/hooks/useClientEnv';

function readEligibleIosBrowser(): IosBrowserKind | null {
  if (typeof window === 'undefined') return null;
  if (isNativeApp() || !isIosDevice() || isStandalonePwa()) return null;
  if (readIsDismissed()) return null;
  return detectIosBrowser();
}

const subscribeInstallModalChanges = (cb: () => void) => {
  let initializing = true;
  const unsub = subscribeInstallModalOpen(() => {
    if (!initializing) cb();
  });
  initializing = false;
  return unsub;
};
import { BrandLogo } from '@/components/ui/BrandLogo';
import {
  isInstallModalCurrentlyOpen,
  subscribeInstallModalOpen,
} from './InstallAppModal';

const DISMISS_STORAGE_KEY = 'monolith_ios_install_prompt_dismissed_until';
const DISMISS_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
const SHOW_DELAY_MS = 2500;
const APP_CANONICAL_URL = 'https://echolith.web.app';

function readIsDismissed(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(DISMISS_STORAGE_KEY);
    if (!raw) return false;
    const until = Number(raw);
    if (Number.isFinite(until) && until > Date.now()) {
      return true;
    }
    window.localStorage.removeItem(DISMISS_STORAGE_KEY);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
  return false;
}

function persistDismissal(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      DISMISS_STORAGE_KEY,
      String(Date.now() + DISMISS_DURATION_MS)
    );
  } catch {
    // Ignore storage write errors
  }
}

function IosShareGlyph({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M12 3v12" />
      <path d="M8 7l4-4 4 4" />
      <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
    </svg>
  );
}

function IosAddHomeGlyph({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <rect x="3.5" y="3.5" width="17" height="17" rx="4" />
      <path d="M12 8v8" />
      <path d="M8 12h8" />
    </svg>
  );
}

export const IosInstallPrompt: React.FC = () => {
  const { t } = useTranslation();
  const {
    isAuthModalOpen,
    showTasteOnboarding,
    isTheaterMode,
    edgeModeOpen,
    isCarModeOpen,
    isGuideModalOpen,
  } = useMonolithStore(
    useShallow((s) => ({
      isAuthModalOpen: s.isAuthModalOpen,
      showTasteOnboarding: Boolean(s.authUser && !s.tasteOnboardingDone),
      isTheaterMode: s.isTheaterMode,
      edgeModeOpen: s.edgeModeOpen,
      isCarModeOpen: s.isCarModeOpen,
      isGuideModalOpen: s.isGuideModalOpen,
    }))
  );

  const browserKind = useClientValue<IosBrowserKind | null>(readEligibleIosBrowser, null);
  const [dismissed, setDismissed] = useState(false);
  const [delayReady, setDelayReady] = useState(false);
  const installModalOpen = useSyncExternalStore(
    subscribeInstallModalChanges,
    isInstallModalCurrentlyOpen,
    () => false
  );
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!browserKind || dismissed) return;
    const timer = window.setTimeout(() => {
      setDelayReady(true);
    }, SHOW_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [browserKind, dismissed]);

  const handleDismiss = useCallback(() => {
    persistDismissal();
    setDismissed(true);
  }, []);

  const handleCopyUrl = useCallback(async () => {
    const ok = await copyTextToClipboard(APP_CANONICAL_URL);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }
  }, []);

  const hasBlockingOverlay =
    isAuthModalOpen ||
    showTasteOnboarding ||
    isTheaterMode ||
    edgeModeOpen ||
    isCarModeOpen ||
    installModalOpen ||
    isGuideModalOpen;

  const isVisible = Boolean(
    browserKind && !dismissed && delayReady && !hasBlockingOverlay
  );

  const isSafari = browserKind === 'safari';

  return (
    <AnimatePresence>
      {isVisible && (
        <motion.aside
          key={isSafari ? 'ios-safari-sheet' : 'ios-inapp-card'}
          role="dialog"
          aria-label={t('install.iosPromptTitle')}
          initial={{ y: 28, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: 24, opacity: 0 }}
          transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
          className={
            isSafari
              ? 'fixed inset-x-2.5 bottom-[calc(4rem+env(safe-area-inset-bottom))] md:bottom-4 z-[76] mx-auto max-w-md select-none'
              : 'fixed inset-x-3 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] md:bottom-5 z-[72] mx-auto max-w-md pb-[env(safe-area-inset-bottom)] select-none'
          }
        >
          {isSafari ? (
            <div className="flex flex-col items-center">
              <div className="w-full rounded-2xl bg-[#0b0b12]/[0.97] backdrop-blur-xl border border-white/[0.15] shadow-[0_-10px_40px_rgba(0,0,0,0.82),0_0_24px_rgba(139,92,246,0.16)] p-4 space-y-3">
                {/* Header */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-7 h-7 rounded-lg bg-white text-black flex items-center justify-center shrink-0 shadow-[0_0_16px_rgba(255,255,255,0.2)]">
                      <BrandLogo className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <h3 className="font-display font-bold text-sm text-white truncate">
                        {t('install.iosPromptSafariTitle')}
                      </h3>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleDismiss}
                    className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/[0.08] transition-colors shrink-0"
                    aria-label={t('common.close')}
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* 2 Visual Steps */}
                <div className="space-y-2">
                  <div className="flex items-center gap-2.5 p-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08]">
                    <span className="w-5 h-5 rounded-full bg-[#8B5CF6] text-white font-mono text-xs font-bold flex items-center justify-center shrink-0">
                      1
                    </span>
                    <span className="w-7 h-7 rounded-lg bg-[#8B5CF6]/15 border border-[#8B5CF6]/35 text-[#c4b5fd] flex items-center justify-center shrink-0">
                      <IosShareGlyph className="w-4 h-4" />
                    </span>
                    <p className="text-xs text-white/85 leading-snug">
                      {t('install.iosPromptSafariStep1Prefix')}
                      <strong className="font-semibold text-white">
                        {t('install.iosPromptSafariStep1Bold')}
                      </strong>
                      {t('install.iosPromptSafariStep1Suffix')}
                    </p>
                  </div>

                  <div className="flex items-center gap-2.5 p-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08]">
                    <span className="w-5 h-5 rounded-full bg-white text-black font-mono text-xs font-bold flex items-center justify-center shrink-0">
                      2
                    </span>
                    <span className="w-7 h-7 rounded-lg bg-white/[0.07] border border-white/[0.14] text-white flex items-center justify-center shrink-0">
                      <IosAddHomeGlyph className="w-4 h-4" />
                    </span>
                    <p className="text-xs text-white/85 leading-snug">
                      {t('install.iosPromptSafariStep2Prefix')}
                      <strong className="font-semibold text-white">
                        {t('install.iosPromptSafariStep2Bold')}
                      </strong>
                      {t('install.iosPromptSafariStep2Suffix')}
                    </p>
                  </div>
                </div>

                {/* Footer */}
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <p className="text-xs font-mono text-white/70 leading-snug">
                    {t('install.iosPromptSafariFooterHint')}
                  </p>
                  <button
                    type="button"
                    onClick={handleDismiss}
                    className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs font-mono text-white/75 hover:text-white transition-colors shrink-0"
                  >
                    {t('install.iosPromptLaterBtn')}
                  </button>
                </div>
              </div>

              {/* Compact pulsing downward cue above MobileNav (never overlaps MobileNav icons) */}
              <motion.div
                aria-hidden="true"
                animate={{ y: [0, 3, 0], opacity: [0.7, 1, 0.7] }}
                transition={{ duration: 1.5, repeat: Infinity, ease: 'easeInOut' }}
                className="mt-1 flex flex-col items-center text-[#c4b5fd] drop-shadow-[0_0_8px_rgba(139,92,246,0.75)] pointer-events-none"
              >
                <svg width="18" height="10" viewBox="0 0 20 12" fill="none">
                  <path
                    d="M2 2L10 9.5L18 2"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </motion.div>
            </div>
          ) : (
            <div className="w-full rounded-2xl bg-[#0b0b12]/[0.97] backdrop-blur-xl border border-white/[0.15] shadow-[0_14px_42px_rgba(0,0,0,0.82),0_0_24px_rgba(139,92,246,0.14)] p-3.5 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="w-7 h-7 rounded-lg bg-white text-black flex items-center justify-center shrink-0">
                    <BrandLogo className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="font-display font-bold text-sm text-white truncate">
                      {t('install.iosPromptTitle')}
                    </h3>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleDismiss}
                  className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/[0.08] transition-colors shrink-0"
                  aria-label={t('common.close')}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex items-start gap-2 text-xs text-white/80 leading-relaxed">
                <Compass className="w-4 h-4 text-[#c4b5fd] shrink-0 mt-0.5" />
                <p>{t('install.iosPromptInAppHint')}</p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyUrl()}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-white text-black font-semibold text-xs hover:opacity-90 active:scale-[0.98] transition-all"
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                      <span>{t('install.iosPromptCopiedBtn')}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5 shrink-0" />
                      <span>{t('install.iosPromptCopyLinkBtn')}</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleDismiss}
                  className="px-3 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-xs font-mono text-white/75 hover:text-white transition-colors shrink-0"
                >
                  {t('install.iosPromptLaterBtn')}
                </button>
              </div>
            </div>
          )}
        </motion.aside>
      )}
    </AnimatePresence>
  );
};

export default IosInstallPrompt;
