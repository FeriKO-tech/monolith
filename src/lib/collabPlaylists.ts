// ECHOLITH - Real-Time Collaborative Playlists via Firestore
'use client';

import {
  collection,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteField,
  onSnapshot,
  query,
  where,
  arrayUnion,
  arrayRemove,
  Unsubscribe,
} from 'firebase/firestore';
import { db, isFirebaseConfigured } from './firebase';
import {
  SocialTrackSnapshot,
  sanitizeForFirestore,
  toSocialTrackSnapshot,
  formatFirestoreSocialError,
} from './firestoreSocialUtils';
import type { Playlist, TrackItem } from './store';

export interface CollabPlaylistTrack extends SocialTrackSnapshot {
  addedByUid: string;
  addedByName: string;
  addedAt: number;
}

export interface CollabPlaylistDoc {
  id: string;
  name: string;
  description?: string;
  coverUrl?: string;
  ownerUid: string;
  ownerName: string;
  memberUids: string[];
  memberNames?: Record<string, string>;
  tracks: CollabPlaylistTrack[];
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

let collabUnsub: Unsubscribe | null = null;

export function buildCollabInviteUrl(collabId: string): string {
  if (typeof window === 'undefined') return '';
  const base = `${window.location.origin}${window.location.pathname}`;
  return `${base}?collab=${encodeURIComponent(collabId)}`;
}

export function stopCollabPlaylistsSubscription(): void {
  if (collabUnsub) {
    try {
      collabUnsub();
    } catch {}
    collabUnsub = null;
  }
}

export function subscribeUserCollabPlaylists(
  uid: string,
  onUpdate: (docs: CollabPlaylistDoc[]) => void,
  onError: (msg: string) => void
): void {
  stopCollabPlaylistsSubscription();
  if (!isFirebaseConfigured || !db || !uid) {
    onUpdate([]);
    return;
  }

  // Query single array-contains field so no custom Firestore composite index is needed
  const q = query(
    collection(db, 'collabPlaylists'),
    where('memberUids', 'array-contains', uid)
  );

  collabUnsub = onSnapshot(
    q,
    (snap) => {
      const list: CollabPlaylistDoc[] = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data() as CollabPlaylistDoc;
        if (data && data.active !== false) {
          list.push({
            ...data,
            id: data.id || docSnap.id,
            tracks: Array.isArray(data.tracks) ? data.tracks : [],
            memberUids: Array.isArray(data.memberUids) ? data.memberUids : [],
          });
        }
      });
      list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      onUpdate(list);
    },
    (err) => {
      onError(formatFirestoreSocialError(err, 'Collaborative Playlists'));
    }
  );
}

