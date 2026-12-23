// ECHOLITH - Direct YouTube Track Lookup & Music Video Candidate Search
import { fetchYoutubeVideoFallbackMeta } from '../webSearch';
import {
  cleanArtistName,
  extractCleanVideoId,
  runWithAnonymousInnertubeRetry,
} from '../../yt-recommend';
import { generateSyntheticWaveform } from '../../waveformUtils';
import { upgradeSafeBaseCoverUrl } from '../../coverArt';
import {
  getRecordProp,
  withTimeout,
  type NormalizedTrackItem,
  type YtMusicVideoCandidateItem,
} from './types';
import {
  buildTrackFromYtItem,
  collectMusicItemsFromSearchPayload,
  computeSeed,
  extractRawChannelName,
  extractText,
  extractThumbnails,
  parseDurationSeconds,
} from './nodeParsers';
import { isAcceptableYtAudioTrack, isLiveYtItem } from './trackFilters';

/**
 * Queries YouTube Music (`type: 'video'`) via lightweight anonymous Innertube and returns
 * parsed, non-live, music-filtered video candidates for smart official clip matching.
 */
export async function searchYouTubeMusicVideoCandidates(
  query: string,
  timeoutMs = 3000
): Promise<YtMusicVideoCandidateItem[]> {
  const clean = query.trim();
  if (!clean) return [];

  const videoRes = await withTimeout(
    runWithAnonymousInnertubeRetry((yt) => yt.music.search(clean, { type: 'video' })),
    Math.max(1200, timeoutMs),
    'YTMusic video-clip search'
  );

  const rawItems = collectMusicItemsFromSearchPayload(videoRes, 'videos');
  const candidates: YtMusicVideoCandidateItem[] = [];
  const seen = new Set<string>();

  for (const item of rawItems) {
    if (isLiveYtItem(item)) continue;
    const rawChannel = extractRawChannelName(item);
    const normalized = buildTrackFromYtItem(item);
    if (!normalized) continue;
    const videoId = normalized.id.replace(/^yt-/, '');
    if (!videoId || seen.has(videoId)) continue;
    const parsedSec = parseDurationSeconds(item);
    const duration = parsedSec > 0 ? parsedSec : normalized.duration;
    if (
      !isAcceptableYtAudioTrack(duration, normalized.title, item, {
        origin: 'ytmusic-video',
        artist: normalized.artist,
        channel: rawChannel || normalized.artist,
      })
    ) {
      continue;
    }
    seen.add(videoId);
    candidates.push({
      videoId,
      title: normalized.title,
      artist: normalized.artist,
      rawChannel: rawChannel || normalized.artist,
      duration,
    });
    if (candidates.length >= 16) break;
  }

  return candidates;
}

/**
 * Resolves a single directly pasted YouTube URL videoId without applying the music-only content filter.
 */
export async function fetchDirectYoutubeTrackById(
  rawVideoId: string,
  timeoutMs = 2600
): Promise<NormalizedTrackItem | null> {
  const videoId = extractCleanVideoId(rawVideoId);
  if (!videoId) return null;

  let title = '';
  let artist = '';
  let duration = 0;
  let thumbs: string[] = [];

  try {
    const info = await withTimeout(
      runWithAnonymousInnertubeRetry((yt) => yt.getBasicInfo(videoId)),
      Math.max(1000, timeoutMs),
      'Direct YouTube basic info'
    );
    const basic = (info as { basic_info?: Record<string, unknown> } | null)?.basic_info;
    if (basic) {
      title = extractText(basic.title);
      artist = cleanArtistName(
        extractText(basic.author) || extractText(getRecordProp(basic.channel, 'name'))
      );
      const dur = Number(basic.duration);
      if (Number.isFinite(dur) && dur > 0) duration = Math.round(dur);
      thumbs = extractThumbnails({ thumbnails: basic.thumbnail });
    }
  } catch {
    // Fall through to lightweight youtubei.js / oEmbed single-video lookup
  }

  if (!title) {
    try {
      const meta = await fetchYoutubeVideoFallbackMeta(
        videoId,
        Math.min(2000, Math.max(900, timeoutMs))
      );
      if (meta) {
        title = String(meta.title || '').trim();
        artist = cleanArtistName(meta.author?.name || artist);
        const dur = Number(meta.seconds);
        if (Number.isFinite(dur) && dur > 0) duration = Math.round(dur);
        const rawThumb = meta.thumbnail || meta.image;
        if (rawThumb && rawThumb.startsWith('http')) {
          thumbs = [rawThumb, ...thumbs];
        }
      }
    } catch {
      // Fall back to direct playable placeholder so pasted URLs never fail
    }
  }

  const rawPrimaryCover = thumbs[0] || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  const primaryCover =
    upgradeSafeBaseCoverUrl(rawPrimaryCover, 'lg') ||
    `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  const fallbacks = [
    rawPrimaryCover !== primaryCover ? rawPrimaryCover : '',
    ...thumbs.slice(1).map((u) => upgradeSafeBaseCoverUrl(u, 'lg')),
    `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
    `https://img.youtube.com/vi/${videoId}/0.jpg`,
  ].filter((u, i, arr) => Boolean(u) && u !== primaryCover && arr.indexOf(u) === i);

  return {
    id: `yt-${videoId}`,
    title: title || `YouTube Video (${videoId})`,
    artist: artist || 'YouTube',
    album: '',
    genre: 'YouTube Direct',
    bpm: 0,
    duration,
    mood: { x: 0.1, y: 0 },
    tags: ['youtube', 'direct'],
    coverSeed: computeSeed(videoId),
    coverUrl: primaryCover,
    coverFallbacks: fallbacks.length > 0 ? fallbacks : undefined,
    waveform: generateSyntheticWaveform(videoId, 100),
    streamUrl: `/api/music/stream?provider=youtube&id=${videoId}`,
    source: 'youtube',
    bitrate: '256 kbps',
    sampleRate: '48.0 kHz',
  };
}
