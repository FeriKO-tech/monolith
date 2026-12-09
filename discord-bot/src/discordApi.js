import { config } from './config.js';

const API_BASE = 'https://discord.com/api/v10';
const USER_AGENT = 'ECHOLITH-Bot/1.0 (https://echolith.web.app)';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function discordRest(method, endpoint, options = {}) {
  const { body, reason, timeoutMs = 10000, maxAttempts = 4, auth = true } = options;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const headers = { 'User-Agent': USER_AGENT };
    if (auth) headers.Authorization = `Bot ${config.botToken}`;
    if (reason) headers['X-Audit-Log-Reason'] = encodeURIComponent(reason);
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const res = await fetch(`${API_BASE}${endpoint}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status === 429) {
      const data = await res.json().catch(() => ({}));
      const retrySec =
        typeof data.retry_after === 'number'
          ? data.retry_after
          : Number.parseFloat(res.headers.get('retry-after') || '1.5');
      const waitMs = Math.min(15000, Math.ceil((retrySec + 0.25) * 1000));
      if (attempt < maxAttempts) {
        await sleep(waitMs);
        continue;
      }
    }

    if (res.status >= 500 && attempt < maxAttempts) {
      await sleep(800 * attempt);
      continue;
    }

    if (res.status === 204) {
      return { ok: true, status: 204, data: null };
    }

    const text = await res.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }

    if (!res.ok) {
      const detail =
        typeof parsed === 'string'
          ? parsed.slice(0, 200)
          : `${parsed?.code ?? ''} ${parsed?.message ?? ''}`.trim();
      return { ok: false, status: res.status, error: detail || `HTTP ${res.status}` };
    }

    return { ok: true, status: res.status, data: parsed };
  }

  return { ok: false, status: 429, error: 'Rate limit retries exhausted' };
}

export function normalizeName(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9#]+/g, ' ')
    .trim();
}
