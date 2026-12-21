// MONOLITH — Shared Track Deduplication, Non-Music Junk Filtering & Artist Diversity Spacing
// Safe for both Next.js Server Routes and Client Browser Bundle (zero Node/DOM dependencies).

export const MIN_RECOMMEND_DURATION_SEC = 40;
export const MAX_RECOMMEND_DURATION_SEC = 600; // 10 minutes
export const DEFAULT_MIN_ARTIST_GAP = 3; // At least 3 other tracks between same artist

const GENERIC_ARTIST_NAMES = new Set([
  '',
  'unknown',
  'unknown artist',
  'youtube artist',
  'youtube',
  'youtube music',
  'various artists',
  'va',
  'audius creator',
  'local artist',
]);

export function normalizePrimaryArtistKey(rawArtist?: string | null): string {
  if (!rawArtist) return '';
  const s = String(rawArtist)
    .toLowerCase()
    .replace(/\s*-\s*topic\b/gi, '')
    .replace(/\bvevo\b/gi, '')
    .replace(/\bofficial\b/gi, '')
    .replace(/[\(\[\{【][^\)\]\}】]*[\)\]\}】]/g, ' ')
    .replace(/\b(?:feat\.?|ft\.?|featuring|with|prod\.?\s*by)\b.*$/i, '')
    .trim();

  // Extract primary artist when collaborating ("A, B", "A & B", "A x B", "A / B")
  const primary = s.split(/\s*(?:,|&|\+|\/|\bx\b|\b×\b)\s*/i)[0]?.trim() || s;
  const cleaned = primary
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return GENERIC_ARTIST_NAMES.has(cleaned) ? '' : cleaned;
}

const NOISE_SUFFIX_PATTERNS: RegExp[] = [
  /\b(?:official\s+music\s+video|official\s+lyric\s+video|official\s+audio|official\s+video|official\s+visualizer|official\s+mv|music\s+video|lyric\s+video|lyrics\s+video|lyrics|visualizer|visualiser|audio\s+only|official\s+track|full\s+audio|hq\s+audio|hd\s+audio|audio)\b/gi,
  /\b(?:4k\s*uhd|4k|8k|uhd|1080p|720p|hd|hq|mv|m\/v|explicit|clean\s+version|radio\s+edit|remastered(?:\s+\d{4})?)\b/gi,
  /\b(?:feat\.?|ft\.?|featuring)\s+[^-|–—/]+/gi,
];

function stripTitleNoise(rawTitle: string): string {
  const withoutBrackets = rawTitle
    .replace(/[\(\[\{【][^\)\]\}】]*[\)\]\}】]/g, ' ')
    .trim();

  let working = withoutBrackets.length >= 2 ? withoutBrackets : rawTitle;
  for (const re of NOISE_SUFFIX_PATTERNS) {
    working = working.replace(re, ' ');
  }

  return working
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Unified canonical deduplication key across recommendations, "My Wave", and Auto-Radio.
 * Matches identical tracks across different YouTube/Audius uploads (official video vs audio vs lyrics).
 */
