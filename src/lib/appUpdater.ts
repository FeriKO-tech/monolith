// ECHOLITH - Shared Native Shell & Web UI Update Checker (Manual + Background)
'use client';

import {
  APP_VERSION,
  getNativeAppVersion,
  isAndroidApp,
  isDesktopApp,
  isNativeApp,
  isNewerVersion,
} from './platform';

const RELEASES_API_URL =
  'https://api.github.com/repos/FeriKO-tech/echolith-releases/releases/latest';
const FALLBACK_RELEASE_URL =
  'https://github.com/FeriKO-tech/echolith-releases/releases/latest';

export const SESSION_DISMISSED_KEY = 'monolith_update_dismissed_tag';
export const SESSION_WEB_DISMISSED_KEY = 'monolith_web_update_dismissed_sig';

const TRUSTED_RELEASE_DOWNLOAD_PREFIXES = [
  'https://github.com/FeriKO-tech/echolith-releases/releases/download/',
  'https://github.com/FeriKO-tech/monolith-releases/releases/download/',
];

interface GithubReleaseAsset {
  name?: string;
  browser_download_url?: string;
}

interface GithubLatestRelease {
  tag_name?: string;
  html_url?: string;
  assets?: GithubReleaseAsset[];
}

export interface AvailableUpdateInfo {
  tag: string;
  url: string;
  canDirectInstallExe: boolean;
  canDirectInstallApk: boolean;
}

export type UpdateCheckStatus =
  | 'idle'
  | 'checking'
  | 'update-available'
  | 'web-update-available'
  | 'up-to-date'
  | 'error';

export interface UpdateCheckResult {
  status: Exclude<UpdateCheckStatus, 'idle' | 'checking'>;
  installedVersion: string;
  updateInfo: AvailableUpdateInfo | null;
  webUpdateAvailable: boolean;
  webSignature: string | null;
  manual: boolean;
  checkedAt: number;
}

export interface AppUpdaterSnapshot {
  isChecking: boolean;
  status: UpdateCheckStatus;
  installedVersion: string | null;
  nativeUpdate: AvailableUpdateInfo | null;
  webUpdateAvailable: boolean;
  webSignature: string | null;
  lastCheckedAt: number;
  lastResult: UpdateCheckResult | null;
  manualFeedbackNonce: number;
}

interface WebFingerprint {
  etag: string;
  lastModified: string;
  scriptSig: string;
  scriptUrls: string[];
  fromDom?: boolean;
}

let snapshot: AppUpdaterSnapshot = {
  isChecking: false,
  status: 'idle',
  installedVersion: null,
  nativeUpdate: null,
  webUpdateAvailable: false,
  webSignature: null,
  lastCheckedAt: 0,
  lastResult: null,
  manualFeedbackNonce: 0,
};

let baselineWebFingerprint: WebFingerprint | null = null;
let inFlightCheck: Promise<UpdateCheckResult> | null = null;
let pendingManualPromotion = false;
let cachedVersionPromise: Promise<string> | null = null;

const listeners = new Set<(state: AppUpdaterSnapshot) => void>();

function emitSnapshot() {
  const copy: AppUpdaterSnapshot = { ...snapshot };
  listeners.forEach((cb) => {
    try {
      cb(copy);
    } catch {}
  });
}

export function getAppUpdaterSnapshot(): AppUpdaterSnapshot {
  return { ...snapshot };
}

export function subscribeAppUpdater(
  cb: (state: AppUpdaterSnapshot) => void
): () => void {
  listeners.add(cb);
  cb({ ...snapshot });
  return () => {
    listeners.delete(cb);
  };
}

export function formatVersionBadge(raw?: string | null): string {
  const cleaned = (raw || '').trim().replace(/^v/i, '');
  return cleaned ? `v${cleaned}` : `v${APP_VERSION}`;
}

export async function resolveInstalledAppVersion(): Promise<string> {
  if (snapshot.installedVersion) return snapshot.installedVersion;
  if (!cachedVersionPromise) {
    cachedVersionPromise = (async () => {
      const nativeVer = await getNativeAppVersion();
      const normalized = (nativeVer || APP_VERSION).trim().replace(/^v/i, '') || APP_VERSION;
      snapshot = { ...snapshot, installedVersion: normalized };
      emitSnapshot();
      return normalized;
    })();
  }
  return cachedVersionPromise;
}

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

