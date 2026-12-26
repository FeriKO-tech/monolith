// MONOLITH — Native Shell Platform Detection & Release Version Comparison
'use client';

export const APP_VERSION = (process.env.NEXT_PUBLIC_APP_VERSION || '3.9.0').replace(/^v/i, '');
export const DESKTOP_NAV_BACK_EVENT = 'echolith-desktop-nav-back';
export const DESKTOP_NAV_FORWARD_EVENT = 'echolith-desktop-nav-forward';

export interface EcholithDesktopBridge {
  platform: 'electron';
  isFrameless?: boolean;
  getVersion: () => Promise<string>;
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  listen: <T = unknown>(event: string, cb: (payload: T) => void) => () => void;
}

export interface AndroidUpdateProgress {
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
}

export interface AndroidInstallUpdateResult {
  needsPermission: boolean;
  status: 'installer_launched' | 'permission_required' | 'unavailable';
}

interface CapacitorPluginListenerHandle {
  remove: () => Promise<void> | void;
}

interface AppUpdaterNativePlugin {
  downloadAndInstall?: (options: {
    url: string;
  }) => Promise<{ needsPermission?: boolean; status?: string }>;
  addListener?: (
    eventName: 'downloadProgress',
    listenerFunc: (data: {
      percent?: number;
      downloadedBytes?: number;
      totalBytes?: number;
    }) => void
  ) => Promise<CapacitorPluginListenerHandle> | CapacitorPluginListenerHandle;
}

interface EdgeLockNativePlugin {
  setLockscreenMode?: (options: { enabled: boolean; showWhenLocked?: boolean }) => Promise<void>;
}

type DesktopAndCapacitorWindow = Window & {
  __ECHOLITH_DESKTOP__?: EcholithDesktopBridge;
  __TAURI__?: {
    core?: {
      invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
    };
  };
  __TAURI_INTERNALS__?: {
    invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
    isPluginAvailable?: (name: string) => boolean;
    Plugins?: {
      AppUpdater?: AppUpdaterNativePlugin;
      EdgeLock?: EdgeLockNativePlugin;
    };
  };
};

let cachedEdgeLockPlugin: EdgeLockNativePlugin | null = null;
let cachedAppUpdaterPlugin: AppUpdaterNativePlugin | null = null;

const TRUSTED_ANDROID_APK_PREFIXES = [
  'https://github.com/FeriKO-tech/echolith-releases/releases/download/',
  'https://github.com/FeriKO-tech/monolith-releases/releases/download/',
];

export function isElectron(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean((window as DesktopAndCapacitorWindow).__ECHOLITH_DESKTOP__);
}

export function isTauri(): boolean {
  if (typeof window === 'undefined' || isElectron()) return false;
  return '__TAURI_INTERNALS__' in window || '__TAURI__' in window;
}

export function isDesktopApp(): boolean {
  return isElectron() || isTauri();
}

export function getCapacitorPlatform(): 'android' | 'ios' | 'web' {
  if (typeof window === 'undefined') return 'web';
  const cap = (window as DesktopAndCapacitorWindow).Capacitor;
  if (!cap?.isNativePlatform?.()) return 'web';
  const platform = cap.getPlatform?.();
  if (platform === 'android' || platform === 'ios') return platform;
  return 'web';
}

export function isCapacitor(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean((window as DesktopAndCapacitorWindow).Capacitor?.isNativePlatform?.());
}

export function isAndroidApp(): boolean {
  return getCapacitorPlatform() === 'android';
}

export function isIOSApp(): boolean {
  return getCapacitorPlatform() === 'ios';
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return Boolean(
    nav.standalone === true ||
      window.matchMedia?.('(display-mode: standalone)')?.matches
  );
}

/**
 * Returns true on any iOS / iPadOS device (iPhone, iPad, iPod, including desktop-UA iPadOS),
 * covering Safari tabs, standalone PWAs, in-app WebKit browsers, and Capacitor iOS shells.
 */
