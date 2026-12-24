// ECHOLITH - Lightweight Track Share URL Builder (Zero Firebase SDK Imports)
'use client';

import { getStreamNodeSnapshot } from './streamNode';
import type { TrackItem } from './store';

export function getPublicOgNodeOrigin(): string | null {
  try {
    const snap = getStreamNodeSnapshot();
    const url = (snap.activeUrl || snap.firestoreUrl || '').trim().replace(/\/+$/, '');
    if (url.startsWith('https://') && !url.includes('localhost') && !url.includes('127.0.0.1')) {
      return url;
    }
  } catch {}
  return null;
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
