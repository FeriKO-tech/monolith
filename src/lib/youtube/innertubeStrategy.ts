// ECHOLITH - Layer 1 (Anonymous ANDROID_VR / WARP) & Layer 2 (Authorized Innertube + SAPISIDHASH + bgutil PO-Token)
import crypto from 'node:crypto';
import vm from 'node:vm';
import { ClientType, Innertube, Log, Platform, Types } from 'youtubei.js';
import {
  buildYoutubeAuthorizationHeader,
  isAbortLikeError,
  isTransientNetworkError,
  reportCookieSlotSuccess,
  type SelectedCookieSlot,
} from '../cookiePool';
import { isYtProxyEnabled, ytFetch } from '../ytProxy';
import type { YtStreamQuality } from '../ytCacheKey';
import {
  appendPoTokenIfMissing,
  buildAuthStreamHeaders,
  buildYtUpstreamRequestHeaders,
  getInvalidAudioStreamUrlReason,
  inferMimeAndExt,
  parseTotalBytesFromContentRange,
  pickAndDecipherAudioFormat,
  POT_THRESHOLD_PROBE_RANGE,
  setPoTokenOnUrl,
  SHORT_TRACK_PROBE_RANGE,
} from './formatSelector';
import {
  acquirePotSlot,
  computeExpiresAt,
  enforceAuthInnertubeCapacity,
  evictIfNeeded,
  getCachedPoToken,
  getFreshStickyCookieSlot,
  getPotBaseUrl,
  getYtState,
  hashCookieHeader,
  invalidateLightInnertube,
  isAuthInnertubeAllowedNow,
  isAuthLayerReady,
  isYtVideoLive,
  markYtVideoLive,
  markYtVideoNonLive,
  recordAnonLoginRequiredHit,
  recordAuthInnertubeFailure,
  recordAuthInnertubeSuccess,
  recordBgutilFailureAndMaybeAlert,
  recordProxyConnectFailure,
  releasePotSlot,
  resetAnonSessionAndProxyAgent,
  setCachedPoToken,
  waitForInnertubeInitLock,
} from './state';
import {
  ANON_INNERTUBE_FETCH_TIMEOUT_MS,
  ANON_INNERTUBE_INIT_TIMEOUT_MS,
  AUTH_ALLOWED_YT_HOSTS,
  AUTH_INNERTUBE_CLIENT_CANDIDATES,
  AUTH_INNERTUBE_FAILURE_THRESHOLD,
  AUTH_INNERTUBE_FETCH_TIMEOUT_MS,
  AUTH_SESSION_META_EMPTY_TTL_MS,
  AUTH_SESSION_META_MAX_BYTES,
  AUTH_SESSION_META_PARTIAL_TTL_MS,
  AUTH_SESSION_META_SWITCHER_TIMEOUT_MS,
  AUTH_SESSION_META_TIMEOUT_MS,
  AUTH_SESSION_META_TTL_MS,
  AUTH_STREAM_PROBE_TIMEOUT_MS,
  DEFAULT_USER_AGENT,
  extractErrorMessage,
  INNERTUBE_INIT_FAILURE_COOLDOWN_MS,
  INNERTUBE_LIGHT_INIT_TIMEOUT_MS,
  INNERTUBE_PLAYER_INIT_TIMEOUT_MS,
  isAnonAgeOrVideoGateError,
  isAnonAuthGateError,
  isAnonIpBotBlockError,
  isAnonNetworkOrTimeoutError,
  isAnonTimeoutOrAbortError,
  isHardFatalUnavailableError,
  isLiveInnertubeInfo,
  isProxyConnectionError,
  isValidYtVideoId,
  MAX_AUTH_INNERTUBE_INSTANCES,
  MOBILE_CLIENT_NAME_IDS_NO_COOKIES,
  MOBILE_CLIENTS_NO_COOKIES,
  POT_RETRY_DELAY_MS,
  POT_TIMEOUT_MS,
  POT_WAIT_TIMEOUT_MS,
  raceWithAbort,
  sleepWithAbort,
  TRANSIENT_RETRY_DELAY_MS,
  waitForNullableWithAbort,
  waitForNullableWithTimeoutAndAbort,
  withInitTimeout,
  type AuthSessionMetaEntry,
  type DirectResolveOutcome,
} from './types';

let isEvaluatorRegistered = false;

