// ECHOLITH - Pure YouTube / Innertube Artist & Title Metadata Extractor
import { asRecord } from '../../typeGuards';

const GENERIC_ARTIST_RE =
  /^(?:shared\s*track|youtube\s*(?:audio|artist|creator|music)?|unknown(?:\s*artist)?|various(?:\s*artists)?|topic|music|audio)$/i;

const NON_ARTIST_RUN_RE =
  /^(?:song|video|track|audio|single|album|ep|playlist|podcast|episode|live|explicit|lyrics?|official|music\s*video|official\s*(?:video|audio|music\s*video)|[•·|,\-\u2013\u2014]+|\d{1,2}:[0-5]\d(?::[0-5]\d)?|\d{4}|\d+(?:[.,]\d+)?\s*[kmb]?\s*(?:views?|plays?|listens?|subscribers?|songs?|tracks?))$/i;

const NON_ARTIST_TITLE_PREFIX_RE =
  /^(?:official(?:\s+(?:music\s+)?(?:video|audio|lyric\s+video|visualizer))?|lyrics?|audio|full\s+album|hd|4k|hq|live|mv|mix|remix|slowed|nightcore|sped\s+up|episode|ep\.?\s*\d+|track\s*\d+|\d{1,3})$/i;

const NON_TITLE_SUFFIX_RE =
  /^(?:official(?:\s+(?:music\s+)?(?:video|audio|lyric\s+video|visualizer))?|lyrics?|audio|topic|vevo|hd|4k)$/i;

export interface ExtractedArtistRef {
  name: string;
  id?: string;
}

export interface ExtractedArtistResult {
  artist: string;
  title: string;
  artistRefs: ExtractedArtistRef[];
}

function readNodeText(val: unknown): string {
  if (!val) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'object') {
    const rec = asRecord(val);
    if (!rec) return '';
    if (typeof rec.text === 'string' && rec.text.trim()) return rec.text.trim();
    if (typeof rec.name === 'string' && rec.name.trim()) return rec.name.trim();
    if (Array.isArray(rec.runs)) {
      const joined = rec.runs
        .map((r) => (typeof asRecord(r)?.text === 'string' ? String(asRecord(r)!.text) : ''))
        .join('')
        .trim();
      if (joined) return joined;
    }
    const obj = val as { toString?: () => string };
    if (typeof obj.toString === 'function') {
      const s = obj.toString().trim();
      if (s && s !== '[object Object]' && s !== 'undefined') return s;
    }
  }
  return '';
}

export function isGenericYoutubeArtist(raw?: string | null): boolean {
  const cleaned = (raw || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return !cleaned || GENERIC_ARTIST_RE.test(cleaned);
}

/**
 * Normalizes an artist name and returns empty string (NOT a placeholder) when empty or generic,
 * so fallback chains with `||` never get short-circuited by "YouTube Artist".
 */
export function sanitizeRealArtistName(raw?: string | null): string {
  const cleaned = (raw || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || GENERIC_ARTIST_RE.test(cleaned)) return '';
  return cleaned;
}

/**
 * Extracts `{ artist, title }` from titles formatted like "Artist - Song Title".
 * Returns null if the prefix looks like a label/tag ("Official Video", "Track 01", etc.).
 */
export function extractArtistFromTitlePrefix(
  rawTitle?: string | null
): { artist: string; title: string } | null {
  const clean = (rawTitle || '').replace(/\s+/g, ' ').trim();
  if (!clean) return null;

  const match = clean.match(/^(.{2,70}?)\s+[-\u2013\u2014|]\s+(.{2,180})$/);
  if (!match) return null;

  const left = sanitizeRealArtistName(match[1]);
  const right = match[2].replace(/\s+/g, ' ').trim();
  if (!left || left.length < 2 || !right || right.length < 2) return null;
  if (NON_ARTIST_TITLE_PREFIX_RE.test(left)) return null;
  if (NON_TITLE_SUFFIX_RE.test(right)) return null;
  if (/^\d{1,2}:[0-5]\d/.test(left)) return null;

  return { artist: left, title: right };
}

function readValidChannelId(node: Record<string, unknown> | null): string | undefined {
  if (!node) return undefined;
  const endpoint = asRecord(node.endpoint);
  const payload = asRecord(endpoint?.payload);
  const navEndpoint = asRecord(node.navigationEndpoint);
  const browseEndpoint = asRecord(navEndpoint?.browseEndpoint);
  const rawCandidates = [
    node.channel_id,
    node.channelId,
    payload?.browseId,
    browseEndpoint?.browseId,
    node.id,
  ];
  for (const cand of rawCandidates) {
    if (typeof cand === 'string') {
      const trimmed = cand.trim();
      if (/^(?:UC|FE)[A-Za-z0-9_-]{6,60}$/.test(trimmed)) {
        return trimmed;
      }
    }
  }
  return undefined;
}

function extractArtistNamesFromTextOrRuns(raw: unknown): ExtractedArtistRef[] {
  if (!raw) return [];
  const rec = asRecord(raw);
  const refs: ExtractedArtistRef[] = [];
  const seen = new Set<string>();

  const pushCandidate = (rawText: string, id?: string) => {
    const clean = sanitizeRealArtistName(rawText);
    if (!clean || NON_ARTIST_RUN_RE.test(clean)) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ name: clean, ...(id ? { id } : {}) });
  };

  if (rec && Array.isArray(rec.runs)) {
    // First pass: runs that carry an explicit artist/channel browseId (most reliable in YTMusic)
    for (const rawRun of rec.runs) {
      const run = asRecord(rawRun);
      if (!run) continue;
      const text = typeof run.text === 'string' ? run.text.trim() : '';
      if (!text || NON_ARTIST_RUN_RE.test(text)) continue;
      const chanId = readValidChannelId(run);
      if (chanId) {
        pushCandidate(text, chanId);
      }
    }
    if (refs.length > 0) return refs;

    // Second pass: runs before the first bullet separator or first non-metadata run
    for (const rawRun of rec.runs) {
      const run = asRecord(rawRun);
      if (!run) continue;
      const text = typeof run.text === 'string' ? run.text.trim() : '';
      if (!text) continue;
      if (/^[•·]$/.test(text)) {
        if (refs.length > 0) break;
        continue;
      }
      if (/^(?:,|&|feat\.?|ft\.?|x)$/i.test(text)) continue;
      if (NON_ARTIST_RUN_RE.test(text)) continue;
      pushCandidate(text, readValidChannelId(run));
    }
    if (refs.length > 0) return refs;
  }

  const fullText = readNodeText(raw);
  if (!fullText) return [];

  // Split bullet-delimited metadata strings like "Song • Artist Name • Album • 3:42"
  const segments = fullText
    .split(/\s*[•·]\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const seg of segments) {
    if (NON_ARTIST_RUN_RE.test(seg)) continue;
    pushCandidate(seg);
    if (refs.length > 0) break;
  }

  return refs;
}

