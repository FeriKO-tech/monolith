// ECHOLITH - Real-Time Collaborative Playlists via Firestore
'use client';

import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteField,
  onSnapshot,
  query,
  where,
  arrayUnion,
  arrayRemove,
  writeBatch,
  Unsubscribe,
} from 'firebase/firestore';
import { db, isFirebaseConfigured } from './firebase';
import { createSecureId } from './secureId';
import {
  SocialTrackSnapshot,
  mergeOrderedSocialItems,
  sanitizeForFirestore,
  toSocialTrackSnapshot,
  formatFirestoreSocialError,
} from './firestoreSocialUtils';
import type { Playlist, TrackItem } from './store';

export interface CollabPlaylistTrack extends SocialTrackSnapshot {
  addedByUid: string;
  addedByName: string;
  addedAt: number;
  trackItemId?: string;
  order?: number;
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
  tracksSchemaVersion?: number;
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

let collabUnsub: Unsubscribe | null = null;
const collabTrackUnsubs = new Map<string, Unsubscribe>();
const rawCollabDocs = new Map<string, CollabPlaylistDoc>();
const subTracksByCollab = new Map<string, CollabPlaylistTrack[]>();

function parseCollabTracksSnapshot(snap: {
  forEach: (cb: (d: { id: string; data: () => unknown }) => void) => void;
}): CollabPlaylistTrack[] {
  const items: CollabPlaylistTrack[] = [];
  snap.forEach((docSnap) => {
    const raw = docSnap.data() as Partial<CollabPlaylistTrack> | undefined;
    if (!raw || typeof raw.id !== 'string' || !raw.id) return;
    items.push({
      ...(raw as CollabPlaylistTrack),
      trackItemId: docSnap.id,
    });
  });
  return items;
}

function getNextCollabTrackOrder(items: readonly CollabPlaylistTrack[]): number {
  let maxOrder = 0;
  for (const item of items) {
    const candidate =
      typeof item.order === 'number' && Number.isFinite(item.order)
        ? item.order
        : Number(item.addedAt) || 0;
    if (candidate > maxOrder) maxOrder = candidate;
  }
  return maxOrder > 0 ? maxOrder + 1000 : Date.now();
}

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
  collabTrackUnsubs.forEach((unsub) => {
    try {
      unsub();
    } catch {}
  });
  collabTrackUnsubs.clear();
  rawCollabDocs.clear();
  subTracksByCollab.clear();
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

  const emitMergedList = () => {
    const list: CollabPlaylistDoc[] = [];
    rawCollabDocs.forEach((rawDoc, id) => {
      const subItems = subTracksByCollab.get(id) || [];
      list.push({
        ...rawDoc,
        tracks: mergeOrderedSocialItems(rawDoc.tracks, subItems, MAX_COLLAB_TRACKS),
      });
    });
    list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    onUpdate(list);
  };

  // Query single array-contains field so no custom Firestore composite index is needed
  const q = query(
    collection(db, 'collabPlaylists'),
    where('memberUids', 'array-contains', uid)
  );

  collabUnsub = onSnapshot(
    q,
    (snap) => {
      const activeIds = new Set<string>();
      snap.forEach((docSnap) => {
        const data = docSnap.data() as CollabPlaylistDoc;
        if (data && data.active !== false) {
          const id = data.id || docSnap.id;
          activeIds.add(id);
          rawCollabDocs.set(id, {
            ...data,
            id,
            tracks: Array.isArray(data.tracks) ? data.tracks : [],
            memberUids: Array.isArray(data.memberUids) ? data.memberUids : [],
          });
          if (!collabTrackUnsubs.has(id) && db) {
            const subUnsub = onSnapshot(
              collection(db, 'collabPlaylists', id, 'trackItems'),
              (subSnap) => {
                subTracksByCollab.set(id, parseCollabTracksSnapshot(subSnap));
                emitMergedList();
              },
              () => {
                // Keep parent playlist list intact if subcollection fails transiently
              }
            );
            collabTrackUnsubs.set(id, subUnsub);
          }
        }
      });

      for (const existingId of Array.from(rawCollabDocs.keys())) {
        if (!activeIds.has(existingId)) {
          rawCollabDocs.delete(existingId);
          subTracksByCollab.delete(existingId);
          const unsub = collabTrackUnsubs.get(existingId);
          if (unsub) {
            try {
              unsub();
            } catch {}
            collabTrackUnsubs.delete(existingId);
          }
        }
      }

      emitMergedList();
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

  const subTracks: CollabPlaylistTrack[] = tracks.map((item, idx) =>
    sanitizeForFirestore({
      ...item,
      trackItemId: createSecureId('cti-', 8),
      order: (idx + 1) * 1000,
    })
  );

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
    tracks: [],
    tracksSchemaVersion: 2,
    active: true,
    createdAt: now,
    updatedAt: now,
  });

  await setDoc(doc(db, 'collabPlaylists', collabId), docPayload);
  if (subTracks.length > 0) {
    const batch = writeBatch(db);
    for (const item of subTracks) {
      batch.set(doc(db, 'collabPlaylists', collabId, 'trackItems', item.trackItemId!), item);
    }
    await batch.commit();
  }
  return {
    ...docPayload,
    tracks: subTracks,
  };
}

