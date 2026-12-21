// ECHOLITH - Lightweight Server STT Providers (Cloudflare Workers AI Whisper v3 Turbo)
// Zero local model RAM on Oracle VPS; gracefully returns null on missing keys or HTTP errors
// so /api/music/transcribe seamlessly falls through to Groq Whisper and Python STT.
import type {
  ParsedTranscribeResponse,
  SttLanguage,
  SttLanguageSelection,
} from './voiceSearchHeuristic';

export const CLOUDFLARE_WHISPER_MODEL = '@cf/openai/whisper-large-v3-turbo';
export const CLOUDFLARE_WHISPER_TIMEOUT_MS = 8_000;

export interface CloudflareWhisperPayload {
  audio: string;
  task: 'transcribe';
  language?: SttLanguage;
}

/**
 * Builds the JSON request body for Cloudflare Workers AI `@cf/openai/whisper-large-v3-turbo`.
 * Omits `language` when `lang === 'auto'` so Whisper automatically handles RU/UK/EN and mixed titles.
 */
export function buildCloudflareWhisperPayload(
  audioBytes: Uint8Array,
  lang: SttLanguageSelection
): CloudflareWhisperPayload {
  const base64 = Buffer.from(
    audioBytes.buffer,
    audioBytes.byteOffset,
    audioBytes.byteLength
  ).toString('base64');

  const payload: CloudflareWhisperPayload = {
    audio: base64,
    task: 'transcribe',
  };

  if (lang !== 'auto') {
    payload.language = lang;
  }

  return payload;
}

export interface CloudflareWhisperOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  onWarn?: (msg: string) => void;
}

function combineAbortSignals(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSignal;
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeoutSignal, externalSignal]);
  }
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  if (externalSignal.aborted || timeoutSignal.aborted) {
    controller.abort();
    return controller.signal;
  }
  externalSignal.addEventListener('abort', forwardAbort, { once: true });
  timeoutSignal.addEventListener('abort', forwardAbort, { once: true });
  return controller.signal;
}

/**
 * Calls Cloudflare Workers AI `@cf/openai/whisper-large-v3-turbo` when both
 * `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` are configured.
 * Returns `null` (triggering clean cascade to Groq / Python STT) when keys are empty,
 * on HTTP 401/403/429/5xx, or on timeout/network failure. Never logs credentials or throws 500.
 */
export async function tryCloudflareWhisperTranscribe(
  audioBytes: Uint8Array,
  lang: SttLanguageSelection,
  accountId: string | undefined,
  apiToken: string | undefined,
  signal?: AbortSignal,
  options?: CloudflareWhisperOptions
): Promise<ParsedTranscribeResponse | null> {
  const cleanAccountId = (accountId || '').trim();
  const cleanApiToken = (apiToken || '').trim();
  if (!cleanAccountId || !cleanApiToken) {
    return null;
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? CLOUDFLARE_WHISPER_TIMEOUT_MS;
  const warn = options?.onWarn ?? ((msg: string) => console.warn(msg));
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cleanAccountId)}/ai/run/${CLOUDFLARE_WHISPER_MODEL}`;
  const payload = buildCloudflareWhisperPayload(audioBytes, lang);

  try {
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cleanApiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: combineAbortSignals(timeoutMs, signal),
    });

    if (!res.ok) {
      warn(
        `[TRANSCRIBE] Cloudflare Whisper returned HTTP ${res.status}; falling back to next STT provider.`
      );
      return null;
    }

    const data = (await res.json()) as {
      success?: boolean;
      result?: { text?: string };
      text?: string;
    };

    const rawText =
      typeof data?.result?.text === 'string'
        ? data.result.text
        : typeof data?.text === 'string'
        ? data.text
        : '';
    const text = rawText.replace(/\s+/g, ' ').trim();

    if (text.length > 0) {
      return { ok: true, text, engine: 'cloudflare-whisper' };
    }

    if (data?.success === false) {
      warn(
        '[TRANSCRIBE] Cloudflare Whisper responded with success=false; falling back to next STT provider.'
      );
      return null;
    }

    return { ok: false, reason: 'empty' };
  } catch (err) {
    const name = err instanceof Error ? err.name : 'Error';
    warn(
      `[TRANSCRIBE] Cloudflare Whisper request failed (${name}); falling back to next STT provider.`
    );
    return null;
  }
}
