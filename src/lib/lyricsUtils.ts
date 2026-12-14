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

const CHANNEL_HINT_RE =
  /(?:VEVO|Topic|Official|Records|Recordings|Music|Audio|TV|Channel|Network|Archives?|Studios?|812Legion|Sounds|Phonk|Beats|Productions?|Media)$/i;

const GENERIC_ARTIST_RE =
  /^(?:release|youtube\s*(?:artist|creator|audio|music)?|unknown(?:\s*artist)?|various\s*artists?|audius\s*creator)$/i;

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

/**
 * Extracts normalized title, clean full artist string, and individual collab artist tokens.
 * Preserves short 1-char Unicode titles (e.g. "ЯКОРЪ - Э" -> artist: "ЯКОРЪ", title: "Э").
 */
export function normalizeTrackQuery(
  rawTitle: string,
  rawArtist: string
): { title: string; artist: string; artists: string[] } {
  const cleanedTitle = cleanTrackTitleForLyrics(rawTitle);
  const cleanedArtist = cleanArtistForLyrics(rawArtist);
  const rawTrimmedArtist = (rawArtist || '').trim();

  const looksLikeChannelOrGeneric =
    !cleanedArtist ||
    /^(?:release\s*-\s*topic|release|various\s*artists?|unknown)$/i.test(rawTrimmedArtist) ||
    CHANNEL_HINT_RE.test(rawTrimmedArtist);

  // Split "Artist - Title" headlines cleanly (supports 1+ character titles like "Э")
  const dashMatch = cleanedTitle.match(/^(.{1,80}?)\s[-–—]\s(.{1,140})$/);
  if (dashMatch) {
    const [, leftSide, rightSide] = dashMatch;
    const leftClean = cleanArtistForLyrics(leftSide);
    const leftArtists = splitCollabArtists(leftClean);
    const artistTokens = splitCollabArtists(cleanedArtist);

    const leftMatchesArtist =
      artistTokens.length > 0 &&
      leftArtists.some((la) =>
        artistTokens.some((at) => {
          const nL = normalizeArtistForMatch(la);
          const nA = normalizeArtistForMatch(at);
          return Boolean(
            nL &&
              nA &&
              (nL === nA ||
                containsNormalizedArtistToken(nL, nA) ||
                containsNormalizedArtistToken(nA, nL))
          );
        })
      );

    if (looksLikeChannelOrGeneric || leftMatchesArtist) {
      const parsedArtist = leftMatchesArtist ? cleanedArtist : leftClean || cleanedArtist;
      const parsedTitle = cleanTrackTitleForLyrics(rightSide);
      if (parsedTitle) {
        const finalArtist = parsedArtist || cleanedArtist;
        return {
          artist: finalArtist,
          title: parsedTitle,
          artists: splitCollabArtists(finalArtist),
        };
      }
    }
  }

  // Extract featured artists from rawTitle if present so collab cascade can match them too
  const featMatches: string[] = [];
  const featRe = /(?:[\(\[]\s*)?(?:feat\.?|ft\.?|featuring)\s+([^\)\]\-–—\n]+)/gi;
  let fm: RegExpExecArray | null;
  while ((fm = featRe.exec(rawTitle || '')) !== null) {
    if (fm[1]) {
      featMatches.push(...splitCollabArtists(fm[1]));
    }
  }

  const combinedArtists = splitCollabArtists([cleanedArtist, ...featMatches].filter(Boolean).join(', '));

  return {
    artist: cleanedArtist,
    title: cleanedTitle,
    artists: combinedArtists,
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
  const target = normalizeLyricsCompareText(cleanTrackTitleForLyrics(requestedTitle));
  const cand = normalizeLyricsCompareText(cleanTrackTitleForLyrics(candidateTitle));
  if (!target || !cand) return { matched: false, exact: false, score: 0 };

  if (cand === target) return { matched: true, exact: true, score: 50 };

  // Short 1-2 char titles (like "Э", "Я", "X") require exact match to avoid matching everything
  if (target.length <= 2) {
    return { matched: false, exact: false, score: 0 };
  }

  if (cand.includes(target) || target.includes(cand)) {
    const ratio = Math.min(cand.length, target.length) / Math.max(cand.length, target.length);
    if (ratio >= 0.45) {
      return { matched: true, exact: false, score: 30 };
    }
  }

  const targetTokens = target.split(' ').filter((w) => w.length >= 2);
  const candTokens = new Set(cand.split(' ').filter((w) => w.length >= 2));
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
    opts.artists && opts.artists.length > 0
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
  const effectiveTime = Math.max(0, timeSec + 0.15 + syncOffsetSec);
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
