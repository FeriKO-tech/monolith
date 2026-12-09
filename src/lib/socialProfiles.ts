// MONOLITH — Public Social Profiles, Listening Status & Taste Blend via Firestore
'use client';

import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  setDoc,
  where,
  Unsubscribe,
} from 'firebase/firestore';
import { db, isFirebaseConfigured } from './firebase';
import {
  SocialTrackSnapshot,
  sanitizeForFirestore,
  toSocialTrackSnapshot,
} from './firestoreSocialUtils';
import type { Playlist, TrackItem } from './store';
import type { SupporterTier } from './supportTypes';

export interface PublicNowPlaying {
  id: string;
  title: string;
  artist: string;
  coverUrl?: string;
  updatedAt: number;
}

export interface PublicPlaylistSnapshot {
  id: string;
  name: string;
  description?: string;
  coverUrl?: string;
  trackCount: number;
  tracks: SocialTrackSnapshot[];
}

export interface PublicUserProfile {
  uid: string;
  displayName: string;
  photoURL?: string;
  friendCode: string;
  supporterTier?: SupporterTier;
  shareActivity: boolean;
  nowPlaying?: PublicNowPlaying | null;
  topArtists: string[];
  topSeedIds: string[];
  publicPlaylists: PublicPlaylistSnapshot[];
  updatedAt: number;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Deterministic 6-char friend code from UID (`MNL-XXXXXX`).
 */
export function getFriendCodeForUid(uid: string): string {
  if (!uid) return 'MNL-000000';
  let h1 = 2166136261;
  let h2 = 16777619;
  for (let i = 0; i < uid.length; i++) {
    const c = uid.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 16777619);
    h2 = Math.imul(h2 ^ c, 2246822519);
  }
  let code = '';
  let state = (h1 >>> 0) ^ (h2 >>> 0);
  for (let i = 0; i < 6; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    code += CODE_ALPHABET[state % CODE_ALPHABET.length];
  }
  return `MNL-${code}`;
}

export function buildProfileShareUrl(uid: string): string {
  if (typeof window === 'undefined') return '';
  const base = `${window.location.origin}${window.location.pathname}`;
  return `${base}?profile=${encodeURIComponent(uid)}`;
}

export function extractProfileTargetFromInput(raw: string): {
  uid?: string;
  friendCode?: string;
} {
  const clean = raw.trim();
  if (!clean) return {};
  if (/^MNL-[A-Z0-9]{6}$/i.test(clean)) {
    return { friendCode: clean.toUpperCase() };
  }
  try {
    const parsed = new URL(clean);
    const p = parsed.searchParams.get('profile');
    if (p && p.trim().length > 4) {
      return { uid: p.trim() };
    }
  } catch {
    // Not a URL
  }
  if (/^[a-zA-Z0-9_-]{16,64}$/.test(clean)) {
    return { uid: clean };
  }
  return { friendCode: clean.toUpperCase() };
}

export async function publishPublicProfile(params: {
  uid: string;
  displayName: string;
  photoURL?: string | null;
  supporterTier?: SupporterTier;
  shareActivity: boolean;
  currentTrack: TrackItem | null;
  isPlaying: boolean;
  topArtists: string[];
  topSeedIds: string[];
  playlists: Playlist[];
}): Promise<void> {
  if (!isFirebaseConfigured || !db || !params.uid) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;

  const now = Date.now();
  const nowPlaying: PublicNowPlaying | null =
    params.shareActivity &&
    params.isPlaying &&
    params.currentTrack &&
    !params.currentTrack.isLocal &&
    params.currentTrack.source !== 'local'
      ? {
          id: params.currentTrack.id,
          title: params.currentTrack.title,
          artist: params.currentTrack.artist,
          ...(params.currentTrack.coverUrl ? { coverUrl: params.currentTrack.coverUrl } : {}),
          updatedAt: now,
        }
      : null;

  const publicPlaylists: PublicPlaylistSnapshot[] = params.playlists
    .filter((pl) => pl.tracks.length > 0)
    .slice(0, 3)
    .map((pl) => {
      const snaps = pl.tracks
        .map((t) => toSocialTrackSnapshot(t))
        .filter((s): s is SocialTrackSnapshot => Boolean(s))
        .slice(0, 25);
      return {
        id: pl.id,
        name: pl.name,
        ...(pl.description ? { description: pl.description } : {}),
        ...(pl.coverUrl ? { coverUrl: pl.coverUrl } : {}),
        trackCount: snaps.length,
        tracks: snaps,
      };
    })
    .filter((pl) => pl.tracks.length > 0);

  const payload: PublicUserProfile = {
    uid: params.uid,
    displayName: params.displayName || 'ECHOLITH Listener',
    ...(params.photoURL ? { photoURL: params.photoURL } : {}),
    friendCode: getFriendCodeForUid(params.uid),
    ...(params.supporterTier && params.supporterTier !== 'none'
      ? { supporterTier: params.supporterTier }
      : { supporterTier: 'none' }),
    shareActivity: params.shareActivity,
    nowPlaying,
    topArtists: params.topArtists.slice(0, 8),
    topSeedIds: params.topSeedIds.slice(0, 6),
    publicPlaylists,
    updatedAt: now,
  };

  try {
    await setDoc(doc(db, 'publicProfiles', params.uid), sanitizeForFirestore(payload), {
      merge: true,
    });
  } catch (err) {
    // Gracefully ignore permission-denied until rules are deployed
    console.warn('[SOCIAL PROFILE] Publish skipped:', err);
  }
}

