// ECHOLITH - Groq Whisper Large v3 Turbo STT helper (0 MB local model RAM on Oracle VPS)
import type { ParsedTranscribeResponse, SttLanguageSelection } from './voiceSearchHeuristic';

export const GROQ_WHISPER_ENDPOINT = 'https://api.groq.com/openai/v1/audio/transcriptions';
export const GROQ_WHISPER_MODEL = 'whisper-large-v3-turbo';

/**
 * Builds the multipart FormData payload for Groq Whisper v3 Turbo.
 * Intentionally omits `language` when `lang === 'auto'` so Whisper automatically handles
 * Russian, Ukrainian, English, and mixed artist/track queries (e.g. "пошлая молли контракт"
 * or "mr kitty after dark").
 */
export function buildGroqWhisperFormData(
  fileBuf: Uint8Array,
  fileName: string,
  isFlac: boolean,
  lang: SttLanguageSelection
): FormData {
  const form = new FormData();
  const safeBytes = Uint8Array.from(fileBuf);
  form.append(
    'file',
    new Blob([safeBytes], { type: isFlac ? 'audio/flac' : 'application/octet-stream' }),
    fileName
  );
  form.append('model', GROQ_WHISPER_MODEL);
  if (lang !== 'auto') {
    form.append('language', lang);
  }
  form.append('response_format', 'json');
  return form;
}

export interface GroqWhisperCallOptions {
  fileBuf: Uint8Array;
  fileName: string;
  isFlac: boolean;
  lang: SttLanguageSelection;
  apiKey: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  onWarn?: (msg: string) => void;
}

/**
 * Calls Groq Whisper v3 Turbo when a non-empty API key is configured.
 * Returns `null` (signaling clean fallback to Python STT) when key is empty or on any
 * non-2xx HTTP status (e.g. 401/429/5xx) or network error, logging only a sanitized status
 * message without ever printing the API key.
 */
export async function transcribeAudioWithGroqWhisper(
  options: GroqWhisperCallOptions
): Promise<ParsedTranscribeResponse | null> {
  const trimmedKey = (options.apiKey || '').trim();
  if (!trimmedKey) {
    return null;
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const warn = options.onWarn ?? ((msg: string) => console.warn(msg));
  const form = buildGroqWhisperFormData(
    options.fileBuf,
    options.fileName,
    options.isFlac,
    options.lang
  );

  try {
    const res = await fetchFn(GROQ_WHISPER_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${trimmedKey}`,
      },
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      warn(
        `[TRANSCRIBE] Groq Whisper returned HTTP ${res.status}; falling back to Python STT.`
      );
      return null;
    }

    const data = (await res.json()) as { text?: string };
    const text = typeof data?.text === 'string' ? data.text.replace(/\s+/g, ' ').trim() : '';
    if (text.length > 0) {
      return { ok: true, text, engine: 'groq-whisper' };
    }
    return { ok: false, reason: 'empty' };
  } catch (err) {
    const name = err instanceof Error ? err.name : 'Error';
    warn(`[TRANSCRIBE] Groq Whisper request failed (${name}); falling back to Python STT.`);
    return null;
  }
}
