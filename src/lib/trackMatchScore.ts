// ECHOLITH - Isomorphic Multi-Provider Track Matching, Scoring & Version-Aware Deduplication

export interface MatchTargetTrack {
  title: string;
  artist: string;
  durationSec?: number;
}

export interface MatchCandidateTrack {
  id: string;
  title: string;
  artist: string;
  duration: number;
  source?: string;
}

export interface PickTrackMatchOptions {
  relaxed?: boolean;
  provider?: 'youtube' | 'soundcloud' | 'audius' | 'any';
  minScoreOverride?: number;
}

export interface ScoredTrackMatch<T extends MatchCandidateTrack> {
  track: T;
  score: number;
}

const VERSION_MODIFIERS: Array<{ key: string; re: RegExp }> = [
  { key: 'remix', re: /\b(?:remix|rmx|rework)\b/i },
  { key: 'slowed', re: /\b(?:slowed|slow|chopped|screwed)\b/i },
  { key: 'spedup', re: /\b(?:sped\s*up|speed\s*up|nightcore)\b/i },
  { key: 'reverb', re: /\breverb\b/i },
  { key: 'unreleased', re: /\b(?:unreleased|leak|leaked|snippet|demo)\b/i },
  { key: 'edit', re: /\b(?:edit|flip|bootleg|mashup|vip)\b/i },
  { key: 'prod', re: /\bprod\.?\b/i },
  { key: 'acoustic', re: /\b(?:acoustic|unplugged)\b/i },
  { key: 'live', re: /\b(?:live|concert|session)\b/i },
  { key: 'instrumental', re: /\b(?:instrumental|karaoke|type\s*beat)\b/i },
  { key: 'cover', re: /\bcover\b/i },
  { key: '8d', re: /\b8d\b/i },
];

const UNDESIRABLE_MODIFIERS = [
  'karaoke',
  'nightcore',
  'slowed',
  'reverb',
  '8d',
  'cover',
  'instrumental',
  'sped up',
  'speed up',
];

export function normalizeTextForMatch(raw: string): string {
  return (raw || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(
      /[\(\[\{][^)\]}]*(?:official|video|audio|lyric|lyrics|visualizer|hd|4k|remaster(?:ed)?|explicit)[^)\]}]*[\)\]\}]/gi,
      ' '
    )
    .replace(/\b(?:feat|ft|featuring)\.?\b/gi, ' ')
    .replace(/[^a-z0-9а-яёіїєґ\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenizeForMatch(str: string): string[] {
  return normalizeTextForMatch(str)
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

export function extractPrimaryArtistName(artist: string): string {
  return (
    (artist || '')
      .split(/,|&|\b(?:feat|ft|featuring)\b|\s\/\s/i)[0]
      ?.replace(/\s+/g, ' ')
      .trim() || (artist || '').trim()
  );
}

export function simplifyTrackTitleForFallback(title: string): string {
  return (title || '')
    .replace(/[\(\[\{][^)\]}]*[\)\]\}]/g, ' ')
    .replace(
      /\s-\s*(?:remaster(?:ed)?(?:\s*\d{4})?|radio edit|single version|album version|bonus track|explicit|deluxe(?:\s*edition)?).*$/i,
      ' '
    )
    .replace(/\b(?:feat|ft|featuring)\b\.?.*$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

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
  х: 'kh',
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

export function transliterateCyrillicToLatin(raw: string): string {
  if (!raw) return '';
  let out = '';
  for (const ch of raw.toLowerCase()) {
    out += ch in CYRILLIC_TO_LATIN_MAP ? CYRILLIC_TO_LATIN_MAP[ch] : ch;
  }
  return out.replace(/\s+/g, ' ').trim();
}

export function buildTransliteratedSearchQuery(track: MatchTargetTrack): string | null {
  const mainArtist = extractPrimaryArtistName(track.artist);
  const simpleTitle = simplifyTrackTitleForFallback(track.title) || track.title;
  const combined = `${mainArtist} ${simpleTitle}`.replace(/\s+/g, ' ').trim();
  if (!/[а-яёіїєґ]/i.test(combined)) return null;
  const translit = transliterateCyrillicToLatin(combined);
  if (!translit || translit.toLowerCase() === combined.toLowerCase()) return null;
  return translit;
}

export function buildMultiProviderSearchQueries(track: MatchTargetTrack): {
  primary: string;
  fallback: string | null;
} {
  const cleanTitle = (track.title || '')
    .replace(
      /[\(\[\{][^)\]}]*(?:official|video|audio|lyric|lyrics|visualizer|hd|4k)[^)\]}]*[\)\]\}]/gi,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();
  const primary = `${track.artist} - ${cleanTitle || track.title}`.trim();

  const mainArtist = extractPrimaryArtistName(track.artist);
  const simpleTitle = simplifyTrackTitleForFallback(track.title) || cleanTitle || track.title;
  const fallback = `${mainArtist} ${simpleTitle}`.replace(/\s+/g, ' ').trim();

  return {
    primary,
    fallback:
      fallback && fallback.toLowerCase() !== primary.toLowerCase() ? fallback : null,
  };
}