export async function clearNowPlayingPublicProfile(uid: string): Promise<void> {
  if (!isFirebaseConfigured || !db || !uid) return;
  try {
    await setDoc(
      doc(db, 'publicProfiles', uid),
      { nowPlaying: null, updatedAt: Date.now() },
      { merge: true }
    );
  } catch {}
}

export async function fetchPublicProfileByUid(uid: string): Promise<PublicUserProfile | null> {
  if (!isFirebaseConfigured || !db || !uid) return null;
  const snap = await getDoc(doc(db, 'publicProfiles', uid));
  if (!snap.exists()) return null;
  return snap.data() as PublicUserProfile;
}

export async function findPublicProfileByCode(code: string): Promise<PublicUserProfile | null> {
  if (!isFirebaseConfigured || !db || !code) return null;
  const normalized = code.trim().toUpperCase();
  const q = query(collection(db, 'publicProfiles'), where('friendCode', '==', normalized));
  const snap = await getDocs(q);
  if (snap.empty) return null;
  return snap.docs[0].data() as PublicUserProfile;
}

export function subscribeFriendProfiles(
  uids: string[],
  onUpdate: (profiles: Record<string, PublicUserProfile>) => void,
  onError?: (err: unknown) => void
): () => void {
  if (!isFirebaseConfigured || !db || uids.length === 0) {
    onUpdate({});
    return () => {};
  }

  const state: Record<string, PublicUserProfile> = {};
  const unsubs: Unsubscribe[] = [];
  const limited = uids.slice(0, 25);

  for (const uid of limited) {
    const unsub = onSnapshot(
      doc(db, 'publicProfiles', uid),
      (snap) => {
        if (snap.exists()) {
          state[uid] = snap.data() as PublicUserProfile;
          onUpdate({ ...state });
        }
      },
      (err) => {
        onError?.(err);
      }
    );
    unsubs.push(unsub);
  }

  return () => {
    for (const u of unsubs) {
      try {
        u();
      } catch {}
    }
  };
}

export function isNowPlayingLive(nowPlaying?: PublicNowPlaying | null): boolean {
  if (!nowPlaying?.title || !nowPlaying?.updatedAt) return false;
  return Date.now() - nowPlaying.updatedAt < 5 * 60 * 1000;
}

export function computeTasteCompatibility(
  myArtists: string[],
  friendArtists: string[]
): number {
  const setA = new Set(myArtists.map((a) => a.trim().toLowerCase()).filter(Boolean));
  const setB = new Set(friendArtists.map((a) => a.trim().toLowerCase()).filter(Boolean));
  if (setA.size === 0 || setB.size === 0) return 58;
  let shared = 0;
  for (const a of setA) {
    if (setB.has(a)) shared += 1;
  }
  const union = new Set([...setA, ...setB]).size;
  const jaccard = union > 0 ? shared / union : 0;
  // Friendly baseline 42%..99% so Blend always feels informative
  return Math.min(99, Math.max(42, Math.round(42 + jaccard * 57)));
}
