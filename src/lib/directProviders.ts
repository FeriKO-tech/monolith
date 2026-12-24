// MONOLITH — 24/7 Direct Browser Providers (Audius & LRCLIB Fallback when Home Node Offline)
'use client';

import type { TrackItem } from './store';
import { generateSyntheticWaveform } from './waveformUtils';
import { setActiveAudiusHost } from './streamNode';
import {
  estimateTrackRadarCoords,
  getRadarVectorProfile,
  isValidRadarTrack,
} from './sonicRadarEngine';

const DEFAULT_AUDIUS_HOSTS = [
  'https://discoveryprovider.audius.co',
  'https://discoveryprovider2.audius.co',
  'https://discoveryprovider3.audius.co',
];

let cachedAudiusHost: string | null = null;
let cachedHostExpiresAt = 0;

export async function getHealthyAudiusHost(): Promise<string> {
  if (cachedAudiusHost && Date.now() < cachedHostExpiresAt) {
    return cachedAudiusHost;
  }

  // Discover live gateway node from api.audius.co
  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 3500);
    const res = await fetch('https://api.audius.co', { signal: controller.signal });
    clearTimeout(t);
    if (res.ok) {
      const json = await res.json();
      if (Array.isArray(json?.data) && json.data.length > 0) {
        const picked = String(json.data[0]).replace(/\/+$/, '');
        cachedAudiusHost = picked;
        cachedHostExpiresAt = Date.now() + 5 * 60 * 1000;
        setActiveAudiusHost(picked);
        return picked;
      }
    }
  } catch {}

  for (const host of DEFAULT_AUDIUS_HOSTS) {
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(`${host}/v1/tracks/trending?limit=1&app_name=ECHOLITH`, {
        signal: controller.signal,
      });
      clearTimeout(t);
      if (res.ok) {
        cachedAudiusHost = host;
        cachedHostExpiresAt = Date.now() + 5 * 60 * 1000;
        setActiveAudiusHost(host);
        return host;
      }
    } catch {}
  }

  return DEFAULT_AUDIUS_HOSTS[0];
}

interface AudiusApiTrack {
  id: string | number;
  title?: string;
  duration?: number;
  genre?: string;
  bpm?: number;
  tags?: string;
  artwork?: {
    '150x150'?: string;
    '480x480'?: string;
    '1000x1000'?: string;
  };
  user?: {
    name?: string;
    handle?: string;
  };
}

interface AudiusListResponse {
  data?: AudiusApiTrack[];
}

interface LrclibDirectPayload {
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
  instrumental?: boolean;
}

function normalizeAudiusTrack(t: AudiusApiTrack, recommendReason?: string): TrackItem {
  const coverUrl =
    t.artwork?.['480x480'] ||
    t.artwork?.['1000x1000'] ||
    t.artwork?.['150x150'] ||
    undefined;
  const fallbacks = [
    t.artwork?.['1000x1000'],
    t.artwork?.['150x150'],
    t.artwork?.['480x480'],
  ].filter((u): u is string => Boolean(u) && u !== coverUrl);

  const artist = t.user?.name || t.user?.handle || 'Audius Creator';
  const duration = typeof t.duration === 'number' && t.duration > 0 ? Math.round(t.duration) : 0;
  const genre = t.genre || 'Electronic';
  const rawTags = t.tags
    ? String(t.tags)
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
        .slice(0, 3)
    : ['stream', 'audius'];

  return {
    id: `audius-${t.id}`,
    title: t.title || 'Untitled Stream',
    artist,
    album: `${genre} Single`,
    genre,
    bpm: typeof t.bpm === 'number' && Number.isFinite(t.bpm) && t.bpm > 0 ? Math.round(t.bpm) : 0,
    duration,
    mood: { x: 0, y: 0.1 },
    tags: rawTags,
    coverSeed: Math.abs(parseInt(String(t.id), 10)) || 42,
    coverUrl,
    coverFallbacks: fallbacks.length > 0 ? fallbacks : undefined,
    waveform: generateSyntheticWaveform(String(t.id), 100),
    // Keep canonical relative streamUrl so vault saves remain tunnel-agnostic
    streamUrl: `/api/music/stream?provider=audius&id=${t.id}`,
    source: 'audius',
    bitrate: '320 kbps',
    sampleRate: '48.0 kHz',
    recommendReason,
  };
}

export async function searchAudiusDirect(query?: string, limit = 20): Promise<TrackItem[]> {
  const host = await getHealthyAudiusHost();
  const endpoint = query?.trim()
    ? `${host}/v1/tracks/search?query=${encodeURIComponent(query.trim())}&app_name=ECHOLITH`
    : `${host}/v1/tracks/trending?app_name=ECHOLITH`;

  const res = await fetch(endpoint, { headers: { Accept: 'application/json' } });
  if (!res.ok) return [];
  const json = (await res.json()) as AudiusListResponse;
  if (!Array.isArray(json?.data)) return [];
  return json.data.slice(0, limit).map((t) => normalizeAudiusTrack(t));
}

export async function fetchAudiusRelatedDirect(
  artistOrGenre: string,
  excludeId?: string,
  limit = 14
): Promise<TrackItem[]> {
  const host = await getHealthyAudiusHost();
  const q = artistOrGenre.trim() || 'electronic';
  const res = await fetch(
    `${host}/v1/tracks/search?query=${encodeURIComponent(q)}&app_name=ECHOLITH`,
    { headers: { Accept: 'application/json' } }
  );
  if (!res.ok) return [];
  const json = (await res.json()) as AudiusListResponse;
  if (!Array.isArray(json?.data)) return [];

  const cleanExclude = (excludeId || '').replace(/^audius-/, '');
  return json.data
    .filter((t) => String(t.id) !== cleanExclude)
    .slice(0, limit)
    .map((t) => normalizeAudiusTrack(t, `Audius Radio • Similar to ${q}`));
}

