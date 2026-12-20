'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  screen,
  session,
  shell,
  Tray,
} = require('electron');
const { autoUpdater } = require('electron-updater');
const { DiscordRpcClient } = require('./discordRpc');

autoUpdater.autoDownload = false;
autoUpdater.autoInstallOnAppQuit = true;
autoUpdater.allowPrerelease = false;

const APP_ID = 'app.monolith.audio';
const APP_WEB_URL = 'https://echolith.web.app';
const MINI_WEB_URL = 'https://echolith.web.app/?mini=1';
const ALLOWED_UPDATE_PREFIXES = [
  'https://github.com/FeriKO-tech/echolith-releases/releases/download/',
  'https://github.com/FeriKO-tech/monolith-releases/releases/download/',
];
const PRELOAD_PATH = path.join(__dirname, 'preload.js');
const ICON_PATH = path.join(__dirname, 'assets', 'icon.ico');
const MINI_WIDTH = 368;
const MINI_HEIGHT = 136;

const TRUSTED_APP_ORIGINS = new Set([
  'https://echolith.web.app',
  'https://monolith-audio.web.app',
]);

// GPU and 144 Hz rendering switches (keep CalculateNativeWinOcclusion enabled so hidden windows stay cool)
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-smooth-scrolling');
app.commandLine.appendSwitch('force_high_performance_gpu');

if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID);
}

const WINDOW_BORDER_DEFAULT = '#2c2c36';
const WINDOW_BORDER_FOCUSED = '#2e2e38';
const WINDOW_BORDER_BLURRED = '#1a1a22';

function applyWindowAccentColor(win, color) {
  if (!win || win.isDestroyed()) return;
  if (typeof win.setAccentColor !== 'function') return;
  try {
    win.setAccentColor(color);
  } catch {
    // Ignore on platforms/DWM builds that do not support setAccentColor
  }
}

let mainWindow = null;
let miniWindow = null;
let tray = null;
let trayLocale = 'ru';
let lastMiniState = null;
let isQuitting = false;
let isUpdateInProgress = false;
let lastNormalWindowBounds = null;
let windowStateSaveTimer = null;

const DEFAULT_MAIN_WIDTH = 1280;
const DEFAULT_MAIN_HEIGHT = 820;
const MIN_MAIN_WIDTH = 960;
const MIN_MAIN_HEIGHT = 640;
const WINDOW_STATE_DEBOUNCE_MS = 500;

function getWindowStatePath() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function isRectVisibleOnDisplays(bounds) {
  if (!bounds || typeof bounds !== 'object') return false;
  const { x, y, width, height } = bounds;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    return false;
  }

  let displays = [];
  try {
    displays = screen.getAllDisplays();
  } catch {
    return false;
  }
  if (!Array.isArray(displays) || displays.length === 0) return false;

  const winLeft = x;
  const winTop = y;
  const winRight = x + width;
  const titlebarBottom = y + Math.min(height, 48);

  for (const display of displays) {
    const area = display?.workArea || display?.bounds;
    if (!area) continue;
    const areaLeft = area.x;
    const areaTop = area.y;
    const areaRight = area.x + area.width;
    const areaBottom = area.y + area.height;
    const overlapX = Math.min(winRight, areaRight) - Math.max(winLeft, areaLeft);
    const overlapY = Math.min(titlebarBottom, areaBottom) - Math.max(winTop, areaTop);
    if (overlapX >= 120 && overlapY >= 24) {
      return true;
    }
  }

  return false;
}