export function ensureYoutubeJsEvaluator(): void {
  if (isEvaluatorRegistered) return;
  isEvaluatorRegistered = true;

  Platform.shim.eval = (data, env) => {
    const fallbackProps: string[] = [];
    if (env && typeof env.n === 'string' && env.n.length > 0) {
      fallbackProps.push(
        `n: typeof exportedVars !== 'undefined' && typeof exportedVars.nFunction === 'function' ? exportedVars.nFunction(${JSON.stringify(env.n)}) : undefined`
      );
    }
    if (env && typeof env.sig === 'string' && env.sig.length > 0) {
      fallbackProps.push(
        `sig: typeof exportedVars !== 'undefined' && typeof exportedVars.sigFunction === 'function' ? exportedVars.sigFunction(${JSON.stringify(env.sig)}) : undefined`
      );
    }
    const envFallbackTail =
      fallbackProps.length > 0
        ? `\n  if (typeof exportedVars === 'object' && exportedVars !== null) {\n    return { ${fallbackProps.join(', ')} };\n  }`
        : '';

    const sandbox: Record<string, unknown> = {
      URL,
      URLSearchParams,
      atob: (input: string) => Buffer.from(String(input ?? ''), 'base64').toString('latin1'),
      btoa: (input: string) => Buffer.from(String(input ?? ''), 'latin1').toString('base64'),
      __encodeUtf8: (input: string): number[] =>
        Array.from(Buffer.from(String(input ?? ''), 'utf8')),
      __decodeUtf8: (bytes: number[]): string => Buffer.from(bytes).toString('utf8'),
      __randomBytes: (len: number): number[] => {
        const safeLen = Math.max(0, Math.min(65_536, Math.trunc(Number(len) || 0)));
        return Array.from(crypto.randomBytes(safeLen));
      },
      __randomUUID: () => crypto.randomUUID(),
      __perfNow: () => performance.now(),
      __perfOrigin: performance.timeOrigin,
      __userAgent: DEFAULT_USER_AGENT,
    };

    const wrapped = `(function() {
  const _g = globalThis;
  const _enc = _g.__encodeUtf8;
  const _dec = _g.__decodeUtf8;
  const _rnd = _g.__randomBytes;
  const _uuid = _g.__randomUUID;
  const _now = _g.__perfNow;
  const _origin = _g.__perfOrigin;
  const _ua = _g.__userAgent;
  delete _g.__encodeUtf8;
  delete _g.__decodeUtf8;
  delete _g.__randomBytes;
  delete _g.__randomUUID;
  delete _g.__perfNow;
  delete _g.__perfOrigin;
  delete _g.__userAgent;

  const _location = {
    href: 'https://www.youtube.com/watch',
    protocol: 'https:',
    host: 'www.youtube.com',
    hostname: 'www.youtube.com',
    port: '',
    pathname: '/watch',
    search: '',
    hash: '',
    origin: 'https://www.youtube.com',
    toString() { return this.href; }
  };
  const _navigator = {
    userAgent: _ua,
    language: 'en-US',
    languages: ['en-US', 'en'],
    platform: 'Win32',
    vendor: 'Google Inc.',
    hardwareConcurrency: 4
  };
  const _crypto = {
    getRandomValues(typedArray) {
      if (!typedArray || !ArrayBuffer.isView(typedArray)) {
        throw new TypeError('Expected an ArrayBufferView');
      }
      if (typedArray.byteLength > 65536) {
        throw new RangeError('QuotaExceededError: requested byteLength exceeds 65536');
      }
      const view = new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
      const bytes = _rnd(view.length);
      for (let i = 0; i < view.length; i++) view[i] = bytes[i];
      return typedArray;
    },
    randomUUID() { return _uuid(); }
  };
  const _performance = {
    now() { return _now(); },
    timeOrigin: _origin
  };
  class _TextEncoder {
    constructor() { this.encoding = 'utf-8'; }
    encode(input = '') {
      const bytes = _enc(String(input));
      const out = new Uint8Array(bytes.length);
      for (let i = 0; i < bytes.length; i++) out[i] = bytes[i];
      return out;
    }
    encodeInto(source = '', destination) {
      const encoded = this.encode(source);
      const written = Math.min(encoded.length, destination ? destination.length : 0);
      for (let i = 0; i < written; i++) destination[i] = encoded[i];
      return { read: String(source).length, written };
    }
  }
  class _TextDecoder {
    constructor(label = 'utf-8') { this.encoding = String(label || 'utf-8').toLowerCase(); }
    decode(input) {
      if (input == null) return '';
      const view = input instanceof ArrayBuffer
        ? new Uint8Array(input)
        : ArrayBuffer.isView(input)
          ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
          : null;
      if (!view) {
        throw new TypeError('Expected ArrayBuffer or ArrayBufferView');
      }
      const bytes = new Array(view.length);
      for (let i = 0; i < view.length; i++) bytes[i] = view[i];
      return _dec(bytes);
    }
  }
  const _noop = function() {};
  _g.location = _location;
  _g.navigator = _navigator;
  _g.crypto = _crypto;
  _g.performance = _performance;
  _g.TextEncoder = _TextEncoder;
  _g.TextDecoder = _TextDecoder;
  _g.document = { location: _location, URL: _location.href, cookie: '' };
  _g.console = { log: _noop, warn: _noop, error: _noop, info: _noop, debug: _noop };
  _g.window = _g;
  _g.self = _g;

  return (function() {
${data.output}${envFallbackTail}
  })();
})()`;

    let raw: unknown;
    try {
      raw = vm.runInNewContext(wrapped, sandbox, {
        timeout: 2500,
      });
    } catch (evalErr) {
      const detail = extractErrorMessage(evalErr);
      const stackLine =
        evalErr instanceof Error && evalErr.stack
          ? evalErr.stack.split(/\r?\n/).slice(0, 3).join(' | ')
          : '';
      console.warn(
        `[YT RESOLVER] Platform.shim.eval threw during base.js decipher: ${detail}${stackLine ? ` (${stackLine.slice(0, 260)})` : ''}`
      );
      throw evalErr;
    }

    if (raw && typeof raw === 'object') {
      const result: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
        if (
          typeof val === 'string' ||
          typeof val === 'number' ||
          typeof val === 'boolean' ||
          val === null ||
          val === undefined
        ) {
          result[key] = val;
        }
      }
      if (typeof result.n === 'string' && result.n.startsWith('enhanced_except_')) {
        console.warn(
          `[YT RESOLVER] Platform.shim.eval returned error n-param: ${result.n} (input n=${typeof env?.n === 'string' ? env.n : 'unknown'})`
        );
      }
      return result;
    }
    return raw as Types.EvalResult;
  };
}

export async function getLightInnertube(): Promise<Innertube> {
  const state = getYtState();
  if (state.lightInnertubePromise) {
    return state.lightInnertubePromise;
  }

  Log.setLevel(Log.Level.ERROR);
  const creationPromise = withInitTimeout(
    Innertube.create({
      retrieve_player: false,
      generate_session_locally: true,
    }),
    INNERTUBE_LIGHT_INIT_TIMEOUT_MS,
    'Light Innertube init'
  ).catch((err) => {
    if (state.lightInnertubePromise === creationPromise) {
      state.lightInnertubePromise = null;
    }
    throw err;
  });

  creationPromise.catch(() => {});
  state.lightInnertubePromise = creationPromise;
  return creationPromise;
}

export async function checkYtVideoIsLive(videoId: string): Promise<boolean> {
  if (!isValidYtVideoId(videoId)) return false;
  if (isYtVideoLive(videoId)) return true;

  const { nonLiveCache } = getYtState();
  const nonLiveExpiry = nonLiveCache.get(videoId);
  if (nonLiveExpiry && nonLiveExpiry > Date.now()) {
    return false;
  }

  try {
    const yt = await getLightInnertube();
    for (const client of ['WEB', 'IOS'] as Types.InnerTubeClient[]) {
      try {
        const info = await yt.getBasicInfo(videoId, { client });
        if (isLiveInnertubeInfo(info)) {
          markYtVideoLive(videoId);
          return true;
        }
        markYtVideoNonLive(videoId);
        return false;
      } catch (err) {
        const msg = extractErrorMessage(err);
        if (isTransientNetworkError(msg)) {
          invalidateLightInnertube();
        }
      }
    }
  } catch {
    // Do not block playback if probe failed due to transient network error
  }
  return false;
}

function decodeJsonStringEscapes(raw: string): string {
  try {
    return JSON.parse(`"${raw.replace(/[\r\n]/g, '')}"`) as string;
  } catch {
    return raw;
  }
}

function extractDataSyncIdPrefix(raw?: string | null): string | null {
  if (!raw) return null;
  const prefix = raw.split('||')[0]?.trim() || '';
  return prefix.length > 0 ? prefix : null;
}

function isMobileClientRequest(headers: Headers, body: BodyInit | null | undefined): boolean {
  const clientNameId = headers.get('x-youtube-client-name')?.trim();
  if (clientNameId && MOBILE_CLIENT_NAME_IDS_NO_COOKIES.has(clientNameId)) {
    return true;
  }
  if (typeof body === 'string' && body.length > 0 && body.includes('"clientName"')) {
    const match = body.match(/"clientName"\s*:\s*"([^"]+)"/);
    if (match?.[1] && MOBILE_CLIENTS_NO_COOKIES.has(match[1].toUpperCase())) {
      return true;
    }
  }
  return false;
}

