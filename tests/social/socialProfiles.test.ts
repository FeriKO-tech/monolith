import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Playlist, TrackItem } from '@/lib/store';

interface MockDocSnap {
  id: string;
  exists: () => boolean;
  data: () => Record<string, unknown> | undefined;
}

const firestoreMocks = vi.hoisted(() => {
  const docs = new Map<string, Record<string, unknown>>();
  const docSubscriptions = new Map<
    string,
    { onNext: (snap: MockDocSnap) => void; onError?: (err: unknown) => void; unsub: ReturnType<typeof vi.fn> }
  >();
  const querySubscriptions: Array<{
    q: { col: { name: string }; constraints: Array<{ field: string; op: string; val: unknown }> };
    onNext: (snap: { empty: boolean; docs: MockDocSnap[] }) => void;
    onError?: (err: unknown) => void;
    unsub: ReturnType<typeof vi.fn>;
  }> = [];

  const makeSnap = (path: string, id: string): MockDocSnap => ({
    id,
    exists: () => docs.has(path),
    data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined),
  });

  return {
    docs,
    docSubscriptions,
    querySubscriptions,
    makeSnap,
    collection: vi.fn((_db: unknown, name: string) => ({ name })),
    query: vi.fn((col: { name: string }, ...constraints: Array<{ field: string; op: string; val: unknown }>) => ({
      __isQuery: true,
      col,
      constraints,
    })),
    where: vi.fn((field: string, op: string, val: unknown) => ({ field, op, val })),
    doc: vi.fn((_db: unknown, col: string, id: string) => ({ path: `${col}/${id}`, id })),
    getDoc: vi.fn(async (ref: { path: string; id: string }) => makeSnap(ref.path, ref.id)),
    setDoc: vi.fn(
      async (
        ref: { path: string },
        data: Record<string, unknown>,
        options?: { merge?: boolean }
      ) => {
        if (options?.merge && docs.has(ref.path)) {
          docs.set(ref.path, { ...docs.get(ref.path), ...structuredClone(data) });
        } else {
          docs.set(ref.path, structuredClone(data));
        }
      }
    ),
    onSnapshot: vi.fn(
      (
        target: { __isQuery?: boolean; path?: string; col?: { name: string }; constraints?: Array<{ field: string; op: string; val: unknown }> },
        onNext: (snap: unknown) => void,
        onError?: (err: unknown) => void
      ) => {
        const unsub = vi.fn();
        if (target.__isQuery && target.col && target.constraints) {
          querySubscriptions.push({
            q: { col: target.col, constraints: target.constraints },
            onNext: onNext as (snap: { empty: boolean; docs: MockDocSnap[] }) => void,
            onError,
            unsub,
          });
        } else if (target.path) {
          docSubscriptions.set(target.path, {
            onNext: onNext as (snap: MockDocSnap) => void,
            onError,
            unsub,
          });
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
  setDoc: firestoreMocks.setDoc,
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
  buildProfileShareUrl,
  clearNowPlayingPublicProfile,
  computeTasteCompatibility,
  extractProfileTargetFromInput,
  fetchPublicProfileByUid,
  findPublicProfileByCode,
  getFriendCodeForUid,
  isFirestorePermissionDenied,
  isNowPlayingLive,
  markFriendRequestSynced,
  publishPublicProfile,
  respondToFriendRequest,
  sendFriendRequestOrAcceptReverse,
  subscribeAcceptedOutgoingFriendRequests,
  subscribeFriendProfiles,
  subscribeIncomingFriendRequests,
  type PublicUserProfile,
} from '@/lib/socialProfiles';

function makeTrack(id: string, overrides: Partial<TrackItem> = {}): TrackItem {
  return {
    id,
    title: `Song ${id}`,
    artist: 'Chrome Echo',
    album: 'Archive',
    genre: 'Synthwave',
    bpm: 120,
    duration: 210,
    mood: { x: 0.2, y: 0.3 },
    tags: ['youtube'],
    coverSeed: 7,
    source: 'youtube',
    streamUrl: `/api/music/stream?provider=youtube&id=${id}`,
    ...overrides,
  };
}

describe('socialProfiles - public profiles, friendCodes directory, friend requests, and disabled mode', () => {
  beforeEach(() => {
    firestoreMocks.docs.clear();
    firestoreMocks.docSubscriptions.clear();
    firestoreMocks.querySubscriptions.length = 0;
    vi.clearAllMocks();
    firebaseMockState.isFirebaseConfigured = true;
    firebaseMockState.db = { __mockDb: true };
    vi.stubGlobal('window', {
      location: { origin: 'https://echolith.web.app', pathname: '/' },
    });
    vi.stubGlobal('navigator', { onLine: true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('computes deterministic friend codes, parses profile targets, evaluates live status and taste blend', () => {
    const code1 = getFriendCodeForUid('user-alpha-123456');
    const code2 = getFriendCodeForUid('user-alpha-123456');
    expect(code1).toBe(code2);
    expect(code1).toMatch(/^MNL-[A-Z0-9]{6}$/);
    expect(getFriendCodeForUid('')).toBe('MNL-000000');

    expect(buildProfileShareUrl('uid-123')).toBe('https://echolith.web.app/?profile=uid-123');
    expect(extractProfileTargetFromInput('MNL-AB12CD')).toEqual({ friendCode: 'MNL-AB12CD' });
    expect(extractProfileTargetFromInput('https://echolith.web.app/?friend=MNL-AB12CD')).toEqual({
      friendCode: 'MNL-AB12CD',
    });
    expect(extractProfileTargetFromInput('https://echolith.web.app/?profile=uid_long_12345')).toEqual({
      uid: 'uid_long_12345',
    });
    expect(extractProfileTargetFromInput('abcdefghijklmnop1234')).toEqual({
      uid: 'abcdefghijklmnop1234',
    });
    expect(extractProfileTargetFromInput('   ')).toEqual({});

    expect(
      isNowPlayingLive({ id: 't1', title: 'Song', artist: 'Art', updatedAt: Date.now() - 10_000 })
    ).toBe(true);
    expect(
      isNowPlayingLive({ id: 't1', title: 'Song', artist: 'Art', updatedAt: Date.now() - 600_000 })
    ).toBe(false);
    expect(isNowPlayingLive(null)).toBe(false);

    expect(computeTasteCompatibility(['Daft Punk', 'Justice'], ['Daft Punk', 'Justice'])).toBe(99);
    expect(computeTasteCompatibility(['Daft Punk'], ['Metallica'])).toBe(42);
    expect(computeTasteCompatibility([], ['Metallica'])).toBe(58);
    expect(isFirestorePermissionDenied({ code: 'permission-denied' })).toBe(true);
    expect(isFirestorePermissionDenied(new Error('network error'))).toBe(false);
  });

  it('publishes publicProfile + friendCodes directory entry and resolves profiles via friendCodes', async () => {
    const uid = 'alice-uid-001';
    const expectedCode = getFriendCodeForUid(uid);
    const playlist: Playlist = {
      id: 'pl-1',
      name: 'Favorites',
      tracks: [makeTrack('t1')],
      createdAt: 1,
    };

    await publishPublicProfile({
      uid,
      displayName: 'Alice',
      photoURL: 'https://img.example/alice.jpg',
      supporterTier: 'supporter',
      shareActivity: true,
      currentTrack: makeTrack('t1'),
      isPlaying: true,
      topArtists: ['Daft Punk', 'Justice'],
      topSeedIds: ['yt-1'],
      playlists: [playlist],
    });

    const profile = await fetchPublicProfileByUid(uid);
    expect(profile?.displayName).toBe('Alice');
    expect(profile?.friendCode).toBe(expectedCode);
    expect(profile?.nowPlaying?.id).toBe('t1');
    expect(profile?.publicPlaylists).toHaveLength(1);

    // Lookup via friendCodes/{code} -> publicProfiles/{uid}
    const foundByCode = await findPublicProfileByCode(expectedCode);
    expect(foundByCode?.uid).toBe(uid);

    // Missing code and malformed path input return null safely
    expect(await findPublicProfileByCode('MNL-ZZZZZZ')).toBeNull();
    expect(await findPublicProfileByCode('bad/path')).toBeNull();

    await clearNowPlayingPublicProfile(uid);
    const cleared = await fetchPublicProfileByUid(uid);
    expect(cleared?.nowPlaying).toBeNull();
  });

  it('subscribes to friend profiles and manages two-way friend requests including mutual reverse acceptance', async () => {
    const aliceProfile: PublicUserProfile = {
      uid: 'alice',
      displayName: 'Alice',
      friendCode: getFriendCodeForUid('alice'),
      shareActivity: true,
      topArtists: ['Daft Punk'],
      topSeedIds: [],
      publicPlaylists: [],
      updatedAt: Date.now(),
    };
    firestoreMocks.docs.set('publicProfiles/alice', aliceProfile as unknown as Record<string, unknown>);

    const onProfiles = vi.fn();
    const unsubProfiles = subscribeFriendProfiles(['alice'], onProfiles);
    firestoreMocks.docSubscriptions
      .get('publicProfiles/alice')
      ?.onNext(firestoreMocks.makeSnap('publicProfiles/alice', 'alice'));
    expect(onProfiles).toHaveBeenCalledWith({ alice: aliceProfile });
    unsubProfiles();
    expect(firestoreMocks.docSubscriptions.get('publicProfiles/alice')?.unsub).toHaveBeenCalled();

    // Bob sends outgoing request to Alice
    const sentOutcome = await sendFriendRequestOrAcceptReverse({
      fromUser: { uid: 'bob', displayName: 'Bob' },
      targetProfile: aliceProfile,
    });
    expect(sentOutcome).toBe('sent');
    expect(firestoreMocks.docs.get('friendRequests/bob_alice')?.status).toBe('pending');

    // Alice sends request to Bob while Bob's pending request exists -> mutual immediate accept
    const bobProfile: PublicUserProfile = {
      ...aliceProfile,
      uid: 'bob',
      displayName: 'Bob',
      friendCode: getFriendCodeForUid('bob'),
    };
    const mutualOutcome = await sendFriendRequestOrAcceptReverse({
      fromUser: { uid: 'alice', displayName: 'Alice' },
      targetProfile: bobProfile,
    });
    expect(mutualOutcome).toBe('accepted_mutual');
    expect(firestoreMocks.docs.get('friendRequests/bob_alice')?.status).toBe('accepted');

    await respondToFriendRequest('bob_alice', 'declined');
    expect(firestoreMocks.docs.get('friendRequests/bob_alice')?.status).toBe('declined');

    await markFriendRequestSynced('bob_alice');
    expect(firestoreMocks.docs.get('friendRequests/bob_alice')?.status).toBe('synced');

    // Subscriptions for incoming pending and outgoing accepted requests
    const onIncoming = vi.fn();
    const unsubIn = subscribeIncomingFriendRequests('alice', onIncoming);
    const inSub = firestoreMocks.querySubscriptions[0];
    inSub.onNext({
      empty: false,
      docs: [
        {
          id: 'bob_alice',
          exists: () => true,
          data: () => ({ fromUid: 'bob', toUid: 'alice', status: 'pending', createdAt: 200 }),
        },
      ],
    });
    expect(onIncoming).toHaveBeenCalledWith([expect.objectContaining({ id: 'bob_alice' })]);
    unsubIn();

    const onOutgoing = vi.fn();
    const unsubOut = subscribeAcceptedOutgoingFriendRequests('bob', onOutgoing);
    const outSub = firestoreMocks.querySubscriptions[1];
    outSub.onNext({
      empty: false,
      docs: [
        {
          id: 'bob_alice',
          exists: () => true,
          data: () => ({ fromUid: 'bob', toUid: 'alice', status: 'accepted', createdAt: 200 }),
        },
      ],
    });
    expect(onOutgoing).toHaveBeenCalledWith([expect.objectContaining({ id: 'bob_alice' })]);
    unsubOut();

    // Permission denied falls back cleanly to one-way mode
    firestoreMocks.getDoc.mockRejectedValueOnce({ code: 'permission-denied' });
    const fallbackOutcome = await sendFriendRequestOrAcceptReverse({
      fromUser: { uid: 'bob', displayName: 'Bob' },
      targetProfile: aliceProfile,
    });
    expect(fallbackOutcome).toBe('fallback_one_way');
  });

  it('noops safely across all social operations when Firebase is disabled', async () => {
    firebaseMockState.isFirebaseConfigured = false;
    firebaseMockState.db = null;

    await publishPublicProfile({
      uid: 'alice',
      displayName: 'Alice',
      shareActivity: true,
      currentTrack: null,
      isPlaying: false,
      topArtists: [],
      topSeedIds: [],
      playlists: [],
    });
    expect(firestoreMocks.setDoc).not.toHaveBeenCalled();
    expect(await fetchPublicProfileByUid('alice')).toBeNull();
    expect(await findPublicProfileByCode('MNL-ALICE1')).toBeNull();

    const onProfiles = vi.fn();
    subscribeFriendProfiles(['alice'], onProfiles);
    expect(onProfiles).toHaveBeenCalledWith({});

    const onIncoming = vi.fn();
    subscribeIncomingFriendRequests('alice', onIncoming);
    expect(onIncoming).toHaveBeenCalledWith([]);

    const outcome = await sendFriendRequestOrAcceptReverse({
      fromUser: { uid: 'bob', displayName: 'Bob' },
      targetProfile: {
        uid: 'alice',
        displayName: 'Alice',
        friendCode: 'MNL-ALICE1',
        shareActivity: true,
        topArtists: [],
        topSeedIds: [],
        publicPlaylists: [],
        updatedAt: 0,
      },
    });
    expect(outcome).toBe('fallback_one_way');
  });
});
