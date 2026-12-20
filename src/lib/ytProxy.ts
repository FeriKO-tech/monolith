// MONOLITH — Dedicated YouTube HTTP Proxy & Direct IPv4 / Googlevideo Edge-Failover Fetch Helper
import { Agent, ProxyAgent } from 'undici';

const DISABLED_VALUES = new Set(['off', 'none', 'false', '0', 'disabled']);
const NON_PROXIED_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  'bgutil-provider',
  'api.telegram.org',
  'warp',
]);

interface CachedProxyState {
  url: string;
  agent: ProxyAgent;
}

const globalYtProxy = globalThis as typeof globalThis & {
  __monolithYtProxy?: CachedProxyState | null;
  __monolithYtDirectAgent?: Agent | null;
  __monolithDeadGvsHosts?: Map<string, number>;
};

/**
 * Returns the configured YouTube proxy URL from `YT_PROXY`, or `undefined` if disabled.
 */
export function getYtProxyUrl(): string | undefined {
  const raw = process.env.YT_PROXY?.trim();
  if (!raw) return undefined;
  if (DISABLED_VALUES.has(raw.toLowerCase())) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined;
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return undefined;
  }
}

export function isYtProxyEnabled(): boolean {
  return Boolean(getYtProxyUrl());
}

const PROXY_CONNECT_TIMEOUT_MS = 8_000;
const PROXY_HEADERS_TIMEOUT_MS = 12_000;
const PROXY_BODY_TIMEOUT_MS = 30_000;
const PROXY_KEEPALIVE_TIMEOUT_MS = 5_000;
const PROXY_KEEPALIVE_MAX_TIMEOUT_MS = 15_000;

// Direct Oracle VPS -> YouTube/googlevideo agent: strict IPv4 (no IPv6 ENETUNREACH stalls)
// and fast 2.5s TCP connect timeout so blackholed GGC edge nodes (e.g. sn-2oh0j5-5c) fail over
// to the URL's `mn=` fallback host instead of stalling playback for 10-30s.
const DIRECT_CONNECT_TIMEOUT_MS = 2_500;
const DIRECT_HEADERS_TIMEOUT_MS = 10_000;
const DIRECT_BODY_TIMEOUT_MS = 30_000;
const DIRECT_KEEPALIVE_TIMEOUT_MS = 8_000;
const DIRECT_KEEPALIVE_MAX_TIMEOUT_MS = 20_000;

const DEAD_GVS_HOST_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_DEAD_GVS_HOSTS = 80;

function getDeadGvsHosts(): Map<string, number> {
  if (!globalYtProxy.__monolithDeadGvsHosts) {
    globalYtProxy.__monolithDeadGvsHosts = new Map<string, number>();
  }
  return globalYtProxy.__monolithDeadGvsHosts;
}

function getDirectIpv4Agent(): Agent {
  if (!globalYtProxy.__monolithYtDirectAgent) {
    globalYtProxy.__monolithYtDirectAgent = new Agent({
      connect: {
        family: 4,
        timeout: DIRECT_CONNECT_TIMEOUT_MS,
      },
      headersTimeout: DIRECT_HEADERS_TIMEOUT_MS,
      bodyTimeout: DIRECT_BODY_TIMEOUT_MS,
      keepAliveTimeout: DIRECT_KEEPALIVE_TIMEOUT_MS,
      keepAliveMaxTimeout: DIRECT_KEEPALIVE_MAX_TIMEOUT_MS,
    });
  }
  return globalYtProxy.__monolithYtDirectAgent;
}

/**
 * Gracefully close and discard the cached ProxyAgent so the next YouTube request
 * opens a fresh TCP connection to YT_PROXY (e.g. after a Cloudflare WARP restart).
 */
export function resetYtProxyAgent(): void {
  const cached = globalYtProxy.__monolithYtProxy;
  globalYtProxy.__monolithYtProxy = null;
  if (cached?.agent) {
    void cached.agent.close().catch(() => {});
  }
}

function getCachedProxyAgent(): ProxyAgent | undefined {
  const proxyUrl = getYtProxyUrl();
  if (!proxyUrl) {
    resetYtProxyAgent();
    return undefined;
  }

  const cached = globalYtProxy.__monolithYtProxy;
  if (cached && cached.url === proxyUrl) {
    return cached.agent;
  }

  if (cached?.agent) {
    void cached.agent.close().catch(() => {});
  }

  const agent = new ProxyAgent({
    uri: proxyUrl,
    connectTimeout: PROXY_CONNECT_TIMEOUT_MS,
    headersTimeout: PROXY_HEADERS_TIMEOUT_MS,
    bodyTimeout: PROXY_BODY_TIMEOUT_MS,
    keepAliveTimeout: PROXY_KEEPALIVE_TIMEOUT_MS,
    keepAliveMaxTimeout: PROXY_KEEPALIVE_MAX_TIMEOUT_MS,
    proxyTls: { timeout: PROXY_CONNECT_TIMEOUT_MS },
    requestTls: { timeout: PROXY_CONNECT_TIMEOUT_MS },
  });
  globalYtProxy.__monolithYtProxy = { url: proxyUrl, agent };
  return agent;
}

function extractRawUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (typeof (input as Request)?.url === 'string') return (input as Request).url;
  return '';
}