/**
 * Extract version modifiers (remix, slowed, sped up, unreleased, leak, edit, prod., etc.)
 * so alternate versions are never falsely deduplicated against original tracks.
 */
export function extractVersionSignature(title: string): string {
  if (!title) return '';
  const hits: string[] = [];
  for (const mod of VERSION_MODIFIERS) {
    if (mod.re.test(title)) {
      hits.push(mod.key);
    }
  }
  return hits.sort().join('+');
}

/**
 * Build a version-aware deduplication key for merging cross-provider search results.
 * Preserves remixes, slowed/sped-up edits, leaks, unreleased cuts, and prod. variants separately.
 */
export function buildVersionAwareDedupeKey(artist: string, title: string): string {
  const versionSig = extractVersionSignature(title);
  const primaryArtist = normalizeTextForMatch(extractPrimaryArtistName(artist));
  const cleanTitle = normalizeTextForMatch(simplifyTrackTitleForFallback(title) || title);
  if (!cleanTitle) return '';
  // Strip duplicated primary artist prefix inside title if present
  const strippedTitle =
    primaryArtist && cleanTitle.startsWith(`${primaryArtist} `)
      ? cleanTitle.slice(primaryArtist.length).trim()
      : cleanTitle;
  const baseKey = `${primaryArtist || 'unknown'}::${strippedTitle || cleanTitle}`;
  return versionSig ? `${baseKey}::${versionSig}` : baseKey;
}

export function scoreTrackCandidate(
  target: MatchTargetTrack,
  candidate: MatchCandidateTrack,
  options: { relaxed?: boolean } = {}
): { score: number; hasBasicRelevance: boolean; titleRatio: number; artistRatio: number } {
  const isRelaxed = Boolean(options.relaxed);
  const targetTitleInput = isRelaxed
    ? simplifyTrackTitleForFallback(target.title) || target.title
    : target.title;

  const rawNormTitle = normalizeTextForMatch(targetTitleInput);
  const titleTokens = tokenizeForMatch(targetTitleInput);
  const primaryArtist = extractPrimaryArtistName(target.artist);
  const artistTokens = tokenizeForMatch(primaryArtist);

  const wantsModifier = UNDESIRABLE_MODIFIERS.filter((m) => rawNormTitle.includes(m));
  const targetVersionSig = extractVersionSignature(target.title);

  let score = 0;
  const candTitleNorm = normalizeTextForMatch(candidate.title);
  const candArtistNorm = normalizeTextForMatch(candidate.artist);
  const combinedNorm = `${candTitleNorm} ${candArtistNorm}`;

  let titleRatio = 0;
  if (rawNormTitle && candTitleNorm.includes(rawNormTitle)) {
    score += 65;
    titleRatio = 1;
  } else if (titleTokens.length > 0) {
    const hits = titleTokens.filter((t) => combinedNorm.includes(t)).length;
    titleRatio = hits / titleTokens.length;
    score += Math.round(titleRatio * 55);
  }

  let artistRatio = 0;
  if (artistTokens.length > 0) {
    const artistHits = artistTokens.filter((t) => combinedNorm.includes(t)).length;
    artistRatio = artistHits / artistTokens.length;
    score += Math.round(artistRatio * 40);
  }

  for (const mod of UNDESIRABLE_MODIFIERS) {
    if (candTitleNorm.includes(mod) && !wantsModifier.includes(mod)) {
      score -= 28;
    }
  }

  // Penalize unexpected remix/live/acoustic if target did not ask for it
  const candVersionSig = extractVersionSignature(candidate.title);
  if (candVersionSig && candVersionSig !== targetVersionSig) {
    if (
      (candVersionSig.includes('remix') && !targetVersionSig.includes('remix')) ||
      (candVersionSig.includes('live') && !targetVersionSig.includes('live')) ||
      (candVersionSig.includes('acoustic') && !targetVersionSig.includes('acoustic'))
    ) {
      score -= 18;
    }
  }

  if (/topic|vevo|official/i.test(candidate.artist)) {
    score += 8;
  }

  const targetDur =
    typeof target.durationSec === 'number' && Number.isFinite(target.durationSec)
      ? target.durationSec
      : 0;
  if (targetDur > 0 && candidate.duration > 0) {
    const diff = Math.abs(candidate.duration - targetDur);
    if (isRelaxed) {
      if (diff <= 10) score += 40;
      else if (diff <= 30) score += 28;
      else if (diff <= 50) score += 5;
      else if (diff <= 90) score -= 25;
      else score -= 60;
    } else {
      if (diff <= 4) score += 45;
      else if (diff <= 10) score += 30;
      else if (diff <= 20) score += 15;
      else if (diff <= 40) score += 0;
      else if (diff <= 90) score -= 25;
      else score -= 60;
    }
  }

  const hasBasicRelevance =
    (titleTokens.length === 0 && artistTokens.length === 0) ||
    titleRatio > 0 ||
    artistRatio > 0;

  return { score, hasBasicRelevance, titleRatio, artistRatio };
}