export function isIOS(): boolean {
  if (typeof window === 'undefined') return false;
  if (isIOSApp()) return true;
  const ua = window.navigator?.userAgent || '';
  return (
    /iP(?:hone|ad|od)/i.test(ua) ||
    (/Macintosh/i.test(ua) && (window.navigator?.maxTouchPoints || 0) > 1)
  );
}

/**
 * Alias for iOS / iPadOS device detection (iPhone, iPad, iPod, including iPadOS desktop UA).
 */
export function isIosDevice(): boolean {
  return isIOS();
}

export type IosBrowserKind = 'safari' | 'in-app' | 'other-browser';

const IOS_IN_APP_UA_RE =
  /Telegram|Instagram|TikTok|musical_ly|Bytedance|ByteLocale|TTWebView|FBAN|FBAV|FB_IAB|Discord|Snapchat|\bLine\/|Twitter|MicroMessenger|WhatsApp|LinkedInApp|Pinterest|GSA\//i;
const IOS_OTHER_BROWSER_UA_RE =
  /CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|YaBrowser|DuckDuckGo/i;

/**
 * Distinguishes native iOS Safari from in-app WKWebView browsers (Telegram, TikTok, Instagram,
 * Discord, etc.) and third-party iOS browsers (Chrome, Firefox, Edge, Opera).
 */
export function detectIosBrowser(): IosBrowserKind {
  if (typeof window === 'undefined') return 'safari';
  const ua = window.navigator?.userAgent || '';
  if (IOS_IN_APP_UA_RE.test(ua)) {
    return 'in-app';
  }
  if (IOS_OTHER_BROWSER_UA_RE.test(ua)) {
    return 'other-browser';
  }
  if (!/Safari\//i.test(ua)) {
    return 'in-app';
  }
  return 'safari';
}

/**
 * Returns true in mobile/tablet iOS Safari when not yet installed to Home Screen or running in Capacitor.
 */
export function isIOSBrowser(): boolean {
  if (typeof window === 'undefined') return false;
  if (isDesktopApp() || isCapacitor() || isStandalonePwa()) return false;
  if (!isIOS()) return false;
  return detectIosBrowser() === 'safari';
}

export function isNativeApp(): boolean {
  return isDesktopApp() || isCapacitor();
}

/**
 * OLED Edge Mode is strictly a mobile-only feature (phones/tablets in mobile web, PWA, or Capacitor).
 * Always returns false on desktop browsers and desktop Electron/Tauri apps.
 */
export function isMobileEdgeSupported(): boolean {
  if (typeof window === 'undefined') return false;
  if (isDesktopApp()) return false;
  const ua = window.navigator?.userAgent || '';
  const touchPoints = window.navigator?.maxTouchPoints || 0;
  return (
    isCapacitor() ||
    isIOS() ||
    /Android|iPhone|iPad|iPod|Mobile/i.test(ua) ||
    (window.innerWidth < 768 && touchPoints > 0)
  );
}

export const DISMISS_MOBILE_OVERLAY_EVENT = 'echolith-dismiss-top-overlay';
export const DISMISS_MOBILE_MODAL_EVENT = 'echolith-dismiss-local-modal';

/**
 * Subscribes to Android hardware / gesture Back button events via @capacitor/app.
 * Strictly guarded by isCapacitor(); returns a safe cleanup function.
 */
export async function registerAndroidBackHandler(
  onBack: () => void | Promise<void>
): Promise<() => void> {
  if (typeof window === 'undefined' || !isCapacitor()) {
    return () => {};
  }

  try {
    const { App } = await import('@capacitor/app');
    const handle = await App.addListener('backButton', () => {
      void onBack();
    });
    return () => {
      try {
        void handle.remove();
      } catch {}
    };
  } catch {
    return () => {};
  }
}

/**
 * Minimizes the native Capacitor app to background without killing background audio playback.
 */
export async function minimizeNativeApp(): Promise<void> {
  if (typeof window === 'undefined' || !isCapacitor()) return;
  try {
    const { App } = await import('@capacitor/app');
    if (typeof App.minimizeApp === 'function') {
      await App.minimizeApp();
    }
  } catch {
    // Silent no-op outside native shell
  }
}

/**
 * Smoothly fades out the Capacitor native SplashScreen once the app UI is mounted.
 */
