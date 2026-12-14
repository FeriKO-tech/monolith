import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import { hashCacheKey } from '@/lib/serverCache';
import { extractCleanVideoId } from '@/lib/yt-recommend';
import {
  searchYouTubeMusicVideoCandidates,
  YtMusicVideoCandidateItem,
} from '@/lib/yt-music-helpers';
import {
  extractEmbeddedArtistAndTitle,
  normalizeLyricsCompareText,
  normalizeTrackQuery,
  stripAnyBracketsForLyrics,
} from '@/lib/lyricsUtils';
import {
  containsNormalizedArtistToken,
  isGenericArtistName,
  isOfficialDistributorChannel,
  normalizeArtistForMatch,
  splitCollabArtists,
} from '@/lib/artistUtils';

interface VideoClipResult {
  videoId: string | null;
  matched: boolean;
}

interface VideoClipCacheEntry {
  result: VideoClipResult;
  expiresAt: number;
}

interface VideoClipCacheStore {
  lru: Map<string, VideoClipCacheEntry>;
  inflight: Map<string, Promise<VideoClipResult>>;
}

const POSITIVE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const NEGATIVE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const MAX_CACHE_ENTRIES = 300;
const MAX_DURATION_DIFF_SEC = 35;

const globalVideoClipStore = globalThis as typeof globalThis & {
  __monolithVideoClipCache?: VideoClipCacheStore;
};

function getVideoClipStore(): VideoClipCacheStore {
  if (!globalVideoClipStore.__monolithVideoClipCache) {
    globalVideoClipStore.__monolithVideoClipCache = {
      lru: new Map(),
      inflight: new Map(),
    };
  }
  return globalVideoClipStore.__monolithVideoClipCache;
}

function getCachedClip(key: string): VideoClipResult | null {
  const { lru } = getVideoClipStore();
  const hit = lru.get(key);
  if (!hit) return null;
  if (Date.now() >= hit.expiresAt) {
    lru.delete(key);
    return null;
  }
  lru.delete(key);
  lru.set(key, hit);
  return hit.result;
}

function setCachedClip(key: string, result: VideoClipResult): void {
  const { lru } = getVideoClipStore();
  if (lru.has(key)) lru.delete(key);
  while (lru.size >= MAX_CACHE_ENTRIES) {
    const oldest = lru.keys().next().value;
    if (!oldest) break;
    lru.delete(oldest);
  }
  lru.set(key, {
    result,
    expiresAt: Date.now() + (result.matched ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS),
  });
}

const TOPIC_CHANNEL_RE = /\s*-\s*topic$/i;
const OFFICIAL_MV_RE =
  /(?:^|[^\p{L}\p{N}])(?:official\s+music\s+video|official\s+video|official\s+mv|music\s+video|clip\s+officiel|официальный\s+клип|клип|m\/v)(?=$|[^\p{L}\p{N}])/iu;
const VISUALIZER_RE = /\b(?:official\s+visualizer|visualizer|visualiser)\b/i;

interface UnwantedVariantRule {
  re: RegExp;
  allowIfOriginalMatches: RegExp;
}

const UNWANTED_CLIP_RULES: UnwantedVariantRule[] = [
  {
    re: /(?:^|[^\p{L}\p{N}])(?:karaoke|instrumental|backing\s+track|караоке|минус)(?=$|[^\p{L}\p{N}])/iu,
    allowIfOriginalMatches: /karaoke|instrumental|караоке|минус/iu,
  },
  {
    re: /(?:^|[^\p{L}\p{N}])(?:reactions?|reacts?\s+to|reviews?|breakdown|реакци[яи]|реакці[яї]|разбор)(?=$|[^\p{L}\p{N}])/iu,
    allowIfOriginalMatches: /reaction|реакц/iu,
  },
  {
    re: /(?:^|[^\p{L}\p{N}])(?:cover|tribute|piano\s+version|guitar\s+cover|drum\s+cover|violin\s+cover|кавер)(?=$|[^\p{L}\p{N}])/iu,
    allowIfOriginalMatches: /cover|кавер|piano\s+version|tribute/iu,
  },
  {
    re: /(?:^|[^\p{L}\p{N}])(?:lyric\s+video|lyrics\s+video|with\s+lyrics|official\s+lyric|official\s+audio|audio\s+only|full\s+audio|текст\s+песни|лирик\s+видео)(?=$|[^\p{L}\p{N}])/iu,
    allowIfOriginalMatches: /$^/, // Never swap an Art Track to a static lyric/audio-only upload
  },
  {
    re: /(?:^|[^\p{L}\p{N}])(?:live\s+(?:at|from|in|on|performance|session|version)|concert|festival|tiny\s+desk|boiler\s+room|концерт|лайв)(?=$|[^\p{L}\p{N}])/iu,
    allowIfOriginalMatches: /\blive\b|концерт|лайв|unplugged|acoustic/iu,
  },
  {
    re: /(?:^|[^\p{L}\p{N}])(?:slowed|nightcore|sped\s*up|speed\s*up|8d\s*audio|bass\s*boost|mashup|amv|gmv|fan\s*made|fan\s*video|tiktok\s*edit)(?=$|[^\p{L}\p{N}])/iu,
    allowIfOriginalMatches: /slowed|nightcore|sped\s*up|speed\s*up|8d|bass\s*boost|mashup|amv/iu,
  },
  {
    re: /(?:^|[^\p{L}\p{N}])(?:remix|bootleg|ремикс)(?=$|[^\p{L}\p{N}])/iu,
    allowIfOriginalMatches: /remix|bootleg|ремикс/iu,
  },
];