function loadSavedWindowState() {
  const fallback = {
    width: DEFAULT_MAIN_WIDTH,
    height: DEFAULT_MAIN_HEIGHT,
    x: undefined,
    y: undefined,
    maximized: false,
    hasValidPosition: false,
  };

  try {
    const raw = fs.readFileSync(getWindowStatePath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return fallback;

    const width = Number(parsed.width);
    const height = Number(parsed.height);
    const x = Number(parsed.x);
    const y = Number(parsed.y);
    const maximized = Boolean(parsed.maximized);

    const validSize =
      Number.isFinite(width) &&
      Number.isFinite(height) &&
      width >= MIN_MAIN_WIDTH &&
      width <= 7680 &&
      height >= MIN_MAIN_HEIGHT &&
      height <= 4320;

    const safeWidth = validSize ? Math.round(width) : DEFAULT_MAIN_WIDTH;
    const safeHeight = validSize ? Math.round(height) : DEFAULT_MAIN_HEIGHT;

    const hasValidPosition =
      Number.isFinite(x) &&
      Number.isFinite(y) &&
      isRectVisibleOnDisplays({ x: Math.round(x), y: Math.round(y), width: safeWidth, height: safeHeight });

    if (hasValidPosition) {
      lastNormalWindowBounds = {
        width: safeWidth,
        height: safeHeight,
        x: Math.round(x),
        y: Math.round(y),
      };
    }

    return {
      width: safeWidth,
      height: safeHeight,
      x: hasValidPosition ? Math.round(x) : undefined,
      y: hasValidPosition ? Math.round(y) : undefined,
      maximized,
      hasValidPosition,
    };
  } catch {
    return fallback;
  }
}

function saveWindowStateNow(win) {
  if (windowStateSaveTimer) {
    clearTimeout(windowStateSaveTimer);
    windowStateSaveTimer = null;
  }
  if (!win || win.isDestroyed() || win.isMinimized()) return;

  try {
    const isMaximized = win.isMaximized();
    const isFullScreen = win.isFullScreen();
    if (!isMaximized && !isFullScreen) {
      const bounds = win.getBounds();
      if (bounds.width >= MIN_MAIN_WIDTH && bounds.height >= MIN_MAIN_HEIGHT) {
        lastNormalWindowBounds = {
          width: bounds.width,
          height: bounds.height,
          x: bounds.x,
          y: bounds.y,
        };
      }
    }

    const base = lastNormalWindowBounds || win.getNormalBounds?.() || win.getBounds();
    if (!base || base.width < MIN_MAIN_WIDTH || base.height < MIN_MAIN_HEIGHT) return;

    const snapshot = {
      width: Math.round(base.width),
      height: Math.round(base.height),
      x: Math.round(base.x),
      y: Math.round(base.y),
      maximized: isMaximized,
    };
    const filePath = getWindowStatePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(snapshot, null, 2), 'utf8');
  } catch {
    // Non-fatal: window geometry persistence must never block app lifecycle
  }
}

function scheduleWindowStateSave(win) {
  if (!win || win.isDestroyed()) return;
  if (windowStateSaveTimer) {
    clearTimeout(windowStateSaveTimer);
  }
  windowStateSaveTimer = setTimeout(() => {
    windowStateSaveTimer = null;
    saveWindowStateNow(win);
  }, WINDOW_STATE_DEBOUNCE_MS);
}

function attachNativeWebContentsLock(win) {
  if (!win || win.isDestroyed()) return;
  const wc = win.webContents;

  const lockZoom = () => {
    if (win.isDestroyed()) return;
    try {
      void wc.setVisualZoomLevelLimits(1, 1).catch(() => {});
      wc.setZoomFactor(1);
      wc.setZoomLevel(0);
    } catch {}
  };

  lockZoom();
  wc.on('did-finish-load', lockZoom);
  wc.on('did-navigate-in-page', lockZoom);

  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;

    const key = String(input.key || '').toLowerCase();
    const code = String(input.code || '');
    const ctrlOrMeta = Boolean(input.control || input.meta);

    if (key === 'f5' || key === 'f7') {
      event.preventDefault();
      return;
    }

    if (app.isPackaged && (key === 'f12' || (ctrlOrMeta && input.shift && key === 'i'))) {
      event.preventDefault();
      return;
    }

    if (ctrlOrMeta) {
      if (
        key === 'r' ||
        key === 'p' ||
        key === 's' ||
        key === 'u' ||
        key === '+' ||
        key === '-' ||
        key === '=' ||
        key === '_' ||
        key === '0' ||
        code === 'Equal' ||
        code === 'Minus' ||
        code === 'NumpadAdd' ||
        code === 'NumpadSubtract' ||
        code === 'Digit0' ||
        code === 'Numpad0'
      ) {
        event.preventDefault();
      }
    }
  });

  wc.on('context-menu', (_event, params) => {
    if (!params || !params.isEditable) {
      return;
    }
    const flags = params.editFlags || {};
    const editMenu = Menu.buildFromTemplate([
      { role: 'cut', enabled: Boolean(flags.canCut) },
      { role: 'copy', enabled: Boolean(flags.canCopy) },
      { role: 'paste', enabled: Boolean(flags.canPaste) },
      { type: 'separator' },
      { role: 'selectAll', enabled: Boolean(flags.canSelectAll) },
    ]);
    editMenu.popup({ window: win });
  });
}

const discordRpc = new DiscordRpcClient();

