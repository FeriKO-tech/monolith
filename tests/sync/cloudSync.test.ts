import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeTasteProfile } from '@/lib/tasteEngine';
import { DEFAULT_THEME_CONFIG } from '@/lib/themeEngine';

interface MockDocSnap {
  exists: () => boolean;
  data: () => Record<string, unknown> | undefined;
  metadata: { hasPendingWrites: boolean };
}

const firestoreMocks = vi.hoisted(() => {
  const docs = new Map<string, Record<string, unknown>>();
  let snapshotSub: {
    onNext: (snap: MockDocSnap) => void;
    onError?: (err: unknown) => void;
    unsub: ReturnType<typeof vi.fn>;
  } | null = null;

  const makeSnap = (path: string, hasPendingWrites = false): MockDocSnap => ({
    exists: () => docs.has(path),
    data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined),
    metadata: { hasPendingWrites },
  });

  return {
    docs,
    getSnapshotSub: () => snapshotSub,
    makeSnap,
    doc: vi.fn((_db: unknown, ...segs: string[]) => ({ path: segs.join('/') })),
    getDoc: vi.fn(async (ref: { path: string }) => makeSnap(ref.path)),
    setDoc: vi.fn(async (ref: { path: string }, payload: Record<string, unknown>) => {
      const prev = docs.get(ref.path) || {};
      docs.set(ref.path, { ...prev, ...structuredClone(payload) });
    }),
    onSnapshot: vi.fn(
      (
        _ref: unknown,
        onNext: (snap: MockDocSnap) => void,
        onError?: (err: unknown) => void
      ) => {
        const unsub = vi.fn();
        snapshotSub = { onNext, onError, unsub };
        return unsub;
      }
    ),
    serverTimestamp: vi.fn(() => ({ __serverTimestamp: true })),
    disableNetwork: vi.fn(async () => {}),
    enableNetwork: vi.fn(async () => {}),
  };
});

const firebaseMockState = vi.hoisted(() => ({
  isFirebaseConfigured: true,
  db: { __mockDb: true } as unknown,
}));

vi.mock('firebase/firestore', () => ({
  doc: firestoreMocks.doc,
  getDoc: firestoreMocks.getDoc,
  setDoc: firestoreMocks.setDoc,
  onSnapshot: firestoreMocks.onSnapshot,
  serverTimestamp: firestoreMocks.serverTimestamp,
  disableNetwork: firestoreMocks.disableNetwork,
  enableNetwork: firestoreMocks.enableNetwork,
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
  flushCloudSyncNow,
  mergeLocalAndCloud,
  registerCloudSyncHooks,
  scheduleCloudSync,
  setCloudSyncStatusListener,
  setHandoffCandidateListener,
  startCloudSync,
  stopCloudSync,
  writePlaybackStateNow,
  type CloudPlaybackState,
  type CloudProfileData,
} from '@/lib/cloudSync';

function createLocalStorageStub() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  };
}

function makeBaseProfile(overrides: Partial<CloudProfileData> = {}): CloudProfileData {
  return {
    likedIds: {},
    playlists: [],
    deletedPlaylistIds: {},
    savedOnlineTracks: [],
    customDspPresets: [],
    followedArtists: [],
    friendUids: [],
    tasteProfile: normalizeTasteProfile({}),
    dspPreset: 'original',
    eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    crossfadeDuration: 0,
    autoRadio: true,
    autoGain: false,
    preservesPitch: true,
    audioQuality: 'high',
    autoCacheLikesWifi: false,
    tasteOnboardingDone: false,
    shareActivityPublicly: true,
    locale: 'en',
    hiddenSystemPlaylistIds: [],
    themeConfig: { ...DEFAULT_THEME_CONFIG },
    ...overrides,
  };
}