export async function fetchAudiusForYouDirect(
  seeds: { artist?: string; genre?: string; title?: string }[],
  excludeIds: string[] = []
): Promise<TrackItem[]> {
  const host = await getHealthyAudiusHost();
  const selected = seeds.slice(0, 2);
  const buckets: TrackItem[][] = [];

  await Promise.all([
    ...selected.map(async (s) => {
      try {
        const q = s.genre || s.artist || 'electronic';
        const res = await fetch(
          `${host}/v1/tracks/search?query=${encodeURIComponent(q)}&app_name=ECHOLITH`
        );
        if (res.ok) {
          const json = (await res.json()) as AudiusListResponse;
          if (Array.isArray(json?.data)) {
            buckets.push(
              json.data
                .slice(0, 8)
                .map((t) => normalizeAudiusTrack(t, `Direct Cloud • ${q}`))
            );
          }
        }
      } catch {}
    }),
    (async () => {
      try {
        const res = await fetch(`${host}/v1/tracks/trending?app_name=ECHOLITH`);
        if (res.ok) {
          const json = (await res.json()) as AudiusListResponse;
          if (Array.isArray(json?.data)) {
            buckets.push(
              json.data
                .slice(0, 8)
                .map((t) => normalizeAudiusTrack(t, 'Decentralized Trending Wave'))
            );
          }
        }
      } catch {}
    })(),
  ]);

  const seen = new Set<string>(excludeIds);
  const interleaved: TrackItem[] = [];
  const maxLen = Math.max(...buckets.map((b) => b.length), 0);

  for (let i = 0; i < maxLen; i++) {
    for (const bucket of buckets) {
      const item = bucket[i];
      if (item && !seen.has(item.id)) {
        seen.add(item.id);
        interleaved.push(item);
      }
    }
  }

  return interleaved.slice(0, 20);
}

export async function fetchAudiusMoodDirect(
  x: number,
  y: number
): Promise<{ tracks: TrackItem[]; zoneKey: string }> {
  const vector = getRadarVectorProfile(x, y);
  const rawTracks = (await searchAudiusDirect(vector.ytKeywords, 18)).filter(isValidRadarTrack);
  const mappedTracks = rawTracks.slice(0, 14).map((t, idx, arr) => ({
    ...t,
    mood: estimateTrackRadarCoords(t, vector.x, vector.y, idx, arr.length),
    recommendReason: `Sonic Radar · ${vector.quadrant}`,
  }));

  return { tracks: mappedTracks, zoneKey: vector.zoneKey };
}

/* ========================================================================= */
/*                           LRCLIB Direct Browser                           */
/* ========================================================================= */

function cleanLyricsQuery(str: string): string {
  return str
    .replace(
      /\s*[\(\[](?:official\s*(?:music\s*)?video|audio|lyrics?|visualizer|hd|4k|mv|remastered)[\)\]]/gi,
      ''
    )
    .replace(/\s*(?:feat\.|ft\.).*$/i, '')
    .trim();
}

function parseLrc(lrcText: string): { time: number; text: string }[] {
  const lines = lrcText.split(/\r?\n/);
  const result: { time: number; text: string }[] = [];
  const regex = /^\[(\d{1,2}):(\d{2}(?:\.\d{1,3})?)\]\s*(.*)$/;

  for (const line of lines) {
    const match = line.match(regex);
    if (match) {
      const minutes = parseInt(match[1], 10);
      const seconds = parseFloat(match[2]);
      const time = Math.round((minutes * 60 + seconds) * 100) / 100;
      const text = match[3].trim();
      if (text.length > 0) result.push({ time, text });
    }
  }
  return result.sort((a, b) => a.time - b.time);
}

export async function fetchLyricsDirect(
  rawTitle: string,
  rawArtist: string,
  duration?: number
): Promise<{
  success: boolean;
  syncedLyrics: { time: number; text: string }[] | null;
  plainLyrics: string | null;
  instrumental: boolean;
}> {
  const cleanTitle = cleanLyricsQuery(rawTitle);
  const cleanArtist = cleanLyricsQuery(rawArtist);

  try {
    let data: LrclibDirectPayload | null = null;
    let getUrl = `https://lrclib.net/api/get?track_name=${encodeURIComponent(
      cleanTitle
    )}&artist_name=${encodeURIComponent(cleanArtist)}`;
    if (duration && duration > 0) {
      getUrl += `&duration=${Math.round(duration)}`;
    }

    const res = await fetch(getUrl);
    if (res.ok) {
      data = (await res.json()) as LrclibDirectPayload;
    } else {
      const searchUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(
        `${cleanArtist} ${cleanTitle}`.trim()
      )}`;
      const sRes = await fetch(searchUrl);
      if (sRes.ok) {
        const list: unknown = await sRes.json();
        if (Array.isArray(list) && list.length > 0) data = list[0] as LrclibDirectPayload;
      }
    }

    if (!data) {
      return { success: false, syncedLyrics: null, plainLyrics: null, instrumental: false };
    }

    return {
      success: true,
      syncedLyrics: data.syncedLyrics ? parseLrc(data.syncedLyrics) : null,
      plainLyrics: data.plainLyrics || null,
      instrumental: Boolean(data.instrumental),
    };
  } catch {
    return { success: false, syncedLyrics: null, plainLyrics: null, instrumental: false };
  }
}
