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

export function getSpeechRecognitionLocale(locale: 'ru' | 'uk' | 'en' | string): string {
  if (locale === 'ru') return 'ru-RU';
  if (locale === 'uk') return 'uk-UA';
  return 'en-US';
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
