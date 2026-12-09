'use strict';

const fs = require('fs');
const net = require('net');
const path = require('path');

const PLACEHOLDER_DISCORD_CLIENT_ID = '1312000000000000000';
const MONOLITH_WEB_URL = 'https://echolith.web.app';
const DISCORD_CONNECT_BACKOFF_MS = 45_000;
const PIPE_CONNECT_TIMEOUT_MS = 1200;
const MAX_IPC_PIPES = 10;

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;
const OP_CLOSE = 2;
const OP_PING = 3;
const OP_PONG = 4;

function loadDiscordClientId() {
  try {
    const configPath = path.join(__dirname, 'build-config.json');
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.discordClientId === 'string' && parsed.discordClientId.trim()) {
      return parsed.discordClientId.trim();
    }
  } catch {
    // Fall back to environment variable or placeholder ID
  }

  const fromEnv = typeof process.env.MONOLITH_DISCORD_CLIENT_ID === 'string'
    ? process.env.MONOLITH_DISCORD_CLIENT_ID.trim()
    : '';
  return fromEnv || PLACEHOLDER_DISCORD_CLIENT_ID;
}

function getIpcPipePath(index) {
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\discord-ipc-${index}`;
  }
  const baseDir =
    process.env.XDG_RUNTIME_DIR ||
    process.env.TMPDIR ||
    process.env.TMP ||
    process.env.TEMP ||
    '/tmp';
  return path.join(baseDir, `discord-ipc-${index}`);
}

function encodeFrame(op, payload) {
  const json = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const body = Buffer.from(json, 'utf8');
  const header = Buffer.allocUnsafe(8);
  header.writeUInt32LE(op >>> 0, 0);
  header.writeUInt32LE(body.length >>> 0, 4);
  return Buffer.concat([header, body]);
}

function normalizeRpcText(raw, fallback, maxChars) {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return fallback;
  const chars = Array.from(trimmed).slice(0, maxChars);
  let clipped = chars.join('');
  if (chars.length < 2) {
    clipped += ' -';
  }
  return clipped;
}

function normalizeButtonLabel(raw, fallback) {
  const source = typeof raw === 'string' && raw.trim() ? raw.trim() : fallback;
  let out = '';
  let byteLen = 0;
  for (const ch of source) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (byteLen + chBytes > 32) break;
    out += ch;
    byteLen += chBytes;
  }
  const trimmed = out.trim();
  return trimmed || Array.from(fallback).slice(0, 32).join('');
}

function isValidDiscordCoverUrl(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  const lower = trimmed.toLowerCase();
  return (
    lower.startsWith('https://') &&
    !lower.includes('localhost') &&
    !lower.includes('127.0.0.1') &&
    !lower.includes('/api/') &&
    trimmed.length < 250
  );
}

function isValidDiscordButtonUrl(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  const lower = trimmed.toLowerCase();
  return (
    lower.startsWith('https://') &&
    !lower.includes('localhost') &&
    !lower.includes('127.0.0.1') &&
    trimmed.length <= 256
  );
}

function pickString(input, camelKey, snakeKey) {
  if (!input || typeof input !== 'object') return undefined;
  const val = input[camelKey] !== undefined ? input[camelKey] : input[snakeKey];
  return typeof val === 'string' ? val : undefined;
}

function pickNumber(input, camelKey, snakeKey) {
  if (!input || typeof input !== 'object') return undefined;
  const val = input[camelKey] !== undefined ? input[camelKey] : input[snakeKey];
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function buildActivity(input) {
  const title = pickString(input, 'title', 'title') || '';
  const artist = pickString(input, 'artist', 'artist') || '';
  const album = pickString(input, 'album', 'album');
  const subtitle = pickString(input, 'subtitle', 'subtitle');
  const coverUrl = pickString(input, 'coverUrl', 'cover_url');
  const trackUrl = pickString(input, 'trackUrl', 'track_url');
  const jamUrl = pickString(input, 'jamUrl', 'jam_url');
  const jamLabel = pickString(input, 'jamLabel', 'jam_label');
  const trackLabel = pickString(input, 'trackLabel', 'track_label');
  const largeUrl = pickString(input, 'largeUrl', 'large_url');
  const detailsUrl = pickString(input, 'detailsUrl', 'details_url');
  const stateUrl = pickString(input, 'stateUrl', 'state_url');
  const statusDisplayTypeRaw = pickNumber(input, 'statusDisplayType', 'status_display_type');
  const durationSec = pickNumber(input, 'durationSec', 'duration_sec');
  const elapsedSec = pickNumber(input, 'elapsedSec', 'elapsed_sec');

  const detailsText = normalizeRpcText(title, 'ECHOLITH', 120);
  const stateText = normalizeRpcText(artist, 'ECHOLITH // Audio Lab', 120);
  const largeImage = isValidDiscordCoverUrl(coverUrl) ? coverUrl.trim() : 'monolith_logo';

  const trimmedSubtitle = typeof subtitle === 'string' ? subtitle.trim() : '';
  const trimmedAlbum = typeof album === 'string' ? album.trim() : '';
  const largeTextSource =
    Array.from(trimmedSubtitle).length >= 2
      ? trimmedSubtitle
      : Array.from(trimmedAlbum).length >= 2
      ? trimmedAlbum
      : '';
  const largeText = largeTextSource
    ? normalizeRpcText(largeTextSource, 'ECHOLITH // Audio Lab', 120)
    : 'ECHOLITH // Audio Lab';

  const resolvedTrackUrl = isValidDiscordButtonUrl(trackUrl)
    ? trackUrl.trim()
    : MONOLITH_WEB_URL;
  const resolvedJamUrl = isValidDiscordButtonUrl(jamUrl) ? jamUrl.trim() : null;

  const buttons = resolvedJamUrl
    ? [
        {
          label: normalizeButtonLabel(jamLabel, 'Join Live Jam'),
          url: resolvedJamUrl,
        },
        {
          label: normalizeButtonLabel(trackLabel, 'Open Track'),
          url: resolvedTrackUrl,
        },
      ]
    : [
        {
          label: normalizeButtonLabel(trackLabel, 'Listen in ECHOLITH'),
          url: resolvedTrackUrl,
        },
        {
          label: 'ECHOLITH Audio Lab',
          url: MONOLITH_WEB_URL,
        },
      ];

  const assets = {
    large_image: largeImage,
    large_text: largeText,
  };
  if (isValidDiscordButtonUrl(largeUrl)) {
    assets.large_url = largeUrl.trim();
  }

  const statusDisplayType =
    statusDisplayTypeRaw === 0 || statusDisplayTypeRaw === 1 || statusDisplayTypeRaw === 2
      ? statusDisplayTypeRaw
      : 0;

  const activity = {
    type: 2,
    status_display_type: statusDisplayType,
    details: detailsText,
    state: stateText,
    assets,
    buttons,
  };

  if (isValidDiscordButtonUrl(detailsUrl)) {
    activity.details_url = detailsUrl.trim();
  }
  if (isValidDiscordButtonUrl(stateUrl)) {
    activity.state_url = stateUrl.trim();
  }

  if (typeof durationSec === 'number' && durationSec > 1.0) {
    const nowUnix = Math.floor(Date.now() / 1000);
    const elapsed = Math.min(
      durationSec,
      typeof elapsedSec === 'number' && elapsedSec >= 0 ? elapsedSec : 0
    );
    const startTs = Math.max(0, nowUnix - Math.round(elapsed));
    const endTs = startTs + Math.round(durationSec);
    if (endTs > startTs) {
      activity.timestamps = {
        start: startTs,
        end: endTs,
      };
    }
  }

  return activity;
}

class DiscordRpcClient {
  constructor(clientId) {
    this.clientId = (clientId || loadDiscordClientId()).trim();
    this.socket = null;
    this.connected = false;
    this.lastConnectFailedAt = 0;
    this.pendingCommand = null;
    this.processing = false;
    this.destroyed = false;
    this.recvBuffer = Buffer.alloc(0);
  }

  hasValidClientId() {
    return Boolean(this.clientId && this.clientId !== PLACEHOLDER_DISCORD_CLIENT_ID);
  }

  update(payload) {
    if (this.destroyed || !payload || typeof payload !== 'object') return;
    this.pendingCommand = { type: 'update', payload };
    this._scheduleDrain();
  }

  clear() {
    if (this.destroyed) return;
    this.pendingCommand = { type: 'clear' };
    this._scheduleDrain();
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.pendingCommand = null;
    if (this.socket && this.connected && !this.socket.destroyed) {
      try {
        const packet = {
          cmd: 'SET_ACTIVITY',
          args: { pid: process.pid, activity: null },
          nonce: `monolith-${process.pid}-${Date.now()}`,
        };
        this.socket.write(encodeFrame(OP_FRAME, packet));
        this.socket.write(encodeFrame(OP_CLOSE, {}));
      } catch {
        // Ignore pipe shutdown errors
      }
    }
    this._closeSocket();
  }

  _closeSocket() {
    const sock = this.socket;
    this.socket = null;
    this.connected = false;
    this.recvBuffer = Buffer.alloc(0);
    if (sock) {
      try {
        sock.removeAllListeners();
        sock.on('error', () => {});
        sock.destroy();
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  _tryConnectPipe(index) {
    return new Promise((resolve) => {
      const pipePath = getIpcPipePath(index);
      let settled = false;
      let handshakeBuf = Buffer.alloc(0);
      const sock = net.createConnection(pipePath);

      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!ok) {
          try {
            sock.removeAllListeners();
            sock.on('error', () => {});
            sock.destroy();
          } catch {}
          resolve(null);
          return;
        }
        sock.removeAllListeners('connect');
        sock.removeAllListeners('data');
        sock.removeAllListeners('error');
        sock.removeAllListeners('close');
        resolve(sock);
      };

      const timer = setTimeout(() => finish(false), PIPE_CONNECT_TIMEOUT_MS);
      if (typeof timer.unref === 'function') timer.unref();

      sock.once('error', () => finish(false));
      sock.once('close', () => finish(false));

      sock.once('connect', () => {
        if (this.destroyed) {
          finish(false);
          return;
        }
        try {
          sock.write(encodeFrame(OP_HANDSHAKE, { v: 1, client_id: this.clientId }));
        } catch {
          finish(false);
        }
      });

      sock.on('data', (chunk) => {
        handshakeBuf = Buffer.concat([handshakeBuf, chunk]);
        while (handshakeBuf.length >= 8) {
          const op = handshakeBuf.readUInt32LE(0);
          const len = handshakeBuf.readUInt32LE(4);
          if (len > 1024 * 1024) {
            finish(false);
            return;
          }
          if (handshakeBuf.length < 8 + len) return;
          const payloadBuf = handshakeBuf.subarray(8, 8 + len);
          handshakeBuf = handshakeBuf.subarray(8 + len);

          if (op === OP_CLOSE) {
            finish(false);
            return;
          }
          if (op === OP_FRAME) {
            try {
              const msg = JSON.parse(payloadBuf.toString('utf8'));
              if (msg && msg.evt === 'ERROR') {
                finish(false);
                return;
              }
            } catch {
              finish(false);
              return;
            }
            finish(true);
            return;
          }
        }
      });
    });
  }

  _attachSocket(sock) {
    this.socket = sock;
    this.connected = true;
    this.lastConnectFailedAt = 0;
    this.recvBuffer = Buffer.alloc(0);

    sock.on('error', () => {
      if (this.socket === sock) {
        this._closeSocket();
      }
    });

    sock.on('close', () => {
      if (this.socket === sock) {
        this._closeSocket();
      }
    });

    sock.on('data', (chunk) => {
      if (this.socket !== sock) return;
      this.recvBuffer = Buffer.concat([this.recvBuffer, chunk]);
      while (this.recvBuffer.length >= 8) {
        const op = this.recvBuffer.readUInt32LE(0);
        const len = this.recvBuffer.readUInt32LE(4);
        if (len > 1024 * 1024) {
          this._closeSocket();
          return;
        }
        if (this.recvBuffer.length < 8 + len) return;
        const body = this.recvBuffer.subarray(8, 8 + len);
        this.recvBuffer = this.recvBuffer.subarray(8 + len);

        if (op === OP_PING) {
          try {
            sock.write(encodeFrame(OP_PONG, body.toString('utf8')));
          } catch {
            this._closeSocket();
            return;
          }
        } else if (op === OP_CLOSE) {
          this._closeSocket();
          return;
        }
      }
    });

    if (typeof sock.unref === 'function') {
      sock.unref();
    }
  }

  async _ensureConnected(ignoreBackoff = false) {
    if (this.destroyed || !this.hasValidClientId()) {
      this.connected = false;
      return false;
    }
    if (this.connected && this.socket && !this.socket.destroyed) {
      return true;
    }
    if (
      !ignoreBackoff &&
      this.lastConnectFailedAt > 0 &&
      Date.now() - this.lastConnectFailedAt < DISCORD_CONNECT_BACKOFF_MS
    ) {
      return false;
    }

    this._closeSocket();
    for (let i = 0; i < MAX_IPC_PIPES; i++) {
      if (this.destroyed) return false;
      const sock = await this._tryConnectPipe(i);
      if (sock) {
        if (this.destroyed) {
          try {
            sock.destroy();
          } catch {}
          return false;
        }
        this._attachSocket(sock);
        return true;
      }
    }

    this.lastConnectFailedAt = Date.now();
    return false;
  }

  _writePacket(packet) {
    return new Promise((resolve) => {
      const sock = this.socket;
      if (!sock || sock.destroyed || !sock.writable) {
        resolve(false);
        return;
      }
      try {
        sock.write(encodeFrame(OP_FRAME, packet), (err) => {
          resolve(!err);
        });
      } catch {
        resolve(false);
      }
    });
  }

  async _sendClear() {
    if (!this.connected || !this.socket || this.socket.destroyed) return;
    const packet = {
      cmd: 'SET_ACTIVITY',
      args: { pid: process.pid, activity: null },
      nonce: `monolith-${process.pid}-${Date.now()}`,
    };
    const ok = await this._writePacket(packet);
    if (!ok) {
      this._closeSocket();
    }
  }

  async _sendUpdate(payload) {
    const isPlaying = Boolean(
      payload.isPlaying !== undefined ? payload.isPlaying : payload.is_playing
    );
    if (!isPlaying) {
      await this._sendClear();
      return;
    }

    const ready = await this._ensureConnected(false);
    if (!ready || this.destroyed) return;

    const activity = buildActivity(payload);
    const packet = {
      cmd: 'SET_ACTIVITY',
      args: {
        pid: process.pid,
        activity,
      },
      nonce: `monolith-${process.pid}-${Date.now()}`,
    };

    const sent = await this._writePacket(packet);
    if (sent) return;

    // One silent reconnect attempt before backing off for 45 seconds
    this._closeSocket();
    const reconnected = await this._ensureConnected(true);
    if (!reconnected || this.destroyed) {
      this.lastConnectFailedAt = Date.now();
      return;
    }

    const retried = await this._writePacket(packet);
    if (!retried) {
      this._closeSocket();
      this.lastConnectFailedAt = Date.now();
    }
  }

  _scheduleDrain() {
    if (this.processing || this.destroyed) return;
    this.processing = true;
    void this._drain();
  }

  async _drain() {
    try {
      while (!this.destroyed && this.pendingCommand) {
        // Coalesce burst updates so only the newest state goes over Discord IPC
        const cmd = this.pendingCommand;
        this.pendingCommand = null;
        if (cmd.type === 'clear') {
          await this._sendClear();
        } else if (cmd.type === 'update') {
          await this._sendUpdate(cmd.payload);
        }
      }
    } catch {
      // Never surface unhandled IPC rejections when Discord closes unexpectedly
      this._closeSocket();
    } finally {
      this.processing = false;
      if (!this.destroyed && this.pendingCommand) {
        this._scheduleDrain();
      }
    }
  }
}

module.exports = {
  DiscordRpcClient,
  PLACEHOLDER_DISCORD_CLIENT_ID,
  loadDiscordClientId,
};
