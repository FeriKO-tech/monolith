// ECHOLITH - Verified Artist Lookup & Strictly-Filtered Artist Track Fallback
import { searchYoutubeWebVideos } from '../webSearch';
import { cleanArtistName, type getAnonymousInnertube } from '../../yt-recommend';
import { generateSyntheticWaveform } from '../../waveformUtils';
import {
  doesTrackMatchRequestedArtists,
  isFanJunkTrackForArtist,
  isGenericArtistName,
  isMatchingArtistProfileName,
  isOfficialDistributorChannel,
  normalizeArtistForMatch,
} from '../../artistUtils';
import { upgradeSafeBaseCoverUrl } from '../../coverArt';
import { asRecord } from '../../typeGuards';
import {
  asYtNode,
  getRecordProp,
  withTimeout,
  type NormalizedTrackItem,
  type YtMusicNodeLike,
} from './types';
import {
  buildTrackFromYtItem,
  computeSeed,
  extractBrowseId,
  extractText,
  extractThumbnails,
} from './nodeParsers';
import { isAcceptableYtAudioTrack, isLiveYtItem } from './trackFilters';

type InnertubeClient = Awaited<ReturnType<typeof getAnonymousInnertube>>;

export interface VerifiedArtistMatch {
  id: string;
  name: string;
  subscribers?: string;
  avatarUrl?: string;
}

export async function lookupVerifiedArtist(
  yt: InnertubeClient,
  queryText: string,
  matchTargets: string[]
): Promise<VerifiedArtistMatch | null> {
  const cleanQuery = queryText.trim();
  if (!cleanQuery || isGenericArtistName(cleanQuery)) return null;
  try {
    const searchRes = asYtNode(
      await withTimeout(yt.music.search(cleanQuery, { type: 'artist' }), 3500, 'Artist lookup')
    );

    const artistsBucket = asRecord(getRecordProp(searchRes, 'artists'));
    const rawCandidates: YtMusicNodeLike[] = [
      ...(Array.isArray(artistsBucket?.contents)
        ? (artistsBucket.contents as YtMusicNodeLike[])
        : []),
    ];

    // Also inspect top card / general shelves if artists bucket was empty
    for (const section of Array.isArray(searchRes?.contents) ? searchRes.contents : []) {
      const topBrowseId =
        typeof section?.on_tap?.payload?.browseId === 'string'
          ? section.on_tap.payload.browseId.trim()
          : '';
      if (topBrowseId.startsWith('UC')) {
        rawCandidates.push({
          id: topBrowseId,
          name: section?.title,
          subtitle: section?.subtitle,
          thumbnail: section?.thumbnail,
        });
      }
      for (const item of Array.isArray(section?.contents) ? section.contents : []) {
        const itemType = String(item?.item_type || '').toLowerCase();
        if (itemType === 'artist' || extractBrowseId(item)?.startsWith('UC')) {
          rawCandidates.push(item);
        }
      }
    }

    const normalizedTargets = matchTargets
      .map((t) => normalizeArtistForMatch(t))
      .filter(Boolean);

    let bestMatch: (VerifiedArtistMatch & { score: number }) | null = null;

    for (const cand of rawCandidates) {
      const candId = extractBrowseId(cand);
      const candName = cleanArtistName(extractText(cand?.name || cand?.title));
      if (!candId || !candName || isGenericArtistName(candName)) continue;
      if (!isMatchingArtistProfileName(candName, matchTargets)) continue;

      const candNorm = normalizeArtistForMatch(candName);
      const isExact = normalizedTargets.some((t) => t === candNorm);
      const isPrimaryExact = normalizedTargets[0] === candNorm;
      const score = (isPrimaryExact ? 30 : isExact ? 20 : 10) + (candId.startsWith('UC') ? 5 : 0);

      if (!bestMatch || score > bestMatch.score) {
        const thumbs = extractThumbnails(cand);
        bestMatch = {
          score,
          id: candId,
          name: candName,
          subscribers: cand?.subscribers || extractText(cand?.subtitle) || undefined,
          avatarUrl: thumbs[0] ? upgradeSafeBaseCoverUrl(thumbs[0], 'lg') : undefined,
        };
      }
    }

    if (!bestMatch) return null;
    return {
      id: bestMatch.id,
      name: bestMatch.name,
      subscribers: bestMatch.subscribers,
      avatarUrl: bestMatch.avatarUrl,
    };
  } catch (err) {
    console.warn('[ARTIST SEARCH LOOKUP]', err instanceof Error ? err.message : err);
    return null;
  }
}

