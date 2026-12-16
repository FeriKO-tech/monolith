// MONOLITH — Shared Firestore Social Helpers (Sanitization, Track Snapshots & Permission Errors)
'use client';

import { generateSyntheticWaveform } from './waveformUtils';
import type { MoodTag, TrackItem } from './store';

export interface SocialTrackSnapshot {
  id: string;
  title: string;
  artist: string;
  album: string;
  genre: string;
  bpm: number;
  duration: number;
  mood: { x: number; y: number };
  tags: string[];
  coverSeed: number;
  coverUrl?: string;
  coverFallbacks?: string[];
  streamUrl: string;
  source?: 'audius' | 'youtube' | 'soundcloud' | 'spotify' | 'demo' | 'local';
  externalUrl?: string;
  bitrate?: string;
  sampleRate?: string;
}

export function sanitizeForFirestore<T>(input: T): T {
  if (Array.isArray(input)) {
    return input.map((item) => sanitizeForFirestore(item)) as unknown as T;
  }
  if (input && typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = sanitizeForFirestore(v);
      }
    }
    return out as T;
  }
  return input;
}

export function isFirestorePermissionDenied(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = String((err as { code?: unknown }).code || '').toLowerCase();
  const msg = String((err as { message?: unknown }).message || '').toLowerCase();
  return (
    code.includes('permission-denied') ||
    msg.includes('permission-denied') ||
    msg.includes('missing or insufficient permissions')
  );
}

export function formatFirestoreSocialError(err: unknown, featureLabel: string): string {
  if (isFirestorePermissionDenied(err)) {
    return `Firestore blocked ${featureLabel} (permission-denied). Paste the ECHOLITH Firestore Security Rules in Firebase Console → Firestore Database → Rules.`;
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return `Failed to sync ${featureLabel}`;
}

export function hashSeed(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h << 5) - h + str.charCodeAt(i);
    h |= 0;
  }
  return Math.abs(h) || 42;
}

export function toSocialTrackSnapshot(track: TrackItem): SocialTrackSnapshot | null {
  if (!track || track.isLocal || track.source === 'local' || !track.streamUrl) {
    return null;
  }

  return sanitizeForFirestore({
    id: track.id,
    title: track.title || 'Untitled Track',
    artist: track.artist || 'Unknown Artist',
    album: track.album || 'Stream',
    genre: track.genre || 'Electronic',
    bpm: Number(track.bpm) > 0 ? Math.round(Number(track.bpm)) : 0,
    duration: Number(track.duration) || 0,
    mood: track.mood || { x: 0.2, y: 0.2 },
    tags: Array.isArray(track.tags) ? (track.tags as string[]).slice(0, 6) : ['stream'],
    coverSeed: Number(track.coverSeed) || hashSeed(track.id),
    coverUrl: track.coverUrl,
    coverFallbacks: track.coverFallbacks,
    streamUrl: track.streamUrl,
    source:
      track.source ||
      (track.id.startsWith('yt-')
        ? 'youtube'
        : track.id.startsWith('sc-')
        ? 'soundcloud'
        : track.id.startsWith('audius-')
        ? 'audius'
        : 'youtube'),
    externalUrl: track.externalUrl,
    bitrate: track.bitrate,
    sampleRate: track.sampleRate,
  });
}

export function hydrateSocialTrack(snap: SocialTrackSnapshot): TrackItem {
  const rawId = snap.id.replace(/^(yt-|audius-|sc-)/, '');
  const source =
    snap.source ||
    (snap.id.startsWith('yt-')
      ? 'youtube'
      : snap.id.startsWith('sc-')
      ? 'soundcloud'
      : snap.id.startsWith('audius-')
      ? 'audius'
      : 'youtube');

  return {
    id: snap.id,
    title: snap.title || 'Untitled Track',
    artist: snap.artist || 'Artist',
    album: snap.album || 'Stream',
    genre: snap.genre || 'Electronic',
    bpm: Number(snap.bpm) > 0 ? Math.round(Number(snap.bpm)) : 0,
    duration: Number(snap.duration) || 0,
    mood: snap.mood || { x: 0.2, y: 0.2 },
    tags: (snap.tags || ['stream']) as MoodTag[],
    coverSeed: Number(snap.coverSeed) || hashSeed(snap.id),
    coverUrl:
      snap.coverUrl ||
      (source === 'youtube' ? `https://i.ytimg.com/vi/${rawId}/hqdefault.jpg` : undefined),
    coverFallbacks:
      snap.coverFallbacks ||
      (source === 'youtube'
        ? [
            `https://i.ytimg.com/vi/${rawId}/hqdefault.jpg`,
            `https://i.ytimg.com/vi/${rawId}/mqdefault.jpg`,
          ]
        : undefined),
    waveform: generateSyntheticWaveform(snap.id, 100),
    streamUrl:
      snap.streamUrl ||
      `/api/music/stream?provider=${source}&id=${encodeURIComponent(rawId)}`,
    source,
    ...(snap.externalUrl ? { externalUrl: snap.externalUrl } : {}),
    bitrate:
      snap.bitrate ||
      (source === 'audius'
        ? '320 kbps'
        : source === 'soundcloud'
        ? '128-256 kbps SC'
        : '256 kbps'),
    sampleRate: snap.sampleRate || '48.0 kHz',
  };
}

export function getDisplayNameForUser(user: {
  displayName?: string | null;
  email?: string | null;
  uid: string;
}): string {
  const dn = user.displayName?.trim();
  if (dn) return dn;
  const emailPrefix = user.email?.split('@')[0]?.trim();
  if (emailPrefix) return emailPrefix;
  return `Listener-${user.uid.slice(0, 5)}`;
}
