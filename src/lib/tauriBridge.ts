// MONOLITH — Safe Tauri v2 Desktop Bridge (Discord RPC, Mini-Player & 1-Click Installer Updater)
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
  subtitle?: string;
  coverUrl?: string;
  trackUrl?: string;
  jamUrl?: string;
  jamLabel?: string;
  trackLabel?: string;
  durationSec?: number;
  elapsedSec?: number;
  isPlaying: boolean;
}

export interface MiniPlayerStatePayload {
  title: string;
  artist: string;
  coverUrl?: string | null;
  isPlaying: boolean;
  isLiked: boolean;
  currentTime: number;
  duration: number;
  lyricLine?: string | null;
}

export type MiniPlayerAction =
  | 'toggle_play'
  | 'next'
  | 'prev'
  | 'toggle_like'
  | 'show_main'
  | 'close_mini'
  | 'request_state'
  | 'request_mini_state';

interface TauriEvent<T> {
  payload: T;
}

type TauriInvokeFn = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

interface TauriWindowHandle {
  startDragging?: () => Promise<void>;
  hide?: () => Promise<void>;
  show?: () => Promise<void>;
}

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
  window?: {
    getCurrentWindow?: () => TauriWindowHandle | null;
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

export async function getDesktopAppVersion(): Promise<string | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  try {
    const version = await invoke<string>('get_app_version');
    return typeof version === 'string' && version.trim().length > 0 ? version.trim() : null;
  } catch {
    return null;
  }
}

export async function setDesktopTrayLocale(locale: 'ru' | 'uk' | 'en'): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  try {
    await invoke('set_tray_locale', { locale });
  } catch {
    // Silent no-op outside Tauri or on older native binaries
  }
}

export async function syncDiscordPresence(payload: DiscordPresencePayload): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;

  try {
    const rawCover = payload.coverUrl?.trim();
    const cleanCover =
      rawCover &&
      rawCover.startsWith('https://') &&
      !rawCover.includes('localhost') &&
      !rawCover.includes('127.0.0.1') &&
      !rawCover.includes('/api/') &&
      rawCover.length < 250
        ? rawCover
        : null;

    const rawTrackUrl = payload.trackUrl?.trim();
    const cleanTrackUrl =
      rawTrackUrl &&
      rawTrackUrl.startsWith('https://') &&
      !rawTrackUrl.includes('localhost') &&
      !rawTrackUrl.includes('127.0.0.1') &&
      rawTrackUrl.length <= 256
        ? rawTrackUrl
        : 'https://monolith-audio.web.app';

    const rawJamUrl = payload.jamUrl?.trim();
    const cleanJamUrl =
      rawJamUrl &&
      rawJamUrl.startsWith('https://') &&
      !rawJamUrl.includes('localhost') &&
      !rawJamUrl.includes('127.0.0.1') &&
      rawJamUrl.length <= 256
        ? rawJamUrl
        : null;

    await invoke('update_discord_rpc', {
      title: payload.title,
      artist: payload.artist,
      album: payload.album?.trim() || null,
      subtitle: payload.subtitle?.trim() || null,
      coverUrl: cleanCover,
      trackUrl: cleanTrackUrl,
      jamUrl: cleanJamUrl,
      jamLabel: payload.jamLabel?.trim() || null,
      trackLabel: payload.trackLabel?.trim() || null,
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

export async function toggleMiniPlayer(): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  try {
    await invoke('toggle_mini_player');
  } catch {
    // Silent no-op outside Tauri or if unavailable
  }
}

export async function broadcastMiniPlayerState(
  payload: MiniPlayerStatePayload
): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  try {
    await invoke('broadcast_mini_state', { payload });
  } catch {
    // Silent no-op when mini window is closed
  }
}

function normalizeMiniPlayerState(raw: unknown): MiniPlayerStatePayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<MiniPlayerStatePayload>;
  return {
    title: typeof candidate.title === 'string' ? candidate.title : '',
    artist: typeof candidate.artist === 'string' ? candidate.artist : '',
    coverUrl: typeof candidate.coverUrl === 'string' ? candidate.coverUrl : null,
    isPlaying: Boolean(candidate.isPlaying),
    isLiked: Boolean(candidate.isLiked),
    currentTime:
      typeof candidate.currentTime === 'number' && Number.isFinite(candidate.currentTime)
        ? Math.max(0, candidate.currentTime)
        : 0,
    duration:
      typeof candidate.duration === 'number' && Number.isFinite(candidate.duration)
        ? Math.max(0, candidate.duration)
        : 0,
    lyricLine: typeof candidate.lyricLine === 'string' ? candidate.lyricLine : null,
  };
}

export async function getMiniPlayerState(): Promise<MiniPlayerStatePayload | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  try {
    const raw = await invoke<unknown>('get_mini_state');
    return normalizeMiniPlayerState(raw);
  } catch {
    return null;
  }
}