function createAuthorizedYoutubeFetch(cookieHeader: string): typeof fetch {
  return (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

    const mergedHeaders = new Headers(input instanceof Request ? input.headers : undefined);
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => {
        mergedHeaders.set(key, value);
      });
    }

    const body = init?.body;
    let parsedUrl: URL | null = null;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      parsedUrl = null;
    }

    const hostname = parsedUrl?.hostname.toLowerCase() || '';
    const pathname = parsedUrl?.pathname || '';
    const isStaticAsset = pathname.startsWith('/s/player/') || pathname === '/iframe_api';
    const isAuthEligibleHost =
      Boolean(hostname) && AUTH_ALLOWED_YT_HOSTS.has(hostname) && !isStaticAsset;

    if (isAuthEligibleHost && !isMobileClientRequest(mergedHeaders, body)) {
      const origin =
        hostname === 'music.youtube.com'
          ? 'https://music.youtube.com'
          : 'https://www.youtube.com';
      mergedHeaders.set('Cookie', cookieHeader);
      const authHeader = buildYoutubeAuthorizationHeader(cookieHeader, origin);
      if (authHeader) {
        mergedHeaders.set('Authorization', authHeader);
      }
      mergedHeaders.set('Origin', origin);
      mergedHeaders.set('X-Origin', origin);
      mergedHeaders.set('X-Goog-AuthUser', '0');
    } else if (isMobileClientRequest(mergedHeaders, body) || isStaticAsset) {
      mergedHeaders.delete('Cookie');
      mergedHeaders.delete('Authorization');
      mergedHeaders.delete('X-Goog-AuthUser');
      mergedHeaders.delete('X-Goog-PageId');
    }

    const signal = init?.signal ?? AbortSignal.timeout(AUTH_INNERTUBE_FETCH_TIMEOUT_MS);
    const nextInit: RequestInit = {
      method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
      ...init,
      headers: mergedHeaders,
      signal,
    };

    return ytFetch(parsedUrl ? parsedUrl.toString() : rawUrl, nextInit, { useProxy: false });
  };
}

async function readResponseTextPrefix(
  res: Response,
  maxBytes: number,
  stopPredicate?: (text: string) => boolean
): Promise<string> {
  if (!res.body) {
    return (await res.text()).slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let totalBytes = 0;
  let text = '';
  try {
    while (totalBytes < maxBytes) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const remaining = maxBytes - totalBytes;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      totalBytes += slice.byteLength;
      text += decoder.decode(slice, { stream: true });
      if (stopPredicate?.(text)) {
        break;
      }
    }
    text += decoder.decode();
    return text;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

async function fetchAuthSessionMetaOnce(
  cookieHeader: string,
  cookieFingerprint: string
): Promise<{ entry: AuthSessionMetaEntry; cacheable: boolean }> {
  const origin = 'https://www.youtube.com';
  const authHeader = buildYoutubeAuthorizationHeader(cookieHeader, origin);
  const baseHeaders: Record<string, string> = {
    'User-Agent': DEFAULT_USER_AGENT,
    'Accept-Language': 'en-US,en;q=0.9',
    Cookie: cookieHeader,
    Origin: origin,
    'X-Goog-AuthUser': '0',
    ...(authHeader ? { Authorization: authHeader } : {}),
  };

  let dataSyncId: string | null = null;
  let visitorData: string | null = null;
  let sawOkResponse = false;

  const extractFromSnippet = (snippet: string): void => {
    if (!dataSyncId) {
      const dsidMatch = snippet.match(/"DATASYNC_ID"\s*:\s*"((?:[^"\\]|\\.)+)"/);
      if (dsidMatch?.[1]) {
        dataSyncId = extractDataSyncIdPrefix(decodeJsonStringEscapes(dsidMatch[1]));
      }
    }
    if (!visitorData) {
      const vdMatch =
        snippet.match(/"VISITOR_DATA"\s*:\s*"((?:[^"\\]|\\.)+)"/) ||
        snippet.match(/"visitorData"\s*:\s*"((?:[^"\\]|\\.)+)"/);
      if (vdMatch?.[1]) {
        const decoded = decodeJsonStringEscapes(vdMatch[1]).trim();
        if (decoded) visitorData = decoded;
      }
    }
  };

  try {
    const res = await ytFetch(
      `${origin}/`,
      {
        method: 'GET',
        headers: {
          ...baseHeaders,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(AUTH_SESSION_META_TIMEOUT_MS),
      },
      { useProxy: false }
    );
    if (res.ok) {
      sawOkResponse = true;
      const headChunk = await readResponseTextPrefix(res, AUTH_SESSION_META_MAX_BYTES, (acc) => {
        extractFromSnippet(acc);
        if (dataSyncId && visitorData) return true;
        return Boolean(visitorData && acc.includes('</head>'));
      });
      extractFromSnippet(headChunk);
    } else {
      void res.body?.cancel().catch(() => {});
    }
  } catch {
    // Fall through to lightweight fallback
  }

  if (!dataSyncId && authHeader) {
    try {
      const swRes = await ytFetch(
        `${origin}/getAccountSwitcherEndpoint`,
        {
          method: 'GET',
          headers: {
            ...baseHeaders,
            Accept: 'application/json, text/plain, */*',
            Referer: `${origin}/`,
          },
          redirect: 'follow',
          signal: AbortSignal.timeout(AUTH_SESSION_META_SWITCHER_TIMEOUT_MS),
        },
        { useProxy: false }
      );
      if (swRes.ok) {
        sawOkResponse = true;
        const jsonPrefix = await readResponseTextPrefix(swRes, 128 * 1024, (acc) =>
          acc.includes('"datasyncIdToken"')
        );
        const tokenMatch = jsonPrefix.match(/"datasyncIdToken"\s*:\s*"((?:[^"\\]|\\.)+)"/);
        if (tokenMatch?.[1]) {
          dataSyncId = extractDataSyncIdPrefix(decodeJsonStringEscapes(tokenMatch[1]));
        }
      } else {
        void swRes.body?.cancel().catch(() => {});
      }
    } catch {
      // Non-fatal: bgutil will fall back to content_binding: videoId
    }
  }

  const now = Date.now();
  const ttl = dataSyncId
    ? AUTH_SESSION_META_TTL_MS
    : visitorData
      ? AUTH_SESSION_META_PARTIAL_TTL_MS
      : AUTH_SESSION_META_EMPTY_TTL_MS;

  return {
    entry: {
      dataSyncId,
      visitorData,
      cookieFingerprint,
      expiresAt: sawOkResponse ? now + ttl : 0,
    },
    cacheable: sawOkResponse,
  };
}