function extractNextStaticScriptUrlsFromHtml(html: string): string[] {
  if (!html) return [];
  const matches = new Set<string>();
  const re = /["'](\/_next\/static\/[^"'\s<>]+\.js(?:\?[^"'\s<>]*)?)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    if (m[1]) {
      matches.add(m[1].split('?')[0]);
    }
  }
  return Array.from(matches).sort();
}

function getDomStaticScriptUrls(): Set<string> {
  const out = new Set<string>();
  if (typeof document === 'undefined') return out;
  const scripts = document.querySelectorAll<HTMLScriptElement>('script[src*="/_next/static/"]');
  scripts.forEach((script) => {
    const src = script.getAttribute('src') || '';
    const idx = src.indexOf('/_next/static/');
    if (idx !== -1) {
      out.add(src.slice(idx).split('?')[0]);
    }
  });
  return out;
}

function isLocalDevServer(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  return (
    (host === 'localhost' || host === '127.0.0.1') &&
    window.location.port === '3000' &&
    !isNativeApp()
  );
}

async function fetchLiveWebFingerprint(timeoutMs = 7000): Promise<WebFingerprint | null> {
  if (typeof window === 'undefined') return null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`/?_uc=${Date.now()}`, {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Accept: 'text/html',
        'Cache-Control': 'no-cache',
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;

    const etag = (res.headers.get('etag') || '').trim();
    const lastModified = (res.headers.get('last-modified') || '').trim();
    const html = await res.text();
    const scriptUrls = extractNextStaticScriptUrlsFromHtml(html);
    const scriptSig = scriptUrls.join('|');
    if (!scriptSig && !etag && !lastModified) return null;

    return { etag, lastModified, scriptSig, scriptUrls };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function buildDomWebFingerprint(): WebFingerprint | null {
  const domScripts = Array.from(getDomStaticScriptUrls()).sort();
  if (domScripts.length === 0) return null;
  return {
    etag: '',
    lastModified: '',
    scriptSig: domScripts.join('|'),
    scriptUrls: domScripts,
    fromDom: true,
  };
}

function didWebFingerprintChange(
  baseline: WebFingerprint,
  latest: WebFingerprint
): boolean {
  // Primary: compare Next.js static chunk list from live HTML
  if (baseline.scriptSig && latest.scriptSig) {
    if (baseline.fromDom) {
      // Running DOM may contain extra lazy-loaded chunks beyond initial index.html;
      // a fresh deploy introduces chunk URLs in latest HTML that do not exist in running DOM.
      const baseSet = new Set(baseline.scriptUrls);
      return latest.scriptUrls.some((url) => !baseSet.has(url));
    }
    return baseline.scriptSig !== latest.scriptSig;
  }
  // Secondary: compare HTTP caching validators
  if (baseline.etag && latest.etag) {
    return baseline.etag !== latest.etag;
  }
  if (baseline.lastModified && latest.lastModified) {
    return baseline.lastModified !== latest.lastModified;
  }
  return false;
}

function fingerprintToId(fp: WebFingerprint): string {
  if (fp.etag) return `etag:${fp.etag}`;
  if (fp.lastModified) return `lm:${fp.lastModified}`;
  if (fp.scriptSig) {
    let hash = 0;
    for (let i = 0; i < fp.scriptSig.length; i++) {
      hash = (hash << 5) - hash + fp.scriptSig.charCodeAt(i);
      hash |= 0;
    }
    return `sig:${Math.abs(hash).toString(36)}:${fp.scriptUrls.length}`;
  }
  return '';
}

async function fetchLatestNativeRelease(
  installedVersion: string,
  timeoutMs = 8000
): Promise<{ updateInfo: AvailableUpdateInfo | null; failed: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(RELEASES_API_URL, {
      method: 'GET',
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) {
      return { updateInfo: null, failed: true };
    }
    const data = (await res.json()) as GithubLatestRelease | null;
    if (!data?.tag_name) {
      return { updateInfo: null, failed: false };
    }

    const cleanTag = data.tag_name.trim();
    if (!isNewerVersion(cleanTag, installedVersion)) {
      return { updateInfo: null, failed: false };
    }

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

    return {
      updateInfo: {
        tag: cleanTag,
        url: resolvedUrl,
        canDirectInstallExe,
        canDirectInstallApk,
      },
      failed: false,
    };
  } catch {
    return { updateInfo: null, failed: true };
  } finally {
    clearTimeout(timer);
  }
}

export function clearDismissedNativeUpdate(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(SESSION_DISMISSED_KEY);
  } catch {}
}

export function clearDismissedWebUpdate(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(SESSION_WEB_DISMISSED_KEY);
  } catch {}
}

