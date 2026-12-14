// ECHOLITH - Safe Desktop Bridge for Electron and Tauri v2 (Discord RPC, Mini-Player & Updater)
'use client';

import { type EcholithDesktopBridge, isDesktopApp, isElectron, isTauri } from './platform';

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
  minimize?: () => Promise<void>;
  maximize?: () => Promise<void>;
  unmaximize?: () => Promise<void>;
  toggleMaximize?: () => Promise<void>;
  isMaximized?: () => Promise<boolean>;
  isDecorated?: () => Promise<boolean>;
  isFullscreen?: () => Promise<boolean>;
  setFullscreen?: (fullscreen: boolean) => Promise<void>;
  setTitle?: (title: string) => Promise<void>;
  close?: () => Promise<void>;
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
  opener?: {
    openUrl?: (url: string, openWith?: string) => Promise<void>;
  };
}

interface TauriInternalsApi {
  invoke?: TauriInvokeFn;
}

function getElectronBridge(): EcholithDesktopBridge | null {
  if (typeof window === 'undefined' || !isElectron()) return null;
  const win = window as unknown as { __ECHOLITH_DESKTOP__?: EcholithDesktopBridge };
  return win.__ECHOLITH_DESKTOP__ ?? null;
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

export async function invokeDesktop<T = unknown>(
  cmd: string,
  args?: Record<string, unknown>
): Promise<T> {
  const electron = getElectronBridge();
  if (electron && typeof electron.invoke === 'function') {
    return electron.invoke<T>(cmd, args);
  }
  const tauriInvoke = getTauriInvoke();
  if (tauriInvoke) {
    return tauriInvoke<T>(cmd, args);
  }
  throw new Error('Desktop bridge is unavailable outside Electron or Tauri.');
}

export async function listenDesktop<T = unknown>(
  event: string,
  cb: (payload: T) => void
): Promise<() => void> {
  const electron = getElectronBridge();
  if (electron && typeof electron.listen === 'function') {
    return electron.listen<T>(event, cb);
  }
  const tauriListen = getTauriEventListen();
  if (tauriListen) {
    return tauriListen<T>(event, (ev) => {
      cb(ev?.payload as T);
    });
  }
  return () => {};
}

export async function getDesktopAppVersion(): Promise<string | null> {
  if (!isDesktopApp()) return null;
  try {
    const electron = getElectronBridge();
    const version =
      electron && typeof electron.getVersion === 'function'
        ? await electron.getVersion()
        : await invokeDesktop<string>('get_app_version');
    return typeof version === 'string' && version.trim().length > 0 ? version.trim() : null;
  } catch {
    return null;
  }
}

export async function setDesktopTrayLocale(locale: 'ru' | 'uk' | 'en'): Promise<void> {
  if (!isDesktopApp()) return;
  try {
    await invokeDesktop('set_tray_locale', { locale });
  } catch {
    // Silent no-op outside desktop app or on older native binaries
  }
}

export async function syncDiscordPresence(payload: DiscordPresencePayload): Promise<void> {
  if (!isDesktopApp()) return;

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
        : 'https://echolith.web.app';

    const rawJamUrl = payload.jamUrl?.trim();
    const cleanJamUrl =
      rawJamUrl &&
      rawJamUrl.startsWith('https://') &&
      !rawJamUrl.includes('localhost') &&
      !rawJamUrl.includes('127.0.0.1') &&
      rawJamUrl.length <= 256
        ? rawJamUrl
        : null;

    await invokeDesktop('update_discord_rpc', {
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
  if (!isDesktopApp()) return;

  try {
    await invokeDesktop('clear_discord_rpc');
  } catch {
    // Silent no-op
  }
}

export async function installDesktopUpdate(
  downloadUrl: string,
  onProgress?: (progress: DesktopUpdateProgress) => void
): Promise<void> {
  if (!isDesktopApp()) {
    throw new Error('Desktop updater is only available inside the desktop app.');
  }

  let unlisten: (() => void) | null = null;
  if (onProgress) {
    try {
      unlisten = await listenDesktop<DesktopUpdateProgress>(
        'monolith-update-progress',
        (payload) => {
          if (payload && typeof payload.percent === 'number') {
            onProgress(payload);
          }
        }
      );
    } catch {
      unlisten = null;
    }
  }

  try {
    await invokeDesktop('download_and_install_update', { downloadUrl });
  } finally {
    if (unlisten) {
      try {
        unlisten();
      } catch {}
    }
  }
}

export async function focusMainWindow(): Promise<void> {
  if (!isDesktopApp()) return;
  try {
    if (isElectron()) {
      await invokeDesktop('focus_main_window');
    } else {
      await invokeDesktop('mini_player_action', { action: 'show_main' });
    }
  } catch {
    // Silent no-op
  }
}

export async function toggleMiniPlayer(): Promise<void> {
  if (!isDesktopApp()) return;
  try {
    await invokeDesktop('toggle_mini_player');
  } catch {
    // Silent no-op outside desktop app or if unavailable
  }
}

export async function broadcastMiniPlayerState(
  payload: MiniPlayerStatePayload
): Promise<void> {
  if (!isDesktopApp()) return;
  try {
    await invokeDesktop('broadcast_mini_state', { payload });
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
  if (!isDesktopApp()) return null;
  try {
    const raw = await invokeDesktop<unknown>('get_mini_state');
    return normalizeMiniPlayerState(raw);
  } catch {
    return null;
  }
}

export async function sendMiniPlayerAction(action: MiniPlayerAction): Promise<void> {
  if (!isDesktopApp()) return;
  try {
    await invokeDesktop('mini_player_action', { action });
  } catch {
    // Silent no-op
  }
}

function getTauriCurrentWindow(): TauriWindowHandle | null {
  if (typeof window === 'undefined' || !isTauri()) return null;
  const win = window as unknown as { __TAURI__?: TauriGlobalApi };
  return win.__TAURI__?.window?.getCurrentWindow?.() ?? null;
}

export async function startMiniWindowDrag(): Promise<void> {
  // Electron drags the frameless mini-player natively via CSS -webkit-app-region: drag
  if (typeof window === 'undefined' || isElectron() || !isTauri()) return;
  try {
    const currentWin = getTauriCurrentWindow();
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

export async function startMainWindowDrag(): Promise<void> {
  return startMiniWindowDrag();
}

export async function minimizeDesktopWindow(): Promise<void> {
  if (typeof window === 'undefined' || !isDesktopApp()) return;
  try {
    if (isElectron()) {
      await invokeDesktop('window_minimize');
      return;
    }
    if (isTauri()) {
      const currentWin = getTauriCurrentWindow();
      if (currentWin && typeof currentWin.minimize === 'function') {
        await currentWin.minimize();
        return;
      }
      const invoke = getTauriInvoke();
      if (invoke) {
        await invoke('plugin:window|minimize');
      }
    }
  } catch {
    // Silent no-op
  }
}

export async function toggleMaximizeDesktopWindow(): Promise<boolean> {
  if (typeof window === 'undefined' || !isDesktopApp()) return false;
  try {
    if (isElectron()) {
      const nextState = await invokeDesktop<boolean>('window_toggle_maximize');
      if (typeof nextState === 'boolean') return nextState;
      return await isDesktopWindowMaximized();
    }
    if (isTauri()) {
      const currentWin = getTauriCurrentWindow();
      if (currentWin && typeof currentWin.toggleMaximize === 'function') {
        await currentWin.toggleMaximize();
        return await isDesktopWindowMaximized();
      }
      const invoke = getTauriInvoke();
      if (invoke) {
        await invoke('plugin:window|toggle_maximize');
        return await isDesktopWindowMaximized();
      }
    }
    return false;
  } catch {
    return false;
  }
}

export async function isDesktopWindowMaximized(): Promise<boolean> {
  if (typeof window === 'undefined' || !isDesktopApp()) return false;
  try {
    if (isElectron()) {
      return Boolean(await invokeDesktop<boolean>('window_is_maximized'));
    }
    if (isTauri()) {
      const currentWin = getTauriCurrentWindow();
      if (currentWin && typeof currentWin.isMaximized === 'function') {
        return Boolean(await currentWin.isMaximized());
      }
      const invoke = getTauriInvoke();
      if (invoke) {
        return Boolean(await invoke<boolean>('plugin:window|is_maximized'));
      }
    }
    return false;
  } catch {
    return false;
  }
}

export async function isDesktopWindowDecorated(): Promise<boolean | null> {
  if (typeof window === 'undefined' || !isDesktopApp()) return null;
  try {
    if (isElectron()) {
      const bridge = getElectronBridge();
      return bridge?.isFrameless === true ? false : true;
    }
    if (isTauri()) {
      const currentWin = getTauriCurrentWindow();
      if (currentWin && typeof currentWin.isDecorated === 'function') {
        return Boolean(await currentWin.isDecorated());
      }
      const invoke = getTauriInvoke();
      if (invoke) {
        return Boolean(await invoke<boolean>('plugin:window|is_decorated'));
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Synchronous frameless check:
 * - Electron: checks explicit `window.__ECHOLITH_DESKTOP__.isFrameless === true` (instant, zero flicker on old <= 3.4.0 .exe).
 * - Tauri: returns `null` (must be confirmed asynchronously via `isFramelessDesktopWindow()`).
 * - Web/Mobile: returns `false`.
 */
export function isFramelessDesktopWindowSync(): boolean | null {
  if (typeof window === 'undefined' || !isDesktopApp()) return false;
  if (isElectron()) {
    return getElectronBridge()?.isFrameless === true;
  }
  return null;
}

/**
 * Authoritative check confirming the host desktop window has NO native OS frame:
 * - Electron: true ONLY when `window.__ECHOLITH_DESKTOP__?.isFrameless === true`.
 * - Tauri: true ONLY when `isDecorated()` explicitly resolves to `false`.
 */
export async function isFramelessDesktopWindow(): Promise<boolean> {
  if (typeof window === 'undefined' || !isDesktopApp()) return false;
  if (isElectron()) {
    return getElectronBridge()?.isFrameless === true;
  }
  if (isTauri()) {
    const decorated = await isDesktopWindowDecorated();
    return decorated === false;
  }
  return false;
}

export async function isDesktopWindowFullscreen(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (Boolean(document.fullscreenElement)) return true;
  if (!isTauri()) return false;
  try {
    const currentWin = getTauriCurrentWindow();
    if (currentWin && typeof currentWin.isFullscreen === 'function') {
      return Boolean(await currentWin.isFullscreen());
    }
    const invoke = getTauriInvoke();
    if (invoke) {
      return Boolean(await invoke<boolean>('plugin:window|is_fullscreen'));
    }
  } catch {}
  return false;
}

export async function closeDesktopWindow(): Promise<void> {
  if (typeof window === 'undefined' || !isDesktopApp()) return;
  try {
    if (isElectron()) {
      await invokeDesktop('window_close');
      return;
    }
    if (isTauri()) {
      const currentWin = getTauriCurrentWindow();
      if (currentWin && typeof currentWin.close === 'function') {
        await currentWin.close();
        return;
      }
      const invoke = getTauriInvoke();
      if (invoke) {
        await invoke('plugin:window|close');
      }
    }
  } catch {
    // Silent no-op
  }
}

export async function setDesktopWindowTitle(
  windowTitle: string,
  trayTooltip?: string
): Promise<void> {
  if (typeof window === 'undefined') return;
  const cleanTitle = windowTitle.trim() || 'ECHOLITH';
  const cleanTooltip = (trayTooltip ?? windowTitle).trim() || 'ECHOLITH';

  try {
    document.title = cleanTitle;
  } catch {}

  if (!isDesktopApp()) return;

  if (isElectron()) {
    try {
      await invokeDesktop('window_set_title', {
        title: cleanTitle,
        trayTooltip: cleanTooltip,
      });
    } catch {
      // Silent no-op on older Electron builds without window_set_title
    }
    return;
  }

  if (isTauri()) {
    try {
      const invoke = getTauriInvoke();
      if (invoke) {
        await invoke('set_desktop_now_playing_title', {
          windowTitle: cleanTitle,
          trayTooltip: cleanTooltip,
        });
        return;
      }
    } catch {
      // Fallback for older Tauri binaries without set_desktop_now_playing_title
    }
    try {
      const currentWin = getTauriCurrentWindow();
      if (currentWin && typeof currentWin.setTitle === 'function') {
        await currentWin.setTitle(cleanTitle);
        return;
      }
      const invoke = getTauriInvoke();
      if (invoke) {
        await invoke('plugin:window|set_title', { value: cleanTitle });
      }
    } catch {}
  }
}

export function listenDesktopWindowMaximized(
  onChange: (maximized: boolean) => void
): () => void {
  if (typeof window === 'undefined' || !isDesktopApp()) return () => {};

  let disposed = false;
  let unlisten: (() => void) | null = null;

  void listenDesktop<boolean>('echolith-window-maximized', (payload) => {
    if (!disposed && typeof payload === 'boolean') {
      onChange(payload);
    }
  })
    .then((unsub) => {
      if (disposed) {
        try {
          unsub();
        } catch {}
      } else {
        unlisten = unsub;
      }
    })
    .catch(() => {
      // Ignore on shells without echolith-window-maximized event
    });

  return () => {
    disposed = true;
    if (unlisten) {
      try {
        unlisten();
      } catch {}
      unlisten = null;
    }
  };
}

export function listenDesktopCheckUpdates(onCheck: () => void): () => void {
  if (typeof window === 'undefined' || !isDesktopApp()) return () => {};

  let disposed = false;
  let unlisten: (() => void) | null = null;

  void listenDesktop<unknown>('echolith-check-updates', () => {
    if (!disposed) {
      onCheck();
    }
  })
    .then((unsub) => {
      if (disposed) {
        try {
          unsub();
        } catch {}
      } else {
        unlisten = unsub;
      }
    })
    .catch(() => {
      // Ignore on shells without echolith-check-updates event
    });

  return () => {
    disposed = true;
    if (unlisten) {
      try {
        unlisten();
      } catch {}
      unlisten = null;
    }
  };
}

export async function openExternalUrl(rawUrl: string): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const trimmed = (rawUrl || '').trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;

  if (isElectron()) {
    try {
      await invokeDesktop('open_external_url', { url: trimmed });
      return true;
    } catch {
      // Fall back to window.open which Electron main redirects via shell.openExternal
    }
  }

  if (isTauri()) {
    const invoke = getTauriInvoke();
    if (invoke) {
      try {
        await invoke('open_external_url', { url: trimmed });
        return true;
      } catch {}
    }
    try {
      const win = window as unknown as { __TAURI__?: TauriGlobalApi };
      if (typeof win.__TAURI__?.opener?.openUrl === 'function') {
        await win.__TAURI__.opener.openUrl(trimmed);
        return true;
      }
    } catch {}
    if (invoke) {
      try {
        await invoke('plugin:opener|open_url', { path: trimmed });
        return true;
      } catch {}
    }
  }

  try {
    window.open(trimmed, '_blank', 'noopener,noreferrer');
    return true;
  } catch {
    return false;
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

  if (isDesktopApp()) {
    void listenDesktop<string>('monolith-tray-action', (payload) => {
      deliver(payload);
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

  if (isDesktopApp()) {
    void listenDesktop<MiniPlayerStatePayload>('monolith-mini-state', (payload) => {
      deliver(payload);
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

  if (isDesktopApp()) {
    void listenDesktop<boolean>('monolith-mini-visibility', (payload) => {
      deliver(payload);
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
