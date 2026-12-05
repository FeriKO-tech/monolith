// MONOLITH — Dedicated YouTube HTTP Proxy Helper (Cloudflare WARP / Custom YT_PROXY)
import { ProxyAgent } from 'undici';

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

function getCachedProxyAgent(): ProxyAgent | undefined {
  const proxyUrl = getYtProxyUrl();
  if (!proxyUrl) {
    globalYtProxy.__monolithYtProxy = null;
    return undefined;
  }

  const cached = globalYtProxy.__monolithYtProxy;
  if (cached && cached.url === proxyUrl) {
    return cached.agent;
  }

  const agent = new ProxyAgent({
    uri: proxyUrl,
    connectTimeout: 10_000,
  });
  globalYtProxy.__monolithYtProxy = { url: proxyUrl, agent };
  return agent;
}

function extractTargetHostname(input: RequestInfo | URL): string | null {
  try {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
        ? input.href
        : typeof (input as Request)?.url === 'string'
        ? (input as Request).url
        : '';
    if (!rawUrl) return null;
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * YouTube-scoped fetch wrapper.
 * Routes through `YT_PROXY` (e.g. Cloudflare WARP) when enabled and `options?.useProxy !== false`,
 * while strictly bypassing proxy for internal Docker hosts (`bgutil-provider`, `localhost`) and Telegram API.
 */
export function ytFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  options?: { useProxy?: boolean }
): Promise<Response> {
  if (options?.useProxy === false) {
    return fetch(input, init);
  }

  const hostname = extractTargetHostname(input);
  if (hostname && NON_PROXIED_HOSTS.has(hostname)) {
    return fetch(input, init);
  }

  const proxyAgent = getCachedProxyAgent();
  if (!proxyAgent) {
    return fetch(input, init);
  }

  return fetch(input, {
    ...init,
    dispatcher: proxyAgent,
  } as RequestInit);
}
