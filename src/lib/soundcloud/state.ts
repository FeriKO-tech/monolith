// ECHOLITH - SoundCloud Bounded Global State, LRU & Shared Primitive Helpers
import type { LruItem, SoundCloudGlobalState } from './types';

const globalScStore = globalThis as typeof globalThis & {
  __monolithSoundCloud?: SoundCloudGlobalState;
};

export function getScState(): SoundCloudGlobalState {
  if (!globalScStore.__monolithSoundCloud) {
    globalScStore.__monolithSoundCloud = {
      clientId: null,
      clientIdExpiresAt: 0,
      clientIdFromEnvFailed: false,
      clientIdInflight: null,
      clientIdWarmAttempted: false,
      lastClientIdRefreshAt: 0,
      streamCache: new Map(),
      metaCache: new Map(),
      resolveUrlCache: new Map(),
      artistProfileCache: new Map(),
      playlistDetailCache: new Map(),
      relatedTracksCache: new Map(),
    };
  }
  const state = globalScStore.__monolithSoundCloud;
  if (!state.artistProfileCache) state.artistProfileCache = new Map();
  if (!state.playlistDetailCache) state.playlistDetailCache = new Map();
  if (!state.relatedTracksCache) state.relatedTracksCache = new Map();
  return state;
}

export function lruGet<T>(map: Map<string, LruItem<T>>, key: string): T | null {
  const hit = map.get(key);
  if (!hit) return null;
  if (Date.now() >= hit.expiresAt) {
    map.delete(key);
    return null;
  }
  map.delete(key);
  map.set(key, hit);
  return hit.value;
}

export function lruSet<T>(
  map: Map<string, LruItem<T>>,
  key: string,
  value: T,
  ttlMs: number,
  maxEntries: number
): void {
  if (map.has(key)) {
    map.delete(key);
  }
  while (map.size >= maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  map.set(key, { value, expiresAt: Date.now() + ttlMs });
}

export function createTimedSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onExtAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExtAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    controller.abort(new DOMException('SoundCloud request timed out', 'TimeoutError'));
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExtAbort);
      }
    },
  };
}

export function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0) || 77;
}

export function cleanText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

export function isValidSoundCloudTrackId(raw: string): boolean {
  return /^\d{4,16}$/.test((raw || '').trim());
}

export function parseSoundCloudNumericId(
  raw: string | undefined | null,
  prefix: 'sc-user-' | 'sc-pl-'
): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;
  if (trimmed.startsWith(prefix)) {
    const rest = trimmed.slice(prefix.length).trim();
    return /^\d{3,16}$/.test(rest) ? rest : null;
  }
  return /^\d{3,16}$/.test(trimmed) ? trimmed : null;
}
