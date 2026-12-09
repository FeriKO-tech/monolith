// MONOLITH — Native Shell Platform Detection & Release Version Comparison
'use client';

export const APP_VERSION = '2.3.4';

export interface EcholithDesktopBridge {
  platform: 'electron';
  getVersion: () => Promise<string>;
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  listen: <T = unknown>(event: string, cb: (payload: T) => void) => () => void;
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
  };
};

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
 * Returns true in mobile/tablet iOS Safari when not yet installed to Home Screen or running in Capacitor.
 */
export function isIOSBrowser(): boolean {
  if (typeof window === 'undefined') return false;
  if (isDesktopApp() || isCapacitor() || isStandalonePwa()) return false;
  if (!isIOS()) return false;
  const ua = window.navigator.userAgent || '';
  return /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua);
}

export function isNativeApp(): boolean {
  return isDesktopApp() || isCapacitor();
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
