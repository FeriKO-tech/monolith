// ECHOLITH: Unified Strict Music-Only Content Filter for Search, For You, My Wave & Auto-Radio
// Isomorphic module (zero Node/DOM dependencies; safe on server API routes, client, and Node tests).

export type MusicTrackOrigin = 'ytmusic-song' | 'ytmusic-video' | 'youtube-web';

export interface MusicTrackCandidate {
  title?: string | null;
  artist?: string | null;
  channel?: string | null;
  author?: string | { name?: string | null } | null;
  duration?: number | null;
  seconds?: number | null;
  isLive?: boolean;
  isUpcoming?: boolean;
  source?: string | null;
}

export interface MusicContentFilterOptions {
  origin: MusicTrackOrigin;
}

export const MIN_MUSIC_DURATION_SEC = 40;
export const MAX_MUSIC_DURATION_SEC = 600;
export const MAX_YOUTUBE_WEB_DURATION_SEC = 540;

const YT_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

/**
 * Extracts a YouTube 11-char videoId when the user explicitly pasted a direct YouTube URL
 * (`youtube.com/watch?v=...`, `music.youtube.com/watch?v=...`, `m.youtube.com/watch?v=...`, or `youtu.be/...`).
 * Returns null for normal text queries or non-video URLs.
 */
export function extractDirectYoutubeUrlVideoId(rawQuery?: string | null): string | null {
  const trimmed = String(rawQuery || '').trim();
  if (!trimmed || /\s/.test(trimmed)) return null;

  let normalized = trimmed;
  if (/^(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\//i.test(normalized)) {
    normalized = `https://${normalized}`;
  }
  if (!/^https?:\/\//i.test(normalized)) return null;

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'youtu.be') {
    const seg = parsed.pathname.split('/').filter(Boolean)[0] || '';
    return YT_VIDEO_ID_RE.test(seg) ? seg : null;
  }

  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
    if (parsed.pathname === '/watch' || parsed.pathname === '/watch/') {
      const v = parsed.searchParams.get('v')?.trim() || '';
      return YT_VIDEO_ID_RE.test(v) ? v : null;
    }
    const pathMatch = parsed.pathname.match(/^\/(?:embed|shorts|live)\/([a-zA-Z0-9_-]{11})(?:\/|$)/);
    if (pathMatch?.[1] && YT_VIDEO_ID_RE.test(pathMatch[1])) {
      return pathMatch[1];
    }
  }

  return null;
}

/**
 * Hard non-music patterns rejected even for ytmusic-song (explicit podcasts, audiobooks,
 * full albums, multi-hour compilations, live 24/7 streams, and obvious viral non-music shows).
 * Deliberately excludes soft words like "news", "review", "trailer", "interview", "how to"
 * so legitimate YouTube Music songs with those titles are never dropped.
 */