export function generateCollabPlaylistId(): string {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (c && typeof c.randomUUID === 'function') {
    return `cpl_${c.randomUUID()}`;
  }
  if (c && typeof c.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `cpl_${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  throw new Error('Secure cryptographic random generator is unavailable in this environment.');
}

export async function createCollaborativePlaylist(params: {
  owner: { uid: string; name: string };
  playlist: Playlist;
}): Promise<CollabPlaylistDoc> {
  if (!isFirebaseConfigured || !db) {
    throw new Error('Firebase is not configured');
  }

  const now = Date.now();
  const collabId = params.playlist.collabPlaylistId || generateCollabPlaylistId();

  const tracks: CollabPlaylistTrack[] = params.playlist.tracks
    .map((t) => {
      const snap = toSocialTrackSnapshot(t);
      if (!snap) return null;
      return sanitizeForFirestore({
        ...snap,
        addedByUid: params.owner.uid,
        addedByName: params.owner.name,
        addedAt: now,
      });
    })
    .filter((t): t is CollabPlaylistTrack => Boolean(t))
    .slice(0, MAX_COLLAB_TRACKS);

  const docPayload: CollabPlaylistDoc = sanitizeForFirestore({
    id: collabId,
    name: params.playlist.name || 'Collaborative Playlist',
    description: params.playlist.description || '',
    coverUrl: params.playlist.coverUrl,
    ownerUid: params.owner.uid,
    ownerName: params.owner.name,
    memberUids: [params.owner.uid],
    memberNames: {
      [params.owner.uid]: params.owner.name,
    },
    tracks,
    active: true,
    createdAt: now,
    updatedAt: now,
  });

  await setDoc(doc(db, 'collabPlaylists', collabId), docPayload);
  return docPayload;
}

export async function fetchCollabPlaylistPreview(
  collabId: string
): Promise<CollabPlaylistDoc | null> {
  if (!isFirebaseConfigured || !db || !collabId) return null;
  const snap = await getDoc(doc(db, 'collabPlaylists', collabId));
  if (!snap.exists()) return null;
  const data = snap.data() as CollabPlaylistDoc;
  if (data.active === false) return null;
  return {
    ...data,
    id: data.id || snap.id,
    tracks: Array.isArray(data.tracks) ? data.tracks : [],
    memberUids: Array.isArray(data.memberUids) ? data.memberUids : [],
  };
}

export async function joinCollaborativePlaylist(
  collabId: string,
  user: { uid: string; name: string }
): Promise<void> {
  if (!isFirebaseConfigured || !db) {
    throw new Error('Firebase is not configured');
  }
  await updateDoc(doc(db, 'collabPlaylists', collabId), {
    memberUids: arrayUnion(user.uid),
    [`memberNames.${user.uid}`]: user.name,
    updatedAt: Date.now(),
  });
}

const MAX_COLLAB_TRACKS = 200;

export async function addTrackToCollabPlaylist(
  docItem: CollabPlaylistDoc,
  track: TrackItem,
  actor: { uid: string; name: string }
): Promise<boolean> {
  if (!isFirebaseConfigured || !db) {
    throw new Error('Firebase is not configured');
  }
  const snap = toSocialTrackSnapshot(track);
  if (!snap) {
    throw new Error('Local files without a stream URL cannot be added to a collaborative playlist.');
  }

  const ref = doc(db, 'collabPlaylists', docItem.id);
  let baseTracks: CollabPlaylistTrack[] = Array.isArray(docItem.tracks) ? docItem.tracks : [];
  try {
    const freshSnap = await getDoc(ref);
    if (freshSnap.exists()) {
      const freshData = freshSnap.data() as Partial<CollabPlaylistDoc>;
      if (Array.isArray(freshData.tracks)) {
        baseTracks = freshData.tracks;
      }
    }
  } catch {
    // Fall back to local snapshot if read is momentarily unavailable
  }

  if (baseTracks.length >= MAX_COLLAB_TRACKS) {
    return false;
  }

  if (baseTracks.some((t) => t.id === track.id)) {
    return false;
  }

  const entry: CollabPlaylistTrack = sanitizeForFirestore({
    ...snap,
    addedByUid: actor.uid,
    addedByName: actor.name,
    addedAt: Date.now(),
  });

  // Preserve existing prefix order and cap strictly at MAX_COLLAB_TRACKS
  const nextTracks: CollabPlaylistTrack[] = [...baseTracks, entry].slice(0, MAX_COLLAB_TRACKS);

  await updateDoc(ref, {
    tracks: nextTracks,
    updatedAt: Date.now(),
  });
  return true;
}

export async function addTracksToCollabPlaylist(
  docItem: CollabPlaylistDoc,
  tracks: TrackItem[],
  actor: { uid: string; name: string }
): Promise<number> {
  if (!isFirebaseConfigured || !db || tracks.length === 0) {
    return 0;
  }

  const ref = doc(db, 'collabPlaylists', docItem.id);
  let baseTracks: CollabPlaylistTrack[] = Array.isArray(docItem.tracks) ? docItem.tracks : [];
  try {
    const freshSnap = await getDoc(ref);
    if (freshSnap.exists()) {
      const freshData = freshSnap.data() as Partial<CollabPlaylistDoc>;
      if (Array.isArray(freshData.tracks)) {
        baseTracks = freshData.tracks;
      }
    }
  } catch {
    // Fall back to local snapshot if read is momentarily unavailable
  }

  const remainingSlots = Math.max(0, MAX_COLLAB_TRACKS - baseTracks.length);
  if (remainingSlots === 0) return 0;

  const existingIds = new Set(baseTracks.map((t) => t.id));
  const now = Date.now();
  const additions: CollabPlaylistTrack[] = [];

  for (const track of tracks) {
    if (additions.length >= remainingSlots) break;
    if (!track?.id || existingIds.has(track.id)) continue;
    const snap = toSocialTrackSnapshot(track);
    if (!snap) continue;
    existingIds.add(track.id);
    additions.push(
      sanitizeForFirestore({
        ...snap,
        addedByUid: actor.uid,
        addedByName: actor.name,
        addedAt: now,
      })
    );
  }

  if (additions.length === 0) return 0;

  // Preserve existing prefix order and cap strictly at MAX_COLLAB_TRACKS
  const nextTracks: CollabPlaylistTrack[] = [...baseTracks, ...additions].slice(0, MAX_COLLAB_TRACKS);
  await updateDoc(ref, {
    tracks: nextTracks,
    updatedAt: now,
  });
  return additions.length;
}

export async function removeTrackAtCollabPlaylist(
  docItem: CollabPlaylistDoc,
  index: number
): Promise<void> {
  if (!isFirebaseConfigured || !db) {
    throw new Error('Firebase is not configured');
  }
  const targetTrack = docItem.tracks[index];
  const ref = doc(db, 'collabPlaylists', docItem.id);
  let baseTracks: CollabPlaylistTrack[] = Array.isArray(docItem.tracks) ? docItem.tracks : [];
  try {
    const freshSnap = await getDoc(ref);
    if (freshSnap.exists()) {
      const freshData = freshSnap.data() as Partial<CollabPlaylistDoc>;
      if (Array.isArray(freshData.tracks)) {
        baseTracks = freshData.tracks;
      }
    }
  } catch {}

  let removeIdx = index;
  if (targetTrack && baseTracks[index]?.id !== targetTrack.id) {
    removeIdx = baseTracks.findIndex((t) => t.id === targetTrack.id);
  }
  if (removeIdx < 0 || removeIdx >= baseTracks.length) return;

  const nextTracks = baseTracks.filter((_, i) => i !== removeIdx);
  await updateDoc(ref, {
    tracks: sanitizeForFirestore(nextTracks),
    updatedAt: Date.now(),
  });
}

export async function reorderCollabPlaylistTracks(
  docItem: CollabPlaylistDoc,
  fromIndex: number,
  toIndex: number
): Promise<void> {
  if (!isFirebaseConfigured || !db) {
    throw new Error('Firebase is not configured');
  }
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= docItem.tracks.length ||
    toIndex >= docItem.tracks.length ||
    fromIndex === toIndex
  ) {
    return;
  }
  const nextTracks = [...docItem.tracks];
  const [moved] = nextTracks.splice(fromIndex, 1);
  nextTracks.splice(toIndex, 0, moved);
  await updateDoc(doc(db, 'collabPlaylists', docItem.id), {
    tracks: sanitizeForFirestore(nextTracks),
    updatedAt: Date.now(),
  });
}

export async function replaceCollabPlaylistTracks(
  collabId: string,
  nextTracks: CollabPlaylistTrack[]
): Promise<void> {
  if (!isFirebaseConfigured || !db) return;
  await updateDoc(doc(db, 'collabPlaylists', collabId), {
    tracks: sanitizeForFirestore(nextTracks),
    updatedAt: Date.now(),
  });
}

export async function updateCollabPlaylistMeta(
  collabId: string,
  patch: { name?: string; description?: string; coverUrl?: string }
): Promise<void> {
  if (!isFirebaseConfigured || !db) return;
  await updateDoc(
    doc(db, 'collabPlaylists', collabId),
    sanitizeForFirestore({
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
      ...(patch.coverUrl !== undefined ? { coverUrl: patch.coverUrl.trim() || '' } : {}),
      updatedAt: Date.now(),
    })
  );
}

export async function closeCollaborativePlaylist(collabId: string): Promise<void> {
  if (!isFirebaseConfigured || !db || !collabId) return;
  await updateDoc(doc(db, 'collabPlaylists', collabId), {
    active: false,
    updatedAt: Date.now(),
  });
}

export async function leaveCollaborativePlaylist(collabId: string, uid: string): Promise<void> {
  if (!isFirebaseConfigured || !db || !collabId || !uid) return;
  await updateDoc(doc(db, 'collabPlaylists', collabId), {
    memberUids: arrayRemove(uid),
    [`memberNames.${uid}`]: deleteField(),
    updatedAt: Date.now(),
  });
}