export function normalizeTrackDedupeKey(
  artist?: string | null,
  title?: string | null
): string {
  const rawTitle = String(title || '').toLowerCase().trim();
  if (!rawTitle) return '';

  let normArtist = normalizePrimaryArtistKey(artist);
  let normTitle = stripTitleNoise(rawTitle);

  // Handle YouTube uploads where artist is embedded in title ("Artist - Track Title")
  const dashSplit = rawTitle.match(/^(.+?)\s*[-–—|:]\s+(.+)$/);
  if (dashSplit) {
    const leftArtist = normalizePrimaryArtistKey(dashSplit[1]);
    const rightTitle = stripTitleNoise(dashSplit[2]);
    if (rightTitle.length >= 2) {
      if (!normArtist && leftArtist) {
        normArtist = leftArtist;
        normTitle = rightTitle;
      } else if (normArtist && leftArtist && (leftArtist === normArtist || leftArtist.includes(normArtist) || normArtist.includes(leftArtist))) {
        normTitle = rightTitle;
      }
    }
  }

  if (normArtist && normTitle.startsWith(`${normArtist} `) && normTitle.length > normArtist.length + 2) {
    normTitle = normTitle.slice(normArtist.length).trim();
  }

  if (!normTitle) {
    normTitle = rawTitle
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  if (!normTitle) return '';

  return normArtist ? `${normArtist}::${normTitle}` : normTitle;
}

interface JunkPatternRule {
  pattern: RegExp;
  seedBypass: RegExp;
  /** Hard rules are always non-music spam (safe to reject even before caching unless seed matches). */
  hard?: boolean;
}

const JUNK_RECOMMENDATION_RULES: JunkPatternRule[] = [
  {
    pattern: /\b(?:podcast|подкаст|episode\s*#?\d+)\b/i,
    seedBypass: /\b(?:podcast|подкаст)\b/i,
    hard: true,
  },
  {
    pattern: /\b(?:interview|интервью|інтерв['’]?ю)\b/i,
    seedBypass: /\b(?:interview|интервью|інтерв['’]?ю)\b/i,
    hard: true,
  },
  {
    pattern: /\b(?:full\s+album|полный\s+альбом|повний\s+альбом|entire\s+album)\b/i,
    seedBypass: /\b(?:full\s+album|полный\s+альбом|повний\s+альбом)\b/i,
    hard: true,
  },
  {
    pattern: /\b(?:[1-9]\d*\s*(?:hours?|hrs?)|1\s*hour|10\s*hours?|час(?:а|ов)?\s+музык|годин[аи]?\s+музик)\b/i,
    seedBypass: /\b(?:[1-9]\d*\s*(?:hours?|hrs?)|1\s*hour|10\s*hours?)\b/i,
    hard: true,
  },
  {
    pattern: /\b(?:reaction|реакция|реакція|reacts?\s+to)\b/i,
    seedBypass: /\b(?:reaction|реакция|реакція)\b/i,
    hard: true,
  },
  {
    pattern: /\b(?:teaser|тизер|тізер)\b/i,
    seedBypass: /\b(?:teaser|тизер|тізер)\b/i,
    hard: true,
  },
  {
    pattern: /\b(?:trailer|трейлер)\b/i,
    seedBypass: /\b(?:trailer|трейлер)\b/i,
    hard: true,
  },
  {
    pattern: /\b(?:live\s*stream|livestream|24\/7|radio\s+live|audiobook|аудиокнига|unboxing|gameplay|walkthrough|tutorial|review\s+of|white\s+noise|asmr)\b/i,
    seedBypass: /\b(?:live\s*stream|audiobook|asmr|white\s+noise)\b/i,
    hard: true,
  },
  // Style-altered variants: rejected by default UNLESS seed itself has the style
  {
    pattern: /\b(?:slowed\s*(?:\+|&|and)?\s*reverb|slowed\s+down|slowed\s+version|\(\s*slowed\s*\)|\[\s*slowed\s*\])\b/i,
    seedBypass: /\bslowed\b/i,
    hard: false,
  },
  {
    pattern: /\bnightcore\b/i,
    seedBypass: /\bnightcore\b/i,
    hard: false,
  },
  {
    pattern: /\b(?:8d\s*audio|8d\s*music|8d\s*version|\(\s*8d\s*\)|\[\s*8d\s*\])\b/i,
    seedBypass: /\b8d\b/i,
    hard: false,
  },
];

/**
 * Hard non-music filter safe for cache-level ingestion (no seed context yet).
 */
export function isHardNonMusicTrack(title?: string | null, durationSec?: number | null): boolean {
  if (typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0) {
    if (durationSec < MIN_RECOMMEND_DURATION_SEC || durationSec > MAX_RECOMMEND_DURATION_SEC) {
      return true;
    }
  }
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) return true;
  for (const rule of JUNK_RECOMMENDATION_RULES) {
    if (rule.hard && rule.pattern.test(cleanTitle)) {
      return true;
    }
  }
  return false;
}

/**
 * Full seed-aware recommendation junk filter:
 * - Rejects tracks shorter than 60s or longer than 600s (10 minutes)
 * - Rejects podcasts, interviews, full albums, 1/10 hour compilations, reactions, teasers, trailers
 * - Rejects slowed+reverb, nightcore, 8d audio UNLESS one of `seedTitles` explicitly contains that keyword.
 */
export function isJunkRecommendationTrack(
  title?: string | null,
  durationSec?: number | null,
  seedTitles?: string[]
): boolean {
  if (typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0) {
    if (durationSec < MIN_RECOMMEND_DURATION_SEC || durationSec > MAX_RECOMMEND_DURATION_SEC) {
      return true;
    }
  }
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) return true;

  const seedCorpus = Array.isArray(seedTitles) && seedTitles.length > 0
    ? seedTitles.filter(Boolean).join(' ')
    : '';

  for (const rule of JUNK_RECOMMENDATION_RULES) {
    if (!rule.pattern.test(cleanTitle)) continue;
    if (seedCorpus && rule.seedBypass.test(seedCorpus)) {
      continue;
    }
    return true;
  }

  return false;
}

/**
 * Greedy artist diversity scheduler:
 * Ensures the same artist does not appear closer than `minGap` (default: 3) other tracks
 * whenever enough diverse candidates exist. Optionally honors `recentTailArtists` (e.g. tail of current queue)
 * and `maxPerArtist` cap.
 */
export function spaceTracksByArtist<T extends { artist?: string | null }>(
  tracks: T[],
  options?: {
    minGap?: number;
    maxPerArtist?: number;
    recentTailArtists?: string[];
    limit?: number;
  }
): T[] {
  const minGap = Math.max(1, options?.minGap ?? DEFAULT_MIN_ARTIST_GAP);
  const maxPerArtist = options?.maxPerArtist ?? Infinity;
  const limit = options?.limit ?? tracks.length;

  if (!Array.isArray(tracks) || tracks.length === 0 || limit <= 0) {
    return [];
  }

  const remaining = [...tracks];
  const selected: T[] = [];
  const artistCounts = new Map<string, number>();
  const recentWindow: string[] = (options?.recentTailArtists || [])
    .map((a) => normalizePrimaryArtistKey(a))
    .filter(Boolean)
    .slice(-minGap);

  while (selected.length < limit && remaining.length > 0) {
    let pickIdx = -1;

    // Try strict minGap first, then gracefully relax gap only if candidate pool has no diverse artist left
    for (let gap = minGap; gap >= 0; gap--) {
      const blockedRecent = gap > 0 ? new Set(recentWindow.slice(-gap)) : null;
      pickIdx = remaining.findIndex((item) => {
        const aKey = normalizePrimaryArtistKey(item.artist);
        if (!aKey) return true;
        if ((artistCounts.get(aKey) || 0) >= maxPerArtist) return false;
        if (blockedRecent && blockedRecent.has(aKey)) return false;
        return true;
      });
      if (pickIdx !== -1) break;
    }

    // If maxPerArtist prevented all remaining candidates, stop cleanly
    if (pickIdx === -1) break;

    const [picked] = remaining.splice(pickIdx, 1);
    const aKey = normalizePrimaryArtistKey(picked.artist);
    selected.push(picked);
    if (aKey) {
      artistCounts.set(aKey, (artistCounts.get(aKey) || 0) + 1);
      recentWindow.push(aKey);
      if (recentWindow.length > minGap) {
        recentWindow.shift();
      }
    }
  }

  return selected;
}