export async function hideNativeSplashScreen(fadeOutDuration = 220): Promise<void> {
  if (typeof window === 'undefined' || !isCapacitor()) return;
  try {
    const { SplashScreen } = await import('@capacitor/splash-screen');
    if (typeof SplashScreen?.hide === 'function') {
      await SplashScreen.hide({ fadeOutDuration });
    }
  } catch {
    // Silent no-op outside native shell or on older APK builds
  }
}

/**
 * Toggles Android immersive sticky fullscreen, proximity screen-off guard,
 * and optional lockscreen display for OLED Edge Mode. Strict no-op outside Android Capacitor.
 */
export async function setAndroidEdgeLockscreen(
  enabled: boolean,
  showWhenLocked?: boolean
): Promise<void> {
  if (typeof window === 'undefined' || !isAndroidApp()) return;
  const payload = {
    enabled: Boolean(enabled),
    showWhenLocked: showWhenLocked !== undefined ? Boolean(showWhenLocked) : Boolean(enabled),
  };
  try {
    const direct = (window as DesktopAndCapacitorWindow).Capacitor?.Plugins?.EdgeLock;
    if (typeof direct?.setLockscreenMode === 'function') {
      await direct.setLockscreenMode(payload);
      return;
    }
    if (!cachedEdgeLockPlugin) {
      const { registerPlugin } = await import('@capacitor/core');
      cachedEdgeLockPlugin = registerPlugin<EdgeLockNativePlugin>('EdgeLock');
    }
    if (typeof cachedEdgeLockPlugin?.setLockscreenMode === 'function') {
      await cachedEdgeLockPlugin.setLockscreenMode(payload);
    }
  } catch {
    // Silent no-op on older APK builds without EdgeLockPlugin
  }
}

/**
 * Downloads and opens the native Android package installer sheet via AppUpdaterPlugin
 * (falling back to legacy MonolithUpdaterPlugin on older installed APKs).
 */
export async function installAndroidUpdate(
  url: string,
  onProgress?: (progress: AndroidUpdateProgress) => void
): Promise<AndroidInstallUpdateResult> {
  if (typeof window === 'undefined' || !isAndroidApp()) {
    return { needsPermission: false, status: 'unavailable' };
  }

  const trimmed = typeof url === 'string' ? url.trim() : '';
  if (
    !TRUSTED_ANDROID_APK_PREFIXES.some((prefix) => trimmed.startsWith(prefix)) ||
    !trimmed.toLowerCase().endsWith('.apk')
  ) {
    throw new Error('Blocked: update URL is outside the trusted ECHOLITH release host');
  }

  const cap = (window as DesktopAndCapacitorWindow).Capacitor;
  const directPlugin = cap?.Plugins?.AppUpdater;
  let plugin: AppUpdaterNativePlugin | null =
    directPlugin && typeof directPlugin.downloadAndInstall === 'function' ? directPlugin : null;

  if (!plugin && cap?.isPluginAvailable?.('AppUpdater')) {
    if (!cachedAppUpdaterPlugin) {
      const { registerPlugin } = await import('@capacitor/core');
      cachedAppUpdaterPlugin = registerPlugin<AppUpdaterNativePlugin>('AppUpdater');
    }
    if (typeof cachedAppUpdaterPlugin?.downloadAndInstall === 'function') {
      plugin = cachedAppUpdaterPlugin;
    }
  }

  if (plugin && typeof plugin.downloadAndInstall === 'function') {
    let listenerHandle: CapacitorPluginListenerHandle | null = null;
    if (onProgress && typeof plugin.addListener === 'function') {
      try {
        listenerHandle = await plugin.addListener('downloadProgress', (data) => {
          const percent = Math.max(0, Math.min(100, Math.round(Number(data?.percent) || 0)));
          const downloadedBytes = Math.max(0, Math.round(Number(data?.downloadedBytes) || 0));
          const totalBytes = Math.max(0, Math.round(Number(data?.totalBytes) || 0));
          onProgress({ percent, downloadedBytes, totalBytes });
        });
      } catch {
        listenerHandle = null;
      }
    }

    try {
      const res = await plugin.downloadAndInstall({ url: trimmed });
      const needsPermission = Boolean(
        res?.needsPermission || res?.status === 'permission_required'
      );
      return {
        needsPermission,
        status: needsPermission ? 'permission_required' : 'installer_launched',
      };
    } finally {
      if (listenerHandle) {
        try {
          await listenerHandle.remove();
        } catch {}
      }
    }
  }

  // Backward-compatible fallback for older installed APKs exposing only MonolithUpdaterPlugin
  const { downloadAndInstallAndroidUpdate } = await import('./androidUpdater');
  const legacyRes = await downloadAndInstallAndroidUpdate(trimmed, (percent) => {
    onProgress?.({
      percent: Math.max(0, Math.min(100, Math.round(percent))),
      downloadedBytes: 0,
      totalBytes: 0,
    });
  });
  if (legacyRes.status === 'permission_required') {
    return { needsPermission: true, status: 'permission_required' };
  }
  if (legacyRes.status === 'installer_launched') {
    return { needsPermission: false, status: 'installer_launched' };
  }
  return { needsPermission: false, status: 'unavailable' };
}