function extractFromArtistArray(rawArr: unknown): ExtractedArtistRef[] {
  if (!Array.isArray(rawArr) || rawArr.length === 0) return [];
  const refs: ExtractedArtistRef[] = [];
  const seen = new Set<string>();

  for (const entry of rawArr) {
    const rec = asRecord(entry);
    const name = sanitizeRealArtistName(readNodeText(rec ? rec.name ?? rec.text ?? entry : entry));
    if (!name || NON_ARTIST_RUN_RE.test(name)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const id = readValidChannelId(rec);
    refs.push({ name, ...(id ? { id } : {}) });
  }

  return refs;
}

/**
 * Extracts real artist names from any YouTube / YouTube Music Innertube item
 * (`artists`, `authors`, `author.name`, `ownerText`, `longBylineText`, `shortBylineText`,
 * `subtitle`, `flex_columns`, fallback artist, or "Artist - Title" prefix) before falling back.
 */
export function extractInnertubeArtistInfo(
  rawItem: unknown,
  rawTitle?: string | null,
  fallbackArtist?: string | null,
  fallbackPlaceholder = 'YouTube Artist'
): ExtractedArtistResult {
  const cleanTitle = (rawTitle || '').replace(/\s+/g, ' ').trim();
  const item = asRecord(rawItem);

  if (item) {
    // 1. Explicit artists / authors arrays
    const arrayRefs =
      extractFromArtistArray(item.artists).length > 0
        ? extractFromArtistArray(item.artists)
        : extractFromArtistArray(item.authors);
    if (arrayRefs.length > 0) {
      return {
        artist: arrayRefs.map((r) => r.name).join(', '),
        title: cleanTitle,
        artistRefs: arrayRefs,
      };
    }

    // 2. Direct author / channel fields (handles `{ name }`, `{ text }`, or plain string)
    const authorRec = asRecord(item.author);
    const channelRec = asRecord(item.channel);
    const directCandidates: Array<{ text: string; id?: string }> = [
      { text: readNodeText(authorRec?.name ?? item.author), id: readValidChannelId(authorRec) },
      { text: readNodeText(channelRec?.name ?? item.channel), id: readValidChannelId(channelRec) },
    ];
    for (const cand of directCandidates) {
      const clean = sanitizeRealArtistName(cand.text);
      if (clean && !NON_ARTIST_RUN_RE.test(clean)) {
        return {
          artist: clean,
          title: cleanTitle,
          artistRefs: [{ name: clean, ...(cand.id ? { id: cand.id } : {}) }],
        };
      }
    }

    // 3. Innertube byline / owner / subtitle metadata fields
    const bylineFields = [
      item.owner_text,
      item.ownerText,
      item.long_byline_text,
      item.longBylineText,
      item.short_byline_text,
      item.shortBylineText,
      item.subtitle,
      item.second_subtitle,
    ];
    for (const field of bylineFields) {
      const refs = extractArtistNamesFromTextOrRuns(field);
      if (refs.length > 0) {
        return {
          artist: refs.map((r) => r.name).join(', '),
          title: cleanTitle,
          artistRefs: refs,
        };
      }
    }

    // 4. YouTube Music flex_columns[1] (standard artist/album/duration column)
    if (Array.isArray(item.flex_columns) && item.flex_columns.length > 1) {
      const secondCol = asRecord(item.flex_columns[1]);
      const colRefs = extractArtistNamesFromTextOrRuns(secondCol?.title ?? secondCol?.text ?? secondCol);
      if (colRefs.length > 0) {
        return {
          artist: colRefs.map((r) => r.name).join(', '),
          title: cleanTitle,
          artistRefs: colRefs,
        };
      }
    }
  }

  // 5. Explicit non-generic fallback artist (e.g. ArtistView or AlbumView context)
  const cleanFallback = sanitizeRealArtistName(fallbackArtist);
  if (cleanFallback) {
    return {
      artist: cleanFallback,
      title: cleanTitle,
      artistRefs: [{ name: cleanFallback }],
    };
  }

  // 6. Parse "Artist - Track" from title before giving up
  const split = extractArtistFromTitlePrefix(cleanTitle);
  if (split) {
    return {
      artist: split.artist,
      title: split.title,
      artistRefs: [{ name: split.artist }],
    };
  }

  return {
    artist: fallbackPlaceholder,
    title: cleanTitle,
    artistRefs: [],
  };
}