function parseUrlSafe(raw) {
  if (typeof raw !== 'string') return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function isTrustedSender(ipcEvent) {
  const senderUrl = ipcEvent?.senderFrame?.url || ipcEvent?.sender?.getURL?.() || '';
  const parsed = parseUrlSafe(senderUrl);
  return Boolean(parsed && TRUSTED_APP_ORIGINS.has(parsed.origin));
}

function isTrustedMediaOrigin(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  const parsed = parseUrlSafe(rawUrl.trim());
  if (!parsed) return false;
  if (parsed.protocol === 'app:' || parsed.protocol === 'file:') {
    return true;
  }
  if (TRUSTED_APP_ORIGINS.has(parsed.origin)) {
    return true;
  }
  if (
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  ) {
    return true;
  }
  return false;
}

function configureSessionPermissions() {
  const defaultSession = session.defaultSession;
  if (!defaultSession) return;

  defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const originUrl =
      details?.requestingUrl || details?.securityOrigin || webContents?.getURL?.() || '';
    if (!isTrustedMediaOrigin(originUrl)) {
      callback(false);
      return;
    }

    if (permission === 'media') {
      const mediaTypes = Array.isArray(details?.mediaTypes) ? details.mediaTypes : [];
      const wantsAudio = mediaTypes.length === 0 || mediaTypes.includes('audio');
      const wantsVideo = mediaTypes.includes('video');
      callback(wantsAudio && !wantsVideo);
      return;
    }

    if (
      permission === 'audioCapture' ||
      permission === 'fullscreen' ||
      permission === 'clipboard-sanitized-write' ||
      permission === 'mediaKeySystem'
    ) {
      callback(true);
      return;
    }

    callback(false);
  });

  defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    const originUrl =
      requestingOrigin || details?.securityOrigin || webContents?.getURL?.() || '';
    if (!isTrustedMediaOrigin(originUrl)) {
      return false;
    }

    if (permission === 'media') {
      const mediaType = typeof details?.mediaType === 'string' ? details.mediaType : '';
      if (mediaType === 'video') return false;
      return mediaType === 'audio' || mediaType === '';
    }

    return (
      permission === 'audioCapture' ||
      permission === 'fullscreen' ||
      permission === 'clipboard-sanitized-write' ||
      permission === 'mediaKeySystem'
    );
  });
}

function isAllowedOAuthPopupUrl(raw) {
  if (raw === 'about:blank') return true;
  const parsed = parseUrlSafe(raw);
  if (!parsed || parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  return (
    host === 'echolith.web.app' ||
    host === 'monolith-audio.web.app' ||
    host === 'accounts.google.com' ||
    host === 'google.com' ||
    host.endsWith('.google.com') ||
    host.endsWith('.firebaseapp.com')
  );
}

function openExternalSafely(raw) {
  const parsed = parseUrlSafe(raw);
  if (!parsed) return;
  if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
    void shell.openExternal(parsed.toString()).catch(() => {});
  }
}

function extractDeepLinkFromArgv(argv) {
  if (!Array.isArray(argv)) return null;
  for (const arg of argv.slice(1)) {
    if (typeof arg !== 'string' || arg.startsWith('-')) continue;
    const trimmed = arg.trim();
    const parsed = parseUrlSafe(trimmed);
    if (!parsed) continue;
    if (parsed.protocol === 'https:' && TRUSTED_APP_ORIGINS.has(parsed.origin)) {
      return parsed.toString();
    }
    if (parsed.protocol === 'echolith:' || parsed.protocol === 'monolith:') {
      return parsed.toString();
    }
  }
  return null;
}

function sendToWindow(win, channel, payload) {
  if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) {
    return;
  }
  win.webContents.send(channel, payload);
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function toggleMainWindowVisibility() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
    mainWindow.hide();
  } else {
    showMainWindow();
  }
}

function dispatchTrayAction(action) {
  sendToWindow(mainWindow, 'monolith-tray-action', action);
}

function emitMiniVisibility(visible) {
  const flag = Boolean(visible);
  sendToWindow(mainWindow, 'monolith-mini-visibility', flag);
  sendToWindow(miniWindow, 'monolith-mini-visibility', flag);
}

function pushStateToMiniWindow(payload) {
  if (!miniWindow || miniWindow.isDestroyed() || !miniWindow.isVisible()) return;
  sendToWindow(miniWindow, 'monolith-mini-state', payload);
}

