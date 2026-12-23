import {
  fetch as undiciFetch,
  type Dispatcher,
  type RequestInit as UndiciRequestInit,
} from 'undici';

function normalizeHeaders(headers?: HeadersInit): [string, string][] | undefined {
  if (!headers) return undefined;
  if (headers instanceof Headers) {
    return Array.from(headers.entries());
  }
  if (Array.isArray(headers)) {
    return headers.map(([k, v]) => [String(k), String(v)]);
  }
  return Object.entries(headers).map(([k, v]) => [k, String(v)]);
}

/**
 * Executes an HTTP request using undici's own fetch with a matching undici Dispatcher
 * (Agent / ProxyAgent), preventing Node.js built-in fetch vs npm undici contract mismatches.
 */
export async function fetchWithUndiciDispatcher(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  dispatcher: Dispatcher
): Promise<Response> {
  let targetUrl: string | URL;
  let method = init?.method;
  let headers = normalizeHeaders(init?.headers);
  let body: UndiciRequestInit['body'] | undefined =
    init?.body !== undefined && init.body !== null
      ? (init.body as unknown as UndiciRequestInit['body'])
      : undefined;
  let redirect = init?.redirect;
  let signal = init?.signal ?? undefined;

  if (typeof input === 'string' || input instanceof URL) {
    targetUrl = input;
  } else {
    targetUrl = input.url;
    method = method ?? input.method;
    headers = headers ?? normalizeHeaders(input.headers);
    redirect = redirect ?? input.redirect;
    signal = signal ?? input.signal;
    if (body === undefined && input.body !== null && method !== 'GET' && method !== 'HEAD') {
      body = new Uint8Array(await input.arrayBuffer());
    }
  }

  const undiciInit: UndiciRequestInit = {
    dispatcher,
    ...(method ? { method } : {}),
    ...(headers ? { headers } : {}),
    ...(body !== undefined ? { body } : {}),
    ...(redirect ? { redirect } : {}),
    ...(signal ? { signal } : {}),
  };

  const res = await undiciFetch(targetUrl, undiciInit);
  return res as unknown as Response;
}