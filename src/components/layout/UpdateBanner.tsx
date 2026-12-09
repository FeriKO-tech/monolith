'use client';

import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Download, Loader2, Sparkles, X } from 'lucide-react';
import {
  APP_VERSION,
  getNativeAppVersion,
  installAndroidUpdate,
  isAndroidApp,
  isDesktopApp,
  isNativeApp,
  isNewerVersion,
} from '@/lib/platform';
import {
  DesktopUpdateProgress,
  installDesktopUpdate,
} from '@/lib/tauriBridge';
import { useTranslation } from '@/lib/i18n';

const RELEASES_API_URL =
  'https://api.github.com/repos/FeriKO-tech/echolith-releases/releases/latest';
const FALLBACK_RELEASE_URL =
  'https://github.com/FeriKO-tech/echolith-releases/releases/latest';
const SESSION_DISMISSED_KEY = 'monolith_update_dismissed_tag';

interface GithubReleaseAsset {
  name?: string;
  browser_download_url?: string;
}

interface GithubLatestRelease {
  tag_name?: string;
  html_url?: string;
  assets?: GithubReleaseAsset[];
}

interface AvailableUpdateInfo {
  tag: string;
  url: string;
  canDirectInstallExe: boolean;
  canDirectInstallApk: boolean;
}

const TRUSTED_RELEASE_DOWNLOAD_PREFIXES = [
  'https://github.com/FeriKO-tech/echolith-releases/releases/download/',
  'https://github.com/FeriKO-tech/monolith-releases/releases/download/',
];

let hasCheckedUpdatesThisSession = false;
let cachedSessionUpdate: AvailableUpdateInfo | null = null;

function isSafeHttpsUrl(raw?: string): raw is string {
  if (!raw || typeof raw !== 'string') return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function resolveReleaseDownloadUrl(release: GithubLatestRelease): string {
  const assets = Array.isArray(release.assets) ? release.assets : [];

  if (isDesktopApp()) {
    const desktopAsset = assets.find((a) => {
      const name = (a?.name || '').toLowerCase();
      return (
        (name.endsWith('.exe') || name.endsWith('.msi')) &&
        isSafeHttpsUrl(a?.browser_download_url)
      );
    });
    if (desktopAsset?.browser_download_url) {
      return desktopAsset.browser_download_url;
    }
  }

  if (isAndroidApp()) {
    const androidAsset = assets.find((a) => {
      const name = (a?.name || '').toLowerCase();
      return name.endsWith('.apk') && isSafeHttpsUrl(a?.browser_download_url);
    });
    if (androidAsset?.browser_download_url) {
      return androidAsset.browser_download_url;
    }
  }

  return isSafeHttpsUrl(release.html_url) ? release.html_url : FALLBACK_RELEASE_URL;
}

export const UpdateBanner: React.FC = () => {
  const { t } = useTranslation();
  const [updateInfo, setUpdateInfo] = useState<AvailableUpdateInfo | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [isInstalling, setIsInstalling] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<DesktopUpdateProgress | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [permissionHint, setPermissionHint] = useState<string | null>(null);

  useEffect(() => {
    if (!isNativeApp()) return;

    const getDismissedTag = () => {
      try {
        return sessionStorage.getItem(SESSION_DISMISSED_KEY);
      } catch {
        return null;
      }
    };

    if (cachedSessionUpdate) {
      if (getDismissedTag() !== cachedSessionUpdate.tag) {
        setUpdateInfo(cachedSessionUpdate);
      }
      return;
    }

    if (hasCheckedUpdatesThisSession) return;

    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    fetch(RELEASES_API_URL, {
      method: 'GET',
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
      signal: controller.signal,
    })
      .then((res) => {
        if (!res.ok) return null;
        hasCheckedUpdatesThisSession = true;
        return res.json();
      })
      .then(async (data: GithubLatestRelease | null) => {
        if (cancelled || !data?.tag_name) return;
        const cleanTag = data.tag_name.trim();

        const nativeVer = await getNativeAppVersion();
        const installedVersion = nativeVer || APP_VERSION;

        if (cancelled || !isNewerVersion(cleanTag, installedVersion)) return;

        const resolvedUrl = resolveReleaseDownloadUrl(data);
        const isTrustedDownloadUrl = TRUSTED_RELEASE_DOWNLOAD_PREFIXES.some((prefix) =>
          resolvedUrl.startsWith(prefix)
        );
        const canDirectInstallExe =
          isDesktopApp() &&
          isTrustedDownloadUrl &&
          resolvedUrl.toLowerCase().endsWith('.exe');
        const canDirectInstallApk =
          isAndroidApp() &&
          isTrustedDownloadUrl &&
          resolvedUrl.toLowerCase().endsWith('.apk');

        const nextInfo: AvailableUpdateInfo = {
          tag: cleanTag,
          url: resolvedUrl,
          canDirectInstallExe,
          canDirectInstallApk,
        };
        cachedSessionUpdate = nextInfo;

        if (getDismissedTag() !== cleanTag) {
          setUpdateInfo(nextInfo);
        }
      })
      .catch(() => {
        // Silent failure offline or under GitHub rate limit
      })
      .finally(() => {
        clearTimeout(timer);
      });

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, []);

  const handleDismiss = () => {
    if (isInstalling) return;
    if (updateInfo?.tag) {
      try {
        sessionStorage.setItem(SESSION_DISMISSED_KEY, updateInfo.tag);
      } catch {}
    }
    setDismissed(true);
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

  if (!updateInfo || dismissed) {
    return null;
  }

  const pct = Math.max(0, Math.min(100, downloadProgress?.percent ?? 0));
  const canDirectInstall = updateInfo.canDirectInstallExe || updateInfo.canDirectInstallApk;

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -8 }}
        transition={{ duration: 0.2 }}
        className="mx-3 sm:mx-8 md:mx-10 mt-2.5 shrink-0 z-20"
      >
        <div className="max-w-7xl mx-auto px-3 py-2 rounded-[var(--radius-md)] glass-panel border border-[var(--border-active)] shadow-lg space-y-1.5">
          <div className="flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-[var(--accent)] font-mono text-[9px] font-bold uppercase shrink-0">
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
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-[11px] hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)] whitespace-nowrap disabled:opacity-65"
                >
                  {isInstalling ? (
                    <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                  ) : (
                    <Download className="w-3 h-3 shrink-0" />
                  )}
                  <span>
                    {isInstalling
                      ? `${pct}%`
                      : t('update.updateNowBtn')}
                  </span>
                </button>
              ) : (
                <a
                  href={updateInfo.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-[11px] hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)] whitespace-nowrap"
                >
                  <Download className="w-3 h-3 shrink-0" />
                  <span>{t('update.updateBtn')}</span>
                </a>
              )}
              <button
                type="button"
                onClick={handleDismiss}
                disabled={isInstalling}
                aria-label={t('common.close')}
                title={t('common.close')}
                className="p-1 rounded-[var(--radius-sm)] text-white/50 hover:text-white hover:bg-white/[0.08] transition-colors disabled:opacity-30"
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
            <div className="text-[11px] text-amber-200 leading-snug">
              {permissionHint}
            </div>
          )}

          {installError && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-rose-300 leading-snug">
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
    </AnimatePresence>
  );
};

export default UpdateBanner;