export function pickBestTrackMatchWithScore<T extends MatchCandidateTrack>(
  target: MatchTargetTrack,
  candidates: T[],
  options: PickTrackMatchOptions = {}
): ScoredTrackMatch<T> | null {
  if (!candidates || candidates.length === 0) return null;

  let pool = candidates;
  if (options.provider && options.provider !== 'any') {
    const filtered = candidates.filter((c) => {
      if (options.provider === 'youtube') {
        return c.source === 'youtube' || c.id.startsWith('yt-');
      }
      if (options.provider === 'soundcloud') {
        return c.source === 'soundcloud' || c.id.startsWith('sc-');
      }
      if (options.provider === 'audius') {
        return c.source === 'audius' || c.id.startsWith('audius-');
      }
      return true;
    });
    if (filtered.length > 0) {
      pool = filtered;
    } else if (options.provider === 'soundcloud') {
      return null;
    }
  }

  const isRelaxed = Boolean(options.relaxed);
  let best: T | null = null;
  let bestScore = -Infinity;

  for (const candidate of pool) {
    const result = scoreTrackCandidate(target, candidate, { relaxed: isRelaxed });
    if (result.hasBasicRelevance && result.score > bestScore) {
      bestScore = result.score;
      best = candidate;
    }
  }

  const minScore = options.minScoreOverride ?? (isRelaxed ? 22 : 34);
  return best && bestScore >= minScore ? { track: best, score: bestScore } : null;
}

export function pickBestTrackMatch<T extends MatchCandidateTrack>(
  target: MatchTargetTrack,
  candidates: T[],
  options: PickTrackMatchOptions = {}
): T | null {
  return pickBestTrackMatchWithScore(target, candidates, options)?.track ?? null;
}

export type MergeProviderKind = 'youtube' | 'soundcloud' | 'catalog' | 'audius';

const UNSOLICITED_PENALTY_MODS = new Set([
  'slowed',
  'spedup',
  'reverb',
  '8d',
  'cover',
  'instrumental',
]);

function scoreUnifiedQueryRelevance<T extends MatchCandidateTrack>(
  queryNorm: string,
  queryTokens: string[],
  queryVersionMods: Set<string>,
  track: T,
  provider: MergeProviderKind,
  providerIndex: number
): number {
  const titleNorm = normalizeTextForMatch(track.title);
  const artistNorm = normalizeTextForMatch(track.artist);
  const combinedNorm = `${artistNorm} ${titleNorm}`.trim();
  const trackVersionSig = extractVersionSignature(track.title);
  const trackMods = trackVersionSig ? trackVersionSig.split('+') : [];

  let score = 0;

  // 1. Exact & substring phrase matches against the user's query
  if (queryNorm) {
    if (titleNorm === queryNorm) score += 72;
    else if (artistNorm === queryNorm) score += 52;
    else if (titleNorm.includes(queryNorm)) score += 56;
    else if (combinedNorm.includes(queryNorm)) score += 46;
    else if (artistNorm && queryNorm.includes(artistNorm) && titleNorm && queryNorm.includes(titleNorm)) {
      score += 64;
    }
  }

  // 2. Token coverage across artist + title
  if (queryTokens.length > 0) {
    const matched = queryTokens.filter((tok) => combinedNorm.includes(tok)).length;
    const ratio = matched / queryTokens.length;
    score += Math.round(ratio * 60);
    if (matched === queryTokens.length) {
      score += 14;
    }
  }

  // 3. Version modifier alignment: reward explicitly requested versions, gently lower unsolicited edits
  for (const mod of trackMods) {
    if (queryVersionMods.has(mod)) {
      score += 24;
    } else if (UNSOLICITED_PENALTY_MODS.has(mod)) {
      score -= 14;
    }
  }

  // 4. Preserve native provider ranking order for equally relevant hits
  score += Math.max(0, 14 - providerIndex * 1.4);

  // 5. Gentle tie-breaker favoring instant-streamable providers when relevance is equal
  if (provider === 'youtube') {
    score += 5;
    if (/topic|vevo|official/i.test(track.artist)) score += 3;
  } else if (provider === 'soundcloud') {
    score += 4;
  } else if (provider === 'catalog') {
    score += 2;
  }

  return score;
}