export function getDismissedNativeTag(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return sessionStorage.getItem(SESSION_DISMISSED_KEY);
  } catch {
    return null;
  }
}

export function getDismissedWebSignature(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return sessionStorage.getItem(SESSION_WEB_DISMISSED_KEY);
  } catch {
    return null;
  }
}

export function dismissNativeUpdateTag(tag: string): void {
  if (typeof window === 'undefined' || !tag) return;
  try {
    sessionStorage.setItem(SESSION_DISMISSED_KEY, tag);
  } catch {}
}

export function dismissWebUpdateSignature(sig: string): void {
  if (typeof window === 'undefined' || !sig) return;
  try {
    sessionStorage.setItem(SESSION_WEB_DISMISSED_KEY, sig);
  } catch {}
}

/**
 * Signals that a newer Service Worker just took control of this window (controllerchange)
 * so UpdateBanner immediately prompts the user to reload into the fresh web bundle.
 */
export function notifyWebUpdateFromServiceWorker(signature?: string): void {
  if (typeof window === 'undefined' || isLocalDevServer()) return;
  const sig = signature || `sw-${Date.now()}`;
  if (snapshot.webUpdateAvailable && snapshot.webSignature === sig) return;
  snapshot = {
    ...snapshot,
    status: snapshot.nativeUpdate ? 'update-available' : 'web-update-available',
    webUpdateAvailable: true,
    webSignature: snapshot.webSignature || sig,
    lastCheckedAt: Date.now(),
  };
  emitSnapshot();
}

/**
 * Captures the running web-bundle fingerprint synchronously from live DOM `<script>` tags
 * before checking the live server HTML, so a stale SW-cached PWA shell is detected right at boot
 * instead of poisoning the baseline with the newer server HTML.
 */
export async function initWebBundleBaseline(): Promise<void> {
  if (typeof window === 'undefined' || isLocalDevServer()) return;
  if (!baselineWebFingerprint) {
    baselineWebFingerprint = buildDomWebFingerprint();
  }
  const live = await fetchLiveWebFingerprint(7000);
  if (!live) return;

  if (!baselineWebFingerprint) {
    baselineWebFingerprint = live;
    if (snapshot.lastCheckedAt === 0) {
      snapshot = { ...snapshot, lastCheckedAt: Date.now() };
      emitSnapshot();
    }
    return;
  }

  if (didWebFingerprintChange(baselineWebFingerprint, live)) {
    // Keep baseline pinned to the actually running DOM build; surface update immediately
    const webSignature = fingerprintToId(live);
    snapshot = {
      ...snapshot,
      status: snapshot.nativeUpdate ? 'update-available' : 'web-update-available',
      webUpdateAvailable: true,
      webSignature,
      lastCheckedAt: Date.now(),
    };
    emitSnapshot();
    return;
  }

  // Running DOM matches live server build: upgrade baseline with server ETag/Last-Modified
  baselineWebFingerprint = live;
  if (snapshot.lastCheckedAt === 0) {
    snapshot = { ...snapshot, lastCheckedAt: Date.now() };
    emitSnapshot();
  }
}

export interface RunUpdateCheckOptions {
  /** Manual user-triggered check: clears dismissed tags and emits toast feedback. */
  force?: boolean;
}

/**
 * Executes a coalesced update check across:
 * 1) Native shell releases on GitHub (for Desktop Electron/Tauri and Android APK).
 * 2) Fresh web UI deployment on `echolith.web.app` (via `GET /` `cache: 'no-store'` fingerprint).
 */
