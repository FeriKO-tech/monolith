'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Loader2,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { installAndroidUpdate, isNativeApp } from '@/lib/platform';
import {
  DesktopUpdateProgress,
  installDesktopUpdate,
  listenDesktopCheckUpdates,
} from '@/lib/tauriBridge';
import {
  AppUpdaterSnapshot,
  checkForAppUpdates,
  dismissNativeUpdateTag,
  dismissWebUpdateSignature,
  getAppUpdaterSnapshot,
  getDismissedNativeTag,
  getDismissedWebSignature,
  initWebBundleBaseline,
  subscribeAppUpdater,
  triggerManualUpdateCheck,
} from '@/lib/appUpdater';
import { useTranslation } from '@/lib/i18n';

const PERIODIC_CHECK_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes
const FOCUS_RECHECK_MIN_AGE_MS = 10 * 60 * 1000; // 10 minutes
const FEEDBACK_TOAST_DURATION_MS = 3500;

interface ManualToastState {
  kind: 'up-to-date' | 'error';
  message: string;
}

export const UpdateBanner: React.FC = () => {
  const { t } = useTranslation();
  const [updaterState, setUpdaterState] = useState<AppUpdaterSnapshot>(() =>
    getAppUpdaterSnapshot()
  );
  const [nativeDismissedTag, setNativeDismissedTag] = useState<string | null>(() =>
    typeof window !== 'undefined' ? getDismissedNativeTag() : null
  );
  const [webDismissedSig, setWebDismissedSig] = useState<string | null>(() =>
    typeof window !== 'undefined' ? getDismissedWebSignature() : null
  );
  const [isInstalling, setIsInstalling] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<DesktopUpdateProgress | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [permissionHint, setPermissionHint] = useState<string | null>(null);
  const [manualToast, setManualToast] = useState<ManualToastState | null>(null);

  const lastHandledNonceRef = useRef<number>(updaterState.manualFeedbackNonce);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startupStartedRef = useRef(false);
  const tRef = useRef(t);

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  // Subscribe to shared appUpdater store and surface short manual-check feedback toast inside callback
  useEffect(() => {
    const unsubscribe = subscribeAppUpdater((next) => {
      setUpdaterState(next);
      setNativeDismissedTag(getDismissedNativeTag());
      setWebDismissedSig(getDismissedWebSignature());

      if (next.manualFeedbackNonce !== lastHandledNonceRef.current) {
        lastHandledNonceRef.current = next.manualFeedbackNonce;
        const res = next.lastResult;
        if (res && res.manual) {
          if (res.status === 'update-available' || res.status === 'web-update-available') {
            setManualToast(null);
            if (toastTimerRef.current) {
              clearTimeout(toastTimerRef.current);
              toastTimerRef.current = null;
            }
          } else {
            const nextToast: ManualToastState =
              res.status === 'up-to-date'
                ? {
                    kind: 'up-to-date',
                    message: tRef.current('update.upToDateToast', {
                      version: res.installedVersion,
                    }),
                  }
                : {
                    kind: 'error',
                    message: tRef.current('update.checkFailedToast'),
                  };

            setManualToast(nextToast);
            if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
            toastTimerRef.current = setTimeout(() => {
              toastTimerRef.current = null;
              setManualToast(null);
            }, FEEDBACK_TOAST_DURATION_MS);
          }
        }
      }
    });
    return () => {
      unsubscribe();
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, []);

  // Startup baseline + initial check, 30-min background polling, 10-min focus/visibility recheck,
  // and Electron system tray 'echolith-check-updates' listener
  useEffect(() => {
    if (typeof window === 'undefined') return;

    if (!startupStartedRef.current) {
      startupStartedRef.current = true;
      void (async () => {
        await initWebBundleBaseline();
        if (isNativeApp()) {
          await checkForAppUpdates({ force: false });
        }
      })();
    }

    const runSilentCheckIfReady = (minAgeMs: number) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      const current = getAppUpdaterSnapshot();
      if (current.isChecking) return;
      if (current.lastCheckedAt > 0 && Date.now() - current.lastCheckedAt < minAgeMs) {
        return;
      }
      void checkForAppUpdates({ force: false });
    };

    const intervalId = setInterval(() => {
      runSilentCheckIfReady(PERIODIC_CHECK_INTERVAL_MS - 5_000);
    }, PERIODIC_CHECK_INTERVAL_MS);

    const handleResumeCheck = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      runSilentCheckIfReady(FOCUS_RECHECK_MIN_AGE_MS);
    };

    window.addEventListener('focus', handleResumeCheck, { passive: true });
    window.addEventListener('pageshow', handleResumeCheck, { passive: true });
    document.addEventListener('visibilitychange', handleResumeCheck);

    const unlistenTrayCheck = listenDesktopCheckUpdates(() => {
      void triggerManualUpdateCheck();
    });

    return () => {
      clearInterval(intervalId);
      window.removeEventListener('focus', handleResumeCheck);
      window.removeEventListener('pageshow', handleResumeCheck);
      document.removeEventListener('visibilitychange', handleResumeCheck);
      unlistenTrayCheck();
    };
  }, []);

  const updateInfo = updaterState.nativeUpdate;
  const showNativeBanner = Boolean(
    updateInfo && nativeDismissedTag !== updateInfo.tag
  );
  const webSig = updaterState.webSignature || 'web-update';
  const showWebBanner = Boolean(
    !showNativeBanner && updaterState.webUpdateAvailable && webDismissedSig !== webSig
  );

  const handleDismissNative = () => {
    if (isInstalling || !updateInfo?.tag) return;
    dismissNativeUpdateTag(updateInfo.tag);
    setNativeDismissedTag(updateInfo.tag);
  };

  const handleDismissWeb = () => {
    dismissWebUpdateSignature(webSig);
    setWebDismissedSig(webSig);
  };

  const handleReloadWebUi = async () => {
    if (typeof window === 'undefined') return;
    try {
      if (typeof window.caches !== 'undefined') {
        const keys = await window.caches.keys();
        await Promise.allSettled(
          keys
            .filter((key) => key.startsWith('monolith-shell-'))
            .map((key) => window.caches.delete(key))
        );
      }
      if ('serviceWorker' in navigator) {
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.allSettled(registrations.map((reg) => reg.update()));
      }
    } catch {
      // Fall through to hard reload even if cache or SW update fails
    }
    window.location.reload();
  };

  const handleDirectInstall = async () => {
    if (!updateInfo || isInstalling) return;
    if (!updateInfo.canDirectInstallExe && !updateInfo.canDirectInstallApk) return;

    setIsInstalling(true);
    setInstallError(null);
    setPermissionHint(null);
    setDownloadProgress({ percent: 0, downloadedBytes: 0, totalBytes: 0 });

    let keepInstallingState = false;
    try {
      if (updateInfo.canDirectInstallExe) {
        await installDesktopUpdate(updateInfo.url, (prog) => {
          setDownloadProgress(prog);
        });
        setDownloadProgress((prev) => ({
          percent: 100,
          downloadedBytes: prev?.downloadedBytes ?? 0,
          totalBytes: prev?.totalBytes ?? prev?.downloadedBytes ?? 0,
        }));
        keepInstallingState = true;
        return;
      }

      if (updateInfo.canDirectInstallApk) {
        const res = await installAndroidUpdate(updateInfo.url, (prog) => {
          setDownloadProgress(prog);
        });
        if (res.needsPermission || res.status === 'permission_required') {
          setPermissionHint(t('update.androidInstallPermissionHint'));
          return;
        }
        if (res.status === 'unavailable') {
          setInstallError(t('update.installError'));
          return;
        }
        setDownloadProgress((prev) => ({
          percent: 100,
          downloadedBytes: prev?.downloadedBytes ?? 0,
          totalBytes: prev?.totalBytes ?? prev?.downloadedBytes ?? 0,
        }));
      }
    } catch (err) {
      const errorText =
        typeof err === 'string' && err.trim()
          ? err.trim()
          : err instanceof Error && err.message.trim()
          ? err.message.trim()
          : t('update.installError');
      setInstallError(errorText);
    } finally {
      if (!keepInstallingState) {
        setIsInstalling(false);
      }
    }
  };

  const pct = Math.max(0, Math.min(100, downloadProgress?.percent ?? 0));
  const canDirectInstall = Boolean(
    updateInfo && (updateInfo.canDirectInstallExe || updateInfo.canDirectInstallApk)
  );

  return (
    <>
      <AnimatePresence>
        {showNativeBanner && updateInfo && (
          <motion.div
            key={`native-update-${updateInfo.tag}`}
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            className="mx-3 sm:mx-8 md:mx-10 mt-2.5 shrink-0 z-20"
          >
            <div className="max-w-7xl mx-auto px-3 py-2 rounded-[var(--radius-md)] glass-panel border border-[var(--border-active)] shadow-lg space-y-1.5">
              <div className="flex items-center justify-between gap-2.5">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-[var(--accent)] font-mono text-xs font-bold uppercase shrink-0">
                    <Sparkles className="w-2.5 h-2.5 shrink-0" />
                    <span>{t('update.availableBadge')}</span>
                  </span>
                  <span className="text-xs font-medium text-white/90 truncate">
                    {isInstalling
                      ? pct >= 100
                        ? t('update.installingStatus')
                        : t('update.downloadingPct', { percent: pct })
                      : t('update.availableText', { version: updateInfo.tag })}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {canDirectInstall ? (
                    <button
                      type="button"
                      onClick={() => void handleDirectInstall()}
                      disabled={isInstalling}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)] whitespace-nowrap disabled:opacity-65"
                    >
                      {isInstalling ? (
                        <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                      ) : (
                        <Download className="w-3 h-3 shrink-0" />
                      )}
                      <span>{isInstalling ? `${pct}%` : t('update.updateNowBtn')}</span>
                    </button>
                  ) : (
                    <a
                      href={updateInfo.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)] whitespace-nowrap"
                    >
                      <Download className="w-3 h-3 shrink-0" />
                      <span>{t('update.updateBtn')}</span>
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={handleDismissNative}
                    disabled={isInstalling}
                    aria-label={t('common.close')}
                    title={t('common.close')}
                    className="p-1 rounded-[var(--radius-sm)] text-white/70 hover:text-white hover:bg-white/[0.08] transition-colors disabled:opacity-30"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {isInstalling && (
                <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                  <div
                    className="h-full bg-[var(--accent)] transition-[width] duration-150"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              )}

              {permissionHint && (
                <div className="text-xs text-amber-200 leading-snug">
                  {permissionHint}
                </div>
              )}

              {installError && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-rose-300 leading-snug">
                  <span className="break-words min-w-0 flex-1">{installError}</span>
                  <a
                    href={updateInfo.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/35 text-rose-200 hover:text-white transition-colors shrink-0 whitespace-nowrap"
                  >
                    <Download className="w-3 h-3 shrink-0" />
                    <span>{t('update.updateBtn')}</span>
                  </a>
                </div>
              )}
            </div>
          </motion.div>
        )}

        {showWebBanner && (
          <motion.div
            key={`web-update-${webSig}`}
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            className="mx-3 sm:mx-8 md:mx-10 mt-2.5 shrink-0 z-20"
          >
            <div className="max-w-7xl mx-auto px-3 py-2 rounded-[var(--radius-md)] glass-panel border border-[var(--border-active)] shadow-lg">
              <div className="flex items-center justify-between gap-2.5">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-[var(--accent)] font-mono text-xs font-bold uppercase shrink-0">
                    <Sparkles className="w-2.5 h-2.5 shrink-0" />
                    <span>{t('update.webAvailableBadge')}</span>
                  </span>
                  <span className="text-xs font-medium text-white/90 truncate">
                    {t('update.webAvailableText')}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleReloadWebUi}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)] whitespace-nowrap"
                  >
                    <RefreshCw className="w-3 h-3 shrink-0" />
                    <span>{t('update.reloadBtn')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDismissWeb}
                    aria-label={t('common.close')}
                    title={t('common.close')}
                    className="p-1 rounded-[var(--radius-sm)] text-white/70 hover:text-white hover:bg-white/[0.08] transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Manual Update Check Feedback Toast (3.5s, never shown on silent background polls) */}
      <AnimatePresence>
        {manualToast && (
          <motion.div
            key="manual-update-toast"
            initial={{ opacity: 0, y: -10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.98 }}
            transition={{ duration: 0.18 }}
            role="status"
            aria-live="polite"
            className={`fixed top-[calc(var(--titlebar-h,0px)+16px)] right-4 z-[115] max-w-[min(360px,calc(100vw-2rem))] flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-[#0b0c12]/[0.96] border shadow-[0_14px_38px_rgba(0,0,0,0.75)] text-xs font-medium ${
              manualToast.kind === 'error'
                ? 'border-rose-400/35 text-rose-200'
                : 'border-[var(--border-active)] text-white/90'
            }`}
          >
            {manualToast.kind === 'error' ? (
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-[var(--accent)] shrink-0" />
            )}
            <span className="truncate">{manualToast.message}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
};

export default UpdateBanner;
