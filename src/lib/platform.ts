// MONOLITH — Native Shell Platform Detection & Release Version Comparison
'use client';

export const APP_VERSION = '1.0.0';

export function isTauri(): boolean {
  if (typeof window === 'undefined') return false;
  return '__TAURI_INTERNALS__' in window || '__TAURI__' in window;
}

export function isCapacitor(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    (window as Window & { Capacitor?: { isNativePlatform?: () => boolean } })
      .Capacitor?.isNativePlatform?.()
  );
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