function extractTargetHostname(input: RequestInfo | URL): string | null {
  try {
    const rawUrl = extractRawUrl(input);
    if (!rawUrl) return null;
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function extractGvsClusterToken(hostname: string): string | null {
  // e.g. rr2---sn-2oh0j5-5c.googlevideo.com -> sn-2oh0j5-5c
  const m = hostname.match(/(sn-[a-z0-9-]+)\.googlevideo\.com$/i);
  return m ? m[1].toLowerCase() : null;
}

function isDeadGvsHost(hostname: string): boolean {
  const map = getDeadGvsHosts();
  const now = Date.now();
  const token = extractGvsClusterToken(hostname);
  for (const key of [hostname.toLowerCase(), token]) {
    if (!key) continue;
    const exp = map.get(key);
    if (exp !== undefined) {
      if (now < exp) return true;
      map.delete(key);
    }
  }
  return false;
}

function markDeadGvsHost(hostname: string): void {
  const map = getDeadGvsHosts();
  const now = Date.now();
  for (const [k, exp] of map) {
    if (now >= exp) map.delete(k);
  }
  const expiresAt = now + DEAD_GVS_HOST_TTL_MS;
  const lower = hostname.toLowerCase();
  const token = extractGvsClusterToken(lower);
  const keys = token ? [lower, token] : [lower];
  for (const key of keys) {
    if (map.has(key)) map.delete(key);
    while (map.size >= MAX_DEAD_GVS_HOSTS) {
      const oldest = map.keys().next().value;
      if (!oldest) break;
      map.delete(oldest);
    }
    map.set(key, expiresAt);
  }
}

/**
 * Rewrites a `googlevideo.com` URL to the next official fallback cluster listed in its `mn=`
 * query parameter (e.g. `mn=sn-2oh0j5-5c,sn-aj5goc-5j`), preserving signed `sparams` untouched
 * and appending `fallback_count=1` just like YouTube's official player.
 */
export function buildGooglevideoFallbackUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (!host.endsWith('.googlevideo.com')) return null;

    const mnRaw = parsed.searchParams.get('mn');
    if (!mnRaw) return null;
    const candidates = mnRaw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.startsWith('sn-'));
    if (candidates.length < 2) return null;

    const currentToken = extractGvsClusterToken(host) || candidates[0];
    const altToken = candidates.find((c) => c !== currentToken && !isDeadGvsHost(c));
    if (!altToken || !host.includes(currentToken)) return null;

    const altHost = host.replace(currentToken, altToken);
    if (altHost === host) return null;

    parsed.hostname = altHost;
    if (!parsed.searchParams.has('fallback_count')) {
      parsed.searchParams.set('fallback_count', '1');
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function isGooglevideoConnectFailure(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const anyErr = err as {
    name?: string;
    code?: string;
    message?: string;
    cause?: { code?: string; message?: string; name?: string };
  };
  if (anyErr.name === 'AbortError') return false;
  const combined = [
    anyErr.code,
    anyErr.message,
    anyErr.cause?.code,
    anyErr.cause?.message,
  ]
    .filter(Boolean)
    .join(' ')
    .toUpperCase();
  return (
    combined.includes('UND_ERR_CONNECT_TIMEOUT') ||
    combined.includes('CONNECT TIMEOUT') ||
    combined.includes('ETIMEDOUT') ||
    combined.includes('ENETUNREACH') ||
    combined.includes('EHOSTUNREACH') ||
    combined.includes('ECONNREFUSED') ||
    combined.includes('ECONNRESET') ||
    combined.includes('UND_ERR_SOCKET') ||
    combined.includes('EAI_AGAIN')
  );
}

/**
 * YouTube-scoped fetch wrapper.
 * - Routes through `YT_PROXY` (e.g. Cloudflare WARP) when enabled and `options?.useProxy !== false`.
 * - For direct fetches (no proxy), uses a dedicated IPv4-only Undici Agent with fast 2.5s connect
 *   timeout and automatic `googlevideo.com` `mn=` fallback-host failover + 10-min dead-edge skip.
 */
export async function ytFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  options?: { useProxy?: boolean }
): Promise<Response> {
  const hostname = extractTargetHostname(input);

  if (options?.useProxy !== false && !(hostname && NON_PROXIED_HOSTS.has(hostname))) {
    const proxyAgent = getCachedProxyAgent();
    if (proxyAgent) {
      return fetch(input, {
        ...init,
        dispatcher: proxyAgent,
      } as RequestInit);
    }
  }

  // Bypass direct IPv4 agent for local Docker / loopback services
  if (hostname && NON_PROXIED_HOSTS.has(hostname)) {
    return fetch(input, init);
  }

  const rawUrl = extractRawUrl(input);
  const isGooglevideo = Boolean(hostname && hostname.endsWith('.googlevideo.com'));
  const directAgent = getDirectIpv4Agent();

  // Proactively skip known-blackholed googlevideo edge hosts (0ms wasted)
  if (isGooglevideo && hostname && rawUrl && isDeadGvsHost(hostname)) {
    const proactiveFallback = buildGooglevideoFallbackUrl(rawUrl);
    if (proactiveFallback) {
      return fetch(proactiveFallback, {
        ...init,
        dispatcher: directAgent,
      } as RequestInit);
    }
  }

  try {
    return await fetch(input, {
      ...init,
      dispatcher: directAgent,
    } as RequestInit);
  } catch (err) {
    if (
      isGooglevideo &&
      hostname &&
      rawUrl &&
      !init?.signal?.aborted &&
      isGooglevideoConnectFailure(err)
    ) {
      markDeadGvsHost(hostname);
      const fallbackUrl = buildGooglevideoFallbackUrl(rawUrl);
      if (fallbackUrl) {
        const fbHost = extractTargetHostname(fallbackUrl) || 'fallback';
        console.warn(
          `[YT FETCH] Edge host ${hostname} timed out/unreachable; failing over to ${fbHost}`
        );
        return fetch(fallbackUrl, {
          ...init,
          dispatcher: directAgent,
        } as RequestInit);
      }
    }
    throw err;
  }
}