/**
 * Smart multi-provider merge for unified `source=all` search:
 * - Deduplicates exact same (artist + title + version signature) across YouTube, SoundCloud, Official Catalog, and Audius
 *   while strictly preserving distinct versions (remix, slowed, sped up, reverb, unreleased, leak, edit, prod., acoustic, live, cover, instrumental, 8d)
 * - Ranks merged results by true relevance to the user's query so exact SoundCloud & Official Catalog tracks rise naturally
 *   alongside YouTube hits instead of being buried at the bottom.
 */
export function mergeMultiProviderSearchTracks<T extends MatchCandidateTrack>(opts: {
  query: string;
  youtubeTracks: T[];
  soundcloudTracks: T[];
  catalogTracks?: T[];
  audiusTracks: T[];
  maxTotal?: number;
}): T[] {
  const {
    query,
    youtubeTracks,
    soundcloudTracks,
    catalogTracks = [],
    audiusTracks,
    maxTotal = 40,
  } = opts;
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();

  interface RankedEntry {
    track: T;
    provider: MergeProviderKind;
    providerIndex: number;
    score: number;
    order: number;
  }

  const queryNorm = normalizeTextForMatch(query);
  const queryTokens = tokenizeForMatch(query);
  const queryVersionSig = extractVersionSignature(query);
  const queryVersionMods = new Set(queryVersionSig ? queryVersionSig.split('+') : []);

  let seq = 0;
  const registerUnique = (list: T[], provider: MergeProviderKind): RankedEntry[] => {
    const out: RankedEntry[] = [];
    for (let idx = 0; idx < list.length; idx++) {
      const tr = list[idx];
      if (!tr?.id || seenIds.has(tr.id)) continue;
      const key = buildVersionAwareDedupeKey(tr.artist, tr.title);
      if (key && seenKeys.has(key)) continue;
      seenIds.add(tr.id);
      if (key) seenKeys.add(key);
      out.push({
        track: tr,
        provider,
        providerIndex: idx,
        score: queryNorm
          ? scoreUnifiedQueryRelevance(
              queryNorm,
              queryTokens,
              queryVersionMods,
              tr,
              provider,
              idx
            )
          : Math.max(0, 20 - idx),
        order: seq++,
      });
    }
    return out;
  };

  // Dedupe priority: YouTube -> SoundCloud -> Official Catalog -> Audius
  // (When identical song+version exists on both YT and Catalog/SC, keep the direct-streamable copy)
  const ytEntries = registerUnique(youtubeTracks, 'youtube');
  const scEntries = registerUnique(soundcloudTracks, 'soundcloud');
  const catEntries = registerUnique(catalogTracks, 'catalog');
  const audiusEntries = registerUnique(audiusTracks, 'audius');

  // Empty query (default discovery feed): keep clean interleaved showcase
  if (!queryNorm) {
    const merged: T[] = [];
    const ytHead = ytEntries.slice(0, 4).map((e) => e.track);
    const ytTail = ytEntries.slice(4).map((e) => e.track);
    const scList = scEntries.map((e) => e.track);
    const catList = catEntries.map((e) => e.track);
    const audList = audiusEntries.map((e) => e.track);
    merged.push(...ytHead);

    let yi = 0;
    let si = 0;
    let ci = 0;
    while (yi < ytTail.length || si < scList.length || ci < catList.length) {
      if (si < scList.length) merged.push(scList[si++]);
      if (yi < ytTail.length) merged.push(ytTail[yi++]);
      if (ci < catList.length) merged.push(catList[ci++]);
      if (yi < ytTail.length) merged.push(ytTail[yi++]);
    }
    merged.push(...audList);
    return merged.slice(0, maxTotal);
  }

  // Active search query: rank all deduplicated cross-provider candidates by true query relevance
  const allEntries = [...ytEntries, ...scEntries, ...catEntries, ...audiusEntries];
  allEntries.sort((a, b) => b.score - a.score || a.order - b.order);

  return allEntries.slice(0, maxTotal).map((e) => e.track);
}