function pushCachedMiniState() {
  if (lastMiniState !== null) {
    pushStateToMiniWindow(lastMiniState);
  }
}

function handleDeepLink(rawUrl) {
  if (!rawUrl || !mainWindow || mainWindow.isDestroyed()) return;
  sendToWindow(mainWindow, 'monolith-deep-link', rawUrl);
  const parsed = parseUrlSafe(rawUrl);
  if (
    parsed &&
    TRUSTED_APP_ORIGINS.has(parsed.origin) &&
    (parsed.searchParams.has('jam') ||
      parsed.searchParams.has('track') ||
      parsed.searchParams.has('profile'))
  ) {
    void mainWindow.loadURL(parsed.toString()).catch(() => {});
  }
}

function getTrayLabels(locale) {
  const code = typeof locale === 'string' ? locale.trim().toLowerCase() : 'en';
  if (code === 'ru') {
    return {
      toggleMain: 'Показать / Скрыть',
      miniPlayer: 'Мини-плеер',
      togglePlay: 'Пауза / Воспроизведение',
      next: 'Следующий трек',
      prev: 'Предыдущий трек',
      checkUpdates: 'Проверить обновления',
      quit: 'Выход',
    };
  }
  if (code === 'uk') {
    return {
      toggleMain: 'Показати / Сховати',
      miniPlayer: 'Міні-плеєр',
      togglePlay: 'Пауза / Відтворення',
      next: 'Наступний трек',
      prev: 'Попередній трек',
      checkUpdates: 'Перевірити оновлення',
      quit: 'Вихід',
    };
  }
  return {
    toggleMain: 'Show / Hide',
    miniPlayer: 'Mini Player',
    togglePlay: 'Play / Pause',
    next: 'Next Track',
    prev: 'Previous Track',
    checkUpdates: 'Check for Updates',
    quit: 'Quit',
  };
}

function triggerTrayUpdateCheck() {
  const hadWindow = Boolean(mainWindow && !mainWindow.isDestroyed());
  showMainWindow();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (hadWindow && !mainWindow.webContents.isLoadingMainFrame()) {
    sendToWindow(mainWindow, 'echolith-check-updates', true);
  } else {
    mainWindow.webContents.once('did-finish-load', () => {
      sendToWindow(mainWindow, 'echolith-check-updates', true);
    });
  }
}

function buildTrayMenu(locale) {
  const labels = getTrayLabels(locale);
  return Menu.buildFromTemplate([
    {
      label: labels.toggleMain,
      click: () => toggleMainWindowVisibility(),
    },
    {
      label: labels.miniPlayer,
      click: () => toggleMiniPlayerWindow(),
    },
    { type: 'separator' },
    {
      label: labels.togglePlay,
      click: () => dispatchTrayAction('toggle_play'),
    },
    {
      label: labels.next,
      click: () => dispatchTrayAction('next'),
    },
    {
      label: labels.prev,
      click: () => dispatchTrayAction('prev'),
    },
    { type: 'separator' },
    {
      label: labels.checkUpdates,
      click: () => triggerTrayUpdateCheck(),
    },
    { type: 'separator' },
    {
      label: labels.quit,
      click: () => quitApp(),
    },
  ]);
}

function loadAppIcon() {
  if (fs.existsSync(ICON_PATH)) {
    const img = nativeImage.createFromPath(ICON_PATH);
    if (!img.isEmpty()) return img;
  }
  return undefined;
}

function createTray() {
  if (tray) return;
  const icon = loadAppIcon();
  tray = new Tray(icon || nativeImage.createEmpty());
  tray.setToolTip('ECHOLITH');
  tray.setContextMenu(buildTrayMenu(trayLocale));

  tray.on('click', () => {
    showMainWindow();
  });
  tray.on('double-click', () => {
    showMainWindow();
  });
}

