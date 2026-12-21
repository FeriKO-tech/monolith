// ECHOLITH - Pure Isomorphic Voice Search Routing Heuristic & Locale Mapper

export type VoiceSearchTargetMode = 'search' | 'lyrics';

export interface VoiceSearchRouteDecision {
  mode: VoiceSearchTargetMode;
  normalizedQuery: string;
  wordCount: number;
  reason: 'short_query' | 'long_lyric_phrase' | 'explicit_lyric_cue';
}

const EXPLICIT_LYRIC_PREFIX_RE =
  /^(?:(?:найди|поищи|ищи)\s+(?:песню|трек)\s+)?(?:по\s+тексту|по\s+словам|слова\s+песни|текст\s+песни|за\s+текстом|за\s+словами|слова\s+пісні|текст\s+пісні|by\s+lyrics|lyrics\s+(?:for|of)?|find\s+lyrics)\s*[:,-]?\s*/i;

const LEADING_VOICE_COMMAND_RE =
  /^(?:(?:найди|поищи|ищи|включи|поставь|сыграй|знайди|увімкни|ввімкни|find|search(?:\s+for)?|play)\s+(?:мне\s+|мені\s+|me\s+)?(?:песню|трек|пісню|song|track|music)?\s*)/i;

export type SttLanguage = 'ru' | 'uk' | 'en';
export type SttLanguageSelection = 'auto' | SttLanguage;
export type SpeakSttEngine = 'native_capacitor' | 'web_speech' | 'browser_whisper' | 'server_stt';
export type SpeakEnginePreference = 'on_device' | 'server';
export type WhisperModelQuality = 'tiny' | 'base';

export interface SpeakEngineContext {
  hasNativeCapacitorSpeech: boolean;
  nativeCapacitorFailed?: boolean;
  isNativeShell: boolean;
  hasWebSpeechApi: boolean;
  webSpeechBroken: boolean;
  preference: SpeakEnginePreference;
  deviceMemoryGb?: number | null;
  isMobileDevice?: boolean;
  browserWhisperFailed?: boolean;
}

export type TranscribeFailureReason = 'empty' | 'engine_unavailable' | 'timeout' | 'error';

export interface ParsedTranscribeResponse {
  ok: boolean;
  text?: string;
  engine?: string;
  reason?: TranscribeFailureReason;
}

export interface NativeSpeechErrorAction {
  action: 'ignore' | 'fallback_server' | 'permission_denied' | 'audio_capture' | 'no_speech' | 'other';
  markNativeBroken: boolean;
}

export function normalizeSttLanguage(raw?: string | null): SttLanguage {
  const clean = (raw || '').trim().toLowerCase();
  if (clean.startsWith('ru')) return 'ru';
  if (clean.startsWith('uk') || clean.startsWith('ua')) return 'uk';
  return 'en';
}

export function normalizeSttLanguageSelection(raw?: string | null): SttLanguageSelection {
  const clean = (raw || '').trim().toLowerCase();
  if (!clean || clean === 'auto') return 'auto';
  if (clean.startsWith('ru')) return 'ru';
  if (clean.startsWith('uk') || clean.startsWith('ua')) return 'uk';
  if (clean.startsWith('en')) return 'en';
  return 'auto';
}

export function getSpeechRecognitionLocale(locale: 'ru' | 'uk' | 'en' | string): string {
  const norm = normalizeSttLanguage(locale);
  if (norm === 'ru') return 'ru-RU';
  if (norm === 'uk') return 'uk-UA';
  return 'en-US';
}

function matchSupportedBcp47Locale(raw?: string | null): string | null {
  const clean = (raw || '').trim().toLowerCase();
  if (!clean) return null;
  if (clean.startsWith('ru')) return 'ru-RU';
  if (clean.startsWith('uk') || clean.startsWith('ua')) return 'uk-UA';
  if (clean.startsWith('en')) return 'en-US';
  return null;
}

/**
 * Resolves a concrete BCP-47 locale for native Android/iOS speech recognizers:
 * - explicit 'ru' -> 'ru-RU', 'uk' -> 'uk-UA', 'en' -> 'en-US'
 * - 'auto' -> current UI locale (if ru/uk/en), else navigator.language (if ru/uk/en), else 'ru-RU'.
 */
export function resolveNativeSpeechLocale(
  selection: SttLanguageSelection,
  uiLocale?: string | null,
  navigatorLanguage?: string | null
): string {
  if (selection === 'ru') return 'ru-RU';
  if (selection === 'uk') return 'uk-UA';
  if (selection === 'en') return 'en-US';

  return (
    matchSupportedBcp47Locale(uiLocale) ||
    matchSupportedBcp47Locale(navigatorLanguage) ||
    'ru-RU'
  );
}

/**
 * Pure Speak STT engine router with deterministic priority:
 * 1) Native Capacitor SpeechRecognition plugin on Android/iOS (unless it failed on this device)
 * 2) Browser Web Speech API (Chrome / Safari / Edge) when not inside a native shell and not broken
 * 3) On-device browser Whisper (WASM/WebGPU) for Brave / Opera / Firefox / Electron / legacy APK
 *    when user kept 'on_device', model hasn't failed, and deviceMemory > 3 GB (or unknown on desktop)
 * 4) Lightweight server fallback (/api/music/transcribe: Cloudflare -> Groq -> Python)
 */