function scoreTitleMatch(targetNorm: string, candidateRawTitle: string): number {
  if (!targetNorm) return 0;

  const embedded = extractEmbeddedArtistAndTitle(candidateRawTitle);
  const candidateVariants = Array.from(
    new Set(
      [
        normalizeLyricsCompareText(stripAnyBracketsForLyrics(candidateRawTitle)),
        normalizeLyricsCompareText(candidateRawTitle),
        embedded?.embeddedTitle
          ? normalizeLyricsCompareText(stripAnyBracketsForLyrics(embedded.embeddedTitle))
          : '',
      ].filter(Boolean)
    )
  );

  if (candidateVariants.length === 0) return 0;

  // Short titles (1-2 chars like "Э") require exact or token-boundary match
  if (targetNorm.length <= 2) {
    for (const v of candidateVariants) {
      if (v === targetNorm) return 65;
      if (` ${v} `.includes(` ${targetNorm} `)) return 50;
    }
    return 0;
  }

  let best = 0;
  const targetTokens = targetNorm.split(' ').filter((tok) => tok.length >= 2);

  for (const v of candidateVariants) {
    if (v === targetNorm) return 65;
    if (v.includes(targetNorm) || (v.length >= 4 && targetNorm.includes(v))) {
      best = Math.max(best, 52);
      continue;
    }
    if (targetTokens.length > 0) {
      const candTokens = new Set(v.split(' ').filter(Boolean));
      let matched = 0;
      for (const tok of targetTokens) {
        if (candTokens.has(tok)) matched += 1;
      }
      const ratio = matched / targetTokens.length;
      if (ratio >= 0.8) best = Math.max(best, 44);
      else if (ratio >= 0.65 && matched >= 2) best = Math.max(best, 32);
    }
  }

  return best;
}

function scoreArtistMatch(allowedArtists: string[], candidate: YtMusicVideoCandidateItem): number {
  const normalizedTargets = Array.from(
    new Set(
      allowedArtists
        .map((a) => normalizeArtistForMatch(a))
        .filter((a) => a.length >= 2 && !isGenericArtistName(a))
    )
  );
  if (normalizedTargets.length === 0) return 20; // No artist constraint available

  const channelParts = [
    candidate.rawChannel,
    candidate.artist,
    ...splitCollabArtists(candidate.rawChannel),
    ...splitCollabArtists(candidate.artist),
  ]
    .map((s) => normalizeArtistForMatch(s))
    .filter(Boolean);

  for (const target of normalizedTargets) {
    if (channelParts.some((cp) => containsNormalizedArtistToken(cp, target))) {
      return 45;
    }
  }

  const embedded = extractEmbeddedArtistAndTitle(candidate.title);
  const titleNorm = normalizeArtistForMatch(embedded?.embeddedArtist || candidate.title);
  if (titleNorm) {
    for (const target of normalizedTargets) {
      if (containsNormalizedArtistToken(titleNorm, target)) {
        return 30;
      }
    }
  }

  return 0;
}

