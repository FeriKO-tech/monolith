// Isomorphic Lyrics Normalization, Multi-Source Scoring, LRC Parsing & AUTO-FLOW Timing Engine
// Safe for both Next.js Server API routes and Client Browser bundles (zero Node/DOM deps).

import {
  containsNormalizedArtistToken,
  isGenericArtistName,
  normalizeArtistForMatch,
  splitCollabArtists,
} from './artistUtils';

export type LyricsSource =
  | 'lrclib'
  | 'ytmusic'
  | 'netease'
  | 'lyrics_ovh'
  | 'genius'
  | 'custom';

export interface SyncedLyricWord {
  time: number;
  endTime?: number;
  text: string;
}

export interface SyncedLyricLine {
  time: number;
  endTime?: number;
  text: string;
  words?: SyncedLyricWord[];
}

export interface AutoFlowLyricLine {
  /** Index in the original plainLyrics split-lines array (preserves 1:1 mapping with translation lines). */
  index: number;
  text: string;
  estimatedTime: number;
  isSectionHeader: boolean;
  isBlank: boolean;
}

export interface AutoFlowAnchor {
  lineIndex: number;
  anchorTimeSec: number;
}

export interface LyricsCandidate {
  id: number | string;
  trackName: string;
  artistName: string;
  duration: number;
  hasSynced: boolean;
  syncedLyrics: string | null;
  plainLyrics: string | null;
  source?: LyricsSource;
}

export interface LyricsResult {
  success: boolean;
  source?: LyricsSource;
  synced?: boolean;
  lines?: SyncedLyricLine[];
  syncedLyrics: SyncedLyricLine[] | null;
  syncedDurationSec?: number;
  plainLyrics: string | null;
  instrumental: boolean;
  resolvedArtist?: string;
  resolvedTitle?: string;
  candidates?: LyricsCandidate[];
  cached?: boolean;
}

export interface LyricsSearchAttempt {
  artist: string;
  artists: string[];
  title: string;
  /** Union of allowed artists (embeddedArtist + trackArtist + collabs) for strict candidate validation */
  allowedArtists: string[];
}

export interface NormalizedTrackLyricsQuery {
  /** Primary title to query first (baseTitle when embeddedArtist extracted, else cleanTitle) */
  title: string;
  /** Title with standard YouTube noise stripped (keeps non-noise brackets) */
  cleanTitle: string;
  /** Title with all (...) / [...] / {...} / 【...】 tails stripped when >= 1 char remains */
  baseTitle: string;
  /** Primary artist to query first (embeddedArtist when extracted, else trackArtist) */
  artist: string;
  /** Primary artist split into collab tokens (plus feat. artists) */
  artists: string[];
  /** Artist extracted from "Artist - Track" / "Artist | Track" inside title, if any */
  embeddedArtist: string | null;
  /** Right-hand title segment extracted from "Artist - Track", if any */
  embeddedTitle: string | null;
  /** Cleaned original track.artist field */
  trackArtist: string;
  /** Deduplicated union of embeddedArtist, trackArtist, collab splits, and feat. artists */
  allAllowedArtists: string[];
  /** Ordered prioritized search attempts for client & server cascades */
  attempts: LyricsSearchAttempt[];
}

const GENERIC_ARTIST_RE =
  /^(?:release|youtube\s*(?:artist|creator|audio|music)?|unknown(?:\s*artist)?|various\s*artists?|audius\s*creator)$/i;

const NON_TITLE_RIGHT_SIDE_RE =
  /^(?:(?:official\s*)?(?:music\s*)?(?:video|audio|visualizer|visualiser|lyric\s*video|lyrics?|clip|mv|m\/v|topic|hd|4k|8k|hq|explicit|clean|instrumental|karaoke|acoustic|live|demo|unplugged|extended|original|radio|album|single|club|vip|dub|rework|cover|mashup|edit|mix|remix|version|remaster(?:ed)?|slowed(?:\s*(?:\+|&|and)?\s*reverb)?|reverb|sped\s*up|speed\s*up|nightcore|8d(?:\s*audio)?|bass\s*boost(?:ed)?|tiktok(?:\s*version)?|\d+\s*hours?|loop|амв|amv|клип|текст|кавер|ремикс|премьера)(?:\s+\d{4})?[\s\d.,/+&-]*)+$/i;

const TRACK_NUMBER_LEFT_RE = /^\s*(?:\d{1,3}|[a-d]\d{1,2})\.?\s*$/i;

const BRACKET_NOISE_PATTERNS: RegExp[] = [
  /\s*[\(\[\{【]\s*(?:official\s*(?:music\s*)?(?:video|audio|visualizer|lyric\s*video|lyrics?|hd|4k|8k|hq|remaster(?:ed)?|clip|mv)?|music\s*video|lyric\s*video|lyrics?|audio(?:\s*only)?|visualizer|visualiser|explicit|clean(?:\s*version)?|hq|hd|4k|8k|remaster(?:ed)?(?:\s*\d{4})?|clip\s*officiel|mv|m\/v|премьера(?:\s*(?:клипа|трека))?|официальный\s*(?:клип|звук|аудио)|клип|лирик\s*видео|текст)\s*[\)\]\}】]/gi,
  /\s*[\(\[\{【]\s*(?:(?:ultra\s+|super\s+)?slowed\s*(?:&|\+|and)?\s*reverb|(?:ultra\s+|super\s+)?slowed(?:\s+down)?|reverb|sped\s*up|speed\s*up|nightcore|8d\s*(?:audio|music)?|bass\s*boost(?:ed)?|tiktok(?:\s*(?:version|remix|edit))?|(?:phonk\s+|hardstyle\s+|club\s+|vip\s+)?remix|rmx|edit|flip|bootleg|mashup|extended(?:\s*mix)?|radio\s*edit|ремикс|эдит|замедленная(?:\s*версия)?|ускоренная(?:\s*версия)?)\s*[\)\]\}】]/gi,
  /\s*[\(\[\{【]\s*(?:prod\.?\s*(?:by)?|produced\s+by|beat\s+by|feat\.?|ft\.?|featuring|при\s+уч\.?)(?:[\s.:/-][^)\]}】]*)?[\)\]\}】]/gi,
];

const TRAILING_NOISE_PATTERNS: RegExp[] = [
  /\s+(?:prod\.?\s*by|prod\.|produced\s+by)\s+[^\n]+$/gi,
  /\s+(?:feat\.?|ft\.?|featuring)\s+[^-–—\n]+$/gi,
  /\s*[-–—|]\s*(?:official\s*(?:music\s*)?(?:video|audio|lyric\s*video)?|music\s*video|lyric\s*video|lyrics?|audio|visualizer|explicit|clean|remastered(?:\s*\d{4})?|(?:ultra\s+|super\s+)?slowed(?:\s*\+?\s*reverb)?|reverb|sped\s*up|speed\s*up|nightcore|tiktok(?:\s*(?:version|remix))?|(?:phonk\s+)?remix|edit|hd|4k|hq|премьера|клип|ремикс)\s*$/gi,
  /\s+(?:official\s*(?:music\s*)?(?:video|audio)|music\s*video|lyric\s*video|lyrics|visualizer|(?:ultra\s+|super\s+)?slowed\s*\+?\s*reverb|sped\s*up|speed\s*up|tiktok\s*(?:version|remix)|explicit|remastered(?:\s*\d{4})?|4k|hd|hq|премьера|клип)\s*$/gi,
];

const CYRILLIC_TO_LATIN_MAP: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  ґ: 'g',
  д: 'd',
  е: 'e',
  ё: 'e',
  є: 'ye',
  ж: 'zh',
  з: 'z',
  и: 'i',
  і: 'i',
  ї: 'yi',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'shch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
};

export function hasCyrillicText(raw: string): boolean {
  return /[а-яёіїєґ]/i.test(raw || '');
}

/**
 * Lightweight Cyrillic -> Latin transliteration (e.g. "Пошлая Молли" -> "poshlaya molli",
 * "Контракт" -> "kontrakt") for cross-script lyrics search and strict verification.
 */
export function transliterateCyrillicToLatin(raw: string): string {
  const input = (raw || '').normalize('NFKC').toLowerCase();
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    out += ch in CYRILLIC_TO_LATIN_MAP ? CYRILLIC_TO_LATIN_MAP[ch] : ch;
  }
  return out
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Phonetic Latin canonicalizer so spelling variants like "Poshlaya Molly" vs "Poshlaya Molli",
 * "Tsoi" vs "Tsoy", "Skriptonit" vs "Scriptonite" match strictly without matching unrelated tracks.
 */
