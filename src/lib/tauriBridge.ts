// MONOLITH — Safe Tauri v2 Desktop Bridge (Discord RPC & 1-Click Installer Updater)
'use client';

import { isTauri } from './platform';

export interface DesktopUpdateProgress {
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
}

export interface DiscordPresencePayload {
  title: string;
  artist: string;
  coverUrl?: string;
  durationSec?: number;
  elapsedSec?: number;
  isPlaying: boolean;
}

interface TauriEvent<T> {
  payload: T;
}

interface TauriGlobalApi {
  core?: {
    invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
  event?: {
    listen?: <T = unknown>(
      event: string,
      handler: (event: TauriEvent<T>) => void
    ) => Promise<() => void>;
  };
}

function getTauriApi(): TauriGlobalApi | null {
  if (typeof window === 'undefined' || !isTauri()) return null;
  const api = (window as unknown as { __TAURI__?: TauriGlobalApi }).__TAURI__;
  return api?.core?.invoke ? api : null;
}

export async function syncDiscordPresence(payload: DiscordPresencePayload): Promise<void> {
  const api = getTauriApi();
  if (!api?.core?.invoke) return;

  try {
    await api.core.invoke('update_discord_rpc', {
      title: payload.title,
      artist: payload.artist,
      coverUrl:
        payload.coverUrl && payload.coverUrl.startsWith('https://')
          ? payload.coverUrl
          : null,
      durationSec:
        typeof payload.durationSec === 'number' &&
        Number.isFinite(payload.durationSec) &&
        payload.durationSec > 0
          ? payload.durationSec
          : null,
      elapsedSec:
        typeof payload.elapsedSec === 'number' &&
        Number.isFinite(payload.elapsedSec) &&
        payload.elapsedSec >= 0
          ? payload.elapsedSec
          : null,
      isPlaying: Boolean(payload.isPlaying),
    });
  } catch {
    // Silent no-op if Discord is not running or command unavailable
  }
}

export async function clearDiscordPresence(): Promise<void> {
  const api = getTauriApi();
  if (!api?.core?.invoke) return;

  try {
    await api.core.invoke('clear_discord_rpc');
  } catch {
    // Silent no-op
  }
}

export async function installDesktopUpdate(
  downloadUrl: string,
  onProgress?: (progress: DesktopUpdateProgress) => void
): Promise<void> {
  const api = getTauriApi();
  if (!api?.core?.invoke) {
    throw new Error('Desktop updater is only available inside the Tauri app.');
  }

  let unlisten: (() => void) | null = null;
  if (api.event?.listen && onProgress) {
    try {
      unlisten = await api.event.listen<DesktopUpdateProgress>(
        'monolith-update-progress',
        (ev) => {
          if (ev?.payload && typeof ev.payload.percent === 'number') {
            onProgress(ev.payload);
          }
        }
      );
    } catch {
      unlisten = null;
    }
  }

  try {
    await api.core.invoke('download_and_install_update', { downloadUrl });
  } finally {
    if (unlisten) {
      try {
        unlisten();
      } catch {}
    }
  }
}