function selectBestOfficialClip(
  candidates: YtMusicVideoCandidateItem[],
  params: {
    originalTitle: string;
    targetTitleNorm: string;
    allowedArtists: string[];
    trackDuration: number;
    currentVideoId: string;
  }
): string | null {
  let bestVideoId: string | null = null;
  let bestScore = -1;

  const originalTitleSanitized = params.originalTitle.toLowerCase();

  for (const cand of candidates) {
    // Reject "- Topic" channels because they are static Art Track covers, not music videos
    if (TOPIC_CHANNEL_RE.test(cand.rawChannel)) continue;

    // Duration proximity check for clean studio-audio / clip synchronization
    let durationBonus = 0;
    if (params.trackDuration > 0) {
      if (!cand.duration || cand.duration <= 0) continue;
      const diff = Math.abs(cand.duration - params.trackDuration);
      if (diff > MAX_DURATION_DIFF_SEC) continue;
      if (diff <= 5) durationBonus = 40;
      else if (diff <= 12) durationBonus = 30;
      else if (diff <= 22) durationBonus = 18;
      else durationBonus = 8;
    }

    // Reject karaoke, reactions, covers, static lyric/audio uploads, live concerts, and fan edits
    const combinedCheck = `${cand.title} ${cand.rawChannel}`;
    let blockedVariant = false;
    for (const rule of UNWANTED_CLIP_RULES) {
      if (rule.re.test(combinedCheck) && !rule.allowIfOriginalMatches.test(originalTitleSanitized)) {
        blockedVariant = true;
        break;
      }
    }
    if (blockedVariant) continue;

    const titleScore = scoreTitleMatch(params.targetTitleNorm, cand.title);
    if (titleScore <= 0) continue;

    const artistScore = scoreArtistMatch(params.allowedArtists, cand);
    if (artistScore <= 0) continue;

    let officialBonus = 0;
    if (OFFICIAL_MV_RE.test(cand.title)) {
      officialBonus += 35;
    } else if (VISUALIZER_RE.test(cand.title)) {
      officialBonus += 12;
    }

    if (isOfficialDistributorChannel(cand.rawChannel)) {
      officialBonus += 20;
    }

    // Slight preference for switching away from static Art Track if a dedicated MV matches equally well
    const distinctClipBonus =
      params.currentVideoId && cand.videoId !== params.currentVideoId && OFFICIAL_MV_RE.test(cand.title)
        ? 6
        : 0;

    const totalScore = titleScore + artistScore + durationBonus + officialBonus + distinctClipBonus;
    if (totalScore > bestScore) {
      bestScore = totalScore;
      bestVideoId = cand.videoId;
    }
  }

  return bestScore >= 85 ? bestVideoId : null;
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'video-clip', RATE_LIMITS.videoClip);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const rawArtist = (searchParams.get('artist') || '').trim().slice(0, 140);
  const rawTitle = (searchParams.get('title') || '').trim().slice(0, 180);
  const rawDuration = Number(searchParams.get('duration') || 0);
  const trackDuration =
    Number.isFinite(rawDuration) && rawDuration > 0 ? Math.round(rawDuration) : 0;
  const currentVideoId = extractCleanVideoId(searchParams.get('videoId')) || '';

  if (!rawTitle && !rawArtist) {
    return corsJson({ videoId: null, matched: false, cached: false }, { status: 200 }, req);
  }

  const parsed = normalizeTrackQuery(rawTitle, rawArtist);
  const cleanTitle = parsed.baseTitle || parsed.cleanTitle || rawTitle;
  const cleanArtist = isGenericArtistName(parsed.artist) ? '' : parsed.artist;
  const targetTitleNorm = normalizeLyricsCompareText(cleanTitle);

  if (!targetTitleNorm) {
    return corsJson({ videoId: null, matched: false, cached: false }, { status: 200 }, req);
  }

  const cacheKey = `vclip:v1:${hashCacheKey({
    videoId: currentVideoId,
    artist: normalizeArtistForMatch(cleanArtist),
    title: targetTitleNorm,
    durationBucket: trackDuration > 0 ? Math.round(trackDuration / 5) * 5 : 0,
  })}`;

  const cachedHit = getCachedClip(cacheKey);
  if (cachedHit) {
    return corsJson(
      { videoId: cachedHit.videoId, matched: cachedHit.matched, cached: true },
      { headers: { 'X-Cache': 'HIT' } },
      req
    );
  }

  const store = getVideoClipStore();
  let pending = store.inflight.get(cacheKey);
  if (!pending) {
    pending = (async (): Promise<VideoClipResult> => {
      try {
        const searchQuery = [cleanArtist, cleanTitle].filter(Boolean).join(' ').trim();
        if (!searchQuery) return { videoId: null, matched: false };

        const candidates = await searchYouTubeMusicVideoCandidates(searchQuery, 3000);
        const bestId = selectBestOfficialClip(candidates, {
          originalTitle: rawTitle,
          targetTitleNorm,
          allowedArtists: parsed.allAllowedArtists,
          trackDuration,
          currentVideoId,
        });

        const result: VideoClipResult = {
          videoId: bestId,
          matched: Boolean(bestId),
        };
        setCachedClip(cacheKey, result);
        return result;
      } catch (err) {
        console.warn('[VIDEO CLIP API]', err instanceof Error ? err.message : err);
        return { videoId: null, matched: false };
      }
    })();

    store.inflight.set(cacheKey, pending);
    pending.finally(() => {
      if (store.inflight.get(cacheKey) === pending) {
        store.inflight.delete(cacheKey);
      }
    });
  }

  const result = await pending;
  return corsJson(
    { videoId: result.videoId, matched: result.matched, cached: false },
    { headers: { 'X-Cache': 'MISS' } },
    req
  );
}