async function getAuthSessionMeta(
  slot: SelectedCookieSlot,
  signal?: AbortSignal
): Promise<AuthSessionMetaEntry> {
  const fingerprint = hashCookieHeader(slot.cookieHeader);
  const emptyEntry: AuthSessionMetaEntry = {
    dataSyncId: null,
    visitorData: null,
    cookieFingerprint: fingerprint,
    expiresAt: 0,
  };

  if (!slot.cookieHeader || signal?.aborted) {
    return emptyEntry;
  }

  const state = getYtState();
  const cached = state.authSessionMetaBySlot.get(slot.id);
  if (cached && cached.cookieFingerprint === fingerprint && Date.now() < cached.expiresAt) {
    return cached;
  }

  const inflightKey = `${slot.id}:${fingerprint}`;
  const existing = state.authSessionMetaInflight.get(inflightKey);
  if (existing) {
    return (await waitForNullableWithAbort(existing, signal)) ?? emptyEntry;
  }

  const job = (async (): Promise<AuthSessionMetaEntry> => {
    const { entry, cacheable } = await fetchAuthSessionMetaOnce(slot.cookieHeader, fingerprint);
    if (cacheable) {
      evictIfNeeded(state.authSessionMetaBySlot, 8);
      state.authSessionMetaBySlot.set(slot.id, entry);
    }
    return entry;
  })();

  job.catch(() => {});
  state.authSessionMetaInflight.set(inflightKey, job);
  job
    .finally(() => {
      if (state.authSessionMetaInflight.get(inflightKey) === job) {
        state.authSessionMetaInflight.delete(inflightKey);
      }
    })
    .catch(() => {});

  return (await waitForNullableWithAbort(job, signal)) ?? emptyEntry;
}

async function getAnonInnertube(useProxy: boolean): Promise<Innertube> {
  const state = getYtState();
  if (state.anonInnertubePromise && state.anonInnertubeViaProxy === useProxy) {
    return state.anonInnertubePromise;
  }

  await waitForInnertubeInitLock();
  if (state.anonInnertubePromise && state.anonInnertubeViaProxy === useProxy) {
    return state.anonInnertubePromise;
  }

  const now = Date.now();
  if (state.anonInnertubeCooldownUntil > now) {
    const remSec = Math.max(1, Math.ceil((state.anonInnertubeCooldownUntil - now) / 1000));
    throw new Error(`Anonymous Innertube init cooldown active (${remSec}s remaining)`);
  }

  Log.setLevel(Log.Level.ERROR);

  const creationPromise = withInitTimeout(
    Innertube.create({
      client_type: ClientType.ANDROID_VR,
      fetch: (input, init) =>
        ytFetch(
          input,
          init?.signal
            ? init
            : { ...init, signal: AbortSignal.timeout(ANON_INNERTUBE_FETCH_TIMEOUT_MS) },
          { useProxy }
        ),
      retrieve_player: false,
      generate_session_locally: true,
    }),
    ANON_INNERTUBE_INIT_TIMEOUT_MS,
    'Anonymous ANDROID_VR Innertube init'
  ).then(
    (yt) => {
      if (state.anonInnertubePromise === creationPromise) {
        state.anonInnertubeReady = true;
        state.anonInnertubeCooldownUntil = 0;
      }
      return yt;
    },
    (err) => {
      if (state.anonInnertubePromise === creationPromise) {
        state.anonInnertubePromise = null;
        state.anonInnertubeReady = false;
      }
      const errMsg = extractErrorMessage(err);
      if (useProxy && isProxyConnectionError(errMsg)) {
        recordProxyConnectFailure(errMsg);
      } else if (isAnonNetworkOrTimeoutError(err, errMsg)) {
        resetAnonSessionAndProxyAgent(useProxy);
        state.anonInnertubeCooldownUntil = Date.now() + INNERTUBE_INIT_FAILURE_COOLDOWN_MS;
      }
      throw err;
    }
  );

  creationPromise.catch(() => {});
  enforceAuthInnertubeCapacity(state, MAX_AUTH_INNERTUBE_INSTANCES);
  state.anonInnertubePromise = creationPromise;
  state.anonInnertubeReady = false;
  state.anonInnertubeViaProxy = useProxy;
  state.innertubeInitLock = creationPromise;
  creationPromise
    .finally(() => {
      if (state.innertubeInitLock === creationPromise) {
        state.innertubeInitLock = null;
      }
    })
    .catch(() => {});

  return creationPromise;
}

export async function getInnertube(
  slotOverride?: SelectedCookieSlot | null,
  sessionMetaOverride?: AuthSessionMetaEntry | null
): Promise<Innertube> {
  const state = getYtState();
  const slot = slotOverride !== undefined ? slotOverride : getFreshStickyCookieSlot();
  const slotKey = slot?.id || 'anonymous';
  const cookieHeader = slot?.cookieHeader || undefined;
  const cookieFingerprint = cookieHeader ? hashCookieHeader(cookieHeader) : '';

  const existing = state.innertubeBySlot.get(slotKey);
  const existingFp = state.innertubeCookieFingerprintBySlot.get(slotKey) || '';
  if (existing && existingFp === cookieFingerprint) {
    return existing;
  }
  if (existing && existingFp !== cookieFingerprint) {
    state.innertubeBySlot.delete(slotKey);
    state.innertubeCookieFingerprintBySlot.delete(slotKey);
    if (state.innertubeReadySlotKey === slotKey) {
      state.innertubeReadySlotKey = null;
    }
  }

  await waitForInnertubeInitLock();
  const afterWait = state.innertubeBySlot.get(slotKey);
  const afterWaitFp = state.innertubeCookieFingerprintBySlot.get(slotKey) || '';
  if (afterWait && afterWaitFp === cookieFingerprint) {
    return afterWait;
  }

  const now = Date.now();
  if (state.innertubeInitCooldownUntil > now) {
    const remSec = Math.max(1, Math.ceil((state.innertubeInitCooldownUntil - now) / 1000));
    throw new Error(`Innertube init cooldown active (${remSec}s remaining)`);
  }

  const sessionMeta =
    slot && cookieHeader ? (sessionMetaOverride ?? (await getAuthSessionMeta(slot))) : null;
  const hasRealVisitorData = Boolean(sessionMeta?.visitorData);

  Log.setLevel(Log.Level.ERROR);
  ensureYoutubeJsEvaluator();

  const creationPromise = withInitTimeout(
    Innertube.create({
      cookie: cookieHeader,
      visitor_data: sessionMeta?.visitorData || undefined,
      user_agent: DEFAULT_USER_AGENT,
      fetch: cookieHeader ? createAuthorizedYoutubeFetch(cookieHeader) : undefined,
      retrieve_player: true,
      retrieve_innertube_config: false,
      generate_session_locally: cookieHeader ? hasRealVisitorData : true,
    }),
    INNERTUBE_PLAYER_INIT_TIMEOUT_MS,
    'Innertube init'
  ).then(
    (yt) => {
      if (state.innertubeBySlot.get(slotKey) === creationPromise) {
        state.innertubeReadySlotKey = slotKey;
        state.innertubeInitCooldownUntil = 0;
        const exported = yt.session.player?.data?.exported || [];
        const playerId = yt.session.player?.player_id || 'none';
        const sts = yt.session.player?.signature_timestamp || 0;
        if (!exported.includes('nsigFunction')) {
          console.warn(
            `[YT RESOLVER] Innertube player initialized WITHOUT nsigFunction (slot=${slotKey}, playerId=${playerId}, sts=${sts}, exported=${exported.join(',') || 'none'})`
          );
        } else {
          console.log(
            `[YT RESOLVER] Innertube player ready (slot=${slotKey}, playerId=${playerId}, sts=${sts}, exported=${exported.join(',')})`
          );
        }
      }
      return yt;
    },
    (err) => {
      if (state.innertubeBySlot.get(slotKey) === creationPromise) {
        state.innertubeBySlot.delete(slotKey);
        state.innertubeCookieFingerprintBySlot.delete(slotKey);
      }
      if (state.innertubeReadySlotKey === slotKey) {
        state.innertubeReadySlotKey = null;
      }
      const errMsg = extractErrorMessage(err);
      const lower = errMsg.toLowerCase();
      if (
        isTransientNetworkError(errMsg) ||
        lower.includes('timed out') ||
        lower.includes('timeout')
      ) {
        state.innertubeInitCooldownUntil = Date.now() + INNERTUBE_INIT_FAILURE_COOLDOWN_MS;
      }
      throw err;
    }
  );

  creationPromise.catch(() => {});
  enforceAuthInnertubeCapacity(state, MAX_AUTH_INNERTUBE_INSTANCES - 1);

  state.innertubeBySlot.set(slotKey, creationPromise);
  state.innertubeCookieFingerprintBySlot.set(slotKey, cookieFingerprint);
  state.innertubeInitLock = creationPromise;
  creationPromise
    .finally(() => {
      if (state.innertubeInitLock === creationPromise) {
        state.innertubeInitLock = null;
      }
    })
    .catch(() => {});

  return creationPromise;
}

