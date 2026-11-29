// MONOLITH — 24/7 Direct Browser Providers (Audius & LRCLIB Fallback when Home Node Offline)
'use client';

import type { TrackItem } from './store';
import { generateSyntheticWaveform } from './waveformUtils';
import { setActiveAudiusHost } from './streamNode';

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
      const res = await fetch(`${host}/v1/tracks/trending?limit=1&app_name=MONOLITH`, {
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

function normalizeAudiusTrack(t: any, recommendReason?: string): TrackItem {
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
    tags: rawTags as any,
    coverSeed: Math.abs(parseInt(t.id, 10)) || 42,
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
    ? `${host}/v1/tracks/search?query=${encodeURIComponent(query.trim())}&app_name=MONOLITH`
    : `${host}/v1/tracks/trending?app_name=MONOLITH`;

  const res = await fetch(endpoint, { headers: { Accept: 'application/json' } });
  if (!res.ok) return [];
  const json = await res.json();
  if (!Array.isArray(json?.data)) return [];
  return json.data.slice(0, limit).map((t: any) => normalizeAudiusTrack(t));
}

export async function fetchAudiusRelatedDirect(
  artistOrGenre: string,
  excludeId?: string,
  limit = 14
): Promise<TrackItem[]> {
  const host = await getHealthyAudiusHost();
  const q = artistOrGenre.trim() || 'electronic';
  const res = await fetch(
    `${host}/v1/tracks/search?query=${encodeURIComponent(q)}&app_name=MONOLITH`,
    { headers: { Accept: 'application/json' } }
  );
  if (!res.ok) return [];
  const json = await res.json();
  if (!Array.isArray(json?.data)) return [];

  const cleanExclude = (excludeId || '').replace(/^audius-/, '');
  return json.data
    .filter((t: any) => String(t.id) !== cleanExclude)
    .slice(0, limit)
    .map((t: any) => normalizeAudiusTrack(t, `Audius Radio • Similar to ${q}`));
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
          `${host}/v1/tracks/search?query=${encodeURIComponent(q)}&app_name=MONOLITH`
        );
        if (res.ok) {
          const json = await res.json();
          if (Array.isArray(json?.data)) {
            buckets.push(
              json.data
                .slice(0, 8)
                .map((t: any) => normalizeAudiusTrack(t, `Direct Cloud • ${q}`))
            );
          }
        }
      } catch {}
    }),
    (async () => {
      try {
        const res = await fetch(`${host}/v1/tracks/trending?app_name=MONOLITH`);
        if (res.ok) {
          const json = await res.json();
          if (Array.isArray(json?.data)) {
            buckets.push(
              json.data
                .slice(0, 8)
                .map((t: any) => normalizeAudiusTrack(t, 'Decentralized Trending Wave'))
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
): Promise<{ tracks: TrackItem[]; moodLabel: string }> {
  let keywords = 'electronic synthwave';
  let moodLabel = 'Melodic Cybernetic';

  if (x > 0.25 && y < -0.2) {
    keywords = 'phonk dark bass trap';
    moodLabel = 'High Intensity / Dark';
  } else if (x < -0.25 && y < -0.2) {
    keywords = 'dark ambient drone';
    moodLabel = 'Calm / Melancholic Noir';
  } else if (x < -0.25 && y > 0.2) {
    keywords = 'lofi chill ambient';
    moodLabel = 'Ambient / Euphoric Dream';
  } else if (x > 0.25 && y > 0.2) {
    keywords = 'drum and bass synthwave';
    moodLabel = 'High Intensity / Bright Outrun';
  } else if (x > 0.3) {
    keywords = 'techno electro bass';
    moodLabel = 'Intense Electronic';
  } else if (x < -0.3) {
    keywords = 'ambient chillout';
    moodLabel = 'Deep Ambient Space';
  }

  const rawTracks = await searchAudiusDirect(keywords, 14);
  const mappedTracks = rawTracks.map((t, idx) => {
    const scatterX = Math.sin(idx * 1.7) * 0.18;
    const scatterY = Math.cos(idx * 2.3) * 0.18;
    const finalX = Math.max(-1, Math.min(1, x + scatterX));
    const finalY = Math.max(-1, Math.min(1, y + scatterY));

    return {
      ...t,
      mood: { x: Number(finalX.toFixed(3)), y: Number(finalY.toFixed(3)) },
      album: `Radar: ${moodLabel}`,
      recommendReason: `Direct Audius Radar • ${Math.round(((finalX + 1) / 2) * 100)}% Intensity`,
    };
  });

  return { tracks: mappedTracks, moodLabel };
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
    let data: any = null;
    let getUrl = `https://lrclib.net/api/get?track_name=${encodeURIComponent(
      cleanTitle
    )}&artist_name=${encodeURIComponent(cleanArtist)}`;
    if (duration && duration > 0) {
      getUrl += `&duration=${Math.round(duration)}`;
    }

    const res = await fetch(getUrl);
    if (res.ok) {
      data = await res.json();
    } else {
      const searchUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(
        `${cleanArtist} ${cleanTitle}`.trim()
      )}`;
      const sRes = await fetch(searchUrl);
      if (sRes.ok) {
        const list = await sRes.json();
        if (Array.isArray(list) && list.length > 0) data = list[0];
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
