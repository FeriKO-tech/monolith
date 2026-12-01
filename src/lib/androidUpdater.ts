// MONOLITH — Safe Android Capacitor In-App APK Auto-Updater Bridge
'use client';

import { registerPlugin } from '@capacitor/core';
import { isCapacitor } from './platform';

export type AndroidUpdateResultStatus =
  | 'installer_launched'
  | 'permission_required'
  | 'fallback_browser';

export interface AndroidUpdateResult {
  status: AndroidUpdateResultStatus;
}

interface MonolithUpdaterListenerHandle {
  remove: () => Promise<void> | void;
}

interface MonolithUpdaterNativePlugin {
  getAppVersion?: () => Promise<{ versionName?: string; versionCode?: number }>;
  downloadAndInstallApk: (options: {
    url: string;
  }) => Promise<{ status?: string }>;
  addListener?: (
    eventName: 'downloadProgress',
    listenerFunc: (data: { percent?: number }) => void
  ) => Promise<MonolithUpdaterListenerHandle> | MonolithUpdaterListenerHandle;
}

interface CapacitorWindowGlobal {
  isPluginAvailable?: (name: string) => boolean;
  Plugins?: {
    MonolithUpdater?: MonolithUpdaterNativePlugin;
  };
}

let cachedRegisteredPlugin: MonolithUpdaterNativePlugin | null = null;

function getCapacitorGlobal(): CapacitorWindowGlobal | null {
  if (typeof window === 'undefined' || !isCapacitor()) return null;
  return ((window as unknown as { Capacitor?: CapacitorWindowGlobal }).Capacitor ??
    null);
}

export function isAndroidInAppUpdaterAvailable(): boolean {
  const cap = getCapacitorGlobal();
  if (!cap) return false;
  if (typeof cap.isPluginAvailable === 'function') {
    try {
      if (cap.isPluginAvailable('MonolithUpdater')) return true;
    } catch {}
  }
  return Boolean(cap.Plugins?.MonolithUpdater);
}

function getNativeUpdaterPlugin(): MonolithUpdaterNativePlugin | null {
  if (!isAndroidInAppUpdaterAvailable()) return null;
  const cap = getCapacitorGlobal();
  if (cap?.Plugins?.MonolithUpdater) {
    return cap.Plugins.MonolithUpdater;
  }
  if (!cachedRegisteredPlugin) {
    cachedRegisteredPlugin = registerPlugin<MonolithUpdaterNativePlugin>('MonolithUpdater');
  }
  return cachedRegisteredPlugin;
}

export async function getAndroidAppVersion(): Promise<string | null> {
  const plugin = getNativeUpdaterPlugin();
  if (!plugin || typeof plugin.getAppVersion !== 'function') {
    return null;
  }
  try {
    const res = await plugin.getAppVersion();
    const version = typeof res?.versionName === 'string' ? res.versionName.trim() : '';
    return version.length > 0 ? version : null;
  } catch {
    return null;
  }
}

export async function downloadAndInstallAndroidUpdate(
  url: string,
  onProgress?: (percent: number) => void
): Promise<AndroidUpdateResult> {
  const plugin = getNativeUpdaterPlugin();
  if (!plugin || typeof plugin.downloadAndInstallApk !== 'function') {
    return { status: 'fallback_browser' };
  }

  let listenerHandle: MonolithUpdaterListenerHandle | null = null;
  if (onProgress && typeof plugin.addListener === 'function') {
    try {
      listenerHandle = await plugin.addListener('downloadProgress', (data) => {
        if (typeof data?.percent === 'number' && Number.isFinite(data.percent)) {
          onProgress(Math.max(0, Math.min(100, Math.round(data.percent))));
        }
      });
    } catch {
      listenerHandle = null;
    }
  }

  try {
    const res = await plugin.downloadAndInstallApk({ url });
    if (res?.status === 'permission_required') {
      return { status: 'permission_required' };
    }
    if (res?.status === 'installer_launched') {
      return { status: 'installer_launched' };
    }
    return { status: 'installer_launched' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err || '');
    if (/not implemented|unimplemented/i.test(msg)) {
      return { status: 'fallback_browser' };
    }
    throw err;
  } finally {
    if (listenerHandle && typeof listenerHandle.remove === 'function') {
      try {
        await listenerHandle.remove();
      } catch {}
    }
  }
}
