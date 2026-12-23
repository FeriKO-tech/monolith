// ECHOLITH - SoundCloud Auto-Rotating Public Client ID (Singleflight + 401/403 Cooldown)
import {
  CLIENT_ID_REFRESH_COOLDOWN_MS,
  CLIENT_ID_TTL_MS,
  DESKTOP_UA,
  SC_API_BASE,
  SC_HOME_URL,
} from './types';
import { createTimedSignal, getScState } from './state';

async function validateSoundCloudClientId(
  clientId: string,
  signal?: AbortSignal
): Promise<boolean> {
  const { signal: timedSignal, cleanup } = createTimedSignal(2200, signal);
  try {
    const res = await fetch(
      `${SC_API_BASE}/search/tracks?q=a&limit=1&client_id=${encodeURIComponent(clientId)}`,
      {
        headers: {
          'User-Agent': DESKTOP_UA,
          Accept: 'application/json',
        },
        signal: timedSignal,
      }
    );
    try {
      await res.body?.cancel();
    } catch {}
    return res.status === 200;
  } catch {
    return false;
  } finally {
    cleanup();
  }
}

async function scrapeFreshSoundCloudClientId(signal?: AbortSignal): Promise<string | null> {
  const { signal: homeSignal, cleanup: cleanupHome } = createTimedSignal(3500, signal);
  let html = '';
  try {
    const homeRes = await fetch(SC_HOME_URL, {
      headers: {
        'User-Agent': DESKTOP_UA,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: homeSignal,
    });
    if (!homeRes.ok) return null;
    html = await homeRes.text();
  } catch {
    return null;
  } finally {
    cleanupHome();
  }

  const scriptRe =
    /<script[^>]*\bsrc=["'](https:\/\/a-v2\.sndcdn\.com\/assets\/[^"']+\.js)["'][^>]*>/gi;
  const scriptUrls: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = scriptRe.exec(html)) !== null) {
    if (m[1]) scriptUrls.push(m[1]);
  }
  if (scriptUrls.length === 0) return null;

  // SoundCloud places its public web client_id inside one of the last 4 asset bundles
  const targetBundles = scriptUrls.slice(-4).reverse();
  const seenCandidates = new Set<string>();

  for (const bundleUrl of targetBundles) {
    if (signal?.aborted) return null;
    const { signal: jsSignal, cleanup: cleanupJs } = createTimedSignal(3000, signal);
    let jsText = '';
    try {
      const jsRes = await fetch(bundleUrl, {
        headers: {
          'User-Agent': DESKTOP_UA,
          Accept: '*/*',
        },
        signal: jsSignal,
      });
      if (!jsRes.ok) continue;
      jsText = await jsRes.text();
    } catch {
      continue;
    } finally {
      cleanupJs();
    }

    const patterns = [
      /client_id\s*:\s*["']([a-zA-Z0-9]{32})["']/g,
      /client_id=([a-zA-Z0-9]{32})/g,
    ];
    for (const pat of patterns) {
      let hit: RegExpExecArray | null;
      while ((hit = pat.exec(jsText)) !== null) {
        const candidate = hit[1];
        if (!candidate || seenCandidates.has(candidate)) continue;
        seenCandidates.add(candidate);
        const valid = await validateSoundCloudClientId(candidate, signal);
        if (valid) {
          return candidate;
        }
      }
    }
  }

  return null;
}

export async function getSoundCloudClientId(options?: {
  forceRefresh?: boolean;
  signal?: AbortSignal;
}): Promise<string | null> {
  const state = getScState();
  const now = Date.now();
  const envClientId = (process.env.SOUNDCLOUD_CLIENT_ID || '').trim();

  if (envClientId && !state.clientIdFromEnvFailed && !options?.forceRefresh) {
    return envClientId;
  }

  if (!options?.forceRefresh && state.clientId && now < state.clientIdExpiresAt) {
    return state.clientId;
  }

  // Respect 60s cooldown on forced rotation to avoid hammering soundcloud.com
  if (
    options?.forceRefresh &&
    state.lastClientIdRefreshAt > 0 &&
    now - state.lastClientIdRefreshAt < CLIENT_ID_REFRESH_COOLDOWN_MS
  ) {
    return state.clientId || (envClientId && !state.clientIdFromEnvFailed ? envClientId : null);
  }

  if (state.clientIdInflight) {
    return await state.clientIdInflight;
  }

  state.lastClientIdRefreshAt = now;
  const job = (async (): Promise<string | null> => {
    try {
      const fresh = await scrapeFreshSoundCloudClientId(options?.signal);
      if (fresh) {
        state.clientId = fresh;
        state.clientIdExpiresAt = Date.now() + CLIENT_ID_TTL_MS;
        return fresh;
      }
      return state.clientId;
    } catch {
      return state.clientId;
    } finally {
      state.clientIdInflight = null;
    }
  })();

  state.clientIdInflight = job;
  return await job;
}

export function invalidateSoundCloudClientId(): void {
  const state = getScState();
  if ((process.env.SOUNDCLOUD_CLIENT_ID || '').trim() && !state.clientId) {
    state.clientIdFromEnvFailed = true;
  }
  state.clientId = null;
  state.clientIdExpiresAt = 0;
}

/**
 * Non-blocking fire-and-forget background warmup for SoundCloud public client_id
 * (singleflight, runs at most once per server lifecycle so the first SoundCloud request
 * after deploy does not pay ~1.5s scraping soundcloud.com HTML/JS).
 */
export function warmSoundCloudClientIdOnce(): void {
  if (typeof window !== 'undefined') return;
  if (process.env.NEXT_PHASE === 'phase-production-build') return;

  const state = getScState();
  if (state.clientIdWarmAttempted) return;
  if (state.clientId && Date.now() < state.clientIdExpiresAt) {
    state.clientIdWarmAttempted = true;
    return;
  }
  state.clientIdWarmAttempted = true;

  const timer = setTimeout(() => {
    void (async () => {
      const start = Date.now();
      try {
        const id = await getSoundCloudClientId();
        if (id) {
          console.log(
            `[SC RESOLVER] Client ID warmed in background in ${Date.now() - start}ms`
          );
        }
      } catch {
        // Silent background warmup failure; will retry lazily on first SoundCloud call
      }
    })();
  }, 0);
  timer.unref?.();
}
