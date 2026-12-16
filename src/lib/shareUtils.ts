// MONOLITH — Track & Playlist Share Links (Firestore Shared Snapshot + #share Hash Fallback)
'use client';

import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { db, isFirebaseConfigured } from './firebase';
import { generateSyntheticWaveform } from './waveformUtils';
import { getStreamNodeSnapshot } from './streamNode';
import type { TrackItem, MoodTag } from './store';

function getPublicOgNodeOrigin(): string | null {
  try {
    const snap = getStreamNodeSnapshot();
    const url = (snap.activeUrl || snap.firestoreUrl || '').trim().replace(/\/+$/, '');
    if (url.startsWith('https://') && !url.includes('localhost') && !url.includes('127.0.0.1')) {
      return url;
    }
  } catch {}
  return null;
}

export interface SharedPlaylistSnapshot {
  v: 1;
  name: string;
  sharedAt: number;
  tracks: {
    id: string;
    title: string;
    artist: string;
    album: string;
    genre: string;
    duration: number;
    coverUrl?: string;
    source?: 'audius' | 'youtube' | 'soundcloud' | 'local';
    streamUrl?: string;
  }[];
}

function encodeBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBase64Url(token: string): string | null {
  try {
    const norm = token.replace(/-/g, '+').replace(/_/g, '/');
    const padded = norm + '='.repeat((4 - (norm.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

function hashSeed(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h << 5) - h + str.charCodeAt(i);
    h |= 0;
  }
  return Math.abs(h) || 42;
}

export function hydrateSnapshotTracks(snapshot: SharedPlaylistSnapshot): TrackItem[] {
  return (snapshot.tracks || [])
    .filter((t) => Boolean(t?.id && t?.title))
    .map((t) => {
      const rawId = t.id.replace(/^(yt-|audius-|sc-)/, '');
      const inferredSource =
        t.source ||
        (t.id.startsWith('yt-')
          ? 'youtube'
          : t.id.startsWith('sc-')
          ? 'soundcloud'
          : t.id.startsWith('audius-')
          ? 'audius'
          : 'youtube');
      const coverUrl =
        t.coverUrl ||
        (inferredSource === 'youtube'
          ? `https://i.ytimg.com/vi/${rawId}/hqdefault.jpg`
          : undefined);

      return {
        id: t.id,
        title: t.title,
        artist: t.artist || 'Creator',
        album: t.album || snapshot.name,
        genre: t.genre || 'Shared Mix',
        bpm: 0,
        duration: Number(t.duration) > 0 ? Math.round(Number(t.duration)) : 0,
        mood: { x: 0.1, y: 0.1 },
        tags: ['shared'] as unknown as MoodTag[],
        coverSeed: hashSeed(t.id),
        coverUrl,
        coverFallbacks:
          inferredSource === 'youtube'
            ? [
                `https://i.ytimg.com/vi/${rawId}/hqdefault.jpg`,
                `https://i.ytimg.com/vi/${rawId}/mqdefault.jpg`,
              ]
            : undefined,
        waveform: generateSyntheticWaveform(t.id, 100),
        streamUrl:
          t.streamUrl ||
          `/api/music/stream?provider=${inferredSource}&id=${encodeURIComponent(rawId)}`,
        source: inferredSource,
        bitrate:
          inferredSource === 'audius'
            ? '320 kbps'
            : inferredSource === 'soundcloud'
            ? '128-256 kbps SC'
            : '256 kbps',
        sampleRate: '48.0 kHz',
      };
    });
}

/**
 * Build a shareable URL for a single track.
 */
export function buildTrackShareUrl(track: TrackItem): string {
  if (typeof window === 'undefined') return '';
  const base = `${window.location.origin}${window.location.pathname}`;
  const cleanYt = track.id.startsWith('yt-')
    ? track.id.slice(3)
    : /^[a-zA-Z0-9_-]{11}$/.test(track.id)
    ? track.id
    : null;
  const paramVal = cleanYt || track.id;

  const ogOrigin = getPublicOgNodeOrigin();
  if (ogOrigin) {
    const qs = new URLSearchParams({ type: 'track', id: paramVal });
    if (track.title) qs.set('t', track.title.slice(0, 100));
    if (track.artist) qs.set('a', track.artist.slice(0, 80));
    return `${ogOrigin}/api/share/og?${qs.toString()}`;
  }

  return `${base}?track=${encodeURIComponent(paramVal)}`;
}

/**
 * Create a compact playlist share link.
 * Attempts Firestore sharedPlaylists/{shareId}; always supports zero-rules #share= hash fallback.
 */
export async function createPlaylistShareLink(playlist: {
  id: string;
  name: string;
  tracks: TrackItem[];
}): Promise<{ url: string; mode: 'firestore' | 'hash' }> {
  const base =
    typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}`
      : '';

  const snapshot: SharedPlaylistSnapshot = {
    v: 1,
    name: playlist.name || 'Shared Playlist',
    sharedAt: Date.now(),
    tracks: playlist.tracks.slice(0, 60).map((t) => ({
      id: t.id,
      title: t.title,
      artist: t.artist,
      album: t.album,
      genre: t.genre,
      duration: t.duration,
      coverUrl: t.coverUrl,
      source:
        t.source === 'audius' || t.source === 'youtube' || t.source === 'soundcloud'
          ? t.source
          : t.id.startsWith('sc-')
          ? 'soundcloud'
          : 'youtube',
      streamUrl: t.streamUrl,
    })),
  };

  const hashPayload = encodeBase64Url(JSON.stringify(snapshot));

  if (isFirebaseConfigured && db) {
    try {
      const shareId = `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const shareRef = doc(db, 'sharedPlaylists', shareId);
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Firestore share timeout')), 3000)
      );
      await Promise.race([
        setDoc(shareRef, {
          ...snapshot,
          updatedAt: serverTimestamp(),
        }),
        timeoutPromise,
      ]);
      const ogOrigin = getPublicOgNodeOrigin();
      if (ogOrigin) {
        const qs = new URLSearchParams({ type: 'playlist', id: shareId });
        if (snapshot.name) qs.set('t', snapshot.name.slice(0, 100));
        const firstCover = snapshot.tracks.find((tr) => tr.coverUrl)?.coverUrl;
        if (firstCover && firstCover.startsWith('https://')) {
          qs.set('c', firstCover);
        }
        return {
          url: `${ogOrigin}/api/share/og?${qs.toString()}`,
          mode: 'firestore',
        };
      }
      return {
        url: `${base}?playlist=${encodeURIComponent(shareId)}`,
        mode: 'firestore',
      };
    } catch {
      // Firestore rules or offline guard triggered — seamlessly fall back to self-contained hash link
    }
  }

  return {
    url: `${base}#share=${hashPayload}`,
    mode: 'hash',
  };
}

export function decodeSharedPlaylistHash(hashStr: string): SharedPlaylistSnapshot | null {
  const match = (hashStr || '').match(/share=([A-Za-z0-9_-]+)/);
  if (!match?.[1]) return null;
  const decoded = decodeBase64Url(match[1]);
  if (!decoded) return null;
  try {
    const parsed = JSON.parse(decoded);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.tracks)) {
      return null;
    }
    return parsed as SharedPlaylistSnapshot;
  } catch {
    return null;
  }
}

export async function loadSharedPlaylistFromParams(
  search: string,
  hash: string
): Promise<SharedPlaylistSnapshot | null> {
  const fromHash = decodeSharedPlaylistHash(hash);
  if (fromHash) return fromHash;

  const sp = new URLSearchParams(search || '');
  const shareId = sp.get('playlist')?.trim();
  if (shareId && isFirebaseConfigured && db) {
    try {
      const snap = await getDoc(doc(db, 'sharedPlaylists', shareId));
      if (snap.exists()) {
        const data = snap.data() as SharedPlaylistSnapshot;
        if (data && Array.isArray(data.tracks)) {
          return data;
        }
      }
    } catch {
      return null;
    }
  }

  return null;
}
