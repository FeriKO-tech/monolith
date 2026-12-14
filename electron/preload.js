'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const ALLOWED_INVOKE_COMMANDS = new Set([
  'get_app_version',
  'update_discord_rpc',
  'clear_discord_rpc',
  'set_tray_locale',
  'toggle_mini_player',
  'broadcast_mini_state',
  'get_mini_state',
  'mini_player_action',
  'download_and_install_update',
  'focus_main_window',
  'window_minimize',
  'window_toggle_maximize',
  'window_is_maximized',
  'window_close',
  'window_set_title',
  'open_external_url',
]);

const ALLOWED_LISTEN_EVENTS = new Set([
  'monolith-tray-action',
  'monolith-mini-state',
  'monolith-mini-visibility',
  'monolith-update-progress',
  'monolith-deep-link',
  'echolith-window-maximized',
  'echolith-check-updates',
]);

contextBridge.exposeInMainWorld('__ECHOLITH_DESKTOP__', Object.freeze({
  platform: 'electron',
  isFrameless: true,
  getVersion: () => ipcRenderer.invoke('get_app_version'),
  invoke: (cmd, args) => {
    if (typeof cmd !== 'string' || !ALLOWED_INVOKE_COMMANDS.has(cmd)) {
      return Promise.reject(new Error(`Blocked desktop IPC command: ${String(cmd)}`));
    }
    return ipcRenderer.invoke(cmd, args && typeof args === 'object' ? args : {});
  },
  listen: (event, cb) => {
    if (typeof event !== 'string' || !ALLOWED_LISTEN_EVENTS.has(event) || typeof cb !== 'function') {
      return () => {};
    }
    const listener = (_ipcEvent, payload) => {
      try {
        cb(payload);
      } catch {
        // Isolate renderer listener errors from Electron IPC dispatcher
      }
    };
    ipcRenderer.on(event, listener);
    return () => {
      ipcRenderer.removeListener(event, listener);
    };
  },
}));
