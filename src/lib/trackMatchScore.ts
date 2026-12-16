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
    .toLowerCase()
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
      else if (diff <= 25) score += 28;
      else if (diff <= 45) score += 0;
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

/**
 * Smart multi-provider merge for `source=all`:
 * - Keeps YouTube relevance ordering intact when YouTube has >= 4 relevant tracks
 * - Injects unique SoundCloud tracks (never deduplicating remixes/slowed/unreleased/edits against originals)
 * - Promotes relevant SoundCloud tracks to the top when YouTube returned < 4 results (rare/unreleased/underground)
 */
export function mergeMultiProviderSearchTracks<T extends MatchCandidateTrack>(opts: {
  query: string;
  youtubeTracks: T[];
  soundcloudTracks: T[];
  audiusTracks: T[];
  maxTotal?: number;
}): T[] {
  const { query, youtubeTracks, soundcloudTracks, audiusTracks, maxTotal = 36 } = opts;
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();

  const registerUnique = (list: T[]): T[] => {
    const out: T[] = [];
    for (const tr of list) {
      if (!tr?.id || seenIds.has(tr.id)) continue;
      const key = buildVersionAwareDedupeKey(tr.artist, tr.title);
      if (key && seenKeys.has(key)) continue;
      seenIds.add(tr.id);
      if (key) seenKeys.add(key);
      out.push(tr);
    }
    return out;
  };

  const queryTokens = tokenizeForMatch(query);
  const isRelevantToQuery = (tr: T): boolean => {
    if (queryTokens.length === 0) return true;
    const hay = normalizeTextForMatch(`${tr.artist} ${tr.title}`);
    const hits = queryTokens.filter((tok) => hay.includes(tok)).length;
    return hits >= Math.max(1, Math.ceil(queryTokens.length * 0.4));
  };

  const relevantYtCount = youtubeTracks.filter(isRelevantToQuery).length;

  // Rare / underground / unreleased track where YouTube returned < 4 relevant hits:
  // keep relevant YouTube studio matches first (winning exact-original ties),
  // then immediately promote unique relevant SoundCloud tracks ahead of unrelated YouTube noise!
  if (query.trim().length > 0 && relevantYtCount < 4 && soundcloudTracks.length > 0) {
    const relevantYt = youtubeTracks.filter(isRelevantToQuery);
    const otherYt = youtubeTracks.filter((tr) => !isRelevantToQuery(tr));
    const relevantSc = soundcloudTracks.filter(isRelevantToQuery);
    const otherSc = soundcloudTracks.filter((tr) => !isRelevantToQuery(tr));
    const ordered = [
      ...registerUnique(relevantYt),
      ...registerUnique(relevantSc),
      ...registerUnique(otherYt),
      ...registerUnique(otherSc),
      ...registerUnique(audiusTracks),
    ];
    return ordered.slice(0, maxTotal);
  }

  // Standard merge: preserve top YouTube order, weave unique SoundCloud hits cleanly, append Audius
  const uniqueYt = registerUnique(youtubeTracks);
  const uniqueSc = registerUnique(soundcloudTracks);
  const uniqueAudius = registerUnique(audiusTracks);

  if (uniqueSc.length === 0) {
    return [...uniqueYt, ...uniqueAudius].slice(0, maxTotal);
  }

  // Keep top 4 YouTube results intact, then interleave unique SoundCloud gems without drowning YouTube
  const merged: T[] = [];
  const ytHead = uniqueYt.slice(0, 4);
  const ytTail = uniqueYt.slice(4);
  merged.push(...ytHead);

  let yi = 0;
  let si = 0;
  while (yi < ytTail.length || si < uniqueSc.length) {
    if (si < uniqueSc.length) merged.push(uniqueSc[si++]);
    if (yi < ytTail.length) merged.push(ytTail[yi++]);
    if (yi < ytTail.length) merged.push(ytTail[yi++]);
  }
  merged.push(...uniqueAudius);
  return merged.slice(0, maxTotal);
}
