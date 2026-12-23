// ECHOLITH - SoundCloud API v2 HTTP Client, URL Expansion & Batch Hydration
import {
  ALLOWED_SC_HOSTS,
  DESKTOP_UA,
  MAX_SOUNDCLOUD_PLAYLIST_TRACKS,
  RESOLVED_SC_HOSTS,
  SC_API_BASE,
  SC_HOME_URL,
  type RawSoundCloudTrack,
} from './types';
import { createTimedSignal, isValidSoundCloudTrackId } from './state';
import { getSoundCloudClientId, invalidateSoundCloudClientId } from './clientId';

export async function scApiFetchJsonDetailed<T>(
  buildUrl: (clientId: string) => string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<{ data: T | null; status: number }> {
  const timeoutMs = options.timeoutMs ?? 2800;
  let clientId = await getSoundCloudClientId({ signal: options.signal });
  if (!clientId) return { data: null, status: 0 };

  let lastStatus = 0;

  for (let attempt = 0; attempt < 2; attempt++) {
    const { signal: timedSignal, cleanup } = createTimedSignal(timeoutMs, options.signal);
    try {
      const res = await fetch(buildUrl(clientId), {
        headers: {
          'User-Agent': DESKTOP_UA,
          Accept: 'application/json',
          Origin: SC_HOME_URL,
          Referer: `${SC_HOME_URL}/`,
        },
        signal: timedSignal,
      });

      lastStatus = res.status;

      if ((res.status === 401 || res.status === 403) && attempt === 0) {
        try {
          await res.body?.cancel();
        } catch {}
        invalidateSoundCloudClientId();
        const refreshed = await getSoundCloudClientId({
          forceRefresh: true,
          signal: options.signal,
        });
        if (!refreshed || refreshed === clientId) {
          return { data: null, status: lastStatus };
        }
        clientId = refreshed;
        continue;
      }

      if (res.status === 429 && attempt === 0 && !options.signal?.aborted) {
        try {
          await res.body?.cancel();
        } catch {}
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 700);
          options.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true }
          );
        });
        if (options.signal?.aborted) {
          return { data: null, status: 429 };
        }
        continue;
      }

      if (!res.ok) {
        try {
          await res.body?.cancel();
        } catch {}
        return { data: null, status: lastStatus };
      }

      return { data: (await res.json()) as T, status: res.status };
    } catch {
      return { data: null, status: lastStatus };
    } finally {
      cleanup();
    }
  }

  return { data: null, status: lastStatus };
}

export async function scApiFetchJson<T>(
  buildUrl: (clientId: string) => string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<T | null> {
  const res = await scApiFetchJsonDetailed<T>(buildUrl, options);
  return res.data;
}

/**
 * Validate & extract a public https SoundCloud URL (supports soundcloud.com, m.soundcloud.com, on.soundcloud.com).
 */
export function extractSoundCloudUrl(raw: string): string | null {
  const trimmed = (raw || '').trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password || parsed.port) return null;
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_SC_HOSTS.has(host)) return null;
    if (parsed.pathname === '/' || parsed.pathname.trim().length < 2) return null;
    parsed.protocol = 'https:';
    return parsed.toString();
  } catch {
    return null;
  }
}

function validateHttpsScHost(raw: string, allowed: Set<string>): URL | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password || parsed.port) return null;
    if (!allowed.has(parsed.hostname.toLowerCase())) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function expandSoundCloudShortUrl(
  rawUrl: string,
  options?: { timeoutMs?: number; signal?: AbortSignal }
): Promise<string | null> {
  const initialStr = extractSoundCloudUrl(rawUrl);
  if (!initialStr) return null;
  let current = validateHttpsScHost(initialStr, ALLOWED_SC_HOSTS);
  if (!current) return null;

  if (current.hostname.toLowerCase() === 'on.soundcloud.com') {
    let hops = 0;
    while (hops < 3) {
      const { signal: timedSignal, cleanup } = createTimedSignal(
        options?.timeoutMs ?? 4500,
        options?.signal
      );
      try {
        const res = await fetch(current.toString(), {
          method: 'GET',
          redirect: 'manual',
          headers: { 'User-Agent': DESKTOP_UA },
          signal: timedSignal,
        });
        const location = res.headers.get('location');
        try {
          await res.body?.cancel();
        } catch {}
        if (res.status >= 300 && res.status < 400 && location) {
          const nextRaw = new URL(location, current).toString();
          const nextVerified = validateHttpsScHost(nextRaw, ALLOWED_SC_HOSTS);
          if (!nextVerified) return null;
          current = nextVerified;
          hops += 1;
          if (RESOLVED_SC_HOSTS.has(current.hostname.toLowerCase())) break;
          continue;
        }
        break;
      } catch {
        return null;
      } finally {
        cleanup();
      }
    }
    const finalVerified = validateHttpsScHost(current.toString(), RESOLVED_SC_HOSTS);
    if (!finalVerified) return null;
    current = finalVerified;
  }

  for (const key of Array.from(current.searchParams.keys())) {
    if (
      key.startsWith('utm_') ||
      key === 'si' ||
      key === 'ref' ||
      key === 'in_system_playlist'
    ) {
      current.searchParams.delete(key);
    }
  }
  return current.toString();
}

export async function fetchSoundCloudTracksByIds(
  ids: string[],
  options?: { timeoutMs?: number; signal?: AbortSignal }
): Promise<RawSoundCloudTrack[]> {
  const cleanIds = Array.from(new Set(ids.filter(isValidSoundCloudTrackId))).slice(
    0,
    MAX_SOUNDCLOUD_PLAYLIST_TRACKS
  );
  if (cleanIds.length === 0) return [];

  const results: RawSoundCloudTrack[] = [];
  for (let i = 0; i < cleanIds.length; i += 50) {
    if (options?.signal?.aborted) break;
    if (i >= 100) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 80);
        options?.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
      });
      if (options?.signal?.aborted) break;
    }
    const chunk = cleanIds.slice(i, i + 50);
    const batch = await scApiFetchJson<RawSoundCloudTrack[]>(
      (clientId) =>
        `${SC_API_BASE}/tracks?ids=${encodeURIComponent(chunk.join(','))}&client_id=${encodeURIComponent(
          clientId
        )}`,
      { timeoutMs: options?.timeoutMs ?? 4000, signal: options?.signal }
    );
    if (Array.isArray(batch)) {
      results.push(...batch);
    }
  }
  return results;
}
