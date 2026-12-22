import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';


function cleanQueryString(str: string): string {
  return str
    .replace(/\s*[\(\[](?:official\s*(?:music\s*)?video|audio|lyrics?|visualizer|hd|4k|mv|remastered)[\)\]]/gi, '')
    .replace(/\s*(?:feat\.|ft\.).*$/i, '')
    .trim();
}

interface SyncedLine {
  time: number;
  text: string;
}

function parseLrc(lrcText: string): SyncedLine[] {
  const lines = lrcText.split(/\r?\n/);
  const result: SyncedLine[] = [];
  const regex = /^\[(\d{1,2}):(\d{2}(?:\.\d{1,3})?)\]\s*(.*)$/;

  for (const line of lines) {
    const match = line.match(regex);
    if (match) {
      const minutes = parseInt(match[1], 10);
      const seconds = parseFloat(match[2]);
      const time = Math.round((minutes * 60 + seconds) * 100) / 100;
      const text = match[3].trim();
      if (text.length > 0) {
        result.push({ time, text });
      }
    }
  }

  return result.sort((a, b) => a.time - b.time);
}

interface LrclibApiItem {
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
  instrumental?: boolean;
  trackName?: string;
  artistName?: string;
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  const blocked = guardApiRequest(req, 'lyrics', RATE_LIMITS.lyrics);
  if (blocked) return blocked;

  const { searchParams } = new URL(req.url);
  const rawTitle = searchParams.get('title') || '';
  const rawArtist = searchParams.get('artist') || '';
  const durationStr = searchParams.get('duration');
  const duration = durationStr ? parseFloat(durationStr) : 0;

  if (!rawTitle && !rawArtist) {
    return corsJson({ error: 'Missing title or artist' }, { status: 400 }, req);
  }

  const cleanTitle = cleanQueryString(rawTitle);
  const cleanArtist = cleanQueryString(rawArtist);

  const headers = {
    'User-Agent': 'MONOLITH-Music-Player/2.0 (https://github.com/monolith-player)',
  };

  try {
    let data: LrclibApiItem | null = null;

    // 1. Try exact match query
    let getUrl = `https://lrclib.net/api/get?track_name=${encodeURIComponent(cleanTitle)}&artist_name=${encodeURIComponent(cleanArtist)}`;
    if (duration > 0) {
      getUrl += `&duration=${Math.round(duration)}`;
    }

    const res = await fetch(getUrl, {
      headers,
      signal: AbortSignal.timeout(7000),
      next: { revalidate: 3600 },
    });
    if (res.ok) {
      data = (await res.json()) as LrclibApiItem;
    } else {
      // 2. Fallback to search query
      const searchUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(`${cleanArtist} ${cleanTitle}`.trim())}`;
      const searchRes = await fetch(searchUrl, {
        headers,
        signal: AbortSignal.timeout(7000),
        next: { revalidate: 3600 },
      });
      if (searchRes.ok) {
        const searchList: unknown = await searchRes.json();
        if (Array.isArray(searchList) && searchList.length > 0) {
          data = searchList[0] as LrclibApiItem;
        }
      }
    }

    if (!data) {
      return corsJson(
        {
          success: false,
          syncedLyrics: null,
          plainLyrics: null,
          instrumental: false,
        },
        undefined,
        req
      );
    }

    const syncedLyrics = data.syncedLyrics ? parseLrc(data.syncedLyrics) : null;
    const plainLyrics = data.plainLyrics || null;
    const instrumental = Boolean(data.instrumental);

    return corsJson(
      {
        success: true,
        syncedLyrics,
        plainLyrics,
        instrumental,
        trackName: data.trackName,
        artistName: data.artistName,
      },
      undefined,
      req
    );
  } catch (err: unknown) {
    console.error('LRCLIB fetch error:', err);
    return corsJson(
      {
        success: false,
        error: 'Lyrics service error',
        syncedLyrics: null,
        plainLyrics: null,
      },
      undefined,
      req
    );
  }
}