function isRetryablePotError(detail: string): boolean {
  const lower = detail.toLowerCase();
  return (
    lower.includes('econnrefused') ||
    lower.includes('und_err_socket') ||
    lower.includes('other side closed') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('fetch failed') ||
    lower.includes('socket hang up')
  );
}

async function fetchPoTokenOnce(
  contentBinding: string,
  potBaseUrl: string,
  signal?: AbortSignal
): Promise<{ token: string | null; retryable: boolean; aborted: boolean; detail: string }> {
  if (signal?.aborted) {
    return { token: null, retryable: false, aborted: true, detail: 'aborted' };
  }

  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort();
  if (signal) {
    signal.addEventListener('abort', onCallerAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, POT_TIMEOUT_MS);

  try {
    const res = await fetch(`${potBaseUrl}/get_pot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content_binding: contentBinding }),
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        token: null,
        retryable: res.status >= 500 || res.status === 429,
        aborted: false,
        detail: `HTTP ${res.status}`,
      };
    }

    const data = (await res.json()) as { poToken?: string; po_token?: string };
    const token = data?.poToken || data?.po_token;
    if (typeof token === 'string' && token.length > 0) {
      return { token, retryable: false, aborted: false, detail: '' };
    }
    return { token: null, retryable: false, aborted: false, detail: 'Empty poToken payload' };
  } catch (err) {
    if (signal?.aborted && !timedOut) {
      return { token: null, retryable: false, aborted: true, detail: 'aborted' };
    }
    const detail = timedOut
      ? `Timeout after ${Math.round(POT_TIMEOUT_MS / 1000)}s`
      : extractErrorMessage(err) || 'Connection failed';
    return {
      token: null,
      retryable: timedOut || isRetryablePotError(detail),
      aborted: false,
      detail,
    };
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener('abort', onCallerAbort);
    }
  }
}

async function fetchPoToken(
  contentBinding: string,
  potBaseUrl: string,
  signal?: AbortSignal,
  cachePrefix = ''
): Promise<string | null> {
  if (!contentBinding || signal?.aborted) return null;

  const cacheKey = cachePrefix ? `${cachePrefix}${contentBinding}` : contentBinding;
  const cached = getCachedPoToken(cacheKey);
  if (cached) return cached;

  const state = getYtState();
  const existing = state.poTokenInflight.get(cacheKey);
  if (existing) {
    return waitForNullableWithTimeoutAndAbort(existing, POT_WAIT_TIMEOUT_MS, signal);
  }

  const job = (async (): Promise<string | null> => {
    try {
      await acquirePotSlot();
    } catch {
      return null;
    }

    try {
      let lastDetail = 'Connection failed';
      for (let attempt = 0; attempt < 2; attempt++) {
        const res = await fetchPoTokenOnce(contentBinding, potBaseUrl);
        if (res.aborted) {
          return null;
        }
        if (res.token) {
          state.consecutiveBgutilFailures = 0;
          setCachedPoToken(cacheKey, res.token);
          return res.token;
        }
        lastDetail = res.detail;
        if (attempt === 0 && res.retryable) {
          const ok = await sleepWithAbort(POT_RETRY_DELAY_MS);
          if (!ok) return null;
          continue;
        }
        break;
      }

      recordBgutilFailureAndMaybeAlert(potBaseUrl, lastDetail);
      return null;
    } finally {
      releasePotSlot();
    }
  })();

  job.catch(() => {});
  state.poTokenInflight.set(cacheKey, job);
  job
    .finally(() => {
      if (state.poTokenInflight.get(cacheKey) === job) {
        state.poTokenInflight.delete(cacheKey);
      }
    })
    .catch(() => {});

  return waitForNullableWithTimeoutAndAbort(job, POT_WAIT_TIMEOUT_MS, signal);
}

async function runSingleAudioProbe(
  url: string,
  headers: Record<string, string>,
  rangeHeader: string | null,
  signal?: AbortSignal
): Promise<{
  ok: boolean;
  status: number;
  totalBytes: number | null;
  aborted?: boolean;
  reason?: string;
}> {
  if (signal?.aborted) {
    return { ok: false, status: 0, totalBytes: null, aborted: true, reason: 'aborted' };
  }

  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort();
  if (signal) {
    signal.addEventListener('abort', onCallerAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, AUTH_STREAM_PROBE_TIMEOUT_MS);

  try {
    const res = await ytFetch(
      url,
      {
        method: 'GET',
        headers: buildYtUpstreamRequestHeaders(headers, rangeHeader),
        redirect: 'follow',
        signal: controller.signal,
      },
      { useProxy: false }
    );

    const totalBytes = parseTotalBytesFromContentRange(res.headers.get('content-range'));
    const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const contentLengthRaw = res.headers.get('content-length');

    void res.body?.cancel().catch(() => {});

    if (res.status !== 206 && res.status !== 200) {
      return { ok: false, status: res.status, totalBytes, reason: `HTTP ${res.status}` };
    }

    if (
      !contentType ||
      (!contentType.startsWith('audio/') && contentType !== 'application/octet-stream')
    ) {
      return {
        ok: false,
        status: res.status,
        totalBytes,
        reason: `unexpected content-type ${contentType || 'missing'}`,
      };
    }

    if (contentLengthRaw !== null && Number(contentLengthRaw) === 0) {
      return { ok: false, status: res.status, totalBytes, reason: 'Content-Length: 0' };
    }

    return { ok: true, status: res.status, totalBytes };
  } catch (err) {
    if (signal?.aborted && !timedOut) {
      return { ok: false, status: 0, totalBytes: null, aborted: true, reason: 'aborted' };
    }
    return {
      ok: false,
      status: 0,
      totalBytes: null,
      reason: timedOut
        ? `probe timeout (${AUTH_STREAM_PROBE_TIMEOUT_MS}ms)`
        : extractErrorMessage(err),
    };
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener('abort', onCallerAbort);
    }
  }
}

async function probeAudioStreamUrl(
  url: string,
  headers: Record<string, string>,
  signal?: AbortSignal
): Promise<{ ok: boolean; status: number; aborted?: boolean; reason?: string }> {
  const primary = await runSingleAudioProbe(url, headers, POT_THRESHOLD_PROBE_RANGE, signal);
  if (primary.ok) {
    return { ok: true, status: primary.status };
  }

  if (primary.status === 416) {
    const shortProbe = await runSingleAudioProbe(url, headers, SHORT_TRACK_PROBE_RANGE, signal);
    if (shortProbe.ok) {
      return { ok: true, status: shortProbe.status };
    }
    return {
      ok: false,
      status: shortProbe.status,
      aborted: shortProbe.aborted,
      reason: shortProbe.reason
        ? `${shortProbe.reason} [range=${SHORT_TRACK_PROBE_RANGE}, after 416 at 524288]`
        : undefined,
    };
  }

  return {
    ok: false,
    status: primary.status,
    aborted: primary.aborted,
    reason: primary.reason ? `${primary.reason} [range=${POT_THRESHOLD_PROBE_RANGE}]` : undefined,
  };
}

/**
 * Layer 1: Anonymous ANDROID_VR via YT_PROXY (WARP), zero cookies, retrieve_player: false.
 */
export async function resolveViaAnonAndroidVr(
  videoId: string,
  quality: YtStreamQuality,
  useProxy: boolean,
  signal?: AbortSignal,
  preferMp4 = false
): Promise<DirectResolveOutcome> {
  const layerStart = Date.now();
  let sawTransientNetwork = false;

  try {
    if (signal?.aborted) {
      return { stream: null, unavailable: false };
    }
    let yt = await raceWithAbort(getAnonInnertube(useProxy), signal);

    let info: Awaited<ReturnType<Innertube['getBasicInfo']>> | null = null;
    for (let netTry = 0; netTry < 2; netTry++) {
      try {
        info = await raceWithAbort(yt.getBasicInfo(videoId), signal);
        break;
      } catch (clientErr) {
        if (signal?.aborted) {
          return { stream: null, unavailable: false };
        }
        const msg = extractErrorMessage(clientErr);
        if (useProxy && isProxyConnectionError(msg)) {
          resetAnonSessionAndProxyAgent(useProxy);
          recordProxyConnectFailure(msg);
          return { stream: null, unavailable: false, transientNetwork: true };
        }
        if (isAnonNetworkOrTimeoutError(clientErr, msg)) {
          sawTransientNetwork = true;
          const isTimeout = isAnonTimeoutOrAbortError(clientErr, msg);
          resetAnonSessionAndProxyAgent(useProxy);
          if (netTry === 0 && !isTimeout) {
            const ok = await sleepWithAbort(TRANSIENT_RETRY_DELAY_MS, signal);
            if (!ok) return { stream: null, unavailable: false };
            yt = await raceWithAbort(getAnonInnertube(useProxy), signal);
            continue;
          }
          console.warn(
            `[YT RESOLVER] Anonymous ANDROID_VR ${useProxy ? '(WARP)' : '(direct)'} ${isTimeout ? 'timeout' : 'network error'} for ${videoId}:`,
            msg
          );
          return { stream: null, unavailable: false, transientNetwork: true };
        }
        if (isAnonIpBotBlockError(msg)) {
          recordAnonLoginRequiredHit();
          return { stream: null, unavailable: false, anonHitLoginRequired: true };
        }
        return {
          stream: null,
          unavailable: false,
          transientNetwork: sawTransientNetwork,
          anonHitLoginRequired: isAnonAuthGateError(msg),
        };
      }
    }

    if (!info) {
      return { stream: null, unavailable: false, transientNetwork: sawTransientNetwork };
    }

    if (isLiveInnertubeInfo(info)) {
      markYtVideoLive(videoId);
      return { stream: null, unavailable: false, isLive: true };
    }
    markYtVideoNonLive(videoId);

    const playStatus = info.playability_status as
      | { status?: string; reason?: string }
      | undefined;
    const statusReason = [playStatus?.status, playStatus?.reason]
      .filter((s): s is string => Boolean(s && s !== 'OK'))
      .join(': ');

    const pickResult = await pickAndDecipherAudioFormat(
      info,
      yt.session.player,
      quality,
      preferMp4 ? { preferMp4: true } : undefined
    );
    if (pickResult.hit) {
      const { mimeType, ext } = inferMimeAndExt(pickResult.hit.format.mime_type);
      getYtState().anonLoginRequiredStreak = 0;
      const elapsedMs = Date.now() - layerStart;
      console.log(
        `[YT RESOLVER] Resolved ${videoId} via layer1 (ANDROID_VR, proxy=${useProxy}) in ${elapsedMs}ms`
      );
      return {
        stream: {
          url: pickResult.hit.url,
          ext,
          mimeType,
          headers: {
            'User-Agent': DEFAULT_USER_AGENT,
            Accept: '*/*',
            'Accept-Language': 'en-US,en;q=0.9',
          },
          expiresAt: computeExpiresAt(pickResult.hit.url),
          source: 'innertube',
          viaProxy: useProxy,
          usedCookies: false,
        },
        unavailable: false,
      };
    }

    const hitAuthGate = Boolean(statusReason && isAnonAuthGateError(statusReason));
    if (statusReason && isAnonIpBotBlockError(statusReason)) {
      recordAnonLoginRequiredHit();
    }
    return {
      stream: null,
      unavailable: false,
      transientNetwork: sawTransientNetwork,
      anonHitLoginRequired: hitAuthGate,
    };
  } catch (err) {
    if (signal?.aborted) {
      return { stream: null, unavailable: false };
    }
    const errMsg = extractErrorMessage(err);
    if (useProxy && isProxyConnectionError(errMsg)) {
      resetAnonSessionAndProxyAgent(useProxy);
      recordProxyConnectFailure(errMsg);
      return { stream: null, unavailable: false, transientNetwork: true };
    }
    if (isAnonNetworkOrTimeoutError(err, errMsg)) {
      resetAnonSessionAndProxyAgent(useProxy);
      console.warn(
        `[YT RESOLVER] Anonymous ANDROID_VR ${useProxy ? '(WARP)' : '(direct)'} network/timeout error for ${videoId}:`,
        errMsg
      );
      return { stream: null, unavailable: false, transientNetwork: true };
    }
    if (isAnonIpBotBlockError(errMsg)) {
      recordAnonLoginRequiredHit();
      return { stream: null, unavailable: false, anonHitLoginRequired: true };
    }
    const isCooldown = errMsg.toLowerCase().includes('cooldown');
    if (!isCooldown && !isAnonAgeOrVideoGateError(errMsg)) {
      console.warn(
        `[YT RESOLVER] Anonymous ANDROID_VR ${useProxy ? '(WARP)' : '(direct)'} error for ${videoId}:`,
        errMsg
      );
    }
    return {
      stream: null,
      unavailable: false,
      transientNetwork: isCooldown,
      anonHitLoginRequired: isAnonAuthGateError(errMsg),
    };
  }
}

/**
 * Layer 2: Authorized Innertube + deduplicated cookies + full SAPISIDHASH + bgutil PO-token
 * directly over server IP (NEVER via YT_PROXY, NEVER sending web cookies to mobile clients).
 */
export async function resolveViaAuthInnertube(
  videoId: string,
  quality: YtStreamQuality,
  onlyIfReady = false,
  signal?: AbortSignal,
  _probeRange?: string | null,
  preferMp4 = false
): Promise<DirectResolveOutcome> {
  if (signal?.aborted || !isAuthInnertubeAllowedNow()) {
    return { stream: null, unavailable: false };
  }

  const slot = getFreshStickyCookieSlot();
  if (!slot || !slot.cookieHeader) {
    return { stream: null, unavailable: false };
  }

  const state = getYtState();
  if (onlyIfReady && (!isAuthLayerReady() || state.innertubeReadySlotKey !== slot.id)) {
    return { stream: null, unavailable: false };
  }

  const layerStart = Date.now();
  const potBaseUrl = getPotBaseUrl();

  let sessionMeta: AuthSessionMetaEntry;
  try {
    sessionMeta = await getAuthSessionMeta(slot, signal);
  } catch {
    if (signal?.aborted) return { stream: null, unavailable: false };
    sessionMeta = {
      dataSyncId: null,
      visitorData: null,
      cookieFingerprint: hashCookieHeader(slot.cookieHeader),
      expiresAt: 0,
    };
  }
  if (signal?.aborted) {
    return { stream: null, unavailable: false };
  }

  const ytTask = raceWithAbort(getInnertube(slot, sessionMeta), signal).then(
    (yt) => ({ ok: true as const, yt }),
    (err) => ({ ok: false as const, err })
  );
  const dataSyncIdPotTask = sessionMeta.dataSyncId
    ? fetchPoToken(sessionMeta.dataSyncId, potBaseUrl, signal, 'dsid:').catch(() => null)
    : Promise.resolve<string | null>(null);

  const [ytOutcome, dataSyncIdPoToken] = await Promise.all([ytTask, dataSyncIdPotTask]);
  if (signal?.aborted) {
    return { stream: null, unavailable: false };
  }

  let cachedVideoIdPoToken: string | null | undefined = undefined;

  if (!ytOutcome.ok) {
    const errMsg = extractErrorMessage(ytOutcome.err);
    if (isAbortLikeError(errMsg)) {
      return { stream: null, unavailable: false };
    }
    const isCooldown = errMsg.toLowerCase().includes('cooldown');
    if (!isCooldown) {
      console.warn(`[YT RESOLVER] Layer 2 Innertube init failed for ${videoId}:`, errMsg);
      recordAuthInnertubeFailure(`init: ${errMsg}`);
    }
    return { stream: null, unavailable: false, transientNetwork: true };
  }

  const yt = ytOutcome.yt;
  let lastFailureReason = '';
  let sawHardUnavailable = false;
  let webCreatorLoginRequired = false;
  let loginRequiredClients = 0;
  let triedClients = 0;
  let probeFailures = 0;

  for (const client of AUTH_INNERTUBE_CLIENT_CANDIDATES) {
    if (MOBILE_CLIENTS_NO_COOKIES.has(client.toUpperCase())) continue;
    if (signal?.aborted) {
      return { stream: null, unavailable: false };
    }

    triedClients += 1;
    const currentVideoPot: string | null | undefined = cachedVideoIdPoToken;
    const playerPoToken: string | null = dataSyncIdPoToken || currentVideoPot || null;
    type BasicVideoInfo = Awaited<ReturnType<Innertube['getBasicInfo']>>;
    const infoTask: Promise<
      { ok: true; value: BasicVideoInfo } | { ok: false; err: unknown }
    > = raceWithAbort(
      yt.getBasicInfo(videoId, {
        client,
        ...(playerPoToken ? { po_token: playerPoToken } : {}),
      }),
      signal
    ).then(
      (value) => ({ ok: true as const, value }),
      (err) => ({ ok: false as const, err })
    );

    const shouldFetchVideoPotInParallel: boolean =
      currentVideoPot === undefined && (client === 'WEB_CREATOR' || !dataSyncIdPoToken);
    const videoPotTask: Promise<string | null | undefined> = shouldFetchVideoPotInParallel
      ? fetchPoToken(videoId, potBaseUrl, signal).catch(() => null)
      : Promise.resolve<string | null | undefined>(currentVideoPot);

    const [infoOutcome, fetchedVideoPot] = await Promise.all([infoTask, videoPotTask]);
    if (shouldFetchVideoPotInParallel && !signal?.aborted) {
      cachedVideoIdPoToken = fetchedVideoPot ?? null;
    }

    if (signal?.aborted) {
      return { stream: null, unavailable: false };
    }
    if (!infoOutcome.ok) {
      const msg = extractErrorMessage(infoOutcome.err);
      if (isAbortLikeError(msg)) {
        return { stream: null, unavailable: false };
      }
      lastFailureReason = `${client}: ${msg}`;
      if (
        msg.toLowerCase().includes('login_required') ||
        msg.toLowerCase().includes('unauthenticated')
      ) {
        loginRequiredClients += 1;
        if (client === 'WEB_CREATOR') {
          webCreatorLoginRequired = true;
        }
      }
      continue;
    }
    const info = infoOutcome.value;

    if (isLiveInnertubeInfo(info)) {
      markYtVideoLive(videoId);
      return { stream: null, unavailable: false, isLive: true };
    }
    markYtVideoNonLive(videoId);

    const playStatus = info.playability_status as
      | { status?: string; reason?: string }
      | undefined;
    const status = (playStatus?.status || '').toUpperCase();
    const statusReason = [playStatus?.status, playStatus?.reason]
      .filter((s): s is string => Boolean(s && s !== 'OK'))
      .join(': ');

    if (statusReason && isHardFatalUnavailableError(statusReason)) {
      sawHardUnavailable = true;
      break;
    }

    if (status === 'LOGIN_REQUIRED') {
      loginRequiredClients += 1;
      if (client === 'WEB_CREATOR') {
        webCreatorLoginRequired = true;
      }
      lastFailureReason = `${client}: ${statusReason || 'LOGIN_REQUIRED'}`;
      continue;
    }

    const pickResult = await pickAndDecipherAudioFormat(info, yt.session.player, quality, {
      forceDecipher: true,
      videoId,
      client,
      preferMp4,
    });
    if (!pickResult.hit) {
      if (pickResult.sawEnhancedExcept || pickResult.sawBadNParam) {
        const nReason = pickResult.lastError || 'enhanced_except_';
        console.warn(
          `[YT RESOLVER] Layer 2 (${client}) rejected invalid n-param decipher (${nReason}) for ${videoId}; switching client`
        );
        lastFailureReason = `${client}: ${nReason}`;
      } else if (pickResult.sawSabr) {
        lastFailureReason = `${client}: sabr=1 only`;
      } else {
        lastFailureReason = `${client}: ${statusReason || pickResult.lastError || 'no playable audio format'}`;
      }
      continue;
    }

    const preferVideoIdGvs = client === 'WEB_CREATOR';
    let primaryPot: string | null = null;
    let potBindingLabel: 'dataSyncId' | 'videoId' | 'none' = 'none';
    let alternatePot: string | null = null;
    let alternateLabel: 'dataSyncId' | 'videoId' | null = null;

    if (preferVideoIdGvs) {
      if (cachedVideoIdPoToken) {
        primaryPot = cachedVideoIdPoToken;
        potBindingLabel = 'videoId';
        if (dataSyncIdPoToken && dataSyncIdPoToken !== primaryPot) {
          alternatePot = dataSyncIdPoToken;
          alternateLabel = 'dataSyncId';
        }
      } else if (dataSyncIdPoToken) {
        primaryPot = dataSyncIdPoToken;
        potBindingLabel = 'dataSyncId';
      }
    } else if (dataSyncIdPoToken) {
      primaryPot = dataSyncIdPoToken;
      potBindingLabel = 'dataSyncId';
      if (cachedVideoIdPoToken && cachedVideoIdPoToken !== primaryPot) {
        alternatePot = cachedVideoIdPoToken;
        alternateLabel = 'videoId';
      }
    } else if (cachedVideoIdPoToken) {
      primaryPot = cachedVideoIdPoToken;
      potBindingLabel = 'videoId';
    }

    let finalUrl = primaryPot
      ? setPoTokenOnUrl(pickResult.hit.url, primaryPot)
      : appendPoTokenIfMissing(pickResult.hit.url, null);
    const invalidReason = getInvalidAudioStreamUrlReason(finalUrl);
    if (invalidReason) {
      lastFailureReason = `${client}: ${invalidReason}`;
      continue;
    }

    const streamHeaders = buildAuthStreamHeaders(client);
    let probe = await probeAudioStreamUrl(finalUrl, streamHeaders, signal);
    if (probe.aborted || signal?.aborted) {
      return { stream: null, unavailable: false };
    }

    let triedSwapLabel: string = potBindingLabel;
    if (!probe.ok && probe.status === 403) {
      if (!alternatePot && potBindingLabel === 'dataSyncId' && cachedVideoIdPoToken === undefined) {
        cachedVideoIdPoToken = await fetchPoToken(videoId, potBaseUrl, signal).catch(() => null);
        if (signal?.aborted) {
          return { stream: null, unavailable: false };
        }
        if (cachedVideoIdPoToken && cachedVideoIdPoToken !== primaryPot) {
          alternatePot = cachedVideoIdPoToken;
          alternateLabel = 'videoId';
        }
      }
      if (alternatePot && alternateLabel) {
        const swappedUrl = setPoTokenOnUrl(pickResult.hit.url, alternatePot);
        const retryProbe = await probeAudioStreamUrl(swappedUrl, streamHeaders, signal);
        if (retryProbe.aborted || signal?.aborted) {
          return { stream: null, unavailable: false };
        }
        triedSwapLabel = `${potBindingLabel}->${alternateLabel}`;
        if (retryProbe.ok) {
          finalUrl = swappedUrl;
          probe = retryProbe;
          potBindingLabel = alternateLabel;
        } else {
          probe = retryProbe;
        }
      }
    }

    if (!probe.ok) {
      probeFailures += 1;
      lastFailureReason = `${client}: probe ${probe.reason || `HTTP ${probe.status}`} [pot=${triedSwapLabel}]`;
      console.warn(
        `[YT RESOLVER] Layer 2 (${client}) probe rejected ${videoId} [pot=${triedSwapLabel}]: ${probe.reason || `HTTP ${probe.status}`}`
      );
      if (probe.status === 403 && probeFailures >= 2) {
        break;
      }
      continue;
    }

    const { mimeType, ext } = inferMimeAndExt(pickResult.hit.format.mime_type);
    recordAuthInnertubeSuccess();
    reportCookieSlotSuccess(slot.id);
    const elapsedMs = Date.now() - layerStart;
    console.log(
      `[YT RESOLVER] Resolved ${videoId} via layer2 (${client}, proxy=false) in ${elapsedMs}ms [pot=${potBindingLabel}] [n=${pickResult.hit.nStatus}]`
    );
    return {
      stream: {
        url: finalUrl,
        ext,
        mimeType,
        headers: streamHeaders,
        expiresAt: computeExpiresAt(finalUrl),
        source: 'innertube',
        viaProxy: false,
        usedCookies: true,
      },
      unavailable: false,
    };
  }

  if (signal?.aborted) {
    return { stream: null, unavailable: false };
  }

  if (sawHardUnavailable) {
    return { stream: null, unavailable: true };
  }

  if (
    webCreatorLoginRequired &&
    triedClients > 0 &&
    loginRequiredClients === triedClients &&
    state.authInnertubeFailureStreak + 1 >= AUTH_INNERTUBE_FAILURE_THRESHOLD
  ) {
    state.authSessionMetaBySlot.delete(slot.id);
    state.innertubeBySlot.delete(slot.id);
    state.innertubeCookieFingerprintBySlot.delete(slot.id);
    if (state.innertubeReadySlotKey === slot.id) {
      state.innertubeReadySlotKey = null;
    }
  }

  recordAuthInnertubeFailure(lastFailureReason || 'no playable stream');
  return { stream: null, unavailable: false };
}

export function warmLayer2ResolverOnce(): void {
  const state = getYtState();
  if (!isYtProxyEnabled()) {
    state.layer2WarmAttempted = true;
    return;
  }
  if (state.layer2WarmAttempted || !isAuthInnertubeAllowedNow()) {
    return;
  }
  state.layer2WarmAttempted = true;

  const timer = setTimeout(() => {
    void (async () => {
      const start = Date.now();
      try {
        if (!isAuthInnertubeAllowedNow()) return;
        const slot = getFreshStickyCookieSlot();
        if (!slot || !slot.cookieHeader) return;

        if (isAuthLayerReady() && state.innertubeReadySlotKey === slot.id) {
          return;
        }

        const sessionMeta = await getAuthSessionMeta(slot);
        const potTask = sessionMeta.dataSyncId
          ? fetchPoToken(sessionMeta.dataSyncId, getPotBaseUrl(), undefined, 'dsid:').catch(
              () => null
            )
          : Promise.resolve(null);

        await Promise.all([getInnertube(slot, sessionMeta), potTask]);
        console.log(
          `[YT RESOLVER] Layer 2 warmed in background (WEB_CREATOR ready, slot=${slot.label}, dataSyncId=${Boolean(sessionMeta.dataSyncId)}) in ${Date.now() - start}ms`
        );
      } catch (err) {
        console.warn(
          `[YT RESOLVER] Layer 2 background warmup failed (${Date.now() - start}ms):`,
          extractErrorMessage(err)
        );
      }
    })();
  }, 0);
  timer.unref?.();
}
