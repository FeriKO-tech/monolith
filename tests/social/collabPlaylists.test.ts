import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Playlist, TrackItem } from '@/lib/store';

interface MockDocSnap {
  id: string;
  exists: () => boolean;
  data: () => Record<string, unknown> | undefined;
}

const firestoreMocks = vi.hoisted(() => {
  const docs = new Map<string, Record<string, unknown>>();
  let latestQuerySub: {
    onNext: (snap: { forEach: (cb: (d: MockDocSnap) => void) => void }) => void;
    onError?: (err: unknown) => void;
    unsub: ReturnType<typeof vi.fn>;
  } | null = null;
  const subCollectionSubs = new Map<
    string,
    {
      onNext: (snap: { forEach: (cb: (d: MockDocSnap) => void) => void }) => void;
      onError?: (err: unknown) => void;
      unsub: ReturnType<typeof vi.fn>;
    }
  >();

  const makeSnap = (path: string, id: string): MockDocSnap => ({
    id,
    exists: () => docs.has(path),
    data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined),
  });

  const makeCollectionSnap = (colPath: string) => {
    const prefix = `${colPath}/`;
    const matches: MockDocSnap[] = [];
    for (const [k] of docs) {
      if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) {
        const id = k.slice(prefix.length);
        matches.push(makeSnap(k, id));
      }
    }
    return {
      forEach: (cb: (d: MockDocSnap) => void) => {
        matches.forEach(cb);
      },
    };
  };

  const applyPatch = (target: Record<string, unknown>, patch: Record<string, unknown>) => {
    const next = structuredClone(target);
    for (const [key, value] of Object.entries(patch)) {
      if (key.includes('.')) {
        const parts = key.split('.');
        let cur: Record<string, unknown> = next;
        for (let i = 0; i < parts.length - 1; i++) {
          const p = parts[i];
          if (!cur[p] || typeof cur[p] !== 'object') cur[p] = {};
          cur = cur[p] as Record<string, unknown>;
        }
        const leaf = parts[parts.length - 1];
        if (value && typeof value === 'object' && (value as { __delete?: boolean }).__delete) {
          delete cur[leaf];
        } else {
          cur[leaf] = structuredClone(value);
        }
      } else if (value && typeof value === 'object' && (value as { __arrayUnion?: unknown[] }).__arrayUnion) {
        const existing = Array.isArray(next[key]) ? [...(next[key] as unknown[])] : [];
        for (const item of (value as { __arrayUnion: unknown[] }).__arrayUnion) {
          if (!existing.includes(item)) existing.push(item);
        }
        next[key] = existing;
      } else if (value && typeof value === 'object' && (value as { __arrayRemove?: unknown[] }).__arrayRemove) {
        const toRemove = new Set((value as { __arrayRemove: unknown[] }).__arrayRemove);
        const existing = Array.isArray(next[key]) ? (next[key] as unknown[]) : [];
        next[key] = existing.filter((x) => !toRemove.has(x));
      } else {
        next[key] = structuredClone(value);
      }
    }
    return next;
  };

  return {
    docs,
    getLatestQuerySub: () => latestQuerySub,
    subCollectionSubs,
    makeSnap,
    makeCollectionSnap,
    collection: vi.fn((_db: unknown, ...segments: string[]) => ({
      __isCollection: true,
      name: segments.join('/'),
      path: segments.join('/'),
    })),
    query: vi.fn((col: { name: string }, ...constraints: unknown[]) => ({
      __isQuery: true,
      col,
      constraints,
    })),
    where: vi.fn((field: string, op: string, val: unknown) => ({ field, op, val })),
    doc: vi.fn((_db: unknown, ...segments: string[]) => ({
      path: segments.join('/'),
      id: segments[segments.length - 1],
    })),
    getDoc: vi.fn(async (ref: { path: string; id: string }) => makeSnap(ref.path, ref.id)),
    getDocs: vi.fn(async (ref: { path: string }) => makeCollectionSnap(ref.path)),
    setDoc: vi.fn(async (ref: { path: string }, data: Record<string, unknown>) => {
      docs.set(ref.path, structuredClone(data));
    }),
    deleteDoc: vi.fn(async (ref: { path: string }) => {
      docs.delete(ref.path);
    }),
    updateDoc: vi.fn(async (ref: { path: string }, patch: Record<string, unknown>) => {
      const existing = docs.get(ref.path) || {};
      docs.set(ref.path, applyPatch(existing, patch));
    }),
    writeBatch: vi.fn(() => {
      const ops: Array<() => void> = [];
      return {
        set: (ref: { path: string }, data: Record<string, unknown>) => {
          ops.push(() => docs.set(ref.path, structuredClone(data)));
        },
        update: (ref: { path: string }, patch: Record<string, unknown>) => {
          ops.push(() => {
            const existing = docs.get(ref.path) || {};
            docs.set(ref.path, applyPatch(existing, patch));
          });
        },
        delete: (ref: { path: string }) => {
          ops.push(() => docs.delete(ref.path));
        },
        commit: async () => {
          ops.forEach((fn) => fn());
        },
      };
    }),
    deleteField: vi.fn(() => ({ __delete: true })),
    arrayUnion: vi.fn((...vals: unknown[]) => ({ __arrayUnion: vals })),
    arrayRemove: vi.fn((...vals: unknown[]) => ({ __arrayRemove: vals })),
    onSnapshot: vi.fn(
      (
        target: { __isCollection?: boolean; path?: string },
        onNext: (snap: { forEach: (cb: (d: MockDocSnap) => void) => void }) => void,
        onError?: (err: unknown) => void
      ) => {
        const unsub = vi.fn();
        if (target?.__isCollection && target.path) {
          subCollectionSubs.set(target.path, { onNext, onError, unsub });
        } else {
          latestQuerySub = { onNext, onError, unsub };
        }
        return unsub;
      }
    ),
  };
});