export async function sendMiniPlayerAction(action: MiniPlayerAction): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  try {
    await invoke('mini_player_action', { action });
  } catch {
    // Silent no-op
  }
}

export async function startMiniWindowDrag(): Promise<void> {
  if (typeof window === 'undefined' || !isTauri()) return;
  try {
    const win = window as unknown as { __TAURI__?: TauriGlobalApi };
    const currentWin = win.__TAURI__?.window?.getCurrentWindow?.();
    if (currentWin && typeof currentWin.startDragging === 'function') {
      await currentWin.startDragging();
      return;
    }
    const invoke = getTauriInvoke();
    if (invoke) {
      await invoke('plugin:window|start_dragging');
    }
  } catch {
    // Silent no-op
  }
}

export function listenTrayAction(onAction: (action: string) => void): () => void {
  if (typeof window === 'undefined') return () => {};

  let disposed = false;
  let lastAction = '';
  let lastActionAt = 0;
  let unlistenTauri: (() => void) | null = null;

  const deliver = (raw: unknown) => {
    if (disposed || typeof raw !== 'string') return;
    const action = raw.trim();
    if (!action) return;

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const isStateRequest = action === 'request_state' || action === 'request_mini_state';
    const dedupWindowMs = isStateRequest ? 150 : 120;
    // Deduplicate dual-channel delivery (Tauri emit_to + DOM eval fallback)
    if (action === lastAction && now - lastActionAt < dedupWindowMs) {
      return;
    }
    lastAction = action;
    lastActionAt = now;
    onAction(action);
  };

  const domListener = (ev: Event) => {
    deliver((ev as CustomEvent<string>).detail);
  };
  window.addEventListener('monolith-tray-action', domListener);

  const listen = getTauriEventListen();
  if (listen) {
    void listen<string>('monolith-tray-action', (ev) => {
      deliver(ev?.payload);
    })
      .then((unsub) => {
        if (disposed) {
          try {
            unsub();
          } catch {}
        } else {
          unlistenTauri = unsub;
        }
      })
      .catch(() => {
        // DOM CustomEvent bridge remains active
      });
  }

  return () => {
    disposed = true;
    window.removeEventListener('monolith-tray-action', domListener);
    if (unlistenTauri) {
      try {
        unlistenTauri();
      } catch {}
      unlistenTauri = null;
    }
  };
}

export function listenMiniPlayerState(
  onState: (state: MiniPlayerStatePayload) => void
): () => void {
  if (typeof window === 'undefined') return () => {};

  let disposed = false;
  let lastSerialized = '';
  let unlistenTauri: (() => void) | null = null;

  const deliver = (raw: unknown) => {
    if (disposed) return;
    const normalized = normalizeMiniPlayerState(raw);
    if (!normalized) return;

    const serialized = JSON.stringify(normalized);
    if (serialized === lastSerialized) return;
    lastSerialized = serialized;
    onState(normalized);
  };

  const domListener = (ev: Event) => {
    deliver((ev as CustomEvent<MiniPlayerStatePayload>).detail);
  };
  window.addEventListener('monolith-mini-state', domListener);

  const listen = getTauriEventListen();
  if (listen) {
    void listen<MiniPlayerStatePayload>('monolith-mini-state', (ev) => {
      deliver(ev?.payload);
    })
      .then((unsub) => {
        if (disposed) {
          try {
            unsub();
          } catch {}
        } else {
          unlistenTauri = unsub;
        }
      })
      .catch(() => {
        // DOM CustomEvent bridge remains active
      });
  }

  return () => {
    disposed = true;
    window.removeEventListener('monolith-mini-state', domListener);
    if (unlistenTauri) {
      try {
        unlistenTauri();
      } catch {}
      unlistenTauri = null;
    }
  };
}

export function listenMiniPlayerVisibility(
  onVisibility: (visible: boolean) => void
): () => void {
  if (typeof window === 'undefined') return () => {};

  let disposed = false;
  let lastVisible: boolean | null = null;
  let unlistenTauri: (() => void) | null = null;

  const deliver = (raw: unknown) => {
    if (disposed || typeof raw !== 'boolean') return;
    if (raw === lastVisible) return;
    lastVisible = raw;
    onVisibility(raw);
  };

  const domListener = (ev: Event) => {
    deliver((ev as CustomEvent<boolean>).detail);
  };
  window.addEventListener('monolith-mini-visibility', domListener);

  const listen = getTauriEventListen();
  if (listen) {
    void listen<boolean>('monolith-mini-visibility', (ev) => {
      deliver(ev?.payload);
    })
      .then((unsub) => {
        if (disposed) {
          try {
            unsub();
          } catch {}
        } else {
          unlistenTauri = unsub;
        }
      })
      .catch(() => {
        // DOM CustomEvent bridge remains active
      });
  }

  return () => {
    disposed = true;
    window.removeEventListener('monolith-mini-visibility', domListener);
    if (unlistenTauri) {
      try {
        unlistenTauri();
      } catch {}
      unlistenTauri = null;
    }
  };
}
