// ECHOLITH - ListenBrainz & Last.fm Client Scrobbling Engine
'use client';

import { resolveApiUrl } from './streamNode';

export interface ScrobbleConfig {
  listenBrainzEnabled: boolean;
  listenBrainzToken: string;
  lastFmEnabled: boolean;
  lastFmApiKey: string;
  lastFmApiSecret: string;
  lastFmSessionKey: string;
}

export interface LastScrobbleRecord {
  title: string;
  artist: string;
  at: number;
  providers: Array<'listenbrainz' | 'lastfm'>;
}

const SCROBBLE_CONFIG_KEY = 'monolith_scrobble_config_v1';
const LAST_SCROBBLE_KEY = 'monolith_last_scrobble_v1';

const DEFAULT_CONFIG: ScrobbleConfig = {
  listenBrainzEnabled: false,
  listenBrainzToken: '',
  lastFmEnabled: false,
  lastFmApiKey: '',
  lastFmApiSecret: '',
  lastFmSessionKey: '',
};

let currentSessionTrackId: string | null = null;
let sessionStartedAtUnix = 0;
let sentNowPlayingForSession = false;
let sentScrobbleForSession = false;

const statusListeners = new Set<(record: LastScrobbleRecord | null) => void>();

export function subscribeLastScrobble(
  listener: (record: LastScrobbleRecord | null) => void
): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

function notifyLastScrobble(record: LastScrobbleRecord | null): void {
  for (const listener of statusListeners) {
    try {
      listener(record);
    } catch {}
  }
}

let cachedScrobbleConfig: ScrobbleConfig | null = null;
let scrobbleStorageListenerAttached = false;

function ensureScrobbleStorageListener(): void {
  if (scrobbleStorageListenerAttached || typeof window === 'undefined') return;
  scrobbleStorageListenerAttached = true;
  window.addEventListener('storage', (e) => {
    if (e.key === SCROBBLE_CONFIG_KEY || e.key === null) {
      cachedScrobbleConfig = null;
    }
  });
}

export function loadScrobbleConfig(): ScrobbleConfig {
  if (typeof window === 'undefined') return { ...DEFAULT_CONFIG };
  ensureScrobbleStorageListener();
  if (cachedScrobbleConfig !== null) {
    return { ...cachedScrobbleConfig };
  }
  try {
    const raw = localStorage.getItem(SCROBBLE_CONFIG_KEY);
    if (!raw) {
      cachedScrobbleConfig = { ...DEFAULT_CONFIG };
      return { ...cachedScrobbleConfig };
    }
    const parsed = JSON.parse(raw) as Partial<ScrobbleConfig>;
    cachedScrobbleConfig = {
      listenBrainzEnabled: Boolean(parsed.listenBrainzEnabled),
      listenBrainzToken: typeof parsed.listenBrainzToken === 'string' ? parsed.listenBrainzToken : '',
      lastFmEnabled: Boolean(parsed.lastFmEnabled),
      lastFmApiKey: typeof parsed.lastFmApiKey === 'string' ? parsed.lastFmApiKey : '',
      lastFmApiSecret: typeof parsed.lastFmApiSecret === 'string' ? parsed.lastFmApiSecret : '',
      lastFmSessionKey: typeof parsed.lastFmSessionKey === 'string' ? parsed.lastFmSessionKey : '',
    };
    return { ...cachedScrobbleConfig };
  } catch {
    cachedScrobbleConfig = { ...DEFAULT_CONFIG };
    return { ...cachedScrobbleConfig };
  }
}

export function saveScrobbleConfig(next: ScrobbleConfig): void {
  if (typeof window === 'undefined') return;
  ensureScrobbleStorageListener();
  cachedScrobbleConfig = {
    listenBrainzEnabled: Boolean(next.listenBrainzEnabled),
    listenBrainzToken: typeof next.listenBrainzToken === 'string' ? next.listenBrainzToken : '',
    lastFmEnabled: Boolean(next.lastFmEnabled),
    lastFmApiKey: typeof next.lastFmApiKey === 'string' ? next.lastFmApiKey : '',
    lastFmApiSecret: typeof next.lastFmApiSecret === 'string' ? next.lastFmApiSecret : '',
    lastFmSessionKey: typeof next.lastFmSessionKey === 'string' ? next.lastFmSessionKey : '',
  };
  try {
    localStorage.setItem(SCROBBLE_CONFIG_KEY, JSON.stringify(cachedScrobbleConfig));
  } catch {}
}

export function loadLastScrobble(): LastScrobbleRecord | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(LAST_SCROBBLE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LastScrobbleRecord;
    if (parsed && typeof parsed.title === 'string' && typeof parsed.at === 'number') {
      return parsed;
    }
  } catch {}
  return null;
}

function saveLastScrobble(record: LastScrobbleRecord): void {
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(LAST_SCROBBLE_KEY, JSON.stringify(record));
    } catch {}
  }
  notifyLastScrobble(record);
}

export function clearScrobbleConfig(): void {
  resetScrobbleSession();
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(SCROBBLE_CONFIG_KEY);
    localStorage.removeItem(LAST_SCROBBLE_KEY);
  } catch {}
  notifyLastScrobble(null);
}

