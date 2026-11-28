// MONOLITH — Native Shell Platform Detection & Release Version Comparison
'use client';

export const APP_VERSION = '1.0.0';

type CapacitorWindow = Window & {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
  };
};

export function isTauri(): boolean {
  if (typeof window === 'undefined') return false;
  return '__TAURI_INTERNALS__' in window || '__TAURI__' in window;
}

export function getCapacitorPlatform(): 'android' | 'ios' | 'web' {
  if (typeof window === 'undefined') return 'web';
  const cap = (window as CapacitorWindow).Capacitor;
  if (!cap?.isNativePlatform?.()) return 'web';
  const platform = cap.getPlatform?.();
  if (platform === 'android' || platform === 'ios') return platform;
  return 'web';
}

export function isCapacitor(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean((window as CapacitorWindow).Capacitor?.isNativePlatform?.());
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
 * Returns true in mobile/tablet iOS Safari when not yet installed to Home Screen or running in Capacitor.
 */
export function isIOSBrowser(): boolean {
  if (typeof window === 'undefined') return false;
  if (isTauri() || isCapacitor() || isStandalonePwa()) return false;
  const ua = window.navigator.userAgent || '';
  const isIosDevice =
    /iP(?:hone|ad|od)/i.test(ua) ||
    (/Macintosh/i.test(ua) && (window.navigator.maxTouchPoints || 0) > 1);
  if (!isIosDevice) return false;
  return /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua);
}

export function isNativeApp(): boolean {
  return isTauri() || isCapacitor();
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