export async function getNativeAppVersion(): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  const win = window as DesktopAndCapacitorWindow;

  if (win.__ECHOLITH_DESKTOP__) {
    try {
      const version =
        typeof win.__ECHOLITH_DESKTOP__.getVersion === 'function'
          ? await win.__ECHOLITH_DESKTOP__.getVersion()
          : await win.__ECHOLITH_DESKTOP__.invoke<string>('get_app_version');
      if (typeof version === 'string' && version.trim().length > 0) {
        return version.trim();
      }
    } catch {
      return null;
    }
    return null;
  }

  if (isTauri()) {
    try {
      const invoke =
        typeof win.__TAURI__?.core?.invoke === 'function'
          ? win.__TAURI__.core.invoke.bind(win.__TAURI__.core)
          : typeof win.__TAURI_INTERNALS__?.invoke === 'function'
          ? win.__TAURI_INTERNALS__.invoke.bind(win.__TAURI_INTERNALS__)
          : null;
      if (!invoke) return null;
      const version = await invoke<string>('get_app_version');
      return typeof version === 'string' && version.trim().length > 0 ? version.trim() : null;
    } catch {
      return null;
    }
  }

  if (isAndroidApp()) {
    try {
      const { getAndroidAppVersion } = await import('./androidUpdater');
      return await getAndroidAppVersion();
    } catch {
      return null;
    }
  }

  return null;
}

interface ParsedSemver {
  parts: [number, number, number];
  hasPrerelease: boolean;
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = (raw || '').trim().replace(/^v/i, '');
  if (!cleaned) return null;

  const [corePart, prePart] = cleaned.split('-', 2);
  const rawSegments = corePart.split('+')[0].split('.');
  if (rawSegments.length === 0) return null;

  const major = Number(rawSegments[0]);
  const minor = rawSegments.length > 1 ? Number(rawSegments[1]) : 0;
  const patch = rawSegments.length > 2 ? Number(rawSegments[2]) : 0;

  if (
    !Number.isInteger(major) ||
    !Number.isInteger(minor) ||
    !Number.isInteger(patch) ||
    major < 0 ||
    minor < 0 ||
    patch < 0
  ) {
    return null;
  }

  return {
    parts: [major, minor, patch],
    hasPrerelease: Boolean(prePart && prePart.trim().length > 0),
  };
}

/**
 * Returns true if remoteTag represents a strictly newer semantic version than currentVersion.
 */
export function isNewerVersion(remoteTag: string, currentVersion = APP_VERSION): boolean {
  const remote = parseSemver(remoteTag);
  const current = parseSemver(currentVersion);
  if (!remote || !current) return false;

  for (let i = 0; i < 3; i++) {
    if (remote.parts[i] > current.parts[i]) return true;
    if (remote.parts[i] < current.parts[i]) return false;
  }

  // Same major.minor.patch: final release is newer than a pre-release build
  if (!remote.hasPrerelease && current.hasPrerelease) return true;
  return false;
}