function createMainWindow(initialDeepLink) {
  const savedState = loadSavedWindowState();
  const winOptions = {
    width: savedState.width,
    height: savedState.height,
    minWidth: MIN_MAIN_WIDTH,
    minHeight: MIN_MAIN_HEIGHT,
    frame: false,
    resizable: true,
    title: 'ECHOLITH',
    icon: ICON_PATH,
    backgroundColor: '#09090d',
    accentColor: WINDOW_BORDER_DEFAULT,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  };

  if (savedState.hasValidPosition) {
    winOptions.x = savedState.x;
    winOptions.y = savedState.y;
  } else {
    winOptions.center = true;
  }

  const win = new BrowserWindow(winOptions);

  mainWindow = win;
  win.setMenu(null);
  win.setMenuBarVisibility(false);
  attachNativeWebContentsLock(win);

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      if (savedState.maximized) {
        win.maximize();
      }
      win.show();
      sendToWindow(win, 'echolith-window-maximized', win.isMaximized());
    }
  });

  win.on('resize', () => {
    scheduleWindowStateSave(win);
  });

  win.on('move', () => {
    scheduleWindowStateSave(win);
  });

  win.on('maximize', () => {
    sendToWindow(win, 'echolith-window-maximized', true);
    scheduleWindowStateSave(win);
  });

  win.on('unmaximize', () => {
    sendToWindow(win, 'echolith-window-maximized', false);
    scheduleWindowStateSave(win);
  });

  win.on('focus', () => {
    applyWindowAccentColor(win, WINDOW_BORDER_FOCUSED);
  });

  win.on('blur', () => {
    applyWindowAccentColor(win, WINDOW_BORDER_BLURRED);
  });

  win.webContents.on('did-finish-load', () => {
    if (!win.isDestroyed()) {
      sendToWindow(win, 'echolith-window-maximized', win.isMaximized());
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedOAuthPopupUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          backgroundColor: '#09090d',
          icon: ICON_PATH,
          width: 520,
          height: 680,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    openExternalSafely(url);
    return { action: 'deny' };
  });

  win.webContents.on('did-create-window', (childWin) => {
    childWin.setMenuBarVisibility(false);
    childWin.webContents.on('will-navigate', (navEvent, targetUrl) => {
      if (!isAllowedOAuthPopupUrl(targetUrl)) {
        navEvent.preventDefault();
        openExternalSafely(targetUrl);
      }
    });
    childWin.webContents.setWindowOpenHandler(({ url }) => {
      if (isAllowedOAuthPopupUrl(url)) {
        return { action: 'allow' };
      }
      openExternalSafely(url);
      return { action: 'deny' };
    });
  });

  win.webContents.on('will-navigate', (navEvent, targetUrl) => {
    if (isAllowedOAuthPopupUrl(targetUrl)) return;
    navEvent.preventDefault();
    openExternalSafely(targetUrl);
  });

  win.on('close', (event) => {
    saveWindowStateNow(win);
    if (!isQuitting) {
      event.preventDefault();
      win.hide();
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  const parsedDeep = initialDeepLink ? parseUrlSafe(initialDeepLink) : null;
  const startUrl =
    parsedDeep && TRUSTED_APP_ORIGINS.has(parsedDeep.origin)
      ? parsedDeep.toString()
      : APP_WEB_URL;

  void win.loadURL(startUrl);

  if (initialDeepLink && (!parsedDeep || !TRUSTED_APP_ORIGINS.has(parsedDeep.origin))) {
    win.webContents.once('did-finish-load', () => {
      sendToWindow(win, 'monolith-deep-link', initialDeepLink);
    });
  }
}

function hideMiniPlayerWindow() {
  if (miniWindow && !miniWindow.isDestroyed()) {
    miniWindow.hide();
  }
  emitMiniVisibility(false);
}

function revealMiniPlayerWindow(win) {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) {
    win.restore();
  }
  win.setAlwaysOnTop(true, 'floating');
  win.show();
  win.focus();
  emitMiniVisibility(true);
  pushCachedMiniState();
  dispatchTrayAction('request_state');
}

function toggleMiniPlayerWindow() {
  if (miniWindow && !miniWindow.isDestroyed()) {
    if (miniWindow.isVisible()) {
      hideMiniPlayerWindow();
    } else {
      revealMiniPlayerWindow(miniWindow);
    }
    return;
  }

  const win = new BrowserWindow({
    width: MINI_WIDTH,
    height: MINI_HEIGHT,
    useContentSize: true,
    title: 'ECHOLITH Mini',
    icon: ICON_PATH,
    backgroundColor: '#09090d',
    accentColor: WINDOW_BORDER_DEFAULT,
    frame: false,
    alwaysOnTop: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  miniWindow = win;
  win.setMenu(null);
  win.setMenuBarVisibility(false);
  attachNativeWebContentsLock(win);

  win.on('focus', () => {
    applyWindowAccentColor(win, WINDOW_BORDER_FOCUSED);
  });

  win.on('blur', () => {
    applyWindowAccentColor(win, WINDOW_BORDER_BLURRED);
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (navEvent, targetUrl) => {
    const parsed = parseUrlSafe(targetUrl);
    if (parsed && TRUSTED_APP_ORIGINS.has(parsed.origin)) return;
    navEvent.preventDefault();
    openExternalSafely(targetUrl);
  });

  win.once('ready-to-show', () => {
    if (miniWindow === win && !win.isDestroyed()) {
      revealMiniPlayerWindow(win);
    }
  });

  win.webContents.on('did-finish-load', () => {
    if (miniWindow === win && !win.isDestroyed() && win.isVisible()) {
      emitMiniVisibility(true);
      pushCachedMiniState();
      dispatchTrayAction('request_state');
    }
  });

  win.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      hideMiniPlayerWindow();
    }
  });

  win.on('closed', () => {
    if (miniWindow === win) {
      miniWindow = null;
      emitMiniVisibility(false);
    }
  });

  void win.loadURL(MINI_WEB_URL);
}

function registerGlobalShortcuts() {
  const bindings = [
    ['MediaPlayPause', 'toggle_play'],
    ['MediaNextTrack', 'next'],
    ['MediaPreviousTrack', 'prev'],
    ['CommandOrControl+Alt+L', 'toggle_like'],
  ];
  for (const [accelerator, action] of bindings) {
    try {
      globalShortcut.register(accelerator, () => {
        dispatchTrayAction(action);
      });
    } catch {
      // Ignore shortcut conflicts with other desktop apps
    }
  }
}

function emitUpdateProgress(percent, downloadedBytes, totalBytes) {
  const payload = { percent, downloadedBytes, totalBytes };
  sendToWindow(mainWindow, 'monolith-update-progress', payload);
  sendToWindow(miniWindow, 'monolith-update-progress', payload);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function renameWithRetry(srcPath, destPath) {
  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      try {
        await fs.promises.unlink(destPath);
      } catch (unlinkErr) {
        if (unlinkErr && unlinkErr.code !== 'ENOENT') {
          throw unlinkErr;
        }
      }
      await fs.promises.rename(srcPath, destPath);
      return;
    } catch (err) {
      lastErr = err;
      const retryable = err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES');
      if (retryable && attempt < 3) {
        await sleep(250);
      } else {
        break;
      }
    }
  }
  throw lastErr;
}

async function tryAutoUpdaterInstall() {
  if (!app.isPackaged) {
    return false;
  }

  let lastPercent = -1;
  let lastEmitAt = 0;
  let lastDownloaded = 0;
  let lastTotal = 0;

  let resolveDownloaded;
  let rejectDownloaded;
  const downloadedPromise = new Promise((resolve, reject) => {
    resolveDownloaded = resolve;
    rejectDownloaded = reject;
  });

  const onProgress = (info) => {
    const percent = Math.max(0, Math.min(100, Math.floor(Number(info?.percent) || 0)));
    const downloadedBytes = Math.max(0, Math.floor(Number(info?.transferred) || 0));
    const totalBytes = Math.max(0, Math.floor(Number(info?.total) || 0));
    lastDownloaded = downloadedBytes;
    lastTotal = totalBytes;
    const now = Date.now();
    if (percent !== lastPercent || now - lastEmitAt >= 180) {
      lastPercent = percent;
      lastEmitAt = now;
      emitUpdateProgress(percent, downloadedBytes, totalBytes);
    }
  };

  const onDownloaded = () => {
    resolveDownloaded();
  };

  const onError = (err) => {
    rejectDownloaded(err instanceof Error ? err : new Error(String(err || 'Auto-updater error')));
  };

  autoUpdater.on('download-progress', onProgress);
  autoUpdater.once('update-downloaded', onDownloaded);
  autoUpdater.once('error', onError);

  try {
    emitUpdateProgress(0, 0, 0);
    const checkResult = await autoUpdater.checkForUpdates();
    const remoteVersion =
      typeof checkResult?.updateInfo?.version === 'string'
        ? checkResult.updateInfo.version.trim()
        : '';
    const hasNewer =
      Boolean(remoteVersion) &&
      remoteVersion !== app.getVersion() &&
      checkResult?.isUpdateAvailable !== false;

    if (!hasNewer) {
      return false;
    }

    await Promise.all([autoUpdater.downloadUpdate(), downloadedPromise]);

    emitUpdateProgress(100, lastDownloaded, Math.max(lastTotal, lastDownloaded));
    isQuitting = true;
    discordRpc.destroy();
    setTimeout(() => {
      try {
        autoUpdater.quitAndInstall(true, true);
      } catch {
        quitApp();
      }
    }, 150);
    return true;
  } catch (err) {
    console.warn('[ECHOLITH UPDATER] electron-updater failed, falling back to direct installer:', err?.message || err);
    return false;
  } finally {
    autoUpdater.removeListener('download-progress', onProgress);
    autoUpdater.removeListener('update-downloaded', onDownloaded);
    autoUpdater.removeListener('error', onError);
    // Avoid unhandled rejection if downloadUpdate threw after error event fired
    downloadedPromise.catch(() => {});
  }
}

async function downloadAndInstallUpdateFallback(trimmed) {
  const filePath = path.join(os.tmpdir(), 'echolith-setup-update.exe');
  const partPath = `${filePath}.part`;
  let writeStream = null;
  const controller = new AbortController();
  const connectTimer = setTimeout(() => controller.abort(), 30_000);

  try {
    const response = await fetch(trimmed, {
      method: 'GET',
      headers: {
        'User-Agent': `ECHOLITH-Desktop-Updater/${app.getVersion()}`,
        Accept: 'application/octet-stream',
      },
      redirect: 'follow',
      signal: controller.signal,
    });
    clearTimeout(connectTimer);

    const finalUrl = parseUrlSafe(response.url || trimmed);
    if (!finalUrl || finalUrl.protocol !== 'https:') {
      throw new Error('Blocked: update redirect left HTTPS');
    }
    if (!response.ok || !response.body) {
      throw new Error(`Update server returned HTTP ${response.status}`);
    }

    const totalHeader = Number(response.headers.get('content-length') || 0);
    const totalBytes = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : 0;

    writeStream = fs.createWriteStream(partPath);
    let downloadedBytes = 0;
    let lastPercent = 0;
    let lastEmitAt = Date.now();

    emitUpdateProgress(0, 0, totalBytes);

    const reader = response.body.getReader();
    while (true) {
      const readTimeout = setTimeout(() => controller.abort(), 45_000);
      let result;
      try {
        result = await reader.read();
      } finally {
        clearTimeout(readTimeout);
      }
      if (result.done) break;
      const chunk = Buffer.from(result.value);
      if (!writeStream.write(chunk)) {
        await new Promise((resolve, reject) => {
          writeStream.once('drain', resolve);
          writeStream.once('error', reject);
        });
      }
      downloadedBytes += chunk.length;
      const percent =
        totalBytes > 0 ? Math.min(100, Math.floor((downloadedBytes * 100) / totalBytes)) : 0;
      const now = Date.now();
      if (percent !== lastPercent || now - lastEmitAt >= 180) {
        lastPercent = percent;
        lastEmitAt = now;
        emitUpdateProgress(percent, downloadedBytes, totalBytes);
      }
    }

    await new Promise((resolve, reject) => {
      writeStream.once('error', reject);
      writeStream.end(resolve);
    });
    writeStream = null;

    await renameWithRetry(partPath, filePath);

    emitUpdateProgress(100, downloadedBytes, Math.max(totalBytes, downloadedBytes));
    isQuitting = true;
    discordRpc.destroy();

    await new Promise((resolve, reject) => {
      const child = spawn(filePath, ['/S', '--updated'], {
        detached: true,
        stdio: 'ignore',
      });
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    });

    setTimeout(() => {
      quitApp();
    }, 150);
  } catch (err) {
    isQuitting = false;
    clearTimeout(connectTimer);
    if (writeStream) {
      try {
        writeStream.destroy();
      } catch {}
    }
    await fs.promises.unlink(partPath).catch(() => {});
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(message || 'Failed to download update');
  }
}

async function downloadAndInstallUpdate(rawUrl) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  const hasTrustedExeUrl =
    ALLOWED_UPDATE_PREFIXES.some((prefix) => trimmed.startsWith(prefix)) &&
    trimmed.toLowerCase().endsWith('.exe');
  if (trimmed && !hasTrustedExeUrl) {
    throw new Error('Blocked: update URL is outside the trusted ECHOLITH release host');
  }
  if (isUpdateInProgress) {
    throw new Error('Update download is already in progress');
  }

  isUpdateInProgress = true;
  try {
    const installedViaUpdater = await tryAutoUpdaterInstall();
    if (installedViaUpdater) {
      return;
    }
    if (!hasTrustedExeUrl) {
      throw new Error('No direct installer URL available for fallback update');
    }
    await downloadAndInstallUpdateFallback(trimmed);
  } finally {
    if (!isQuitting) {
      isUpdateInProgress = false;
    }
  }
}

