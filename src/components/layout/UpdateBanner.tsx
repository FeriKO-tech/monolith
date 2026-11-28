'use client';

import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Download, Sparkles, X } from 'lucide-react';
import {
  APP_VERSION,
  isCapacitor,
  isNativeApp,
  isNewerVersion,
  isTauri,
} from '@/lib/platform';
import { useTranslation } from '@/lib/i18n';

const RELEASES_API_URL =
  'https://api.github.com/repos/FeriKO-tech/monolith-releases/releases/latest';
const FALLBACK_RELEASE_URL =
  'https://github.com/FeriKO-tech/monolith-releases/releases/latest';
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
}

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

  if (isTauri()) {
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

  if (isCapacitor()) {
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
    hasCheckedUpdatesThisSession = true;

    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    fetch(RELEASES_API_URL, {
      method: 'GET',
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: GithubLatestRelease | null) => {
        if (cancelled || !data?.tag_name) return;
        const cleanTag = data.tag_name.trim();
        if (!isNewerVersion(cleanTag, APP_VERSION)) return;

        const nextInfo: AvailableUpdateInfo = {
          tag: cleanTag,
          url: resolveReleaseDownloadUrl(data),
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
    if (updateInfo?.tag) {
      try {
        sessionStorage.setItem(SESSION_DISMISSED_KEY, updateInfo.tag);
      } catch {}
    }
    setDismissed(true);
  };

  if (!updateInfo || dismissed) {
    return null;
  }

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -8 }}
        transition={{ duration: 0.2 }}
        className="mx-3 sm:mx-8 md:mx-10 mt-2.5 shrink-0 z-20"
      >
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-2.5 px-3 py-2 rounded-[var(--radius-md)] bg-[#11121c]/95 backdrop-blur-xl border border-[var(--border-active)] shadow-lg">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[var(--accent)]/15 border border-[var(--border-active)] text-[var(--accent)] font-mono text-[9px] font-bold uppercase shrink-0">
              <Sparkles className="w-2.5 h-2.5 shrink-0" />
              <span>{t('update.availableBadge')}</span>
            </span>
            <span className="text-xs font-medium text-white/90 truncate">
              {t('update.availableText', { version: updateInfo.tag })}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <a
              href={updateInfo.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-[11px] hover:opacity-90 active:scale-95 transition-all shadow-[var(--glow-shadow)] whitespace-nowrap"
            >
              <Download className="w-3 h-3 shrink-0" />
              <span>{t('update.updateBtn')}</span>
            </a>
            <button
              type="button"
              onClick={handleDismiss}
              aria-label={t('common.close')}
              title={t('common.close')}
              className="p-1 rounded-[var(--radius-sm)] text-white/50 hover:text-white hover:bg-white/[0.08] transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </motion.div>
    </AnimatePresence>
  );
};

export default UpdateBanner;
