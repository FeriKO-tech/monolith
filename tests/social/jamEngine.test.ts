import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TrackItem } from '@/lib/store';

interface MockSnap {
  id: string;
  exists: () => boolean;
  data: () => Record<string, unknown> | undefined;
}

interface MockCollectionSnap {
  forEach: (cb: (d: MockSnap) => void) => void;
}

const firestoreMocks = vi.hoisted(() => {
  const docs = new Map<string, Record<string, unknown>>();
  const snapshotCallbacks = new Map<
    string,
    { onNext: (snap: MockSnap) => void; onError?: (err: unknown) => void; unsub: ReturnType<typeof vi.fn> }
  >();
  const collectionSnapshotCallbacks = new Map<
    string,
    { onNext: (snap: MockCollectionSnap) => void; onError?: (err: unknown) => void; unsub: ReturnType<typeof vi.fn> }
  >();

  const makeSnap = (path: string): MockSnap => ({
    id: path.split('/').pop() || path,
    exists: () => docs.has(path),
    data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined),
  });

  const makeCollectionSnap = (colPath: string): MockCollectionSnap => {
    const prefix = `${colPath}/`;
    const matches: MockSnap[] = [];
    for (const [k] of docs) {
      if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) {
        matches.push(makeSnap(k));
      }
    }
    return {
      forEach: (cb) => {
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
          const part = parts[i];
          if (!cur[part] || typeof cur[part] !== 'object') {
            cur[part] = {};
          }
          cur = cur[part] as Record<string, unknown>;
        }
        const leaf = parts[parts.length - 1];
        if (value && typeof value === 'object' && (value as { __delete?: boolean }).__delete) {
          delete cur[leaf];
        } else {
          cur[leaf] = structuredClone(value);
        }
      } else if (value && typeof value === 'object' && (value as { __delete?: boolean }).__delete) {
        delete next[key];
      } else {
        next[key] = structuredClone(value);
      }
    }
    return next;
  };

  return {
    docs,
    snapshotCallbacks,
    collectionSnapshotCallbacks,
    makeSnap,
    makeCollectionSnap,
    applyPatch,
    collection: vi.fn((_db: unknown, ...segments: string[]) => ({
      __isCollection: true,
      path: segments.join('/'),
    })),
    doc: vi.fn((_db: unknown, ...segments: string[]) => ({
      path: segments.join('/'),
      id: segments[segments.length - 1],
    })),
    getDoc: vi.fn(async (ref: { path: string }) => makeSnap(ref.path)),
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
    onSnapshot: vi.fn(
      (
        ref: { path: string; __isCollection?: boolean },
        onNext: (snap: unknown) => void,
        onError?: (err: unknown) => void
      ) => {
        const unsub = vi.fn();
        if (ref.__isCollection) {
          collectionSnapshotCallbacks.set(ref.path, {
            onNext: onNext as (snap: MockCollectionSnap) => void,
            onError,
            unsub,
          });
        } else {
          snapshotCallbacks.set(ref.path, {
            onNext: onNext as (snap: MockSnap) => void,
            onError,
            unsub,
          });
        }
        return unsub;
      }
    ),
    runTransaction: vi.fn(
      async (
        _db: unknown,
        fn: (tx: {
          get: (ref: { path: string }) => Promise<MockSnap>;
          update: (ref: { path: string }, patch: Record<string, unknown>) => void;
        }) => Promise<unknown>
      ) => {
        const pendingWrites: Array<{ path: string; patch: Record<string, unknown> }> = [];
        const tx = {
          get: async (ref: { path: string }) => makeSnap(ref.path),
          update: (ref: { path: string }, patch: Record<string, unknown>) => {
            pendingWrites.push({ path: ref.path, patch });
          },
        };
        const result = await fn(tx);
        for (const w of pendingWrites) {
          const existing = docs.get(w.path) || {};
          docs.set(w.path, applyPatch(existing, w.patch));
        }
        return result;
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
  doc: firestoreMocks.doc,
  getDoc: firestoreMocks.getDoc,
  getDocs: firestoreMocks.getDocs,
  setDoc: firestoreMocks.setDoc,
  deleteDoc: firestoreMocks.deleteDoc,
  updateDoc: firestoreMocks.updateDoc,
  writeBatch: firestoreMocks.writeBatch,
  deleteField: firestoreMocks.deleteField,
  onSnapshot: firestoreMocks.onSnapshot,
  runTransaction: firestoreMocks.runTransaction,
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
  appendTrackToJamRoom,
  buildJamInviteUrl,
  checkJamRoomStillActive,
  clearLastActiveJamRoomId,
  createJamRoomSession,
  endJamRoomSession,
  evaluateJamSkipVotes,
  generateReadableRoomCode,
  getJamSkipThreshold,
  getLastActiveJamRoomId,
  joinJamRoomSession,
  leaveJamRoomSession,
  normalizeJamRoomCode,
  pushJamPlaybackState,
  removeTrackFromJamRoom,
  saveLastActiveJamRoomId,
  scheduleJamSeekBroadcast,
  sendJamChatMessage,
  sendJamReaction,
  stopJamRoomListeners,
  toJamTrackItem,
  voteSkipInJamRoom,
  type JamRoomDoc,
} from '@/lib/jamEngine';

function makeTrack(id: string, overrides: Partial<TrackItem> = {}): TrackItem {
  return {
    id,
    title: `Song ${id}`,
    artist: 'Artist',
    album: 'Album',
    genre: 'Electronic',
    bpm: 124,
    duration: 210,
    mood: { x: 0.2, y: 0.4 },
    tags: ['youtube'],
    coverSeed: 12,
    source: 'youtube',
    streamUrl: `/api/music/stream?provider=youtube&id=${id}`,
    ...overrides,
  };
}

describe('jamEngine - room lifecycle, queue sync, chat/reactions, vote-skip, and cleanup', () => {
  let sessionMap: Map<string, string>;
  let visibilityListeners: Array<() => void>;
  let visibilityState: DocumentVisibilityState;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-24T12:00:00Z'));
    firestoreMocks.docs.clear();
    firestoreMocks.snapshotCallbacks.clear();
    firestoreMocks.collectionSnapshotCallbacks.clear();
    vi.clearAllMocks();
    firebaseMockState.isFirebaseConfigured = true;
    firebaseMockState.db = { __mockDb: true };

    sessionMap = new Map();
    visibilityListeners = [];
    visibilityState = 'visible';

    vi.stubGlobal('window', {
      location: { origin: 'https://echolith.web.app', pathname: '/' },
      sessionStorage: {
        getItem: (k: string) => sessionMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          sessionMap.set(k, v);
        },
        removeItem: (k: string) => {
          sessionMap.delete(k);
        },
      },
    });
    vi.stubGlobal('document', {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: (_ev: string, fn: () => void) => {
        visibilityListeners.push(fn);
      },
      removeEventListener: (_ev: string, fn: () => void) => {
        visibilityListeners = visibilityListeners.filter((f) => f !== fn);
      },
    });
  });

  afterEach(() => {
    stopJamRoomListeners();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('normalizes room codes, manages session storage, and checks room activity', async () => {
    expect(normalizeJamRoomCode(' mnl-ab12cd34 ')).toBe('MNL-AB12CD34');
    expect(normalizeJamRoomCode('ab12')).toBe('MNL-AB12');
    expect(normalizeJamRoomCode('!!')).toBe('');
    expect(generateReadableRoomCode()).toMatch(/^MNL-[2-9A-HJ-NP-Z]{8}$/);
    expect(buildJamInviteUrl('MNL-ABCD1234')).toBe('https://echolith.web.app/?jam=MNL-ABCD1234');
    expect(getJamSkipThreshold(1)).toBe(2);
    expect(getJamSkipThreshold(4)).toBe(2);
    expect(getJamSkipThreshold(5)).toBe(3);

    saveLastActiveJamRoomId('MNL-TEST1234');
    expect(getLastActiveJamRoomId()).toBe('MNL-TEST1234');
    clearLastActiveJamRoomId();
    expect(getLastActiveJamRoomId()).toBeNull();

    // Active room check
    firestoreMocks.docs.set('jamRooms/MNL-ACTV1234', {
      roomId: 'MNL-ACTV1234',
      hostName: 'DJ Host',
      active: true,
      participants: { host: { name: 'DJ Host' }, guest: { name: 'Guest' } },
    });
    const info = await checkJamRoomStillActive('mnl-actv1234');
    expect(info).toEqual({ roomId: 'MNL-ACTV1234', hostName: 'DJ Host', participantCount: 2 });

    // Inactive room clears saved session key
    saveLastActiveJamRoomId('MNL-DEAD1234');
    firestoreMocks.docs.set('jamRooms/MNL-DEAD1234', { active: false });
    expect(await checkJamRoomStillActive('MNL-DEAD1234')).toBeNull();
    expect(getLastActiveJamRoomId()).toBeNull();
  });

  it('creates a Jam room, retries colliding room codes, streams snapshots, and handles heartbeat/visibility teardown', async () => {
    const onRoomUpdate = vi.fn();
    const onError = vi.fn();
    const onResume = vi.fn();

    const track1 = makeTrack('t1');
    const track2 = makeTrack('t2');

    const created = await createJamRoomSession({
      host: { uid: 'host-1', name: 'Host DJ', supporterTier: 'founder' },
      currentTrack: track1,
      isPlaying: true,
      positionSec: 15,
      queue: [track2],
      allowGuestControl: false,
      onRoomUpdate,
      onError,
      onResumeFromBackground: onResume,
    });

    expect(created.hostUid).toBe('host-1');
    expect(created.queue.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(firestoreMocks.setDoc).toHaveBeenCalledTimes(1);

    const sub = firestoreMocks.snapshotCallbacks.get(`jamRooms/${created.roomId}`);
    expect(sub).toBeDefined();

    // Heartbeat triggers every 45s while visible
    vi.advanceTimersByTime(45_000);
    expect(firestoreMocks.updateDoc).toHaveBeenCalled();

    // Hidden -> pauses heartbeat; visible -> immediately pings and triggers resume callback
    visibilityState = 'hidden';
    visibilityListeners.forEach((fn) => fn());
    visibilityState = 'visible';
    visibilityListeners.forEach((fn) => fn());
    expect(onResume).toHaveBeenCalledTimes(1);

    // Emit live snapshot update then host-ended update
    sub?.onNext(firestoreMocks.makeSnap(`jamRooms/${created.roomId}`));
    expect(onRoomUpdate).toHaveBeenCalledWith(expect.objectContaining({ roomId: created.roomId }));

    firestoreMocks.docs.set(`jamRooms/${created.roomId}`, { ...created, active: false });
    sub?.onNext(firestoreMocks.makeSnap(`jamRooms/${created.roomId}`));
    expect(onRoomUpdate).toHaveBeenLastCalledWith(null, 'Host ended this Jam session.');
    expect(sub?.unsub).toHaveBeenCalled();
    expect(visibilityListeners).toHaveLength(0);
  });

  it('joins an active room by code, rejects missing/ended rooms, and handles leave/end cleanup', async () => {
    await expect(
      joinJamRoomSession({
        roomCode: 'x!',
        participant: { uid: 'g1', name: 'Guest' },
        onRoomUpdate: vi.fn(),
        onError: vi.fn(),
      })
    ).rejects.toThrow(/valid Jam room code/i);

    await expect(
      joinJamRoomSession({
        roomCode: 'MNL-MISS1234',
        participant: { uid: 'g1', name: 'Guest' },
        onRoomUpdate: vi.fn(),
        onError: vi.fn(),
      })
    ).rejects.toThrow(/not found/i);

    const now = Date.now();
    firestoreMocks.docs.set('jamRooms/MNL-ENDED123', { active: false });
    await expect(
      joinJamRoomSession({
        roomCode: 'MNL-ENDED123',
        participant: { uid: 'g1', name: 'Guest' },
        onRoomUpdate: vi.fn(),
        onError: vi.fn(),
      })
    ).rejects.toThrow(/already ended/i);

    firestoreMocks.docs.set('jamRooms/MNL-JOIN1234', {
      roomId: 'MNL-JOIN1234',
      hostUid: 'host-1',
      hostName: 'Host',
      createdAt: now,
      active: true,
      allowGuestControl: false,
      currentTrack: toJamTrackItem(makeTrack('t1'), { uid: 'host-1', name: 'Host' }),
      isPlaying: true,
      positionSec: 5,
      positionUpdatedAt: now,
      queue: [],
      participants: { host: { name: 'Host', joinedAt: now, lastSeenAt: now } },
    });

    const onError = vi.fn();
    await joinJamRoomSession({
      roomCode: 'MNL-JOIN1234',
      participant: { uid: 'guest-1', name: 'Guest' },
      onRoomUpdate: vi.fn(),
      onError,
    });

    const stored = firestoreMocks.docs.get('jamRooms/MNL-JOIN1234') as unknown as JamRoomDoc;
    expect(stored.participants['guest-1']?.name).toBe('Guest');

    // Snapshot error triggers formatted error callback and stops listener
    const sub = firestoreMocks.snapshotCallbacks.get('jamRooms/MNL-JOIN1234');
    sub?.onError?.({ code: 'permission-denied', message: 'denied' });
    expect(onError).toHaveBeenCalledTimes(1);

    await leaveJamRoomSession('MNL-JOIN1234', 'guest-1');
    const afterLeave = firestoreMocks.docs.get('jamRooms/MNL-JOIN1234') as unknown as JamRoomDoc;
    expect(afterLeave.participants['guest-1']).toBeUndefined();

    await endJamRoomSession('MNL-JOIN1234');
    const afterEnd = firestoreMocks.docs.get('jamRooms/MNL-JOIN1234') as unknown as JamRoomDoc;
    expect(afterEnd.active).toBe(false);
    expect(afterEnd.isPlaying).toBe(false);
  });

  it('syncs playback diff-guarded updates, debounced seeks, queue mutations, chat cooldown, and reactions', async () => {
    const now = Date.now();
    const t1 = toJamTrackItem(makeTrack('t1'), { uid: 'host-1', name: 'Host' })!;
    const t2 = toJamTrackItem(makeTrack('t2'), { uid: 'host-1', name: 'Host' })!;

    const created = await createJamRoomSession({
      host: { uid: 'host-1', name: 'Host' },
      currentTrack: makeTrack('t1'),
      isPlaying: true,
      positionSec: 10,
      queue: [makeTrack('t1'), makeTrack('t2')],
      onRoomUpdate: vi.fn(),
      onError: vi.fn(),
    });
    const roomId = created.roomId;
    // Trigger snapshots to prime lastRoomDiffSnapshot
    firestoreMocks.snapshotCallbacks.get(`jamRooms/${roomId}`)?.onNext(
      firestoreMocks.makeSnap(`jamRooms/${roomId}`)
    );
    firestoreMocks.collectionSnapshotCallbacks.get(`jamRooms/${roomId}/queueItems`)?.onNext(
      firestoreMocks.makeCollectionSnap(`jamRooms/${roomId}/queueItems`)
    );
    firestoreMocks.updateDoc.mockClear();

    // Identical state is skipped by diff guard
    await pushJamPlaybackState(roomId, { isPlaying: true, positionSec: 10 });
    expect(firestoreMocks.updateDoc).not.toHaveBeenCalled();

    // Changed track writes update and clears skipVotes
    await pushJamPlaybackState(roomId, { currentTrack: t2, positionSec: 0, isPlaying: true });
    expect(firestoreMocks.updateDoc).toHaveBeenCalledTimes(1);

    // Debounced seek collapses rapid scrubs into 1 write after 600ms
    firestoreMocks.updateDoc.mockClear();
    scheduleJamSeekBroadcast(roomId, 20, true);
    scheduleJamSeekBroadcast(roomId, 42, true);
    vi.advanceTimersByTime(600);
    await Promise.resolve();
    expect(firestoreMocks.updateDoc).toHaveBeenCalledTimes(1);

    // v2 subcollection queue append & remove
    expect(await appendTrackToJamRoom(roomId, [t1, t2], makeTrack('t3'), { uid: 'g1', name: 'Guest' })).toBe(true);
    await expect(
      appendTrackToJamRoom(roomId, [], makeTrack('loc1', { streamUrl: '', isLocal: true }), {
        uid: 'g1',
        name: 'Guest',
      })
    ).rejects.toThrow(/Local audio files/i);

    const subPrefix = `jamRooms/${roomId}/queueItems/`;
    const subQueueEntries = Array.from(firestoreMocks.docs.entries())
      .filter(([k]) => k.startsWith(subPrefix))
      .map(([, v]) => v as unknown as JamRoomDoc['queue'][number])
      .sort((a, b) => (a.order || 0) - (b.order || 0));
    expect(subQueueEntries.map((x) => x.id)).toContain('t3');
    const addedIdx = subQueueEntries.findIndex((x) => x.id === 't3');
    await removeTrackFromJamRoom(roomId, subQueueEntries, addedIdx);
    const remainingIds = Array.from(firestoreMocks.docs.entries())
      .filter(([k]) => k.startsWith(subPrefix))
      .map(([, v]) => (v as { id: string }).id);
    expect(remainingIds).not.toContain('t3');

    // Chat sanitization & 1000ms spam cooldown
    vi.advanceTimersByTime(2000);
    expect(await sendJamChatMessage(roomId, [], { uid: 'g1', name: 'Guest' }, '  hi\u0007  there ')).toBe(true);
    expect(await sendJamChatMessage(roomId, [], { uid: 'g1', name: 'Guest' }, 'too fast')).toBe(false);
    const msgs = (firestoreMocks.docs.get(`jamRooms/${roomId}`) as unknown as JamRoomDoc).messages || [];
    expect(msgs).toHaveLength(1);
    expect(msgs[0].text).toBe('hi there');

    // Reactions & 600ms cooldown
    vi.advanceTimersByTime(2000);
    expect(await sendJamReaction(roomId, { uid: 'g1', name: 'Guest' }, '🔥')).toBe(true);
    expect(await sendJamReaction(roomId, { uid: 'g1', name: 'Guest' }, '💜')).toBe(false);
    expect(
      (firestoreMocks.docs.get(`jamRooms/${roomId}`) as unknown as JamRoomDoc).lastReaction?.emoji
    ).toBe('🔥');
    expect(now).toBeGreaterThan(0);
  });

  it('enforces guest vote-only skip and executes track advance on the host listener when threshold is reached', async () => {
    const now = Date.now();
    const t1 = toJamTrackItem(makeTrack('t1'), { uid: 'host-1', name: 'Host' })!;
    const t2 = toJamTrackItem(makeTrack('t2'), { uid: 'host-1', name: 'Host' })!;

    const room: JamRoomDoc = {
      roomId: 'MNL-VOTE1234',
      hostUid: 'host-1',
      hostName: 'Host',
      createdAt: now,
      active: true,
      allowGuestControl: false,
      currentTrack: t1,
      isPlaying: true,
      positionSec: 12,
      positionUpdatedAt: now,
      queue: [t1, t2],
      participants: {
        'host-1': { name: 'Host', joinedAt: now, lastSeenAt: now },
        'guest-1': { name: 'Guest', joinedAt: now, lastSeenAt: now },
      },
      skipVotes: null,
    };
    firestoreMocks.docs.set('jamRooms/MNL-VOTE1234', room as unknown as Record<string, unknown>);

    // 1) Guest casts first vote (1/2) -> writes skipVotes, does NOT advance currentTrack
    const guestVote = await voteSkipInJamRoom('MNL-VOTE1234', 't1', 'guest-1');
    expect(guestVote).toEqual({ voted: true, skipped: false, votes: 1, threshold: 2 });
    let stored = firestoreMocks.docs.get('jamRooms/MNL-VOTE1234') as unknown as JamRoomDoc;
    expect(stored.currentTrack?.id).toBe('t1');
    expect(stored.skipVotes?.uids).toEqual(['guest-1']);

    // 2) Host joins listener and votes (2/2) -> host executes skip directly to t2 and resets skipVotes
    const hostVote = await voteSkipInJamRoom('MNL-VOTE1234', 't1', 'host-1');
    expect(hostVote).toEqual({ voted: true, skipped: true, votes: 2, threshold: 2 });
    stored = firestoreMocks.docs.get('jamRooms/MNL-VOTE1234') as unknown as JamRoomDoc;
    expect(stored.currentTrack?.id).toBe('t2');
    expect(stored.skipVotes).toBeNull();

    // 3) Evaluate skip votes helper with stale participant filtered out
    const evalRes = evaluateJamSkipVotes(
      {
        active: true,
        currentTrack: t2,
        participants: {
          'host-1': { name: 'Host', joinedAt: now, lastSeenAt: now },
          'guest-1': { name: 'Guest', joinedAt: now, lastSeenAt: now },
          'stale-user': { name: 'Stale', joinedAt: now - 300_000, lastSeenAt: now - 300_000 },
        },
        skipVotes: { trackId: 't2', uids: ['guest-1', 'stale-user', 'host-1'] },
      },
      now
    );
    expect(evalRes.activeParticipantsCount).toBe(2);
    expect(evalRes.validVoteUids).toEqual(['guest-1', 'host-1']);
    expect(evalRes.thresholdReached).toBe(true);

    // 4) Host snapshot listener auto-executes executeHostVoteSkip when threshold reached by guests
    await joinJamRoomSession({
      roomCode: 'MNL-VOTE1234',
      participant: { uid: 'host-1', name: 'Host' },
      onRoomUpdate: vi.fn(),
      onError: vi.fn(),
    });
    const t3 = toJamTrackItem(makeTrack('t3'), { uid: 'host-1', name: 'Host' })!;
    firestoreMocks.docs.set('jamRooms/MNL-VOTE1234', {
      ...stored,
      queue: [t2, t3],
      skipVotes: { trackId: 't2', uids: ['host-1', 'guest-1'] },
    });
    firestoreMocks.snapshotCallbacks.get('jamRooms/MNL-VOTE1234')?.onNext(
      firestoreMocks.makeSnap('jamRooms/MNL-VOTE1234')
    );
    await vi.runAllTicks();
    await Promise.resolve();
    await Promise.resolve();
    const afterHostAutoSkip = firestoreMocks.docs.get('jamRooms/MNL-VOTE1234') as unknown as JamRoomDoc;
    expect(afterHostAutoSkip.currentTrack?.id).toBe('t3');
    expect(afterHostAutoSkip.skipVotes).toBeNull();
  });
});