const firebaseMockState = vi.hoisted(() => ({
  isFirebaseConfigured: true,
  db: { __mockDb: true } as unknown,
}));

vi.mock('firebase/firestore', () => ({
  collection: firestoreMocks.collection,
  query: firestoreMocks.query,
  where: firestoreMocks.where,
  doc: firestoreMocks.doc,
  getDoc: firestoreMocks.getDoc,
  getDocs: firestoreMocks.getDocs,
  setDoc: firestoreMocks.setDoc,
  deleteDoc: firestoreMocks.deleteDoc,
  updateDoc: firestoreMocks.updateDoc,
  writeBatch: firestoreMocks.writeBatch,
  deleteField: firestoreMocks.deleteField,
  arrayUnion: firestoreMocks.arrayUnion,
  arrayRemove: firestoreMocks.arrayRemove,
  onSnapshot: firestoreMocks.onSnapshot,
}));

vi.mock('@/lib/firebase', () => ({
  get db() {
    return firebaseMockState.db;
  },
  get isFirebaseConfigured() {
    return firebaseMockState.isFirebaseConfigured;
  },
}));

import {
  addTracksToCollabPlaylist,
  addTrackToCollabPlaylist,
  buildCollabInviteUrl,
  closeCollaborativePlaylist,
  createCollaborativePlaylist,
  fetchCollabPlaylistPreview,
  generateCollabPlaylistId,
  joinCollaborativePlaylist,
  leaveCollaborativePlaylist,
  removeTrackAtCollabPlaylist,
  reorderCollabPlaylistTracks,
  replaceCollabPlaylistTracks,
  stopCollabPlaylistsSubscription,
  subscribeUserCollabPlaylists,
  updateCollabPlaylistMeta,
  type CollabPlaylistDoc,
} from '@/lib/collabPlaylists';

function makeTrack(index: number, overrides: Partial<TrackItem> = {}): TrackItem {
  return {
    id: `yt-tr-${index}`,
    title: `Track ${index}`,
    artist: 'Artist',
    album: 'Album',
    genre: 'Electronic',
    bpm: 120,
    duration: 200,
    mood: { x: 0.1, y: 0.2 },
    tags: ['youtube'],
    coverSeed: index,
    source: 'youtube',
    streamUrl: `/api/music/stream?provider=youtube&id=tr${index}`,
    ...overrides,
  };
}