export async function fetchArtistFallbackTracks(params: {
  yt: InnertubeClient;
  officialProfileLoaded: boolean;
  artistName: string;
  rawName: string;
  primaryToken: string;
  requestedTokens: string[];
  requestedCorpus: string;
  existingTrackCount: number;
  seenTrackIds: Set<string>;
  onEnrichExisting: (t: NormalizedTrackItem) => boolean;
}): Promise<NormalizedTrackItem[]> {
  const {
    yt,
    officialProfileLoaded,
    artistName,
    rawName,
    primaryToken,
    requestedTokens,
    requestedCorpus,
    existingTrackCount,
    seenTrackIds,
    onEnrichExisting,
  } = params;

  const matchTargets =
    officialProfileLoaded && artistName && !isGenericArtistName(artistName)
      ? [artistName]
      : requestedTokens.length > 0
      ? requestedTokens
      : [artistName];

  const fallbackQueries = Array.from(
    new Set(
      (officialProfileLoaded
        ? [artistName]
        : requestedTokens.length > 1
        ? [rawName, primaryToken]
        : [primaryToken || artistName]
      )
        .map((q) => q.trim())
        .filter((q) => q.length >= 2 && !isGenericArtistName(q))
    )
  );

  const scoredCandidates: Array<{ track: NormalizedTrackItem; score: number }> = [];
  const seenCandidateIds = new Set<string>(seenTrackIds);

  const considerFallbackCandidate = (
    track: NormalizedTrackItem,
    rawAuthor: string,
    isYtMusicSong: boolean
  ) => {
    if (seenCandidateIds.has(track.id)) {
      onEnrichExisting(track);
      return;
    }
    if (track.duration > 0 && !isAcceptableYtAudioTrack(track.duration, track.title)) {
      return;
    }
    if (isFanJunkTrackForArtist(track.title, rawAuthor || track.artist, requestedCorpus)) {
      return;
    }
    const match = doesTrackMatchRequestedArtists({
      trackArtist: track.artist,
      rawAuthor,
      title: track.title,
      targetArtistNames: matchTargets,
      isYtMusicSong,
    });
    if (!match.matched) return;

    let score = 0;
    if (isYtMusicSong) score += 100;
    if (match.exactArtistField) score += 45;
    score += Math.min(2, match.matchedCount) * 30;
    if (isOfficialDistributorChannel(rawAuthor)) score += 35;
    if (track.duration >= 60 && track.duration <= 600) score += 20;
    else if (track.duration > 0) score += 5;

    seenCandidateIds.add(track.id);
    scoredCandidates.push({ track, score });
  };

  // 4A. YouTube Music song search (strictly filtered)
  for (const q of fallbackQueries) {
    try {
      const songRes = await withTimeout(
        yt.music.search(q, { type: 'song' }),
        3200,
        'Artist songs fallback'
      );
      for (const item of songRes?.songs?.contents || []) {
        if (isLiveYtItem(item)) continue;
        const itemNode = asYtNode(item);
        const rawAuthor = Array.isArray(itemNode?.artists)
          ? itemNode.artists.map((a) => extractText(a?.name ?? a)).filter(Boolean).join(', ')
          : extractText(getRecordProp(itemNode?.author, 'name'));
        const built = buildTrackFromYtItem(item);
        if (!built) continue;
        considerFallbackCandidate(built, rawAuthor, true);
      }
    } catch {
      // Continue to next query / web fallback below
    }
  }

  // 4B. YouTube web fallback via youtubei.js ONLY if still fewer than 6 verified tracks
  if (existingTrackCount + scoredCandidates.length < 6) {
    for (const q of fallbackQueries) {
      try {
        const ytRes = await searchYoutubeWebVideos(q, { timeoutMs: 3500, limit: 20 });
        for (const v of ytRes?.videos?.slice(0, 20) || []) {
          if (!v?.videoId) continue;
          const rawSec =
            v.seconds || (v as { duration?: { seconds?: number } }).duration?.seconds || 0;
          const sec =
            typeof rawSec === 'number' && Number.isFinite(rawSec) ? Math.round(rawSec) : 0;
          const rawAuthor = v.author?.name || '';
          if (
            !isAcceptableYtAudioTrack(sec, v.title || '', v, {
              origin: 'youtube-web',
              artist: rawAuthor,
              channel: rawAuthor,
            })
          ) {
            continue;
          }
          const cleanedAuthor = cleanArtistName(rawAuthor);
          const rawThumb =
            v.thumbnail || v.image || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`;
          const primaryCover =
            upgradeSafeBaseCoverUrl(rawThumb, 'lg') ||
            `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`;

          const candidateTrack: NormalizedTrackItem = {
            id: `yt-${v.videoId}`,
            title: v.title || 'YouTube Audio',
            artist: cleanedAuthor,
            album: '',
            genre: 'Stream Audio',
            bpm: 0,
            duration: sec,
            mood: { x: 0.1, y: 0 },
            tags: ['youtube', 'stream'],
            coverSeed: computeSeed(v.videoId),
            coverUrl: primaryCover,
            coverFallbacks: [
              `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
              `https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg`,
            ].filter((u, idx, arr) => u !== primaryCover && arr.indexOf(u) === idx),
            waveform: generateSyntheticWaveform(v.videoId, 100),
            streamUrl: `/api/music/stream?provider=youtube&id=${v.videoId}`,
            source: 'youtube',
            bitrate: '256 kbps',
            sampleRate: '48.0 kHz',
          };

          considerFallbackCandidate(candidateTrack, rawAuthor, false);
        }
      } catch {
        // Non-fatal
      }
      if (existingTrackCount + scoredCandidates.length >= 10) break;
    }
  }

  scoredCandidates.sort((a, b) => b.score - a.score);
  return scoredCandidates.map((entry) => entry.track);
}
