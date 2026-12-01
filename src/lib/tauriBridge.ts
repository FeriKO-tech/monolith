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
  album?: string;
  coverUrl?: string;
  trackUrl?: string;
  durationSec?: number;
  elapsedSec?: number;
  isPlaying: boolean;
}

interface TauriEvent<T> {
  payload: T;
}

type TauriInvokeFn = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

interface TauriGlobalApi {
  core?: {
    invoke?: TauriInvokeFn;
  };
  event?: {
    listen?: <T = unknown>(
      event: string,
      handler: (event: TauriEvent<T>) => void
    ) => Promise<() => void>;
  };
}

interface TauriInternalsApi {
  invoke?: TauriInvokeFn;
}

function getTauriInvoke(): TauriInvokeFn | null {
  if (typeof window === 'undefined' || !isTauri()) return null;
  const win = window as unknown as {
    __TAURI__?: TauriGlobalApi;
    __TAURI_INTERNALS__?: TauriInternalsApi;
  };
  if (typeof win.__TAURI__?.core?.invoke === 'function') {
    return win.__TAURI__.core.invoke.bind(win.__TAURI__.core);
  }
  if (typeof win.__TAURI_INTERNALS__?.invoke === 'function') {
    return win.__TAURI_INTERNALS__.invoke.bind(win.__TAURI_INTERNALS__);
  }
  return null;
}

function getTauriEventListen() {
  if (typeof window === 'undefined' || !isTauri()) return null;
  const win = window as unknown as { __TAURI__?: TauriGlobalApi };
  return typeof win.__TAURI__?.event?.listen === 'function'
    ? win.__TAURI__.event.listen.bind(win.__TAURI__.event)
    : null;
}

export async function syncDiscordPresence(payload: DiscordPresencePayload): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;

  try {
    const cleanCover =
      payload.coverUrl &&
      payload.coverUrl.startsWith('https://') &&
      !payload.coverUrl.includes('localhost') &&
      !payload.coverUrl.includes('127.0.0.1') &&
      !payload.coverUrl.includes('/api/')
        ? payload.coverUrl
        : null;

    await invoke('update_discord_rpc', {
      title: payload.title,
      artist: payload.artist,
      album: payload.album?.trim() || null,
      coverUrl: cleanCover,
      trackUrl: payload.trackUrl?.startsWith('https://monolith-audio.web.app')
        ? payload.trackUrl
        : 'https://monolith-audio.web.app',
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
  const invoke = getTauriInvoke();
  if (!invoke) return;

  try {
    await invoke('clear_discord_rpc');
  } catch {
    // Silent no-op
  }
}

export async function installDesktopUpdate(
  downloadUrl: string,
  onProgress?: (progress: DesktopUpdateProgress) => void
): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('Desktop updater is only available inside the Tauri app.');
  }

  let unlisten: (() => void) | null = null;
  const listen = getTauriEventListen();
  if (listen && onProgress) {
    try {
      unlisten = await listen<DesktopUpdateProgress>(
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
    await invoke('download_and_install_update', { downloadUrl });
  } finally {
    if (unlisten) {
      try {
        unlisten();
      } catch {}
    }
  }
}