describe('collabPlaylists - creation, invites, subscriptions, track bounds, and mutations', () => {
  beforeEach(() => {
    firestoreMocks.docs.clear();
    firestoreMocks.subCollectionSubs.clear();
    vi.clearAllMocks();
    firebaseMockState.isFirebaseConfigured = true;
    firebaseMockState.db = { __mockDb: true };
    vi.stubGlobal('window', {
      location: { origin: 'https://echolith.web.app', pathname: '/' },
    });
  });

  afterEach(() => {
    stopCollabPlaylistsSubscription();
    vi.unstubAllGlobals();
  });

  it('builds invite URLs, generates UUID-backed IDs, creates playlists capped at 200 tracks, and handles previews', async () => {
    expect(buildCollabInviteUrl('cpl_abc')).toBe('https://echolith.web.app/?collab=cpl_abc');
    expect(generateCollabPlaylistId()).toMatch(/^cpl_[0-9a-f-]{36}$/i);

    const manyTracks = Array.from({ length: 210 }, (_, i) => makeTrack(i + 1));
    const localSkipped = makeTrack(999, { isLocal: true, streamUrl: '' });
    const playlist: Playlist = {
      id: 'local-1',
      name: 'Night Collab',
      description: 'Shared mix',
      tracks: [localSkipped, ...manyTracks],
      createdAt: 1,
    };

    const created = await createCollaborativePlaylist({
      owner: { uid: 'owner-1', name: 'Owner' },
      playlist,
    });

    expect(created.ownerUid).toBe('owner-1');
    expect(created.memberUids).toEqual(['owner-1']);
    expect(created.tracks).toHaveLength(200);
    expect(created.tracks[0].id).toBe('yt-tr-1');

    const preview = await fetchCollabPlaylistPreview(created.id);
    expect(preview?.id).toBe(created.id);
    expect(preview?.tracks).toHaveLength(200);

    await closeCollaborativePlaylist(created.id);
    expect(await fetchCollabPlaylistPreview(created.id)).toBeNull();
    expect(await fetchCollabPlaylistPreview('cpl_nonexistent')).toBeNull();
  });

  it('subscribes to active member collab playlists sorted by updatedAt desc and handles errors cleanly', () => {
    const onUpdate = vi.fn();
    const onError = vi.fn();

    subscribeUserCollabPlaylists('u1', onUpdate, onError);
    const sub = firestoreMocks.getLatestQuerySub();
    expect(sub).not.toBeNull();

    sub?.onNext({
      forEach: (cb) => {
        cb({
          id: 'c1',
          exists: () => true,
          data: () => ({ id: 'c1', name: 'Older', active: true, updatedAt: 100, tracks: [], memberUids: ['u1'] }),
        });
        cb({
          id: 'c2',
          exists: () => true,
          data: () => ({ id: 'c2', name: 'Newer', active: true, updatedAt: 500, tracks: [], memberUids: ['u1'] }),
        });
        cb({
          id: 'c3',
          exists: () => true,
          data: () => ({ id: 'c3', name: 'Closed', active: false, updatedAt: 900, tracks: [], memberUids: ['u1'] }),
        });
      },
    });

    expect(onUpdate).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'c2' }),
      expect.objectContaining({ id: 'c1' }),
    ]);

    sub?.onError?.({ code: 'permission-denied' });
    expect(onError).toHaveBeenCalledTimes(1);

    stopCollabPlaylistsSubscription();
    expect(sub?.unsub).toHaveBeenCalled();
  });

  it('supports join, leave, metadata updates, single/batch track append with 200 cap, removal, and reorder', async () => {
    const created = await createCollaborativePlaylist({
      owner: { uid: 'owner-1', name: 'Owner' },
      playlist: {
        id: 'pl-1',
        name: 'Team Mix',
        tracks: [makeTrack(1)],
        createdAt: 1,
      },
    });

    await joinCollaborativePlaylist(created.id, { uid: 'member-1', name: 'Member' });
    let stored = firestoreMocks.docs.get(`collabPlaylists/${created.id}`) as unknown as CollabPlaylistDoc;
    expect(stored.memberUids).toEqual(['owner-1', 'member-1']);
    expect(stored.memberNames?.['member-1']).toBe('Member');

    // Single track append + duplicate rejection + local-file rejection
    expect(await addTrackToCollabPlaylist(stored, makeTrack(2), { uid: 'member-1', name: 'Member' })).toBe(true);
    expect(await addTrackToCollabPlaylist(stored, makeTrack(2), { uid: 'member-1', name: 'Member' })).toBe(false);
    await expect(
      addTrackToCollabPlaylist(stored, makeTrack(3, { isLocal: true, streamUrl: '' }), {
        uid: 'member-1',
        name: 'Member',
      })
    ).rejects.toThrow(/Local files/i);

    // Batch append respects 200-track ceiling without evicting track[0]
    const extra205 = Array.from({ length: 205 }, (_, i) => makeTrack(i + 10));
    stored = (await fetchCollabPlaylistPreview(created.id))!;
    const addedCount = await addTracksToCollabPlaylist(stored, extra205, {
      uid: 'member-1',
      name: 'Member',
    });
    expect(addedCount).toBe(198);
    stored = (await fetchCollabPlaylistPreview(created.id))!;
    expect(stored.tracks).toHaveLength(200);
    expect(stored.tracks[0].id).toBe('yt-tr-1');

    // Further single append at 200 returns false without modifying prefix
    expect(
      await addTrackToCollabPlaylist(stored, makeTrack(999), { uid: 'member-1', name: 'Member' })
    ).toBe(false);

    // Remove by index (subcollection delete) & reorder & replace & metadata update
    await removeTrackAtCollabPlaylist(stored, 1);
    stored = (await fetchCollabPlaylistPreview(created.id))!;
    expect(stored.tracks).toHaveLength(199);

    const firstIdBefore = stored.tracks[0].id;
    const secondIdBefore = stored.tracks[1].id;
    await reorderCollabPlaylistTracks(stored, 0, 1);
    stored = (await fetchCollabPlaylistPreview(created.id))!;
    expect(stored.tracks[0].id).toBe(secondIdBefore);
    expect(stored.tracks[1].id).toBe(firstIdBefore);

    await replaceCollabPlaylistTracks(created.id, stored.tracks.slice(0, 2));
    await updateCollabPlaylistMeta(created.id, { name: '  Renamed Mix  ', description: '  Desc  ' });
    stored = (await fetchCollabPlaylistPreview(created.id))!;
    expect(stored.tracks).toHaveLength(2);
    expect(stored.name).toBe('Renamed Mix');
    expect(stored.description).toBe('Desc');

    // Leave removes only member-1
    await leaveCollaborativePlaylist(created.id, 'member-1');
    stored = firestoreMocks.docs.get(`collabPlaylists/${created.id}`) as unknown as CollabPlaylistDoc;
    expect(stored.memberUids).toEqual(['owner-1']);
    expect(stored.memberNames?.['member-1']).toBeUndefined();
  });

  it('safely handles unconfigured Firebase mode across read/write helpers', async () => {
    firebaseMockState.isFirebaseConfigured = false;
    firebaseMockState.db = null;

    const onUpdate = vi.fn();
    subscribeUserCollabPlaylists('u1', onUpdate, vi.fn());
    expect(onUpdate).toHaveBeenCalledWith([]);
    expect(await fetchCollabPlaylistPreview('cpl_1')).toBeNull();
    expect(
      await addTracksToCollabPlaylist(
        {
          id: 'cpl_1',
          name: 'Test',
          ownerUid: 'u1',
          ownerName: 'U1',
          memberUids: ['u1'],
          tracks: [],
          active: true,
          createdAt: 1,
          updatedAt: 1,
        },
        [makeTrack(1)],
        { uid: 'u1', name: 'U1' }
      )
    ).toBe(0);
    await expect(
      joinCollaborativePlaylist('cpl_1', { uid: 'u2', name: 'U2' })
    ).rejects.toThrow(/Firebase is not configured/i);
  });
});