export function normalizeLyricsPhoneticLatin(raw: string): string {
  const latin = transliterateCyrillicToLatin(raw);
  if (!latin) return '';
  return latin
    .replace(/shch/g, 'sh')
    .replace(/kh/g, 'h')
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/qu/g, 'kv')
    .replace(/w/g, 'v')
    .replace(/j/g, 'y')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/y/g, 'i')
    .replace(/([a-z])\1+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeLyricsCompareText(raw: string): string {
  return (raw || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Cleans track title from YouTube / streaming noise tags (prod. by, Official Video,
 * Explicit, Remastered, Slowed, feat./ft.) while strictly preserving short Cyrillic/Unicode titles like "Э".
 */
export function cleanTrackTitleForLyrics(raw: string): string {
  const initial = (raw || '').replace(/\s+/g, ' ').trim();
  if (!initial) return '';

  let working = initial;
  for (const re of BRACKET_NOISE_PATTERNS) {
    const next = working.replace(re, ' ').replace(/\s+/g, ' ').trim();
    if (next.length > 0) working = next;
  }
  for (const re of TRAILING_NOISE_PATTERNS) {
    const next = working.replace(re, ' ').replace(/\s+/g, ' ').trim();
    if (next.length > 0) working = next;
  }

  // Strip stray surrounding quotes or trailing punctuation left behind by noise removal
  const trimmed = working.replace(/^[\s"«»]+|[\s"«»]+$/g, '').trim();
  return trimmed || initial;
}

/**
 * Second-level cleaner: strips ALL parenthesized / bracketed tails `(...)`, `[...]`, `{...}`, `【...】`
 * (including truncated trailing unclosed brackets like `(Synthwave / Blade Runner ambience...`)
 * as well as stray trailing `| ...` pipe tags, ONLY if a meaningful >= 1 char title remains.
 */
export function stripAnyBracketsForLyrics(raw: string): string {
  const clean = cleanTrackTitleForLyrics(raw);
  if (!clean) return '';

  let working = clean;
  // Iteratively strip balanced bracketed segments (handles nested brackets safely)
  for (let pass = 0; pass < 4; pass++) {
    const next = working
      .replace(/\s*\([^()]*\)/g, ' ')
      .replace(/\s*\[[^\[\]]*\]/g, ' ')
      .replace(/\s*\{[^{}]*\}/g, ' ')
      .replace(/\s*【[^【】]*】/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (next === working) break;
    working = next;
  }

  // Strip truncated trailing unclosed bracket tails like "(Synthwave / Blade Runner..."
  working = working
    .replace(/\s*[\(\[\{【][^\)\]\}】]{2,}$/g, '')
    .replace(/\s+\|\s+[^|]+$/g, '')
    .replace(/^[\s"«»\-–—|/·]+|[\s"«»\-–—|/·]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (working.length >= 1 && /[\p{L}\p{N}]/u.test(working)) {
    return working;
  }
  return clean;
}

/**
 * Extracts `embeddedArtist` and `embeddedTitle` when a YouTube title follows
 * `Artist - Track`, `Artist — Track`, `Artist – Track`, or `Artist | Track`
 * (ignoring separators inside brackets and guarding against `Track - Slowed` / `01 - Track`).
 */
export function extractEmbeddedArtistAndTitle(
  rawTitle: string
): { embeddedArtist: string; embeddedTitle: string } | null {
  const headline = (rawTitle || '').replace(/\s+/g, ' ').trim();
  if (!headline) return null;

  // Strip known trailing noise tags like " - Official Video" / " | Lyrics" first so they are not split as titles
  let scanTarget = headline;
  for (const re of TRAILING_NOISE_PATTERNS) {
    const next = scanTarget.replace(re, ' ').replace(/\s+/g, ' ').trim();
    if (next.length > 0) scanTarget = next;
  }

  let depth = 0;
  let splitStart = -1;
  let splitEnd = -1;

  for (let i = 0; i < scanTarget.length; i++) {
    const ch = scanTarget[i];
    if (ch === '(' || ch === '[' || ch === '{' || ch === '【') {
      depth++;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}' || ch === '】') {
      if (depth > 0) depth--;
      continue;
    }
    if (depth !== 0) continue;

    // Match spaced separators: " - ", " — ", " – ", " | "
    if (ch === '-' || ch === '—' || ch === '–' || ch === '|') {
      const prevChar = i > 0 ? scanTarget[i - 1] : '';
      const nextChar = i + 1 < scanTarget.length ? scanTarget[i + 1] : '';
      if (prevChar === ' ' && nextChar === ' ') {
        splitStart = i - 1;
        splitEnd = i + 2;
        break;
      }
    }
  }

  if (splitStart <= 0 || splitEnd >= scanTarget.length) return null;

  const leftRaw = scanTarget.slice(0, splitStart).trim();
  const rightRaw = scanTarget.slice(splitEnd).trim();
  if (!leftRaw || !rightRaw) return null;
  if (leftRaw.length > 80 || TRACK_NUMBER_LEFT_RE.test(leftRaw)) return null;
  if (!/[\p{L}\p{N}]/u.test(leftRaw) || !/[\p{L}\p{N}]/u.test(rightRaw)) return null;

  // Guard against "Track Name - Slowed" / "Track Name - Remastered 2011" / "Track Name - Radio Edit"
  const rightUnbracketed = rightRaw
    .replace(/^[\(\[\{【]+|[\)\]\}】]+$/g, '')
    .trim();
  if (NON_TITLE_RIGHT_SIDE_RE.test(rightUnbracketed)) return null;

  const embeddedArtist = cleanArtistForLyrics(leftRaw);
  if (!embeddedArtist) return null;

  return {
    embeddedArtist,
    embeddedTitle: rightRaw,
  };
}

export function cleanArtistForLyrics(raw: string): string {
  const cleaned = (raw || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s*VEVO$/i, '')
    .replace(/\s+Official$/i, '')
    .replace(/\s+Music$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return GENERIC_ARTIST_RE.test(cleaned) ? '' : cleaned;
}

function dedupeArtistList(names: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const cleaned = cleanArtistForLyrics(raw);
    if (!cleaned) continue;
    const key = normalizeArtistForMatch(cleaned);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

function areArtistGroupsEquivalent(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  return a.some((xa) =>
    b.some((xb) => {
      const na = normalizeArtistForMatch(xa);
      const nb = normalizeArtistForMatch(xb);
      return Boolean(
        na &&
          nb &&
          (na === nb ||
            containsNormalizedArtistToken(na, nb) ||
            containsNormalizedArtistToken(nb, na))
      );
    })
  );
}

/**
 * Extracts normalized title, two-level clean/base titles, embedded YouTube reupload artist/title,
 * union of allowed artists for strict validation, and prioritized search attempts.
 * Preserves short 1-char Unicode titles (e.g. "ЯКОРЪ - Э" -> artist: "ЯКОРЪ", title: "Э").
 */
export function normalizeTrackQuery(
  rawTitle: string,
  rawArtist: string
): NormalizedTrackLyricsQuery {
  const trackArtist = cleanArtistForLyrics(rawArtist);
  const trackArtistParts = splitCollabArtists(trackArtist);

  // Extract featured artists from rawTitle so collab cascade & validation include them too
  const featMatches: string[] = [];
  const featRe = /(?:[\(\[]\s*)?(?:feat\.?|ft\.?|featuring)\s+([^\)\]\-–—\n]+)/gi;
  let fm: RegExpExecArray | null;
  while ((fm = featRe.exec(rawTitle || '')) !== null) {
    if (fm[1]) {
      featMatches.push(...splitCollabArtists(fm[1]));
    }
  }

  const embedded = extractEmbeddedArtistAndTitle(rawTitle);
  const embeddedArtist = embedded?.embeddedArtist ?? null;
  const embeddedTitle = embedded?.embeddedTitle ?? null;

  const rawTitleForCleaning = embeddedTitle ?? rawTitle;
  const cleanTitle = cleanTrackTitleForLyrics(rawTitleForCleaning);
  const baseTitle = stripAnyBracketsForLyrics(rawTitleForCleaning) || cleanTitle;

  const embeddedArtistParts = embeddedArtist ? splitCollabArtists(embeddedArtist) : [];
  const allAllowedArtists = dedupeArtistList([
    ...embeddedArtistParts,
    ...featMatches,
    ...trackArtistParts,
    ...(embeddedArtist ? [embeddedArtist] : []),
    ...(trackArtist ? [trackArtist] : []),
  ]);

  const embeddedMatchesTrackArtist =
    Boolean(embeddedArtist) && areArtistGroupsEquivalent(embeddedArtistParts, trackArtistParts);
  const isReuploadMismatch =
    Boolean(embeddedArtist) && Boolean(trackArtist) && !embeddedMatchesTrackArtist;

  const primaryArtist = embeddedArtist
    ? embeddedMatchesTrackArtist
      ? trackArtist || embeddedArtist
      : embeddedArtist
    : trackArtist;
  const primaryArtists = dedupeArtistList([
    ...(embeddedArtist && !embeddedMatchesTrackArtist ? embeddedArtistParts : trackArtistParts),
    ...featMatches,
  ]);
  const primaryTitle = embeddedArtist ? baseTitle : cleanTitle;

  const attempts: LyricsSearchAttempt[] = [];
  const seenAttempts = new Set<string>();
  const pushAttempt = (artistName: string, artistTokens: string[], titleStr: string) => {
    const normTitle = normalizeLyricsCompareText(titleStr);
    const normArtist = normalizeArtistForMatch(artistName);
    if (!normTitle && !normArtist) return;
    const key = `${normArtist}::${normTitle}`;
    if (seenAttempts.has(key)) return;
    seenAttempts.add(key);
    attempts.push({
      artist: artistName,
      artists: artistTokens.length > 0 ? artistTokens : artistName ? [artistName] : [],
      title: titleStr,
      allowedArtists:
        allAllowedArtists.length > 0
          ? allAllowedArtists
          : artistTokens.length > 0
          ? artistTokens
          : artistName
          ? [artistName]
          : [],
    });
  };

  if (isReuploadMismatch && embeddedArtist) {
    // Priority #1: Reupload embedded artist + bracket-stripped base title (e.g. "Mr. Kitty" + "After Dark")
    const embArtists = dedupeArtistList([...embeddedArtistParts, ...featMatches]);
    pushAttempt(embeddedArtist, embArtists, baseTitle);
    if (cleanTitle && cleanTitle !== baseTitle) {
      pushAttempt(embeddedArtist, embArtists, cleanTitle);
    }
    // Priority #2: Original track.artist fallback with cleanTitle / baseTitle
    const trkArtists = dedupeArtistList([...trackArtistParts, ...featMatches]);
    pushAttempt(trackArtist, trkArtists, cleanTitle);
    if (baseTitle && baseTitle !== cleanTitle) {
      pushAttempt(trackArtist, trkArtists, baseTitle);
    }
  } else if (embeddedArtist) {
    // Embedded artist matches track.artist (or track.artist was generic/empty): prefer baseTitle, then cleanTitle
    pushAttempt(primaryArtist, primaryArtists, baseTitle);
    if (cleanTitle && cleanTitle !== baseTitle) {
      pushAttempt(primaryArtist, primaryArtists, cleanTitle);
    }
  } else {
    // Standard title without "Artist - Track": try cleanTitle first, then baseTitle (without brackets)
    pushAttempt(primaryArtist, primaryArtists, cleanTitle);
    if (baseTitle && baseTitle !== cleanTitle) {
      pushAttempt(primaryArtist, primaryArtists, baseTitle);
    }
  }

  // Add transliterated Latin attempt when title or artist is Cyrillic (matches Latin-indexed LRCLIB/Genius entries)
  if (hasCyrillicText(primaryArtist) || hasCyrillicText(baseTitle || cleanTitle)) {
    const latArtist = transliterateCyrillicToLatin(primaryArtist);
    const latTitle = transliterateCyrillicToLatin(baseTitle || cleanTitle);
    if (latTitle) {
      pushAttempt(latArtist || primaryArtist, latArtist ? [latArtist] : primaryArtists, latTitle);
    }
  }

  return {
    title: primaryTitle,
    cleanTitle,
    baseTitle,
    artist: primaryArtist,
    artists: primaryArtists.length > 0 ? primaryArtists : allAllowedArtists,
    embeddedArtist,
    embeddedTitle,
    trackArtist,
    allAllowedArtists,
    attempts,
  };
}

function parseLrcTimestampSeconds(minStr: string, secStr: string, fracRaw?: string): number {
  const minutes = Number.parseInt(minStr, 10);
  const seconds = Number.parseInt(secStr, 10);
  const fracStr = fracRaw || '0';
  const frac =
    fracStr.length === 1
      ? Number.parseInt(fracStr, 10) / 10
      : fracStr.length === 2
      ? Number.parseInt(fracStr, 10) / 100
      : Number.parseInt(fracStr.slice(0, 3), 10) / 1000;
  return minutes * 60 + seconds + (Number.isFinite(frac) ? frac : 0);
}

/**
 * Full-featured LRC / Enhanced-LRC parser:
 * - Parses and applies `[offset:±ms]` header shifts (per LRC spec: positive offset = earlier lyrics)
 * - Preserves empty timestamp tags (`[00:35.20]`) as exact `endTime` on the preceding line
 * - Parses Enhanced LRC word-level `<mm:ss.xx>` timestamps into `line.words` while stripping tags from `line.text`
 */
export function parseLrc(lrcText: string): SyncedLyricLine[] {
  if (!lrcText) return [];
  const lines = lrcText.split(/\r?\n/);
  const timeTagRegex = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  const wordTagRegex = /<(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?>/g;
  const offsetTagRegex = /^\[offset\s*:\s*([+-]?\d+)\s*\]$/i;
  const metaTagRegex = /^\[(?:ti|ar|al|au|by|offset|re|ve|length):[^\]]*\]$/i;

  let offsetSec = 0;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const offMatch = trimmed.match(offsetTagRegex);
    if (offMatch?.[1]) {
      const ms = Number.parseInt(offMatch[1], 10);
      if (Number.isFinite(ms)) {
        const clampedMs = Math.max(-15000, Math.min(15000, ms));
        // LRC spec: positive [offset:+500] shifts timestamps 500ms earlier
        offsetSec = -clampedMs / 1000;
      }
      break;
    }
  }

  interface RawEvent {
    time: number;
    text: string;
    isBlankEndMarker: boolean;
    words?: SyncedLyricWord[];
  }

  const events: RawEvent[] = [];

  for (const rawLine of lines) {
    const trimmedRaw = rawLine.trim();
    if (!trimmedRaw || metaTagRegex.test(trimmedRaw)) continue;

    const matches = Array.from(rawLine.matchAll(timeTagRegex));
    if (matches.length === 0) continue;

    const afterLineTags = rawLine.replace(timeTagRegex, '').trim();

    if (!afterLineTags) {
      for (const m of matches) {
        const rawSec = parseLrcTimestampSeconds(m[1], m[2], m[3]);
        const shifted = Math.max(0, Math.round((rawSec + offsetSec) * 1000) / 1000);
        events.push({ time: shifted, text: '', isBlankEndMarker: true });
      }
      continue;
    }

    // Check for Enhanced LRC inline word-level `<mm:ss.xx>` timestamps
    const inlineMatches = Array.from(afterLineTags.matchAll(wordTagRegex));
    let parsedWords: SyncedLyricWord[] | undefined;
    const cleanText = afterLineTags.replace(wordTagRegex, '').replace(/\s+/g, ' ').trim();
    if (!cleanText) continue;

    if (inlineMatches.length >= 2) {
      const words: SyncedLyricWord[] = [];
      for (let wi = 0; wi < inlineMatches.length; wi++) {
        const cur = inlineMatches[wi];
        const next = inlineMatches[wi + 1];
        const segStartIdx = (cur.index ?? 0) + cur[0].length;
        const segEndIdx = next?.index ?? afterLineTags.length;
        const chunkText = afterLineTags.slice(segStartIdx, segEndIdx).replace(/\s+/g, ' ').trim();
        const wTime = Math.max(
          0,
          Math.round((parseLrcTimestampSeconds(cur[1], cur[2], cur[3]) + offsetSec) * 1000) / 1000
        );
        if (chunkText) {
          words.push({ time: wTime, text: chunkText });
        } else if (words.length > 0 && words[words.length - 1].endTime === undefined) {
          words[words.length - 1].endTime = wTime;
        }
      }
      for (let wi = 0; wi < words.length; wi++) {
        if (words[wi].endTime === undefined && words[wi + 1]) {
          words[wi].endTime = words[wi + 1].time;
        }
      }
      if (words.length >= 2) {
        parsedWords = words;
      }
    }

    for (const m of matches) {
      const rawSec = parseLrcTimestampSeconds(m[1], m[2], m[3]);
      const shifted = Math.max(0, Math.round((rawSec + offsetSec) * 1000) / 1000);
      events.push({
        time: shifted,
        text: cleanText,
        isBlankEndMarker: false,
        ...(parsedWords && matches.length === 1 ? { words: parsedWords } : {}),
      });
    }
  }

  events.sort((a, b) => a.time - b.time || (a.isBlankEndMarker ? -1 : 1));

  const result: SyncedLyricLine[] = [];
  for (const ev of events) {
    if (ev.isBlankEndMarker) {
      const prev = result[result.length - 1];
      if (prev && prev.endTime === undefined && ev.time > prev.time + 0.15) {
        prev.endTime = ev.time;
      }
      continue;
    }
    const line: SyncedLyricLine = {
      time: ev.time,
      text: ev.text,
      ...(ev.words ? { words: ev.words } : {}),
    };
    if (ev.words && ev.words.length > 0) {
      const lastWord = ev.words[ev.words.length - 1];
      if (lastWord.endTime && lastWord.endTime > ev.time + 0.15) {
        line.endTime = lastWord.endTime;
      }
    }
    result.push(line);
  }

  return result;
}

export function isStrictArtistMatchForLyrics(
  candidateArtist: string,
  requestedArtists: string[]
): boolean {
  const targets = requestedArtists
    .map((a) => normalizeArtistForMatch(a))
    .filter((a) => a.length >= 1 && !isGenericArtistName(a));
  if (targets.length === 0) return true;

  const candParts = [
    candidateArtist,
    ...splitCollabArtists(candidateArtist),
  ]
    .map((a) => normalizeArtistForMatch(a))
    .filter((a) => a.length >= 1 && !isGenericArtistName(a));

  if (candParts.length === 0) return false;

  for (const target of targets) {
    const targetPhon = normalizeLyricsPhoneticLatin(target);
    const targetSlug = targetPhon.replace(/\s+/g, '');
    for (const cand of candParts) {
      if (cand === target) return true;
      if (target.length >= 3 && containsNormalizedArtistToken(cand, target)) return true;
      if (cand.length >= 3 && containsNormalizedArtistToken(target, cand)) return true;

      // Cross-script Cyrillic <-> Latin strict equivalence (e.g. "Пошлая Молли" <-> "Poshlaya Molly")
      const candPhon = normalizeLyricsPhoneticLatin(cand);
      const candSlug = candPhon.replace(/\s+/g, '');
      if (targetPhon && candPhon) {
        if (candPhon === targetPhon) return true;
        if (targetSlug.length >= 3 && candSlug === targetSlug) return true;
        if (targetPhon.length >= 4 && containsNormalizedArtistToken(candPhon, targetPhon)) {
          return true;
        }
        if (candPhon.length >= 4 && containsNormalizedArtistToken(targetPhon, candPhon)) {
          return true;
        }
      }
    }
  }
  return false;
}

export function isStrictTitleMatchForLyrics(
  candidateTitle: string,
  requestedTitle: string
): { matched: boolean; exact: boolean; score: number } {
  const targetClean = normalizeLyricsCompareText(cleanTrackTitleForLyrics(requestedTitle));
  const targetBase = normalizeLyricsCompareText(stripAnyBracketsForLyrics(requestedTitle));
  const candClean = normalizeLyricsCompareText(cleanTrackTitleForLyrics(candidateTitle));
  const candBase = normalizeLyricsCompareText(stripAnyBracketsForLyrics(candidateTitle));

  const target = targetBase || targetClean;
  const cand = candClean || candBase;
  if (!target || !cand) return { matched: false, exact: false, score: 0 };

  if (cand === target || (candBase && candBase === target) || (targetClean && cand === targetClean)) {
    return { matched: true, exact: true, score: 50 };
  }

  // Cross-script phonetic exact title match (e.g. "Контракт" <-> "Kontrakt")
  const targetPhon = normalizeLyricsPhoneticLatin(target);
  const candPhon = normalizeLyricsPhoneticLatin(candBase || cand);
  if (targetPhon && candPhon && targetPhon === candPhon) {
    return { matched: true, exact: true, score: 48 };
  }

  // Short 1-2 char titles (like "Э", "Я", "X") require exact match to avoid matching everything
  if (target.length <= 2) {
    return { matched: false, exact: false, score: 0 };
  }

  const checkFuzzyPair = (a: string, b: string): { matched: boolean; score: number } => {
    if (!a || !b) return { matched: false, score: 0 };
    if (a.includes(b) || b.includes(a)) {
      const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
      if (ratio >= 0.55) {
        return { matched: true, score: 30 };
      }
    }
    const aTokens = a.split(' ').filter((w) => w.length >= 2);
    const bTokens = new Set(b.split(' ').filter((w) => w.length >= 2));
    if (aTokens.length > 0 && bTokens.size > 0) {
      const hits = aTokens.filter((w) => bTokens.has(w)).length;
      const overlap = hits / aTokens.length;
      const reverseOverlap = hits / bTokens.size;
      if (overlap >= 0.7 && reverseOverlap >= 0.5) {
        return { matched: true, score: Math.round(overlap * 26) };
      }
    }
    return { matched: false, score: 0 };
  };

  const nativeFuzzy = checkFuzzyPair(target, candBase || cand);
  if (nativeFuzzy.matched) {
    return { matched: true, exact: false, score: nativeFuzzy.score };
  }

  if (targetPhon && candPhon && targetPhon.length >= 3) {
    const phonFuzzy = checkFuzzyPair(targetPhon, candPhon);
    if (phonFuzzy.matched) {
      return { matched: true, exact: false, score: Math.max(18, phonFuzzy.score - 2) };
    }
  }

  return { matched: false, exact: false, score: 0 };
}

export function scoreLyricsCandidate(
  item: {
    trackName?: string;
    name?: string;
    artistName?: string;
    duration?: number;
    syncedLyrics?: string | null;
    plainLyrics?: string | null;
    instrumental?: boolean;
  },
  opts: {
    artist?: string;
    artists?: string[];
    allowedArtists?: string[];
    title?: string;
    targetDuration?: number;
    strictArtist?: boolean;
  }
): number {
  const hasSynced =
    typeof item?.syncedLyrics === 'string' && parseLrc(item.syncedLyrics).length > 0;
  const hasPlain = typeof item?.plainLyrics === 'string' && item.plainLyrics.trim().length > 0;
  const isInstrumental = Boolean(item?.instrumental);

  if (!hasSynced && !hasPlain && !isInstrumental) return -10000;

  const requestedArtists =
    opts.allowedArtists && opts.allowedArtists.length > 0
      ? opts.allowedArtists
      : opts.artists && opts.artists.length > 0
      ? opts.artists
      : opts.artist
      ? splitCollabArtists(opts.artist)
      : [];
  const hasSpecificArtist = requestedArtists.some((a) => !isGenericArtistName(a));
  const candArtistRaw = String(item?.artistName || '');
  const artistMatched = hasSpecificArtist
    ? isStrictArtistMatchForLyrics(candArtistRaw, requestedArtists)
    : true;

  // Ironclad guard: NEVER accept a wrong artist or wrong title in ANY mode
  if (hasSpecificArtist && !artistMatched) {
    return -10000;
  }

  const candTitleRaw = String(item?.trackName || item?.name || '');
  const titleMatch = opts.title
    ? isStrictTitleMatchForLyrics(candTitleRaw, opts.title)
    : { matched: true, exact: false, score: 0 };

  if (opts.title && !titleMatch.matched) {
    return -10000;
  }

  let score = 0;

  // Always prefer synced over plain for the SAME verified artist & track
  if (hasSynced) score += 130;
  else if (hasPlain) score += 40;
  else if (isInstrumental) score += 10;

  // Title relevance
  score += titleMatch.score;
  if (opts.title && !titleMatch.matched) {
    score -= 90;
  }

  // Artist relevance (reward exact match and multi-collab match)
  if (hasSpecificArtist && artistMatched) {
    const normFullTarget = normalizeArtistForMatch(opts.artist || requestedArtists[0] || '');
    const normCand = normalizeArtistForMatch(candArtistRaw);
    if (normFullTarget && normCand === normFullTarget) {
      score += 50;
    } else {
      const matchedCount = requestedArtists.filter((a) =>
        isStrictArtistMatchForLyrics(candArtistRaw, [a])
      ).length;
      score += 30 + Math.min(2, matchedCount) * 12;
    }
  }

  // Precision duration matching: exact-second match strongly outranks 3-5s drifted masters
  if (
    opts.targetDuration &&
    opts.targetDuration > 0 &&
    typeof item?.duration === 'number' &&
    item.duration > 0
  ) {
    const diff = Math.abs(item.duration - opts.targetDuration);
    if (diff <= 1) score += 72;
    else if (diff <= 2) score += 60;
    else if (diff <= 3) score += 48;
    else if (diff <= 5) score += 32;
    else if (diff <= 8) score += 16;
    else if (diff <= 14) score += 2;
    else score -= Math.min(110, Math.round((diff - 12) * 3.5));
  }

  // Reward high-precision Enhanced LRC word-level timestamps & rich line density
  if (hasSynced && typeof item?.syncedLyrics === 'string') {
    if (/<\d{1,2}:\d{2}[.:]\d{1,3}>/.test(item.syncedLyrics)) {
      score += 22;
    }
    const lineCount = item.syncedLyrics.split(/\r?\n/).length;
    if (lineCount >= 14) score += 8;
  }

  return score;
}

const SECTION_HEADER_RE =
  /^\s*[\[\(]\s*(?:verse|chorus|pre-?chorus|post-?chorus|bridge|intro|outro|hook|refrain|interlude|solo|instrumental|break|drop|part|skit|spoken|tag|coda|куплет|припев|предприпев|постприпев|бридж|интро|аутро|вступление|концовка|проигрыш|переход|хук|интерлюдия|запев|часть|скіт|інтро|приспів|брідж|вступ)(?:\s*[\d#IVX]+)?(?:\s*[:\-|·/]\s*[^\]\)]{1,50})?\s*[\]\)]\s*$/i;

const GENERIC_BRACKET_TAG_RE = /^\s*\[[^\[\]]{1,42}\]\s*$/;

/**
 * Returns true if a lyric line is a structural section divider such as
 * "[Куплет 1]", "[Припев]", "[Verse 1: Artist]", "[Chorus]", "[Bridge]".
 */
export function isSectionHeaderLine(rawLine: string): boolean {
  const trimmed = (rawLine || '').trim();
  if (!trimmed) return false;
  if (SECTION_HEADER_RE.test(trimmed)) return true;
  if (GENERIC_BRACKET_TAG_RE.test(trimmed)) {
    const inner = trimmed.slice(1, -1).trim();
    // Avoid mistaking short bracketed vocal ad-libs with punctuation for section headers
    const wordCount = inner.split(/\s+/).filter(Boolean).length;
    if (wordCount <= 4 && !/[!?…]/.test(inner)) {
      return true;
    }
  }
  return false;
}

function computeLineWeight(text: string): number {
  const clean = text.trim();
  if (!clean) return 0;
  const words = clean.split(/\s+/).filter(Boolean).length;
  const chars = clean.length;
  // Balanced lyrical pacing: base line duration + proportional reading/singing length
  return 1.6 + Math.min(4.2, chars * 0.042 + words * 0.22);
}

/**
 * Builds estimated frame-smooth AUTO-FLOW timestamps for plain unsynced lyrics.
 * - Leaves a soft intro (~5%, clamped 4..12s) and outro (~4%, clamped 2..10s).
 * - Distributes remaining duration across singable lines weighted by text length/words + stanza breaks.
 * - Marks bracketed structural markers ([Куплет 1], [Verse 1], [Припев]) as non-sung dividers.
 * - Supports instant Tap-to-Sync anchor recalibration pinning any line to `anchorTimeSec` and
 *   proportionally rescaling remaining lines to the end of the track.
 */
export function buildAutoFlowLines(
  plainLyrics: string,
  durationSec: number,
  anchor?: AutoFlowAnchor | null
): AutoFlowLyricLine[] {
  if (!plainLyrics) return [];
  const rawLines = plainLyrics.split(/\r?\n/);

  interface SingableSlot {
    lineIndex: number;
    weight: number;
    prePauseWeight: number;
  }

  const meta = rawLines.map((raw, index) => {
    const text = raw.trim();
    const isBlank = text.length === 0;
    const isSectionHeader = !isBlank && isSectionHeaderLine(text);
    return { index, text, isBlank, isSectionHeader };
  });

  const singableSlots: SingableSlot[] = [];
  let sawBreakBefore = false;

  for (const row of meta) {
    if (row.isBlank || row.isSectionHeader) {
      if (singableSlots.length > 0) {
        sawBreakBefore = true;
      }
      continue;
    }
    singableSlots.push({
      lineIndex: row.index,
      weight: computeLineWeight(row.text),
      prePauseWeight: sawBreakBefore ? 1.45 : 0,
    });
    sawBreakBefore = false;
  }

  if (singableSlots.length === 0) {
    return meta.map((m) => ({
      ...m,
      estimatedTime: 0,
    }));
  }

  const effectiveDuration =
    Number.isFinite(durationSec) && durationSec > 10
      ? durationSec
      : Math.max(45, singableSlots.length * 3.1);

  const introSec =
    effectiveDuration >= 40
      ? Math.max(4, Math.min(12, effectiveDuration * 0.05))
      : Math.max(1, effectiveDuration * 0.05);
  const outroSec =
    effectiveDuration >= 40
      ? Math.max(2, Math.min(10, effectiveDuration * 0.04))
      : Math.max(1, effectiveDuration * 0.04);
  const startSec = Math.min(introSec, effectiveDuration * 0.25);
  const endSec = Math.max(startSec + 4, effectiveDuration - outroSec);

  const slotTimes = new Map<number, number>();

  const distributeRange = (
    slots: SingableSlot[],
    rangeStart: number,
    rangeEnd: number
  ) => {
    if (slots.length === 0) return;
    if (slots.length === 1) {
      slotTimes.set(slots[0].lineIndex, Math.round(rangeStart * 100) / 100);
      return;
    }
    const span = Math.max(0.5, rangeEnd - rangeStart);
    const totalUnits = slots.reduce((sum, s, i) => {
      const pause = i === 0 ? 0 : s.prePauseWeight;
      return sum + pause + s.weight;
    }, 0);

    let acc = 0;
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (i > 0) acc += s.prePauseWeight;
      const t = rangeStart + (acc / Math.max(0.001, totalUnits)) * span;
      slotTimes.set(s.lineIndex, Math.round(t * 100) / 100);
      acc += s.weight;
    }
  };

  const anchorSlotPos =
    anchor && Number.isFinite(anchor.anchorTimeSec)
      ? singableSlots.findIndex((s) => s.lineIndex === anchor.lineIndex)
      : -1;

  if (anchorSlotPos >= 0 && anchor) {
    const pinnedTime = Math.max(0, Math.min(effectiveDuration - 0.5, anchor.anchorTimeSec));
    slotTimes.set(singableSlots[anchorSlotPos].lineIndex, Math.round(pinnedTime * 100) / 100);

    if (anchorSlotPos > 0) {
      const preStart = Math.min(startSec, Math.max(0, pinnedTime * 0.35));
      const preSlots = singableSlots.slice(0, anchorSlotPos);
      // Scale pre-anchor slots cleanly into [preStart .. pinnedTime]
      const preUnits = preSlots.reduce(
        (sum, s, idx) => sum + (idx === 0 ? 0 : s.prePauseWeight) + s.weight,
        0
      );
      const preSpan = Math.max(0.25, pinnedTime - preStart);
      let acc = 0;
      for (let i = 0; i < preSlots.length; i++) {
        if (i > 0) acc += preSlots[i].prePauseWeight;
        const t = preStart + (acc / Math.max(0.001, preUnits)) * preSpan;
        slotTimes.set(preSlots[i].lineIndex, Math.round(t * 100) / 100);
        acc += preSlots[i].weight;
      }
    }

    if (anchorSlotPos < singableSlots.length - 1) {
      const postSlots = singableSlots.slice(anchorSlotPos);
      const postEnd = Math.max(pinnedTime + postSlots.length * 1.4, endSec);
      distributeRange(postSlots, pinnedTime, Math.min(effectiveDuration - 0.5, postEnd));
      // Guarantee pinned line stays exact
      slotTimes.set(singableSlots[anchorSlotPos].lineIndex, Math.round(pinnedTime * 100) / 100);
    }
  } else {
    distributeRange(singableSlots, startSec, endSec);
  }

  // Assign monotonically ordered timestamps to section headers & blanks based on the next singable line
  let lastKnownTime = startSec;
  return meta.map((row) => {
    const direct = slotTimes.get(row.index);
    if (direct !== undefined) {
      lastKnownTime = direct;
      return { ...row, estimatedTime: direct };
    }
    // Look ahead for next singable line so section headers sit right above their verse
    const nextSlot = singableSlots.find((s) => s.lineIndex > row.index);
    const nextTime = nextSlot ? slotTimes.get(nextSlot.lineIndex) ?? lastKnownTime : lastKnownTime;
    return {
      ...row,
      estimatedTime: Math.max(0, Math.round((nextTime - 0.1) * 100) / 100),
    };
  });
}

/**
 * Returns the original line index of the currently active singable AUTO-FLOW line.
 * Never activates blank lines or bracketed section headers.
 */
export function computeAutoFlowActiveIndex(
  lines: AutoFlowLyricLine[],
  timeSec: number,
  syncOffsetSec: number
): number {
  if (!lines || lines.length === 0) return -1;
  const safeTime = Number.isFinite(timeSec) ? timeSec : 0;
  const safeOffset = Number.isFinite(syncOffsetSec) ? syncOffsetSec : 0;
  const effectiveTime = Math.max(0, safeTime + 0.15 + safeOffset);
  let activeLineIdx = -1;
  let firstSingableIdx = -1;

  for (const line of lines) {
    if (line.isBlank || line.isSectionHeader) continue;
    if (firstSingableIdx === -1) firstSingableIdx = line.index;
    if (line.estimatedTime <= effectiveTime) {
      activeLineIdx = line.index;
    } else {
      break;
    }
  }

  return activeLineIdx >= 0 ? activeLineIdx : firstSingableIdx;
}

/**
 * Computes the target scrollTop placing an active lyric line near ~38-42% of container height,
 * clamped safely to [0, scrollHeight - containerHeight].
 */
export function computeLyricsScrollTarget(params: {
  containerHeight: number;
  scrollHeight: number;
  lineOffsetTop: number;
  lineHeight: number;
  anchorRatio?: number;
}): number {
  const { containerHeight, scrollHeight, lineOffsetTop, lineHeight, anchorRatio = 0.4 } = params;
  if (
    !Number.isFinite(containerHeight) ||
    !Number.isFinite(scrollHeight) ||
    !Number.isFinite(lineOffsetTop) ||
    !Number.isFinite(lineHeight) ||
    containerHeight <= 0
  ) {
    return 0;
  }
  const maxScroll = Math.max(0, scrollHeight - containerHeight);
  if (maxScroll <= 0) return 0;
  const clampedAnchor = Math.max(0.2, Math.min(0.65, anchorRatio));
  const lineCenter = lineOffsetTop + Math.max(0, lineHeight) * 0.5;
  const desired = lineCenter - containerHeight * clampedAnchor;
  return Math.max(0, Math.min(maxScroll, desired));
}

/**
 * Computes smooth 0..1 karaoke sweep progress for the active line given current time
 * and [lineStartSec, lineEndSec]. Safe against NaN, zero, or inverted spans.
 */
/**
 * Computes the natural singing window `[startSec, sweepEndSec]` for a synced lyric line:
 * - Honors explicit `line.endTime` (from YouTube Music cueRange or LRC blank end markers)
 * - Caps long instrumental gaps (> 5.5s) to realistic vocal pacing so word highlights finish
 *   when the singer actually finishes the line instead of crawling 5x too slow across a solo.
 */
export function computeSyncedLineSweepWindow(params: {
  line: SyncedLyricLine;
  nextLineTime?: number;
  trackDurationSec?: number;
}): { startSec: number; endSec: number } {
  const { line, nextLineTime, trackDurationSec = 0 } = params;
  const startSec = Number.isFinite(line.time) ? Math.max(0, line.time) : 0;

  if (
    typeof line.endTime === 'number' &&
    Number.isFinite(line.endTime) &&
    line.endTime > startSec + 0.18
  ) {
    const capped =
      typeof nextLineTime === 'number' && nextLineTime > startSec + 0.18
        ? Math.min(line.endTime, nextLineTime)
        : line.endTime;
    return { startSec, endSec: capped };
  }

  const words = (line.text || '').trim().split(/\s+/).filter(Boolean).length;
  const chars = (line.text || '').trim().length;
  const naturalVocalSec = Math.max(1.5, Math.min(7.5, words * 0.42 + chars * 0.048 + 0.45));

  if (typeof nextLineTime === 'number' && Number.isFinite(nextLineTime) && nextLineTime > startSec + 0.15) {
    const rawGap = nextLineTime - startSec;
    if (rawGap > 5.5 && rawGap > naturalVocalSec * 1.4) {
      return { startSec, endSec: startSec + Math.min(rawGap - 0.12, naturalVocalSec * 1.15) };
    }
    return { startSec, endSec: Math.max(startSec + 0.15, nextLineTime - 0.06) };
  }

  const fallbackEnd =
    trackDurationSec > startSec + 0.5
      ? Math.min(trackDurationSec, startSec + naturalVocalSec * 1.15)
      : startSec + naturalVocalSec;
  return { startSec, endSec: Math.max(startSec + 0.3, fallbackEnd) };
}

/**
 * Computes exact 0..1 karaoke sweep progress along `segments` when Enhanced LRC `line.words`
 * are present, falling back cleanly to `computeActiveLineProgress` for standard line-level LRC.
 */
export function computeKaraokeLineProgress(params: {
  nowSec: number;
  startSec: number;
  endSec: number;
  lineWords?: SyncedLyricWord[];
  segments?: KaraokeWordSegment[];
}): number {
  const { nowSec, startSec, endSec, lineWords, segments } = params;
  if (!Number.isFinite(nowSec)) return 0;

  if (lineWords && lineWords.length >= 2 && segments && segments.length > 0) {
    const wordSegs = segments.filter((s) => !s.isSpace);
    if (wordSegs.length === lineWords.length) {
      if (nowSec <= lineWords[0].time) return 0;
      for (let i = 0; i < lineWords.length; i++) {
        const w = lineWords[i];
        const wEnd =
          typeof w.endTime === 'number' && w.endTime > w.time + 0.04
            ? w.endTime
            : lineWords[i + 1]?.time ?? Math.max(w.time + 0.35, endSec);
        if (nowSec < wEnd) {
          const frac = Math.max(0, Math.min(1, (nowSec - w.time) / Math.max(0.04, wEnd - w.time)));
          return Math.max(0, Math.min(1, wordSegs[i].start + wordSegs[i].span * frac));
        }
      }
      return 1;
    }
  }

  return computeActiveLineProgress(nowSec, startSec, endSec);
}

export function computeActiveLineProgress(
  nowSec: number,
  lineStartSec: number,
  lineEndSec: number
): number {
  if (!Number.isFinite(nowSec) || !Number.isFinite(lineStartSec)) return 0;
  const span =
    Number.isFinite(lineEndSec) && lineEndSec > lineStartSec + 0.12
      ? lineEndSec - lineStartSec
      : 3.2;
  const elapsed = nowSec - lineStartSec;
  if (elapsed <= 0) return 0;
  if (elapsed >= span) return 1;
  return Math.max(0, Math.min(1, elapsed / span));
}

/**
 * Frame-rate-independent exponential damping step for 60-144Hz smooth scroll.
 * Snaps cleanly when within 0.4px of target so the rAF loop terminates immediately.
 */
export interface KaraokeWordSegment {
  text: string;
  isSpace: boolean;
  start: number;
  span: number;
}

/**
 * Splits an active lyric line into sequential word segments with normalized [start, span]
 * fractions in [0..1] so multi-line wrapped lyrics sweep cleanly word-by-word from line 1
 * to line 2 instead of lighting up wrapped lines simultaneously.
 */
export function buildKaraokeWordSegments(rawText: string): KaraokeWordSegment[] {
  const text = rawText || '';
  if (!text) return [];
  const rawTokens = text.split(/(\s+)/).filter((tok) => tok.length > 0);
  if (rawTokens.length === 0) return [];

  const weights = rawTokens.map((tok) => {
    if (/^\s+$/.test(tok)) return 0;
    return Math.max(1, tok.length) + 0.65;
  });
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  if (totalWeight <= 0) {
    return [{ text, isSpace: false, start: 0, span: 1 }];
  }

  let cursor = 0;
  return rawTokens.map((tok, idx) => {
    const w = weights[idx];
    if (w <= 0) {
      return { text: tok, isSpace: true, start: cursor / totalWeight, span: 0.01 };
    }
    const start = cursor / totalWeight;
    cursor += w;
    const end = cursor / totalWeight;
    return {
      text: tok,
      isSpace: false,
      start: Math.round(start * 10000) / 10000,
      span: Math.max(0.015, Math.round((end - start) * 10000) / 10000),
    };
  });
}

export interface ExtractedVideoSongIdentity {
  artist: string;
  title: string;
  source: 'yt-content-id' | 'yt-description' | 'yt-full-title';
}

function readSimpleYtText(node: unknown): string {
  if (!node) return '';
  if (typeof node === 'string') return node.trim();
  if (typeof node !== 'object') return '';
  const rec = node as Record<string, unknown>;
  if (typeof rec.content === 'string') return rec.content.trim();
  if (typeof rec.simpleText === 'string') return rec.simpleText.trim();
  if (typeof rec.text === 'string') return rec.text.trim();
  if (Array.isArray(rec.runs)) {
    return rec.runs
      .map((r) => {
        if (r && typeof r === 'object' && typeof (r as { text?: unknown }).text === 'string') {
          return (r as { text: string }).text;
        }
        return '';
      })
      .join('')
      .trim();
  }
  return '';
}

/**
 * Extracts verified "Music in this video" (YouTube Content ID) song & artist attribution
 * from a YouTube `/next` payload so clickbait reuploads / edits (like "Este remix ruso es lo mejor que...")
 * resolve cleanly to the actual song inside the video.
 */
export function extractMusicAttributionFromYtNextRaw(
  root: unknown
): ExtractedVideoSongIdentity[] {
  const results: ExtractedVideoSongIdentity[] = [];
  const seen = new Set<string>();
  const visited = new Set<unknown>();

  const pushIdentity = (rawTitle: string, rawArtist: string) => {
    const title = cleanTrackTitleForLyrics(rawTitle);
    const artist = cleanArtistForLyrics(rawArtist);
    if (!title || !artist) return;
    const key = `${normalizeLyricsCompareText(artist)}::${normalizeLyricsCompareText(title)}`;
    if (!key || seen.has(key)) return;
    seen.add(key);
    results.push({ artist, title, source: 'yt-content-id' });
  };

  const walk = (node: unknown, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 22 || visited.has(node)) return;
    visited.add(node);
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }

    const rec = node as Record<string, unknown>;

    // Modern YouTube Content ID Music Lockup (`videoAttributeViewModel` inside `videoDescriptionMusicSectionRenderer`)
    if (rec.videoAttributeViewModel && typeof rec.videoAttributeViewModel === 'object') {
      const vm = rec.videoAttributeViewModel as Record<string, unknown>;
      const vmTitle = readSimpleYtText(vm.title);
      const vmArtist = readSimpleYtText(vm.subtitle);
      if (vmTitle && vmArtist) {
        pushIdentity(vmTitle, vmArtist);
      }
    }

    // Legacy YouTube Content ID Music card (`metadataRowContainerRenderer` with Song + Artist rows)
    if (Array.isArray(rec.rows)) {
      let rowSong = '';
      let rowArtist = '';
      for (const row of rec.rows) {
        const mr =
          row && typeof row === 'object'
            ? ((row as Record<string, unknown>).metadataRowRenderer as Record<string, unknown> | undefined)
            : undefined;
        if (!mr || typeof mr !== 'object') continue;
        const label = readSimpleYtText(mr.title).toLowerCase();
        const val = Array.isArray(mr.contents)
          ? mr.contents.map((c) => readSimpleYtText(c)).filter(Boolean).join(', ')
          : readSimpleYtText(mr.contents);
        if (!val) continue;
        if (/^(?:song|track|песня|трек|пісня|canción|cancion|chanson|lied|musica|música)$/i.test(label)) {
          rowSong = val;
        } else if (/^(?:artist|artists|исполнитель|артист|виконавець|artista|artiste|künstler)$/i.test(label)) {
          rowArtist = val;
        }
      }
      if (rowSong && rowArtist) {
        pushIdentity(rowSong, rowArtist);
      }
    }

    for (const val of Object.values(rec)) {
      if (val && typeof val === 'object') {
        walk(val, depth + 1);
      }
    }
  };

  walk(root, 0);
  return results.slice(0, 3);
}

export interface ExtractedYtNextVideoDetails {
  fullTitle: string;
  channelName: string;
  description: string;
  contentIdIdentities: ExtractedVideoSongIdentity[];
}

/**
 * Extracts verified "Music in this video" (YouTube Content ID), full untruncated title,
 * channel name, and full description text directly from a YouTube `/next` (WEB) response.
 * Works reliably on datacenter IPs where `/player` (`getBasicInfo`) may be gated by LOGIN_REQUIRED.
 */
export function extractVideoDetailsFromYtNextRaw(root: unknown): ExtractedYtNextVideoDetails {
  const contentIdIdentities = extractMusicAttributionFromYtNextRaw(root);
  let fullTitle = '';
  let channelName = '';
  let bestDescription = '';
  const visited = new Set<unknown>();

  const considerDescription = (raw: string) => {
    const cleaned = (raw || '').trim();
    if (cleaned.length > bestDescription.length) {
      bestDescription = cleaned;
    }
  };

  const walk = (node: unknown, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 22 || visited.has(node)) return;
    visited.add(node);
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }

    const rec = node as Record<string, unknown>;
    const primaryInfo =
      rec.videoPrimaryInfoRenderer && typeof rec.videoPrimaryInfoRenderer === 'object'
        ? (rec.videoPrimaryInfoRenderer as Record<string, unknown>)
        : null;
    const secondaryInfo =
      rec.videoSecondaryInfoRenderer && typeof rec.videoSecondaryInfoRenderer === 'object'
        ? (rec.videoSecondaryInfoRenderer as Record<string, unknown>)
        : null;

    if (!fullTitle && primaryInfo?.title) {
      const t = readSimpleYtText(primaryInfo.title);
      if (t) fullTitle = t;
    }

    if (!channelName && secondaryInfo?.owner && typeof secondaryInfo.owner === 'object') {
      const owner = secondaryInfo.owner as Record<string, unknown>;
      const videoOwner =
        owner.videoOwnerRenderer && typeof owner.videoOwnerRenderer === 'object'
          ? (owner.videoOwnerRenderer as Record<string, unknown>)
          : null;
      if (videoOwner?.title) {
        const ch = readSimpleYtText(videoOwner.title);
        if (ch) channelName = ch;
      }
    }

    if (rec.attributedDescription) {
      considerDescription(readSimpleYtText(rec.attributedDescription));
    }
    if (rec.attributedDescriptionBodyText) {
      considerDescription(readSimpleYtText(rec.attributedDescriptionBodyText));
    }
    if (secondaryInfo?.description) {
      considerDescription(readSimpleYtText(secondaryInfo.description));
    }

    for (const val of Object.values(rec)) {
      if (val && typeof val === 'object') {
        walk(val, depth + 1);
      }
    }
  };

  walk(root, 0);

  return {
    fullTitle,
    channelName,
    description: bestDescription,
    contentIdIdentities,
  };
}

/**
 * Extracts explicit song/artist credits from a YouTube video description
 * (handles NFKC-styled Unicode labels, "Provided to YouTube by ... \n Title · Artist",
 * and multilingual "Song:/Track:/Трек:/Песня:/Canción:" + "Artist:/Artista:/Исполнитель:").
 */
export function extractMusicAttributionFromDescription(
  description: string
): ExtractedVideoSongIdentity[] {
  if (!description || typeof description !== 'string') return [];
  const results: ExtractedVideoSongIdentity[] = [];
  const seen = new Set<string>();

  const push = (rawArtist: string, rawTitle: string) => {
    const artist = cleanArtistForLyrics(rawArtist);
    const title = cleanTrackTitleForLyrics(rawTitle);
    if (!artist || !title || artist.length > 80 || title.length > 100) return;
    const key = `${normalizeLyricsCompareText(artist)}::${normalizeLyricsCompareText(title)}`;
    if (!key || seen.has(key)) return;
    seen.add(key);
    results.push({ artist, title, source: 'yt-description' });
  };

  const lines = description
    .normalize('NFKC')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 60);

  // 1. Official YouTube auto-generated Art Track format: "Provided to YouTube by ... \n <Title> · <Artist>"
  const providedIdx = lines.findIndex((l) => /^provided to youtube by\b/i.test(l));
  if (providedIdx >= 0 && lines[providedIdx + 1]) {
    const dotParts = lines[providedIdx + 1].split(/\s+·\s+/);
    if (dotParts.length >= 2) {
      push(dotParts[1], dotParts[0]);
    }
  }

  // 2. Explicit labeled pairs: "Song: ..." + "Artist: ..." OR "Track: Artist - Title"
  let foundSong = '';
  let foundArtist = '';
  for (const line of lines) {
    const pairMatch = line.match(
      /^(?:song|track|music|original|песня|трек|музыка|оригинал|пісня|canción|cancion|música|musica)\s*[:：\-]\s*(.{2,140})$/i
    );
    if (pairMatch?.[1]) {
      const value = pairMatch[1].trim();
      const embedded = extractEmbeddedArtistAndTitle(value);
      if (embedded) {
        push(embedded.embeddedArtist, embedded.embeddedTitle);
      } else if (!foundSong) {
        foundSong = value;
      }
      continue;
    }

    const artistMatch = line.match(
      /^(?:artist|by|singer|исполнитель|артист|виконавець|artista)\s*[:：\-]\s*(.{2,90})$/i
    );
    if (artistMatch?.[1] && !foundArtist) {
      foundArtist = artistMatch[1].trim();
    }
  }

  if (foundArtist && foundSong) {
    push(foundArtist, foundSong);
  }

  return results.slice(0, 3);
}

const DESC_LYRICS_HEADER_RE =
  /^\s*(?:lyrics|lyric|текст(?:\s+песни|\s+пісні)?|слова(?:\s+песни)?|letra|paroles)\s*[:：]?\s*$/i;

const DESC_FOOTER_STOP_RE =
  /^\s*(?:instagram|telegram|tiktok|vk\.com|twitter|discord|spotify|soundcloud|apple\s*music|follow\s+me|subscribe|подпис|ссылк|credits?|copyright|disclaimer|tags?|#[a-zа-я0-9_]+\s+#[a-zа-я0-9_]+|https?:\/\/|©|℗)/i;

/**
 * Extracts full lyrics pasted directly into a YouTube video's description under an explicit
 * "Lyrics:" / "Текст:" / "Letra:" heading or multi-section `[Куплет]` / `[Verse]` structure.
 * Returns null if the description does not clearly contain structured song lyrics.
 */
export function extractLyricsFromYoutubeDescription(description: string): string | null {
  if (!description || typeof description !== 'string' || description.length < 140) return null;
  const rawLines = description.normalize('NFKC').replace(/\r/g, '').split('\n');

  let startIdx = rawLines.findIndex((line) => DESC_LYRICS_HEADER_RE.test(line.trim()));
  if (startIdx >= 0) {
    startIdx += 1;
  } else {
    // Only allow headerless extraction if the description explicitly contains >= 2 song section tags
    const sectionIndices: number[] = [];
    for (let i = 0; i < rawLines.length; i++) {
      if (isSectionHeaderLine(rawLines[i].trim())) {
        sectionIndices.push(i);
      }
    }
    if (sectionIndices.length >= 2) {
      startIdx = sectionIndices[0];
    } else {
      return null;
    }
  }

  const collected: string[] = [];
  let nonEmptyLines = 0;
  for (let i = startIdx; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim();
    if (!trimmed) {
      if (collected.length > 0 && collected[collected.length - 1] !== '') {
        collected.push('');
      }
      continue;
    }
    if (nonEmptyLines >= 4 && DESC_FOOTER_STOP_RE.test(trimmed)) {
      break;
    }
    if (/^https?:\/\//i.test(trimmed)) continue;
    collected.push(trimmed);
    if (!isSectionHeaderLine(trimmed)) {
      nonEmptyLines += 1;
    }
    if (collected.length >= 160) break;
  }

  while (collected.length > 0 && collected[collected.length - 1] === '') {
    collected.pop();
  }

  const joined = collected.join('\n').trim();
  if (nonEmptyLines < 6 || joined.length < 120) return null;
  return joined;
}

function decodeBasicHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number.parseInt(num, 10);
      return Number.isFinite(code) ? String.fromCharCode(code) : '';
    });
}

/**
 * Balanced-depth HTML parser for Genius `data-lyrics-container="true"` blocks.
 * Properly handles nested `<div>` elements and strips Genius contributor/header exclusion blocks
 * (`data-exclude-from-selection="true"`) so full multi-verse lyrics are never truncated.
 */
export function extractGeniusLyricsFromHtml(html: string): string | null {
  if (!html) return null;
  const blocks: string[] = [];
  const openContainerRe = /<div\b[^>]*data-lyrics-container="true"[^>]*>/gi;
  const divTokenRe = /<\/?div\b[^>]*>/gi;

  let m: RegExpExecArray | null;
  while ((m = openContainerRe.exec(html)) !== null) {
    const contentStart = m.index + m[0].length;
    divTokenRe.lastIndex = contentStart;
    let depth = 1;
    let contentEnd = -1;
    let tok: RegExpExecArray | null;
    while ((tok = divTokenRe.exec(html)) !== null) {
      if (tok[0].startsWith('</')) {
        depth -= 1;
        if (depth === 0) {
          contentEnd = tok.index;
          break;
        }
      } else if (!tok[0].endsWith('/>')) {
        depth += 1;
      }
    }
    if (contentEnd > contentStart) {
      blocks.push(html.slice(contentStart, contentEnd));
      openContainerRe.lastIndex = contentEnd + 6;
    }
  }

  if (blocks.length === 0) return null;

  const stripExcludedDivs = (chunk: string): string => {
    let out = chunk;
    const exclRe = /<div\b[^>]*data-exclude-from-selection="true"[^>]*>/gi;
    let guard = 0;
    while (guard++ < 15) {
      exclRe.lastIndex = 0;
      const hit = exclRe.exec(out);
      if (!hit) break;
      const start = hit.index;
      divTokenRe.lastIndex = start + hit[0].length;
      let d = 1;
      let end = -1;
      let t: RegExpExecArray | null;
      while ((t = divTokenRe.exec(out)) !== null) {
        if (t[0].startsWith('</')) {
          d -= 1;
          if (d === 0) {
            end = t.index + t[0].length;
            break;
          }
        } else if (!t[0].endsWith('/>')) {
          d += 1;
        }
      }
      if (end > start) {
        out = out.slice(0, start) + out.slice(end);
      } else {
        break;
      }
    }
    return out;
  };

  const cleaned = blocks
    .map((chunk) =>
      decodeBasicHtmlEntities(
        stripExcludedDivs(chunk)
          .replace(/<br\s*\/?>/gi, '\n')
          .replace(/<\/(?:p|div|li)>/gi, '\n')
          .replace(/<[^>]+>/g, '')
      )
    )
    .join('\n\n')
    .replace(/\r/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return cleaned.length >= 25 ? cleaned : null;
}

export function computeScrollDampingStep(
  currentScrollTop: number,
  targetScrollTop: number,
  dtSec: number,
  lambda = 7.5
): { nextScrollTop: number; settled: boolean } {
  if (!Number.isFinite(currentScrollTop) || !Number.isFinite(targetScrollTop)) {
    return { nextScrollTop: 0, settled: true };
  }
  const delta = targetScrollTop - currentScrollTop;
  if (Math.abs(delta) < 0.4) {
    return { nextScrollTop: targetScrollTop, settled: true };
  }
  const safeDt = Number.isFinite(dtSec) ? Math.max(0.001, Math.min(0.1, dtSec)) : 0.016;
  const factor = 1 - Math.exp(-safeDt * Math.max(1, lambda));
  return {
    nextScrollTop: currentScrollTop + delta * factor,
    settled: false,
  };
}