export function resetScrobbleSession(): void {
  currentSessionTrackId = null;
  sessionStartedAtUnix = 0;
  sentNowPlayingForSession = false;
  sentScrobbleForSession = false;
}

export function hasActiveScrobbler(config?: ScrobbleConfig): boolean {
  const cfg = config ?? loadScrobbleConfig();
  const lb = cfg.listenBrainzEnabled && cfg.listenBrainzToken.trim().length > 0;
  const lfm =
    cfg.lastFmEnabled &&
    cfg.lastFmApiKey.trim().length > 0 &&
    cfg.lastFmApiSecret.trim().length > 0 &&
    cfg.lastFmSessionKey.trim().length > 0;
  return lb || lfm;
}

export async function validateListenBrainzToken(
  userToken: string
): Promise<{ valid: boolean; userName?: string; error?: string }> {
  const clean = userToken.trim();
  if (!clean) return { valid: false, error: 'Token is empty' };

  try {
    const res = await fetch(resolveApiUrl('/api/scrobble'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'listenbrainz',
        action: 'validate_token',
        userToken: clean,
      }),
    });
    const data = await res.json().catch(() => ({}));
    return {
      valid: Boolean(data?.valid),
      userName: typeof data?.userName === 'string' ? data.userName : undefined,
      error: typeof data?.error === 'string' ? data.error : undefined,
    };
  } catch {
    return { valid: false, error: 'Network error' };
  }
}

async function dispatchScrobbleAction(
  kind: 'now_playing' | 'scrobble',
  track: { title: string; artist: string; album?: string; duration?: number },
  timestamp: number
): Promise<void> {
  const cfg = loadScrobbleConfig();
  const trackPayload = {
    title: track.title,
    artist: track.artist,
    ...(track.album ? { album: track.album } : {}),
    ...(track.duration && track.duration > 0 ? { durationSec: Math.round(track.duration) } : {}),
  };

  const succeededProviders: Array<'listenbrainz' | 'lastfm'> = [];
  const tasks: Promise<void>[] = [];

  if (cfg.listenBrainzEnabled && cfg.listenBrainzToken.trim()) {
    tasks.push(
      fetch(resolveApiUrl('/api/scrobble'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'listenbrainz',
          action: kind === 'now_playing' ? 'playing_now' : 'single',
          userToken: cfg.listenBrainzToken.trim(),
          track: trackPayload,
          timestamp,
        }),
      })
        .then((res) => {
          if (res.ok) succeededProviders.push('listenbrainz');
        })
        .catch(() => {})
    );
  }

  if (
    cfg.lastFmEnabled &&
    cfg.lastFmApiKey.trim() &&
    cfg.lastFmApiSecret.trim() &&
    cfg.lastFmSessionKey.trim()
  ) {
    tasks.push(
      fetch(resolveApiUrl('/api/scrobble'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'lastfm',
          action: kind,
          apiKey: cfg.lastFmApiKey.trim(),
          apiSecret: cfg.lastFmApiSecret.trim(),
          sessionKey: cfg.lastFmSessionKey.trim(),
          track: trackPayload,
          timestamp,
        }),
      })
        .then((res) => {
          if (res.ok) succeededProviders.push('lastfm');
        })
        .catch(() => {})
    );
  }

  if (tasks.length === 0) return;
  await Promise.allSettled(tasks);

  if (kind === 'scrobble' && succeededProviders.length > 0) {
    saveLastScrobble({
      title: track.title,
      artist: track.artist,
      at: Date.now(),
      providers: succeededProviders,
    });
  }
}

/**
 * Called on playback ticks from store.ts.
 * - Sends `now_playing` once after 3 seconds of active listening.
 * - Sends `scrobble` once per track when track >= 30s and listened >= min(240s, 50% duration).
 */
export function processPlaybackForScrobble(params: {
  track: { id: string; title: string; artist: string; album?: string; duration?: number };
  activeListenSec: number;
  durationSec: number;
}): void {
  const { track, activeListenSec, durationSec } = params;
  if (!track?.id || !track.title || !track.artist) return;

  if (currentSessionTrackId !== track.id) {
    currentSessionTrackId = track.id;
    sessionStartedAtUnix = Math.floor(Date.now() / 1000);
    sentNowPlayingForSession = false;
    sentScrobbleForSession = false;
  }

  if (!hasActiveScrobbler()) return;

  if (!sentNowPlayingForSession && activeListenSec >= 3) {
    sentNowPlayingForSession = true;
    void dispatchScrobbleAction('now_playing', track, sessionStartedAtUnix);
  }

  const effectiveDuration =
    Number.isFinite(durationSec) && durationSec > 0 ? durationSec : track.duration || 0;

  if (!sentScrobbleForSession && effectiveDuration >= 30) {
    const thresholdSec = Math.min(240, effectiveDuration * 0.5);
    if (activeListenSec >= thresholdSec) {
      sentScrobbleForSession = true;
      void dispatchScrobbleAction('scrobble', track, sessionStartedAtUnix);
    }
  }
}
