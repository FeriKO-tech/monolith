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

export interface SyncedLyricLine {
  time: number;
  text: string;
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
  /\s*[\(\[\{【]\s*(?:slowed\s*(?:&|\+|and)?\s*reverb|slowed(?:\s+down)?|reverb|sped\s*up|speed\s*up|nightcore|8d\s*(?:audio|music)?|bass\s*boost(?:ed)?|tiktok\s*version)\s*[\)\]\}】]/gi,
  /\s*[\(\[\{【]\s*(?:prod\.?\s*(?:by)?|produced\s+by|beat\s+by|feat\.?|ft\.?|featuring|при\s+уч\.?)(?:[\s.:/-][^)\]}】]*)?[\)\]\}】]/gi,
];

const TRAILING_NOISE_PATTERNS: RegExp[] = [
  /\s+(?:prod\.?\s*by|prod\.|produced\s+by)\s+[^\n]+$/gi,
  /\s+(?:feat\.?|ft\.?|featuring)\s+[^-–—\n]+$/gi,
  /\s*[-–—|]\s*(?:official\s*(?:music\s*)?(?:video|audio|lyric\s*video)?|music\s*video|lyric\s*video|lyrics?|audio|visualizer|explicit|clean|remastered(?:\s*\d{4})?|slowed(?:\s*\+?\s*reverb)?|reverb|sped\s*up|speed\s*up|nightcore|hd|4k|hq|премьера|клип)\s*$/gi,
  /\s+(?:official\s*(?:music\s*)?(?:video|audio)|music\s*video|lyric\s*video|lyrics|visualizer|slowed\s*\+?\s*reverb|sped\s*up|speed\s*up|explicit|remastered(?:\s*\d{4})?|4k|hd|hq|премьера|клип)\s*$/gi,
];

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

export function parseLrc(lrcText: string): SyncedLyricLine[] {
  if (!lrcText) return [];
  const lines = lrcText.split(/\r?\n/);
  const result: SyncedLyricLine[] = [];
  const timeTagRegex = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  const metaTagRegex = /^\[(?:ti|ar|al|au|by|offset|re|ve|length):[^\]]*\]$/i;

  for (const rawLine of lines) {
    const trimmedRaw = rawLine.trim();
    if (!trimmedRaw || metaTagRegex.test(trimmedRaw)) continue;

    const matches = Array.from(rawLine.matchAll(timeTagRegex));
    if (matches.length === 0) continue;

    const cleanText = rawLine.replace(timeTagRegex, '').trim();
    if (!cleanText) continue;

    for (const m of matches) {
      const minutes = Number.parseInt(m[1], 10);
      const seconds = Number.parseInt(m[2], 10);
      const fracRaw = m[3] || '0';
      const frac = Number.parseInt(fracRaw.padEnd(3, '0').slice(0, 3), 10) / 1000;
      const time = Math.round((minutes * 60 + seconds + frac) * 1000) / 1000;
      result.push({ time, text: cleanText });
    }
  }

  return result.sort((a, b) => a.time - b.time);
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
    for (const cand of candParts) {
      if (cand === target) return true;
      if (target.length >= 2 && containsNormalizedArtistToken(cand, target)) return true;
      if (cand.length >= 2 && containsNormalizedArtistToken(target, cand)) return true;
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

  // Short 1-2 char titles (like "Э", "Я", "X") require exact match to avoid matching everything
  if (target.length <= 2) {
    return { matched: false, exact: false, score: 0 };
  }

  const candCompare = candBase || cand;
  if (candCompare.includes(target) || target.includes(candCompare)) {
    const ratio =
      Math.min(candCompare.length, target.length) / Math.max(candCompare.length, target.length);
    if (ratio >= 0.45) {
      return { matched: true, exact: false, score: 30 };
    }
  }

  const targetTokens = target.split(' ').filter((w) => w.length >= 2);
  const candTokens = new Set(candCompare.split(' ').filter((w) => w.length >= 2));
  if (targetTokens.length > 0 && candTokens.size > 0) {
    const hits = targetTokens.filter((w) => candTokens.has(w)).length;
    const overlap = hits / targetTokens.length;
    if (overlap >= 0.6) {
      return { matched: true, exact: false, score: Math.round(overlap * 26) };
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

  // Hard reject wrong artists when strictArtist is enabled so wrong synced NEVER beats right plain
  if (hasSpecificArtist && !artistMatched) {
    if (opts.strictArtist) return -10000;
    return -500;
  }

  const candTitleRaw = String(item?.trackName || item?.name || '');
  const titleMatch = opts.title
    ? isStrictTitleMatchForLyrics(candTitleRaw, opts.title)
    : { matched: true, exact: false, score: 0 };

  if (opts.title && opts.strictArtist && !titleMatch.matched) {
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

  // Duration matching (±15s sweet spot)
  if (
    opts.targetDuration &&
    opts.targetDuration > 0 &&
    typeof item?.duration === 'number' &&
    item.duration > 0
  ) {
    const diff = Math.abs(item.duration - opts.targetDuration);
    if (diff <= 4) score += 45;
    else if (diff <= 10) score += 30;
    else if (diff <= 15) score += 18;
    else if (diff <= 25) score += 4;
    else score -= Math.min(80, Math.round((diff - 20) * 2));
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
