// ECHOLITH - YouTube Music Live Broadcast Detection & Music-Only Audio Track Filters
import {
  isLikelyMusicTrack,
  MAX_MUSIC_DURATION_SEC,
  type MusicTrackOrigin,
} from '../../musicContentFilter';
import { asRecord, readRecord } from '../../typeGuards';
import { extractText } from './nodeParsers';

const FAST_NON_MUSIC_RE =
  /\b(?:[1-9]\d*\s*hours?|full\s*album|playlist\s*mix|10\s*hours)\b/i;

const LONG_LIVE_MARKER_RE =
  /(?:\b24\s*\/\s*7\b|\blive\s*stream\b|\blofi\s+hip\s+hop\s+radio\b)/i;

export const MAX_YT_TRACK_DURATION_SEC = MAX_MUSIC_DURATION_SEC;
export const LONG_MARKER_MAX_DURATION_SEC = MAX_MUSIC_DURATION_SEC;

function extractBadgeLabel(badge: unknown): string {
  const b = asRecord(badge);
  if (!b) return '';
  const mbr = readRecord(b, 'metadataBadgeRenderer');
  const icon = readRecord(mbr, 'icon');
  const parts = [
    b.label,
    b.text,
    b.tooltip,
    b.style,
    b.icon_type,
    mbr?.label,
    mbr?.style,
    mbr?.tooltip,
    icon?.iconType,
  ];
  return parts
    .map((p) => (typeof p === 'string' ? p : extractText(p)))
    .filter(Boolean)
    .join(' ');
}

function isLiveBadgeText(text: string): boolean {
  if (!text) return false;
  return (
    /\bBADGE_STYLE_TYPE_LIVE_NOW\b/i.test(text) ||
    /(?:^|[\s|/•-])LIVE(?:\s+NOW)?(?:$|[\s|/•-])/i.test(text)
  );
}

/**
 * Returns true if a yt-search or Innertube item represents a live broadcast / upcoming stream.
 */
export function isLiveYtItem(item: unknown): boolean {
  const obj = asRecord(item);
  if (!obj) return false;
  const basicInfo = readRecord(obj, 'basic_info');
  const playabilityStatus = readRecord(obj, 'playability_status');
  const durationObj = readRecord(obj, 'duration');
  const metadataObj = readRecord(obj, 'metadata');
  const ownerObj = readRecord(obj, 'owner');

  if (
    obj.live === true ||
    obj.isLive === true ||
    obj.is_live === true ||
    obj.is_live_content === true ||
    obj.isLiveContent === true ||
    obj.is_upcoming === true ||
    obj.isUpcoming === true ||
    obj.type === 'live' ||
    obj.live_status === 'is_live' ||
    obj.live_status === 'is_upcoming' ||
    obj.status === 'LIVE' ||
    obj.status === 'UPCOMING' ||
    (typeof obj.watching === 'number' && obj.watching > 0) ||
    basicInfo?.is_live === true ||
    basicInfo?.is_live_content === true ||
    basicInfo?.is_upcoming === true ||
    playabilityStatus?.live_streamability != null
  ) {
    return true;
  }

  const timeLabels = [
    typeof obj.timestamp === 'string' ? obj.timestamp : '',
    typeof durationObj?.timestamp === 'string' ? durationObj.timestamp : '',
    extractText(obj.length_text),
  ];
  if (timeLabels.some((lbl) => /^\s*LIVE(?:\s+NOW)?\s*$/i.test(lbl))) {
    return true;
  }

  const badgeLists = [obj.badges, metadataObj?.badges, ownerObj?.badges];
  for (const list of badgeLists) {
    if (!Array.isArray(list)) continue;
    for (const badge of list) {
      if (isLiveBadgeText(extractBadgeLabel(badge))) return true;
    }
  }

  const overlays = obj.thumbnail_overlays || obj.thumbnailOverlays;
  if (Array.isArray(overlays)) {
    for (const rawOverlay of overlays) {
      const overlay = asRecord(rawOverlay);
      const timeRenderer = readRecord(overlay, 'thumbnailOverlayTimeStatusRenderer');
      const style = String(overlay?.style || timeRenderer?.style || '');
      const text =
        extractText(overlay?.text) ||
        extractText(timeRenderer?.text) ||
        String(overlay?.time_status || '');
      if (/^LIVE$/i.test(style) || /^\s*LIVE(?:\s+NOW)?\s*$/i.test(text)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Validates that a parsed YouTube result is a finite music track (not a live broadcast, podcast, or non-music video).
 */
export function isAcceptableYtAudioTrack(
  durationSec: number,
  title: string,
  item?: unknown,
  options?: {
    origin?: MusicTrackOrigin;
    artist?: string | null;
    channel?: string | null;
  }
): boolean {
  if (item && isLiveYtItem(item)) return false;
  if (!title || FAST_NON_MUSIC_RE.test(title)) return false;
  if (durationSec > LONG_MARKER_MAX_DURATION_SEC && LONG_LIVE_MARKER_RE.test(title)) {
    return false;
  }
  return isLikelyMusicTrack(
    {
      title,
      artist: options?.artist,
      channel: options?.channel,
      duration: durationSec,
    },
    { origin: options?.origin || 'ytmusic-song' }
  );
}