const SONG_HARD_NON_MUSIC_RE =
  /(?:^|[^\p{L}\p{N}])(?:podcasts?|подкаст(?:ы|а|ов|е)?|episode\s*#?\d+|ep\.?\s*#?\d+|выпуск\s*#?\d+|эпизод\s*#?\d+|audiobooks?|аудиокниг[аиу]?|аудіокниг[аиу]?|full\s+album|полный\s+альбом|повний\s+альбом|entire\s+album|[1-9]\d*\s*(?:hours?|hrs?)|10\s*hours?|час(?:а|ов)?\s+музык|годин[аи]?\s+музик|24\s*\/\s*7|live\s*stream|livestream|stream\s+vod|full\s+movie|youtubers?|mr\s*beast|legal\s+advice|what\s+you\s+need\s+to\s+know|unboxing|gameplay|walkthrough|let['’]?s\s+play|tier\s+list|asmr|white\s+noise|прохождени[ея]|как\s+сделать|что\s+нужно\s+знать|що\s+потрібно\s+знати)(?=$|[^\p{L}\p{N}])/iu;

/**
 * Full strict non-music stop-list (EN / RU / UK) applied to `youtube-web` and `ytmusic-video`
 * across both title and channel/artist fields.
 */
const STRICT_NON_MUSIC_STOP_RE =
  /(?:^|[^\p{L}\p{N}])(?:youtubers?|mr\s*beast|legal\s+advice|what\s+you\s+need\s+to\s+know|how\s+to\s+\S|tutorials?|unboxing|vlogs?|podcasts?|interviews?|documentar(?:y|ies)|gameplay|walkthrough|let['’]?s\s+play|reactions?|reacts?\s+to|reviews?|tier\s+list|challenges?|pranks?|news|trailers?|explained|full\s+movie|audiobooks?|asmr|highlights?|stream\s+vod|marrying|expats?|full\s+album|entire\s+album|playlist\s+mix|[1-9]\d*\s*(?:hours?|hrs?)|10\s*hours?|24\s*\/\s*7|live\s*stream|livestream|episode\s*#?\d+|white\s+noise|обзор(?:ы|а|ов)?|подкаст(?:ы|а|ов|е)?|интервью|інтерв['’]?ю|реакци[яий]|реакці[яї]|влог(?:и|а|ов)?|гайд(?:ы|а|ов)?|прохождени[ея]|челлендж(?:и|а|ей)?|пранк(?:и|а|ов)?|новост(?:и|ей)|трейлер(?:ы|а)?|как\s+сделать|что\s+нужно\s+знать|що\s+потрібно\s+знати|разбор(?:ы|а)?|стрим(?:ы|а|ов|е|ом)?|огляд(?:и|а)?|новин(?:и|а)?|полный\s+альбом|повний\s+альбом|аудиокниг[аиу]?|аудіокниг[аиу]?)(?=$|[^\p{L}\p{N}])/iu;

/**
 * Channel / author music indicators for `youtube-web` candidates.
 */
const MUSIC_CHANNEL_MARKER_RE =
  /(?:\s*-\s*topic$|vevo$|\bvevo\b|\bofficial\b|\bmusic\b|\brecords?\b|музык[аи]|лейбл)/iu;

/**
 * Explicit music keywords in a `youtube-web` title.
 */
const MUSIC_TITLE_KEYWORD_RE =
  /(?:^|[^\p{L}\p{N}])(?:official\s+(?:music\s+)?video|official\s+audio|official\s+lyric\s+video|official\s+visualizer|official\s+mv|music\s+video|lyric\s+video|lyrics|remix|prod\.?(?:\s*by)?|feat\.?|ft\.?|slowed|nightcore|sped\s+up|speed\s+up|instrumental|acoustic\s+version|audio\s+only|официальный\s+клип|клип|текст\s+песни|ремикс)(?=$|[^\p{L}\p{N}])/iu;

/**
 * Clickbait/talk-show prefixes that should not be mistaken for "Artist - Track" on youtube-web.
 */
const NON_ARTIST_LEFT_PREFIX_RE =
  /^(?:how\s+|why\s+|what\s+|when\s+|where\s+|who\s+|top\s+\d+\s+|my\s+(?:day|morning|night|life|routine|trip|first)\b|a\s+day\s+in\b|day\s+in\b|\d+\s+(?:things|ways|reasons|tips|facts|people|youtubers|days|hours)\b)/i;

function hasArtistDashTrackPattern(title: string): boolean {
  const match = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (!match) return false;

  const left = match[1].trim();
  const right = match[2].trim();
  if (!left || !right) return false;
  if (left.length > 55 || right.length > 90) return false;
  if (!/[\p{L}\p{N}]/u.test(left) || !/[\p{L}\p{N}]/u.test(right)) return false;

  // Reject clickbait/question titles masquerading as "Left - Right"
  if (/[?!]/.test(left) || /\?/.test(right)) return false;
  if (NON_ARTIST_LEFT_PREFIX_RE.test(left)) return false;

  const leftWords = left.split(/\s+/).filter(Boolean);
  if (leftWords.length > 5) return false;

  return true;
}

function resolveCandidateChannel(candidate: MusicTrackCandidate): string {
  const parts: string[] = [];
  if (typeof candidate.channel === 'string' && candidate.channel.trim()) {
    parts.push(candidate.channel.trim());
  }
  if (typeof candidate.author === 'string' && candidate.author.trim()) {
    parts.push(candidate.author.trim());
  } else if (
    candidate.author &&
    typeof candidate.author === 'object' &&
    typeof candidate.author.name === 'string' &&
    candidate.author.name.trim()
  ) {
    parts.push(candidate.author.name.trim());
  }
  if (typeof candidate.artist === 'string' && candidate.artist.trim()) {
    parts.push(candidate.artist.trim());
  }
  return parts.join(' ').trim();
}

function resolveCandidateDuration(candidate: MusicTrackCandidate): number {
  const raw =
    candidate.duration !== undefined && candidate.duration !== null
      ? candidate.duration
      : candidate.seconds;
  if (raw === undefined || raw === null) return 0;
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : 0;
}

/**
 * Validates whether a candidate track from YouTube / YouTube Music is genuinely a music track.
 */
export function isLikelyMusicTrack(
  candidate: MusicTrackCandidate | null | undefined,
  options: MusicContentFilterOptions
): boolean {
  if (!candidate || typeof candidate !== 'object') return false;
  if (candidate.isLive === true || candidate.isUpcoming === true) return false;

  const title = String(candidate.title || '').replace(/\s+/g, ' ').trim();
  if (!title) return false;

  const channelCorpus = resolveCandidateChannel(candidate);
  const duration = resolveCandidateDuration(candidate);
  const { origin } = options;

  // 1. Strict duration bounds
  if (origin === 'youtube-web') {
    if (duration <= 0) return false;
    if (duration < MIN_MUSIC_DURATION_SEC || duration > MAX_YOUTUBE_WEB_DURATION_SEC) {
      return false;
    }
  } else if (origin === 'ytmusic-video') {
    if (duration <= 0) return false;
    if (duration < MIN_MUSIC_DURATION_SEC || duration > MAX_MUSIC_DURATION_SEC) {
      return false;
    }
  } else {
    // ytmusic-song: enforce 40..600s whenever duration is present
    if (duration > 0 && (duration < MIN_MUSIC_DURATION_SEC || duration > MAX_MUSIC_DURATION_SEC)) {
      return false;
    }
  }

  // 2. Non-music stop-list
  if (origin === 'ytmusic-song') {
    // Official YouTube Music songs: block only explicit podcasts, audiobooks, multi-hour mixes & viral shows
    if (SONG_HARD_NON_MUSIC_RE.test(title)) return false;
    if (channelCorpus && SONG_HARD_NON_MUSIC_RE.test(channelCorpus)) return false;
    return true;
  }

  // ytmusic-video & youtube-web: full strict non-music stop-list on both title and channel/artist
  if (STRICT_NON_MUSIC_STOP_RE.test(title)) return false;
  if (channelCorpus && STRICT_NON_MUSIC_STOP_RE.test(channelCorpus)) return false;

  // 3. Strict music marker requirement for regular YouTube web results (`yt-search`)
  if (origin === 'youtube-web') {
    const hasChannelMarker = Boolean(channelCorpus && MUSIC_CHANNEL_MARKER_RE.test(channelCorpus));
    const hasTitleKeyword = MUSIC_TITLE_KEYWORD_RE.test(title);
    const hasArtistDashTitle = hasArtistDashTrackPattern(title);
    if (!hasChannelMarker && !hasTitleKeyword && !hasArtistDashTitle) {
      return false;
    }
  }

  return true;
}

/**
 * Filters a list of candidate tracks, preserving only genuine music tracks for the given origin.
 */
export function filterMusicOnlyTracks<T extends MusicTrackCandidate>(
  tracks: readonly T[],
  options: MusicContentFilterOptions
): T[] {
  if (!Array.isArray(tracks) || tracks.length === 0) return [];
  return tracks.filter((track) => isLikelyMusicTrack(track, options));
}