export async function fetchCollabPlaylistPreview(
  collabId: string
): Promise<CollabPlaylistDoc | null> {
  if (!isFirebaseConfigured || !db || !collabId) return null;
  const snap = await getDoc(doc(db, 'collabPlaylists', collabId));
  if (!snap.exists()) return null;
  const data = snap.data() as CollabPlaylistDoc;
  if (data.active === false) return null;
  let subItems: CollabPlaylistTrack[] = [];
  try {
    const subSnap = await getDocs(collection(db, 'collabPlaylists', collabId, 'trackItems'));
    subItems = parseCollabTracksSnapshot(subSnap);
  } catch {
    subItems = [];
  }
  return {
    ...data,
    id: data.id || snap.id,
    tracks: mergeOrderedSocialItems(data.tracks, subItems, MAX_COLLAB_TRACKS),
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

async function loadFreshCollabTracks(docItem: CollabPlaylistDoc): Promise<CollabPlaylistTrack[]> {
  if (!db) return Array.isArray(docItem.tracks) ? docItem.tracks : [];
  let legacyTracks: CollabPlaylistTrack[] = Array.isArray(docItem.tracks)
    ? docItem.tracks.filter((t) => !t.trackItemId)
    : [];
  let subTracks: CollabPlaylistTrack[] = Array.isArray(docItem.tracks)
    ? docItem.tracks.filter((t) => Boolean(t.trackItemId))
    : [];
  try {
    const freshSnap = await getDoc(doc(db, 'collabPlaylists', docItem.id));
    if (freshSnap.exists()) {
      const freshData = freshSnap.data() as Partial<CollabPlaylistDoc>;
      if (Array.isArray(freshData.tracks)) {
        legacyTracks = freshData.tracks;
      }
    }
  } catch {
    // Fall back to local snapshot if parent read is momentarily unavailable
  }
  try {
    const subSnap = await getDocs(collection(db, 'collabPlaylists', docItem.id, 'trackItems'));
    subTracks = parseCollabTracksSnapshot(subSnap);
  } catch {
    // Fall back to local subcollection snapshot if momentarily unavailable
  }
  return mergeOrderedSocialItems(legacyTracks, subTracks, MAX_COLLAB_TRACKS);
}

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

  const baseTracks = await loadFreshCollabTracks(docItem);

  if (baseTracks.length >= MAX_COLLAB_TRACKS) {
    return false;
  }

  if (baseTracks.some((t) => t.id === track.id)) {
    return false;
  }

  const trackItemId = createSecureId('cti-', 8);
  const entry: CollabPlaylistTrack = sanitizeForFirestore({
    ...snap,
    addedByUid: actor.uid,
    addedByName: actor.name,
    addedAt: Date.now(),
    trackItemId,
    order: getNextCollabTrackOrder(baseTracks),
  });

  await setDoc(doc(db, 'collabPlaylists', docItem.id, 'trackItems', trackItemId), entry);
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

  const baseTracks = await loadFreshCollabTracks(docItem);

  const remainingSlots = Math.max(0, MAX_COLLAB_TRACKS - baseTracks.length);
  if (remainingSlots === 0) return 0;

  const existingIds = new Set(baseTracks.map((t) => t.id));
  const now = Date.now();
  let nextOrder = getNextCollabTrackOrder(baseTracks);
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
        trackItemId: createSecureId('cti-', 8),
        order: nextOrder,
      })
    );
    nextOrder += 1000;
  }

  if (additions.length === 0) return 0;

  const batch = writeBatch(db);
  for (const item of additions) {
    batch.set(doc(db, 'collabPlaylists', docItem.id, 'trackItems', item.trackItemId!), item);
  }
  await batch.commit();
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
  if (targetTrack?.trackItemId) {
    await deleteDoc(
      doc(db, 'collabPlaylists', docItem.id, 'trackItems', targetTrack.trackItemId)
    );
    return;
  }

  // Legacy v1 array fallback for collaborative playlists created before subcollection migration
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

  const firestore = db;
  const hasSubItems = nextTracks.some((item) => Boolean(item.trackItemId));
  if (hasSubItems) {
    const batch = writeBatch(firestore);
    nextTracks.forEach((item, idx) => {
      if (item.trackItemId) {
        batch.update(doc(firestore, 'collabPlaylists', docItem.id, 'trackItems', item.trackItemId), {
          order: (idx + 1) * 1000,
        });
      }
    });
    await batch.commit();
    return;
  }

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
  let existingSubItems: CollabPlaylistTrack[] = [];
  try {
    const subSnap = await getDocs(collection(db, 'collabPlaylists', collabId, 'trackItems'));
    existingSubItems = parseCollabTracksSnapshot(subSnap);
  } catch {
    existingSubItems = [];
  }

  const useSubcollection =
    existingSubItems.length > 0 || nextTracks.some((item) => Boolean(item.trackItemId));

  const firestore = db;
  if (useSubcollection) {
    const keptIds = new Set(
      nextTracks.map((item) => item.trackItemId).filter((id): id is string => Boolean(id))
    );
    const batch = writeBatch(firestore);
    for (const existing of existingSubItems) {
      if (existing.trackItemId && !keptIds.has(existing.trackItemId)) {
        batch.delete(doc(firestore, 'collabPlaylists', collabId, 'trackItems', existing.trackItemId));
      }
    }
    nextTracks.slice(0, MAX_COLLAB_TRACKS).forEach((item, idx) => {
      const targetOrder = (idx + 1) * 1000;
      if (item.trackItemId) {
        batch.update(doc(firestore, 'collabPlaylists', collabId, 'trackItems', item.trackItemId), {
          order: targetOrder,
        });
      } else {
        const newId = createSecureId('cti-', 8);
        batch.set(
          doc(firestore, 'collabPlaylists', collabId, 'trackItems', newId),
          sanitizeForFirestore({
            ...item,
            trackItemId: newId,
            order: targetOrder,
          })
        );
      }
    });
    await batch.commit();
    await updateDoc(doc(firestore, 'collabPlaylists', collabId), {
      tracks: [],
      tracksSchemaVersion: 2,
      updatedAt: Date.now(),
    });
    return;
  }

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
