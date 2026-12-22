// MONOLITH — Public Social Profiles, Listening Status & Taste Blend via Firestore
'use client';

import {
  collection,
  doc,
  getDoc,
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
import { buildFriendShareUrl, parseFriendCodeParam } from './friendDeepLink';
import type { Playlist, TrackItem } from './store';
import type { SupporterTier } from './supportTypes';

export { buildFriendShareUrl, parseFriendCodeParam };

export type FriendRequestStatus = 'pending' | 'accepted' | 'declined' | 'synced';

export interface FriendRequestDoc {
  id: string;
  fromUid: string;
  fromCode: string;
  fromName: string;
  fromPhoto?: string;
  toUid: string;
  toCode: string;
  status: FriendRequestStatus;
  createdAt: number;
  updatedAt: number;
}

export type SendFriendRequestOutcome = 'accepted_mutual' | 'sent' | 'fallback_one_way';

export function isFirestorePermissionDenied(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { code?: unknown; message?: unknown };
  const code = typeof record.code === 'string' ? record.code.toLowerCase() : '';
  const message = typeof record.message === 'string' ? record.message.toLowerCase() : '';
  return (
    code === 'permission-denied' ||
    code.endsWith('/permission-denied') ||
    message.includes('missing or insufficient permissions') ||
    message.includes('permission_denied')
  );
}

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
  const parsedCode = parseFriendCodeParam(clean);
  if (parsedCode) {
    return { friendCode: parsedCode };
  }
  try {
    const parsed = new URL(clean);
    const f = parseFriendCodeParam(parsed.searchParams.get('friend'));
    if (f) {
      return { friendCode: f };
    }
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

  const friendCode = getFriendCodeForUid(params.uid);
  const payload: PublicUserProfile = {
    uid: params.uid,
    displayName: params.displayName || 'ECHOLITH Listener',
    ...(params.photoURL ? { photoURL: params.photoURL } : {}),
    friendCode,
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

  try {
    await setDoc(
      doc(db, 'friendCodes', friendCode),
      {
        uid: params.uid,
        updatedAt: now,
      },
      { merge: true }
    );
  } catch (err) {
    // Gracefully ignore permission-denied until friendCodes rules are deployed
    console.warn('[SOCIAL PROFILE] Friend code sync skipped:', err);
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
  const normalized = parseFriendCodeParam(code) || code.trim().toUpperCase();
  if (!normalized || normalized.includes('/')) return null;

  try {
    const codeSnap = await getDoc(doc(db, 'friendCodes', normalized));
    if (!codeSnap.exists()) return null;
    const codeData = codeSnap.data() as { uid?: unknown } | undefined;
    const uid = typeof codeData?.uid === 'string' ? codeData.uid.trim() : '';
    if (!uid || uid.includes('/')) return null;
    return await fetchPublicProfileByUid(uid);
  } catch (err) {
    if (!isFirestorePermissionDenied(err)) {
      console.warn('[SOCIAL PROFILE] Friend code lookup failed:', err);
    }
    return null;
  }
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

/**
 * Sends a mutual friend request to targetProfile, or immediately accepts an existing
 * pending incoming request from them. Falls back gracefully when Firestore rules for
 * friendRequests have not been deployed yet.
 */
export async function sendFriendRequestOrAcceptReverse(params: {
  fromUser: {
    uid: string;
    displayName?: string | null;
    email?: string | null;
    photoURL?: string | null;
  };
  targetProfile: PublicUserProfile;
}): Promise<SendFriendRequestOutcome> {
  if (!isFirebaseConfigured || !db || !params.fromUser.uid || !params.targetProfile.uid) {
    return 'fallback_one_way';
  }
  const fromUid = params.fromUser.uid;
  const toUid = params.targetProfile.uid;
  const now = Date.now();
  const reverseId = `${toUid}_${fromUid}`;
  const outgoingId = `${fromUid}_${toUid}`;

  try {
    const reverseRef = doc(db, 'friendRequests', reverseId);
    const reverseSnap = await getDoc(reverseRef);
    if (reverseSnap.exists()) {
      const data = reverseSnap.data() as Partial<FriendRequestDoc>;
      if (data.status === 'pending') {
        await setDoc(
          reverseRef,
          { status: 'accepted', updatedAt: now },
          { merge: true }
        );
        return 'accepted_mutual';
      }
    }

    const fromName =
      (params.fromUser.displayName || '').trim() ||
      (params.fromUser.email ? params.fromUser.email.split('@')[0] : '') ||
      'ECHOLITH Listener';
    const payload = sanitizeForFirestore<FriendRequestDoc>({
      id: outgoingId,
      fromUid,
      fromCode: getFriendCodeForUid(fromUid),
      fromName: fromName.slice(0, 64),
      ...(params.fromUser.photoURL ? { fromPhoto: params.fromUser.photoURL } : {}),
      toUid,
      toCode: params.targetProfile.friendCode || getFriendCodeForUid(toUid),
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    });
    await setDoc(doc(db, 'friendRequests', outgoingId), payload);
    return 'sent';
  } catch (err) {
    if (isFirestorePermissionDenied(err)) {
      return 'fallback_one_way';
    }
    throw err;
  }
}

export async function respondToFriendRequest(
  requestId: string,
  decision: 'accepted' | 'declined'
): Promise<void> {
  if (!isFirebaseConfigured || !db || !requestId) return;
  await setDoc(
    doc(db, 'friendRequests', requestId),
    { status: decision, updatedAt: Date.now() },
    { merge: true }
  );
}

export async function markFriendRequestSynced(requestId: string): Promise<void> {
  if (!isFirebaseConfigured || !db || !requestId) return;
  try {
    await setDoc(
      doc(db, 'friendRequests', requestId),
      { status: 'synced', updatedAt: Date.now() },
      { merge: true }
    );
  } catch (err) {
    if (!isFirestorePermissionDenied(err)) {
      console.warn('[FRIEND REQUESTS] Could not mark synced:', err);
    }
  }
}

export function subscribeIncomingFriendRequests(
  uid: string,
  onUpdate: (requests: FriendRequestDoc[]) => void
): () => void {
  if (!isFirebaseConfigured || !db || !uid) {
    onUpdate([]);
    return () => {};
  }
  const q = query(
    collection(db, 'friendRequests'),
    where('toUid', '==', uid),
    where('status', '==', 'pending')
  );
  return onSnapshot(
    q,
    (snap) => {
      const rows = snap.docs
        .map((d) => ({ ...(d.data() as FriendRequestDoc), id: d.id }))
        .filter((r) => Boolean(r.fromUid && r.toUid === uid))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      onUpdate(rows);
    },
    (err) => {
      onUpdate([]);
      if (!isFirestorePermissionDenied(err)) {
        console.warn('[FRIEND REQUESTS] Incoming subscription error:', err);
      }
    }
  );
}

export function subscribeAcceptedOutgoingFriendRequests(
  uid: string,
  onUpdate: (requests: FriendRequestDoc[]) => void
): () => void {
  if (!isFirebaseConfigured || !db || !uid) {
    return () => {};
  }
  const q = query(
    collection(db, 'friendRequests'),
    where('fromUid', '==', uid),
    where('status', '==', 'accepted')
  );
  return onSnapshot(
    q,
    (snap) => {
      if (snap.empty) return;
      const rows = snap.docs
        .map((d) => ({ ...(d.data() as FriendRequestDoc), id: d.id }))
        .filter((r) => Boolean(r.toUid && r.fromUid === uid));
      if (rows.length > 0) {
        onUpdate(rows);
      }
    },
    (err) => {
      if (!isFirestorePermissionDenied(err)) {
        console.warn('[FRIEND REQUESTS] Outgoing subscription error:', err);
      }
    }
  );
}