function quitApp() {
  isQuitting = true;
  if (mainWindow && !mainWindow.isDestroyed()) {
    saveWindowStateNow(mainWindow);
  }
  discordRpc.destroy();
  if (miniWindow && !miniWindow.isDestroyed()) {
    miniWindow.destroy();
    miniWindow = null;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.destroy();
    mainWindow = null;
  }
  app.quit();
}

function registerIpcHandlers() {
  const handleTrusted = (channel, fn) => {
    ipcMain.handle(channel, async (event, args) => {
      if (!isTrustedSender(event)) {
        throw new Error(`Unauthorized IPC origin for ${channel}`);
      }
      return fn(args && typeof args === 'object' ? args : {}, event);
    });
  };

  handleTrusted('get_app_version', () => app.getVersion());

  handleTrusted('update_discord_rpc', (args) => {
    discordRpc.update(args);
  });

  handleTrusted('clear_discord_rpc', () => {
    discordRpc.clear();
  });

  handleTrusted('set_tray_locale', (args) => {
    if (typeof args.locale === 'string' && args.locale.trim()) {
      trayLocale = args.locale.trim().toLowerCase();
      if (tray) {
        tray.setContextMenu(buildTrayMenu(trayLocale));
      }
    }
  });

  handleTrusted('toggle_mini_player', () => {
    toggleMiniPlayerWindow();
  });

  handleTrusted('broadcast_mini_state', (args) => {
    if (args.payload !== undefined) {
      lastMiniState = args.payload;
      pushStateToMiniWindow(lastMiniState);
    }
  });

  handleTrusted('get_mini_state', () => lastMiniState);

  handleTrusted('mini_player_action', (args) => {
    const action = typeof args.action === 'string' ? args.action : '';
    if (action === 'show_main') {
      showMainWindow();
    } else if (action === 'close_mini') {
      hideMiniPlayerWindow();
    } else if (
      action === 'toggle_play' ||
      action === 'toggle-play' ||
      action === 'next' ||
      action === 'prev' ||
      action === 'toggle_like' ||
      action === 'request_state' ||
      action === 'request_mini_state'
    ) {
      dispatchTrayAction(action);
    }
  });

  handleTrusted('download_and_install_update', async (args) => {
    const url = typeof args.downloadUrl === 'string' ? args.downloadUrl : args.download_url;
    await downloadAndInstallUpdate(url);
  });

  handleTrusted('focus_main_window', () => {
    showMainWindow();
  });

  handleTrusted('window_minimize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.minimize();
    }
  });

  handleTrusted('window_toggle_maximize', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });

  handleTrusted('window_is_maximized', () => {
    return Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized());
  });

  handleTrusted('window_close', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      saveWindowStateNow(mainWindow);
      mainWindow.hide();
    }
  });

  handleTrusted('window_set_title', (args) => {
    const rawTitle = typeof args.title === 'string' ? args.title.trim() : '';
    const cleanTitle = rawTitle ? rawTitle.slice(0, 120) : 'ECHOLITH';
    const rawTooltip = typeof args.trayTooltip === 'string' ? args.trayTooltip.trim() : '';
    const cleanTooltip = rawTooltip ? rawTooltip.slice(0, 120) : cleanTitle;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setTitle(cleanTitle);
    }
    if (tray && !tray.isDestroyed()) {
      tray.setToolTip(cleanTooltip);
    }
  });

  handleTrusted('open_external_url', (args) => {
    if (typeof args.url === 'string') {
      openExternalSafely(args.url);
    }
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    showMainWindow();
    const deepLink = extractDeepLinkFromArgv(argv);
    if (deepLink) {
      handleDeepLink(deepLink);
    }
  });

  app.whenReady().then(() => {
    nativeTheme.themeSource = 'dark';
    configureSessionPermissions();
    registerIpcHandlers();
    createTray();
    registerGlobalShortcuts();
    createMainWindow(extractDeepLinkFromArgv(process.argv));

    app.on('activate', () => {
      showMainWindow();
    });
  });

  app.on('before-quit', () => {
    isQuitting = true;
    if (mainWindow && !mainWindow.isDestroyed()) {
      saveWindowStateNow(mainWindow);
    }
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    discordRpc.destroy();
  });

  app.on('window-all-closed', () => {
    // Keep app running in system tray until explicit Quit
    if (isQuitting) {
      app.quit();
    }
  });
}