export function selectSpeakSttEngine(ctx: SpeakEngineContext): SpeakSttEngine {
  if (ctx.hasNativeCapacitorSpeech && !ctx.nativeCapacitorFailed) {
    return 'native_capacitor';
  }

  if (ctx.preference === 'server') {
    return 'server_stt';
  }

  if (!ctx.isNativeShell && ctx.hasWebSpeechApi && !ctx.webSpeechBroken) {
    return 'web_speech';
  }

  if (ctx.browserWhisperFailed) {
    return 'server_stt';
  }

  const mem = ctx.deviceMemoryGb;
  if (typeof mem === 'number' && Number.isFinite(mem) && mem > 0) {
    return mem > 3 ? 'browser_whisper' : 'server_stt';
  }

  // deviceMemory is unavailable on Firefox/Safari: allow browser Whisper on desktop, keep server on mobile
  return ctx.isMobileDevice ? 'server_stt' : 'browser_whisper';
}

export function parseTranscribeApiResponse(raw: unknown): ParsedTranscribeResponse {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, reason: 'error' };
  }
  const obj = raw as Record<string, unknown>;
  const text = typeof obj.text === 'string' ? obj.text.replace(/\s+/g, ' ').trim() : '';
  const engine = typeof obj.engine === 'string' ? obj.engine.trim() : undefined;

  if (obj.ok === true && text.length > 0) {
    return { ok: true, text, ...(engine ? { engine } : {}) };
  }

  const rawReason = typeof obj.reason === 'string' ? obj.reason.trim().toLowerCase() : '';
  if (
    rawReason === 'empty' ||
    rawReason === 'engine_unavailable' ||
    rawReason === 'timeout' ||
    rawReason === 'error'
  ) {
    return { ok: false, reason: rawReason };
  }

  if (obj.ok === true && text.length === 0) {
    return { ok: false, reason: 'empty' };
  }

  return { ok: false, reason: 'error' };
}

/**
 * Classifies Web Speech API recognition.onerror codes:
 * - 'aborted' -> ignore cleanly (manual stop)
 * - 'network' / 'service-not-allowed' -> mark nativeSpeechBroken = true & seamlessly switch to server STT
 * - 'not-allowed' -> real microphone permission error
 * - 'audio-capture' -> missing/busy hardware microphone
 * - 'no-speech' -> soft retry hint
 */
export function classifyNativeSpeechError(rawCode?: string | null): NativeSpeechErrorAction {
  const code = (rawCode || '').trim().toLowerCase();
  if (!code || code === 'aborted') {
    return { action: 'ignore', markNativeBroken: false };
  }
  if (code === 'network' || code === 'service-not-allowed') {
    return { action: 'fallback_server', markNativeBroken: true };
  }
  if (code === 'not-allowed') {
    return { action: 'permission_denied', markNativeBroken: false };
  }
  if (code === 'audio-capture') {
    return { action: 'audio_capture', markNativeBroken: false };
  }
  if (code === 'no-speech') {
    return { action: 'no_speech', markNativeBroken: false };
  }
  return { action: 'other', markNativeBroken: false };
}

export function countTranscriptWords(text: string): number {
  const cleaned = (text || '')
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 0;
  return cleaned.split(' ').filter((w) => w.length > 0).length;
}

/**
 * Smart routing heuristic for Voice-to-Text queries:
 * - Explicit lyric cue ("по тексту ...", "lyrics ...") -> 'lyrics'
 * - Short phrase (1-4 words, e.g. artist / track title) -> 'search' (Unified Search)
 * - Long phrase (>= 5 words, e.g. spoken verse or chorus line) -> 'lyrics' (By Lyrics mode)
 */
export function classifyVoiceTranscript(rawTranscript: string): VoiceSearchRouteDecision {
  const original = (rawTranscript || '').replace(/\s+/g, ' ').trim();
  if (!original) {
    return {
      mode: 'search',
      normalizedQuery: '',
      wordCount: 0,
      reason: 'short_query',
    };
  }

  if (EXPLICIT_LYRIC_PREFIX_RE.test(original)) {
    const stripped = original.replace(EXPLICIT_LYRIC_PREFIX_RE, '').trim() || original;
    return {
      mode: 'lyrics',
      normalizedQuery: stripped,
      wordCount: countTranscriptWords(stripped),
      reason: 'explicit_lyric_cue',
    };
  }

  const strippedCommand = original.replace(LEADING_VOICE_COMMAND_RE, '').trim();
  const normalizedQuery = strippedCommand.length >= 2 ? strippedCommand : original;
  const wordCount = countTranscriptWords(normalizedQuery);

  if (wordCount >= 5) {
    return {
      mode: 'lyrics',
      normalizedQuery,
      wordCount,
      reason: 'long_lyric_phrase',
    };
  }

  return {
    mode: 'search',
    normalizedQuery,
    wordCount,
    reason: 'short_query',
  };
}

export const routeVoiceTranscript = classifyVoiceTranscript;