export async function checkForAppUpdates(
  options?: RunUpdateCheckOptions
): Promise<UpdateCheckResult> {
  const isManual = Boolean(options?.force);

  if (inFlightCheck) {
    if (isManual) {
      pendingManualPromotion = true;
    }
    const existingResult = await inFlightCheck;
    return isManual ? { ...existingResult, manual: true } : existingResult;
  }

  pendingManualPromotion = isManual;

  const job = (async (): Promise<UpdateCheckResult> => {
    snapshot = {
      ...snapshot,
      isChecking: true,
      status: 'checking',
    };
    emitSnapshot();

    const installedVersion = await resolveInstalledAppVersion();
    const native = isNativeApp();
    const checkWeb = !isLocalDevServer();

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const checkedAt = Date.now();
      const manualFinal = pendingManualPromotion;
      const result: UpdateCheckResult = {
        status: 'error',
        installedVersion,
        updateInfo: snapshot.nativeUpdate,
        webUpdateAvailable: snapshot.webUpdateAvailable,
        webSignature: snapshot.webSignature,
        manual: manualFinal,
        checkedAt,
      };
      snapshot = {
        ...snapshot,
        isChecking: false,
        status: 'error',
        lastCheckedAt: checkedAt,
        lastResult: result,
        manualFeedbackNonce: manualFinal
          ? snapshot.manualFeedbackNonce + 1
          : snapshot.manualFeedbackNonce,
      };
      emitSnapshot();
      return result;
    }

    const [nativeOutcome, liveWebFp] = await Promise.all([
      native
        ? fetchLatestNativeRelease(installedVersion)
        : Promise.resolve({ updateInfo: null, failed: false }),
      checkWeb ? fetchLiveWebFingerprint(7000) : Promise.resolve(null),
    ]);

    let webUpdateAvailable = snapshot.webUpdateAvailable;
    let webSignature = snapshot.webSignature;
    const webFailed = checkWeb && !liveWebFp;

    if (liveWebFp) {
      if (!baselineWebFingerprint) {
        // If startup ran offline and baseline wasn't captured yet, check whether live build scripts
        // differ from the scripts actually loaded into the current DOM
        const domScripts = getDomStaticScriptUrls();
        const missingFromDom =
          domScripts.size > 0
            ? liveWebFp.scriptUrls.filter((u) => !domScripts.has(u)).length
            : 0;
        if (domScripts.size >= 2 && liveWebFp.scriptUrls.length >= 2 && missingFromDom >= 2) {
          webUpdateAvailable = true;
          webSignature = fingerprintToId(liveWebFp);
        } else {
          baselineWebFingerprint = liveWebFp;
        }
      } else if (didWebFingerprintChange(baselineWebFingerprint, liveWebFp)) {
        webUpdateAvailable = true;
        webSignature = fingerprintToId(liveWebFp);
      }
    }

    const manualFinal = pendingManualPromotion;
    const checkedAt = Date.now();
    const foundNativeUpdate = nativeOutcome.updateInfo;

    if (manualFinal) {
      if (foundNativeUpdate) {
        clearDismissedNativeUpdate();
      }
      if (webUpdateAvailable) {
        clearDismissedWebUpdate();
      }
    }

    let finalStatus: UpdateCheckResult['status'];
    if (foundNativeUpdate) {
      finalStatus = 'update-available';
    } else if (webUpdateAvailable) {
      finalStatus = 'web-update-available';
    } else if ((native && nativeOutcome.failed) || (!native && webFailed)) {
      finalStatus = 'error';
    } else {
      finalStatus = 'up-to-date';
    }

    const result: UpdateCheckResult = {
      status: finalStatus,
      installedVersion,
      updateInfo: foundNativeUpdate ?? snapshot.nativeUpdate,
      webUpdateAvailable,
      webSignature,
      manual: manualFinal,
      checkedAt,
    };

    snapshot = {
      ...snapshot,
      isChecking: false,
      status: finalStatus,
      installedVersion,
      nativeUpdate: foundNativeUpdate ?? snapshot.nativeUpdate,
      webUpdateAvailable,
      webSignature,
      lastCheckedAt: checkedAt,
      lastResult: result,
      manualFeedbackNonce: manualFinal
        ? snapshot.manualFeedbackNonce + 1
        : snapshot.manualFeedbackNonce,
    };
    emitSnapshot();
    return result;
  })();

  inFlightCheck = job;
  try {
    return await job;
  } finally {
    if (inFlightCheck === job) {
      inFlightCheck = null;
      pendingManualPromotion = false;
    }
  }
}

/**
 * Manual user-triggered check (used by Sidebar menu, Mobile Settings, and Windows Tray).
 * Always queries latest GitHub release & live web bundle with `cache: 'no-store'`,
 * resets dismissed banner state if an update exists, and surfaces toast feedback.
 */
export function triggerManualUpdateCheck(): Promise<UpdateCheckResult> {
  return checkForAppUpdates({ force: true });
}