describe('cloudSync - conflict-free merging, tombstones, duration healing, and snapshot sync', () => {
  let ls: ReturnType<typeof createLocalStorageStub>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T00:00:00Z'));
    firestoreMocks.docs.clear();
    vi.clearAllMocks();
    firebaseMockState.isFirebaseConfigured = true;
    firebaseMockState.db = { __mockDb: true };
    ls = createLocalStorageStub();

    vi.stubGlobal('localStorage', ls);
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    });
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
  });

  afterEach(() => {
    stopCloudSync();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('merges likes, tombstoned playlists, iOS 2x duration healing, taste weights, and followed artists', () => {
    const now = Date.now();
    const cloudTaste = normalizeTasteProfile({});
    cloudTaste.artistWeights = { kavinsky: 12, stale: 5 };
    cloudTaste.artistUpdatedAt = { kavinsky: 100, stale: 500 };
    cloudTaste.recentPlays = [
      {
        videoId: 'abc12345678',
        title: 'Nightcall',
        artist: 'Kavinsky',
        playCount: 3,
        completedCount: 2,
        skipCount: 0,
        lastPlayedAt: 1000,
      },
    ];
    cloudTaste.pulseStats.totalListenSeconds = 500;
    cloudTaste.pulseStats.streakDays = 4;
    cloudTaste.pulseStats.lastActiveDate = '2026-12-25';

    const localTaste = normalizeTasteProfile({});
    localTaste.artistWeights = { kavinsky: 25, stale: 99 };
    localTaste.artistUpdatedAt = { kavinsky: 200, stale: 100 };
    localTaste.recentPlays = [
      {
        videoId: 'abc12345678',
        title: 'Nightcall (Remaster)',
        artist: 'Kavinsky',
        playCount: 5,
        completedCount: 4,
        skipCount: 1,
        lastPlayedAt: 2000,
      },
    ];
    localTaste.pulseStats.totalListenSeconds = 300;
    localTaste.pulseStats.streakDays = 2;
    localTaste.pulseStats.lastActiveDate = '2026-12-24';

    const cloud = makeBaseProfile({
      likedIds: { 'yt-1': true, 'track-01': true },
      playlists: [
        { id: 'pl-deleted', name: 'Old Deleted', trackIds: ['yt-1'], createdAt: now - 5000, updatedAt: now - 2000 },
        { id: 'pl-keep', name: 'Cloud Name', trackIds: ['yt-1'], createdAt: now - 5000, updatedAt: now - 500 },
      ],
      savedOnlineTracks: [
        {
          id: 'yt-1',
          title: 'Track 1',
          artist: 'Artist 1',
          album: 'Album',
          genre: 'Electronic',
          bpm: 120,
          duration: 180,
          mood: { x: 0, y: 0 },
          tags: ['youtube'],
          coverSeed: 1,
          source: 'youtube',
          streamUrl: '/api/music/stream?provider=youtube&id=1',
          savedAt: now,
        },
        {
          id: 'yt-2',
          title: 'Poisoned Cloud',
          artist: 'Artist 2',
          album: 'Album',
          genre: 'Electronic',
          bpm: 120,
          duration: 360, // ~2x iOS poisoned
          mood: { x: 0, y: 0 },
          tags: ['youtube'],
          coverSeed: 2,
          source: 'youtube',
          streamUrl: '/api/music/stream?provider=youtube&id=2',
          savedAt: now,
        },
      ],
      followedArtists: [{ id: 'UC1', name: 'Kavinsky', followedAt: 100 }],
      friendUids: ['friend-a'],
      tasteProfile: cloudTaste,
      dspPreset: 'cyber',
      locale: 'ru',
    });

    const local = makeBaseProfile({
      likedIds: { 'yt-2': true },
      playlists: [
        { id: 'pl-keep', name: 'Older Local Name', trackIds: ['yt-2'], createdAt: now - 5000, updatedAt: now - 1500 },
      ],
      deletedPlaylistIds: { 'pl-deleted': now - 1000 },
      savedOnlineTracks: [
        {
          id: 'yt-1',
          title: 'Track 1',
          artist: 'Artist 1',
          album: 'Album',
          genre: 'Electronic',
          bpm: 120,
          duration: 360, // Local iOS inflated 2x
          mood: { x: 0, y: 0 },
          tags: ['youtube'],
          coverSeed: 1,
          source: 'youtube',
          streamUrl: '/api/music/stream?provider=youtube&id=1',
          savedAt: now,
        },
        {
          id: 'yt-2',
          title: 'Clean Local',
          artist: 'Artist 2',
          album: 'Album',
          genre: 'Electronic',
          bpm: 120,
          duration: 180,
          mood: { x: 0, y: 0 },
          tags: ['youtube'],
          coverSeed: 2,
          source: 'youtube',
          streamUrl: '/api/music/stream?provider=youtube&id=2',
          savedAt: now,
        },
      ],
      followedArtists: [{ name: 'kavinsky', thumbnail: 'https://img.example/k.jpg', followedAt: 250 }],
      friendUids: ['friend-b'],
      tasteProfile: localTaste,
    });

    const merged = mergeLocalAndCloud(cloud, local);

    // Likes merge cleanly and strip legacy demo track-01
    expect(merged.likedIds).toEqual({ 'yt-1': true, 'yt-2': true });
    // Deleted playlist stays tombstoned and newer cloud playlist wins
    expect(merged.playlists.map((p) => p.id)).toEqual(['pl-keep']);
    expect(merged.playlists[0].name).toBe('Cloud Name');
    // iOS 2x duration corruption healed in BOTH directions (cloud->local and local->cloud)
    expect(merged.savedOnlineTracks.find((t) => t.id === 'yt-1')?.duration).toBe(180);
    expect(merged.savedOnlineTracks.find((t) => t.id === 'yt-2')?.duration).toBe(180);
    // Artist weights honor fresher timestamp
    expect(merged.tasteProfile.artistWeights.kavinsky).toBe(25);
    expect(merged.tasteProfile.artistWeights.stale).toBe(5);
    expect(merged.tasteProfile.recentPlays[0].playCount).toBe(5);
    expect(merged.tasteProfile.pulseStats.totalListenSeconds).toBe(500);
    expect(merged.tasteProfile.pulseStats.streakDays).toBe(4);
    // Followed artists deduped by case-insensitive name preserving ID + thumbnail
    expect(merged.followedArtists).toHaveLength(1);
    expect(merged.followedArtists?.[0]).toMatchObject({
      id: 'UC1',
      thumbnail: 'https://img.example/k.jpg',
      followedAt: 250,
    });
    expect(merged.friendUids).toEqual(['friend-a', 'friend-b']);
    expect(merged.dspPreset).toBe('cyber');
    expect(merged.locale).toBe('ru');
  });

  it('handles full startCloudSync lifecycle, remote updates, handoff writes, debounce, and immediate flush', async () => {
    const statuses: string[] = [];
    const appliedProfiles: CloudProfileData[] = [];
    const handoffs: Array<CloudPlaybackState | null> = [];
    let localProfile = makeBaseProfile({ likedIds: { 'yt-local': true } });

    setCloudSyncStatusListener((s) => statuses.push(s));
    setHandoffCandidateListener((h) => handoffs.push(h));
    registerCloudSyncHooks({
      collectLocalState: () => localProfile,
      applyCloudState: (data) => {
        appliedProfiles.push(data);
        localProfile = data;
      },
    });

    const onGuestMigrated = vi.fn();
    startCloudSync('uid-1', {
      expectGuestMigration: true,
      onGuestMigrationSynced: onGuestMigrated,
    });

    const sub = firestoreMocks.getSnapshotSub();
    expect(sub).not.toBeNull();

    // 1) Initial snapshot does not exist yet -> creates cloud profile and triggers guest migration callback
    await sub?.onNext(firestoreMocks.makeSnap('users/uid-1/profile/main'));
    expect(firestoreMocks.setDoc).toHaveBeenCalledTimes(1);
    expect(onGuestMigrated).toHaveBeenCalledTimes(1);
    expect(statuses[statuses.length - 1]).toBe('synced');

    // 2) Debounced scheduleCloudSync batches rapid mutations into 1 write after 4.5s
    firestoreMocks.setDoc.mockClear();
    localProfile = makeBaseProfile({ likedIds: { 'yt-local': true, 'yt-new': true } });
    scheduleCloudSync();
    scheduleCloudSync();
    vi.advanceTimersByTime(4500);
    await Promise.resolve();
    expect(firestoreMocks.setDoc).toHaveBeenCalledTimes(1);

    // 3) flushCloudSyncNow bypasses debounce immediately
    firestoreMocks.setDoc.mockClear();
    localProfile = makeBaseProfile({ likedIds: { 'yt-local': true }, deletedPlaylistIds: { 'pl-x': 999 } });
    expect(await flushCloudSyncNow()).toBe(true);
    expect(firestoreMocks.setDoc).toHaveBeenCalledTimes(1);

    // 4) writePlaybackStateNow writes once and deduplicates identical fingerprints
    firestoreMocks.setDoc.mockClear();
    const playbackState: CloudPlaybackState = {
      track: {
        id: 'yt-h1',
        title: 'Handoff Song',
        artist: 'Artist',
        album: 'Album',
        genre: 'Electronic',
        bpm: 120,
        duration: 200,
        mood: { x: 0, y: 0 },
        tags: ['youtube'],
        coverSeed: 1,
        source: 'youtube',
        streamUrl: '/api/music/stream?provider=youtube&id=h1',
      },
      positionSec: 42,
      queueSnapshot: [],
      queueIndex: 0,
      updatedAt: Date.now(),
      deviceLabel: 'Desktop',
      deviceId: 'dev-1',
    };
    await writePlaybackStateNow(playbackState);
    await writePlaybackStateNow(playbackState);
    expect(firestoreMocks.setDoc).toHaveBeenCalledTimes(1);

    // 5) Remote update from another client applies profile + delivers handoff candidate
    firestoreMocks.docs.set('users/uid-1/profile/main', {
      ...makeBaseProfile({ likedIds: { 'yt-remote': true } }),
      playbackState,
      clientId: 'client-other-device',
    });
    await sub?.onNext(firestoreMocks.makeSnap('users/uid-1/profile/main'));
    expect(appliedProfiles).toHaveLength(1);
    expect(appliedProfiles[0].likedIds).toEqual({ 'yt-remote': true });
    expect(handoffs[handoffs.length - 1]?.track.id).toBe('yt-h1');

    // 6) Stop unsubscribes and resets status to idle
    stopCloudSync();
    expect(sub?.unsub).toHaveBeenCalled();
    expect(statuses[statuses.length - 1]).toBe('idle');
  });
});
