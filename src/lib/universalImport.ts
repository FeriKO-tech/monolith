// MONOLITH — Universal Playlist Track List Parser (CSV: Apple Music, Yandex Music, Exportify, TuneMyMusic, Soundiiz + Plain Text)
'use client';

export interface UniversalParsedTrack {
  title: string;
  artist: string;
  durationSec?: number;
}

const MAX_IMPORT_TRACKS = 500;

const TITLE_HEADER_NAMES = new Set([
  'track name',
  'track',
  'title',
  'track title',
  'song',
  'song name',
  'song title',
  'name',
  'название',
  'название трека',
  'трек',
  'песня',
  'композиция',
  'назва',
  'назва треку',
]);

const ARTIST_HEADER_NAMES = new Set([
  'artist name',
  'artist name(s)',
  'artist names',
  'artist',
  'artists',
  'performer',
  'author',
  'исполнитель',
  'исполнители',
  'артист',
  'автор',
  'виконавець',
  'виконавці',
]);

const DURATION_HEADER_NAMES = new Set([
  'duration',
  'duration (ms)',
  'track duration (ms)',
  'duration_ms',
  'duration ms',
  'length',
  'time',
  'длительность',
  'тривалість',
]);

function parseCsvRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) rows.push(row);
  return rows;
}

function parseDurationToSeconds(raw: string | undefined, isMsHint: boolean): number | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim();
  if (!cleaned) return undefined;

  const mmss = cleaned.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (mmss) {
    if (mmss[3] !== undefined) {
      return parseInt(mmss[1], 10) * 3600 + parseInt(mmss[2], 10) * 60 + parseInt(mmss[3], 10);
    }
    return parseInt(mmss[1], 10) * 60 + parseInt(mmss[2], 10);
  }

  const num = Number(cleaned.replace(/[^\d.]/g, ''));
  if (!Number.isFinite(num) || num <= 0) return undefined;
  if (isMsHint || num > 10000) return Math.round(num / 1000);
  return Math.round(num);
}

function tryParseCsv(cleanedText: string): UniversalParsedTrack[] | null {
  const firstNonEmptyLine =
    cleanedText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) || '';

  if (!firstNonEmptyLine) return null;

  const delimiters = [',', ';', '\t'];
  for (const delim of delimiters) {
    if (!firstNonEmptyLine.includes(delim)) continue;
    const headerRow = parseCsvRows(firstNonEmptyLine, delim)[0];
    if (!headerRow || headerRow.length < 2) continue;

    const normHeaders = headerRow.map((h) => h.replace(/^"+|"+$/g, '').trim().toLowerCase());
    const titleIdx = normHeaders.findIndex((h) => TITLE_HEADER_NAMES.has(h));
    const artistIdx = normHeaders.findIndex((h) => ARTIST_HEADER_NAMES.has(h));
    if (titleIdx === -1 || artistIdx === -1) continue;

    const durIdx = normHeaders.findIndex((h) => DURATION_HEADER_NAMES.has(h));
    const isMsHint = durIdx !== -1 && normHeaders[durIdx].includes('ms');

    const rows = parseCsvRows(cleanedText, delim);
    const tracks: UniversalParsedTrack[] = [];
    for (let i = 1; i < rows.length && tracks.length < MAX_IMPORT_TRACKS; i++) {
      const cols = rows[i];
      const title = (cols[titleIdx] || '').trim();
      const artist = (cols[artistIdx] || '').replace(/;/g, ', ').trim();
      if (!title || !artist) continue;
      const durationSec = durIdx !== -1 ? parseDurationToSeconds(cols[durIdx], isMsHint) : undefined;
      tracks.push({
        title,
        artist,
        ...(durationSec && durationSec > 0 ? { durationSec } : {}),
      });
    }
    return tracks;
  }

  return null;
}

function parsePlainTextLines(cleanedText: string): UniversalParsedTrack[] {
  const lines = cleanedText.split(/\r?\n/);
  const tracks: UniversalParsedTrack[] = [];

  for (const rawLine of lines) {
    if (tracks.length >= MAX_IMPORT_TRACKS) break;
    let line = rawLine.trim();
    if (!line) continue;

    // Strip leading track numbers (e.g., "1. ", "01) ", "#12 ", "[03] ")
    line = line
      .replace(/^(?:\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s*[-–—|]?\s*)/, '')
      .replace(/^(?:#?\d{1,4}[.)\]]\s+|[-•*]\s+)/, '')
      .trim();

    if (!line || line.length < 3) continue;

    // Strip trailing duration like "(3:45)" or "[03:45]" or " 3:45"
    line = line.replace(/\s*(?:[\(\[]\d{1,2}:\d{2}[\)\]]|\s+\d{1,2}:\d{2})$/, '').trim();

    // Split Artist and Title using common separators
    const sepMatch =
      line.match(/^(.+?)\s+[—–-]\s+(.+)$/) ||
      line.match(/^(.+?)\t+(.+)$/) ||
      line.match(/^(.+?)[—–](.+)$/);

    if (sepMatch) {
      const artist = sepMatch[1].trim();
      const title = sepMatch[2].trim();
      if (artist && title) {
        tracks.push({ artist, title });
        continue;
      }
    }

    // Fallback: hyphen without spaces if clearly two sides
    const tightHyphen = line.match(/^([^-\n]{2,60})-([^-\n]{2,100})$/);
    if (tightHyphen) {
      const artist = tightHyphen[1].trim();
      const title = tightHyphen[2].trim();
      if (artist && title) {
        tracks.push({ artist, title });
      }
    }
  }

  return tracks;
}

export function parseUniversalTrackList(rawText: string): UniversalParsedTrack[] {
  if (!rawText || typeof rawText !== 'string') return [];
  const cleaned = rawText.replace(/^\uFEFF/, '').trim();
  if (!cleaned) return [];

  const csvResult = tryParseCsv(cleaned);
  if (csvResult && csvResult.length > 0) {
    return csvResult;
  }

  return parsePlainTextLines(cleaned);
}
