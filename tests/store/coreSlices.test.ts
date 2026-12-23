import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockAudioEngine } = vi.hoisted(() => ({
  mockAudioEngine: {
    isInitialized: true,
    isDirectElementMode: false,
    isPlaying: false,
    duration: 200,
    init: vi.fn().mockResolvedValue(undefined),
    unlockIosAudioElement: vi.fn(),
    primeForUserGesture: vi.fn(),
    playURL: vi.fn().mockResolvedValue(undefined),
    playBuffer: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(),
    resume: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn(),
    seek: vi.fn(),
    setVolume: vi.fn(),
    toggleMute: vi.fn(() => false),
    setPlaybackRate: vi.fn(),
    setPreservesPitch: vi.fn(),
    setEQBand: vi.fn(),
    setEQPreset: vi.fn(),
    setReverbWet: vi.fn(),
    toggle8D: vi.fn(() => false),
    setAutoGain: vi.fn(),
    setVocalCut: vi.fn(),
    applyDSPPreset: vi.fn(),
    setCrossfadeDuration: vi.fn(),
    setAutoDjEnabled: vi.fn(),
    setAbLoop: vi.fn(),
    clearAbLoop: vi.fn(),
    clearStandbyDeck: vi.fn(),
    cancelActiveTransition: vi.fn(),
    resetTransitionTriggers: vi.fn(),
    prepareForTrackSwitch: vi.fn(),
    preloadNextURL: vi.fn().mockResolvedValue(undefined),
    setSourceType: vi.fn(),
    setExpectedDuration: vi.fn(),
    setBpmDetectionActive: vi.fn(),
    rampMasterGain: vi.fn(),
    hasActiveSource: vi.fn(() => true),
    isStandbyReady: vi.fn(() => false),
    hasStandbyForUrl: vi.fn(() => false),
    getCurrentTime: vi.fn(() => 0),
    getStreamTelemetry: vi.fn(() => ({
      sampleRate: 48000,
      sampleRateHz: 48000,
      sourceType: 'YT STREAM' as const,
      dspActive: false,
      standbyReady: false,
      isUsingElement: true,
      activeSrc: null,
    })),
    setOnBufferingChange: vi.fn(),
    setOnTelemetryChange: vi.fn(),
    setOnTimeUpdate: vi.fn(),
    setOnDurationChange: vi.fn(),
    setOnBpmDetected: vi.fn(),
    setOnEnded: vi.fn(),
    setOnError: vi.fn(),
    setOnAutoplayBlocked: vi.fn(),
    setOnUserSeek: vi.fn(),
    setOnCrossfadeTrigger: vi.fn(),
    setOnGaplessTrigger: vi.fn(),
    setOnPreloadTrigger: vi.fn(),
    addSeekListener: vi.fn(() => () => {}),
    addMediaStateListener: vi.fn(() => () => {}),
    decodeFile: vi.fn(),
  },
}));

vi.mock('@/lib/audioEngine', () => ({
  audioEngine: mockAudioEngine,
  default: mockAudioEngine,
}));

import { useMonolithStore, type TrackItem } from '@/lib/store';
import { mergeSyncedPlaylists, type SyncablePlaylistRef } from '@/lib/playlistTombstones';

function makeTrack(id: string, overrides: Partial<TrackItem> = {}): TrackItem {
  return {
    id,
    title: `Title ${id}`,
    artist: `Artist ${id}`,
    album: 'Test Album',
    genre: 'Electronic',
    bpm: 120,
    duration: 200,
    mood: { x: 0, y: 0 },
    tags: ['youtube'],
    coverSeed: 12,
    source: 'youtube',
    streamUrl: `/api/music/stream?provider=youtube&id=${id.replace(/^yt-/, '')}`,
    ...overrides,
  };
}

function resetStoreState(): void {
  useMonolithStore.setState({
    currentTrack: null,
    isPlaying: false,
    isBuffering: false,
    playbackError: null,
    currentTime: 0,
    volume: 0.8,
    isMuted: false,
    isShuffled: false,
    repeatMode: 'off',
    autoRadio: false,
    isTheaterMode: false,
    sleepTimerMode: 'off',
    sleepTimerEndsAt: null,
    sleepTimerRemainingSec: null,
    loopA: null,
    loopB: null,
    isAbLoopActive: false,
    queue: [],
    queueIndex: -1,
    history: [],
    radioContext: null,
    library: [],
    playlists: [],
    deletedPlaylistIds: {},
    hiddenSystemPlaylistIds: [],
    likedIds: {},
    forYouTracks: [],
    forYouStale: false,
    forYouSignalsSinceFetch: 0,
    trackMetaById: {},
    trackMetaRevision: 0,
  });
}

describe('store core slices - queueSlice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStoreState();
  });

  it('adds tracks, inserts playNextInQueue with duplicate shifting, and maintains queueIndex on remove', () => {
    const t1 = makeTrack('yt-11111111111');
    const t2 = makeTrack('yt-22222222222');
    const t3 = makeTrack('yt-33333333333');
    const t4 = makeTrack('yt-44444444444');

    const store = useMonolithStore;
    store.getState().setQueue([t1, t2, t3]);
    store.getState().setQueueIndex(1);
    expect(store.getState().queue.map((t) => t.id)).toEqual([t1.id, t2.id, t3.id]);
    expect(store.getState().queueIndex).toBe(1);

    // addToQueue appends tracks to the end of the queue
    store.getState().addToQueue(t4);
    expect(store.getState().queue.map((t) => t.id)).toEqual([t1.id, t2.id, t3.id, t4.id]);

    // playNextInQueue moves t1 (from index 0, before active index 1) right after active track
    store.getState().playNextInQueue(t1);
    expect(store.getState().queue.map((t) => t.id)).toEqual([t2.id, t1.id, t3.id, t4.id]);
    expect(store.getState().queueIndex).toBe(0);

    // removeFromQueue before active shifts queueIndex down
    store.getState().setQueue([t1, t2, t3, t4]);
    store.getState().setQueueIndex(2); // active = t3
    store.getState().removeFromQueue(0); // remove t1
    expect(store.getState().queue.map((t) => t.id)).toEqual([t2.id, t3.id, t4.id]);
    expect(store.getState().queueIndex).toBe(1); // still points at t3

    // removeFromQueue after active leaves queueIndex unchanged
    store.getState().removeFromQueue(2); // remove t4
    expect(store.getState().queue.map((t) => t.id)).toEqual([t2.id, t3.id]);
    expect(store.getState().queueIndex).toBe(1);

    // Removing the last remaining track resets queueIndex to -1
    store.getState().removeFromQueue(1);
    store.getState().removeFromQueue(0);
    expect(store.getState().queue).toEqual([]);
    expect(store.getState().queueIndex).toBe(-1);
  });

  it('reorders tracks via moveInQueue while keeping queueIndex anchored to the active track', () => {
    const t1 = makeTrack('yt-a1111111111');
    const t2 = makeTrack('yt-a2222222222');
    const t3 = makeTrack('yt-a3333333333');
    const t4 = makeTrack('yt-a4444444444');

    const store = useMonolithStore;
    store.getState().setQueue([t1, t2, t3, t4]);
    store.getState().setQueueIndex(1); // active = t2

    // Move active item (1 -> 3)
    store.getState().moveInQueue(1, 3);
    expect(store.getState().queue.map((t) => t.id)).toEqual([t1.id, t3.id, t4.id, t2.id]);
    expect(store.getState().queueIndex).toBe(3);

    // Move item from before active to after active (0 -> 3): active shifts left to 2
    store.getState().setQueue([t1, t2, t3, t4]);
    store.getState().setQueueIndex(2); // active = t3
    store.getState().moveInQueue(0, 3);
    expect(store.getState().queue[store.getState().queueIndex].id).toBe(t3.id);

    // Move item from after active to before active (3 -> 0): active shifts right
    store.getState().moveInQueue(3, 0);
    expect(store.getState().queue[store.getState().queueIndex].id).toBe(t3.id);

    // Same index is a no-op
    const before = store.getState().queue.map((t) => t.id);
    store.getState().moveInQueue(1, 1);
    expect(store.getState().queue.map((t) => t.id)).toEqual(before);
  });

  it('arranges upcoming queue into an energy BPM arc while preserving played prefix and no-BPM tracks', () => {
    const current = makeTrack('yt-cur00000001', { bpm: 100 });
    const slow = makeTrack('yt-bpm00000090', { bpm: 90 });
    const mid = makeTrack('yt-bpm00000118', { bpm: 118 });
    const fast = makeTrack('yt-bpm00000150', { bpm: 150 });
    const midFast = makeTrack('yt-bpm00000134', { bpm: 134 });
    const noBpm = makeTrack('yt-nobpm000000', { bpm: 0 });

    const store = useMonolithStore;
    store.getState().setQueue([current, fast, noBpm, slow, midFast, mid]);
    store.getState().setQueueIndex(0);
    store.getState().arrangeQueueByBpmFlow();

    const ordered = store.getState().queue;
    // Active prefix stays anchored at index 0
    expect(ordered[0].id).toBe(current.id);
    // Track without BPM is preserved at the tail
    expect(ordered[ordered.length - 1].id).toBe(noBpm.id);
    // Upcoming BPM tracks rise toward the peak (150 BPM) rather than starting at 150 immediately
    const bpmSlice = ordered.slice(1, 5).map((t) => t.bpm);
    expect(bpmSlice).toContain(150);
    expect(bpmSlice[0]).toBeLessThan(150);
  });

  it('manages For You feed state and deduplicated history cap', () => {
    const t1 = makeTrack('yt-fy111111111');
    const t2 = makeTrack('yt-fy222222222');
    const store = useMonolithStore;

    store.getState().setForYouFeed({
      tracks: [t1, t2],
      basedOn: ['Daft Punk'],
      coldStart: false,
    });
    expect(store.getState().forYouTracks.map((t) => t.id)).toEqual([t1.id, t2.id]);
    expect(store.getState().forYouStale).toBe(false);

    store.getState().markForYouStale();
    expect(store.getState().forYouStale).toBe(true);

    store.getState().removeFromForYou(t1.id);
    expect(store.getState().forYouTracks.map((t) => t.id)).toEqual([t2.id]);

    store.getState().addToHistory(t1);
    store.getState().addToHistory(t2);
    store.getState().addToHistory(t1);
    expect(store.getState().history.map((t) => t.id)).toEqual([t1.id, t2.id]);
  });
});

describe('store core slices - playlistsSlice & tombstone resurrection defense', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStoreState();
  });

  it('creates, updates, deduplicates/force-adds, reorders, removes with import tombstones, and deletes playlists', () => {
    const t1 = makeTrack('yt-p1111111111');
    const t2 = makeTrack('yt-p2222222222');
    const t3 = makeTrack('yt-p3333333333');
    const store = useMonolithStore;

    const plId = store.getState().createPlaylist('Late Night');
    store.getState().updatePlaylistMeta(plId, {
      name: 'Late Night V2',
      description: 'Synth & bass',
      coverUrl: 'https://img.example/cover.jpg',
    });
    expect(store.getState().playlists[0]).toMatchObject({
      id: plId,
      name: 'Late Night V2',
      description: 'Synth & bass',
      coverUrl: 'https://img.example/cover.jpg',
    });

    // Attach importSource to verify removedTrackIds tracking
    useMonolithStore.setState((s) => ({
      playlists: s.playlists.map((pl) =>
        pl.id === plId
          ? {
              ...pl,
            importSource: {
              provider: 'youtube',
              url: 'https://youtube.com/playlist?list=PLtest123',
              autoSync: true,
              lastSyncedAt: Date.now() - 10_000,
              knownSourceKeys: [],
            },
            }
          : pl
      ),
    }));

    expect(store.getState().addTrackToPlaylist(plId, t1)).toBe(true);
    // Duplicate rejected by default
    expect(store.getState().addTrackToPlaylist(plId, t1)).toBe(false);
    // forceDuplicate permits intentional duplicate
    expect(store.getState().addTrackToPlaylist(plId, t1, true)).toBe(true);
    expect(store.getState().addTrackToPlaylist(plId, t2)).toBe(true);
    expect(store.getState().addTrackToPlaylist(plId, t3)).toBe(true);

    // Reorder, move, and deduplicate
    store.getState().moveTrackInPlaylist(plId, 0, 2);
    expect(store.getState().playlists[0].tracks.length).toBe(4);
    store.getState().reorderPlaylistTracks(plId, 3, 0);
    expect(store.getState().playlists[0].tracks[0].id).toBe(t3.id);

    // removePlaylistDuplicates cleans duplicate t1
    const removedDupes = store.getState().removePlaylistDuplicates(plId);
    expect(removedDupes).toBe(1);
    expect(store.getState().playlists[0].tracks.length).toBe(3);

    // Remove track records tombstone in importSource.knownSourceKeys
    store.getState().removeTrackFromPlaylist(plId, t2.id);
    expect(store.getState().playlists[0].tracks.map((t) => t.id)).not.toContain(t2.id);
    expect(store.getState().playlists[0].importSource?.knownSourceKeys?.length).toBeGreaterThan(0);

    // Remove by index & toggle autoSync / unlink source
    store.getState().removeTrackAtIndexFromPlaylist(plId, 0);
    expect(store.getState().playlists[0].tracks.map((t) => t.id)).not.toContain(t3.id);

    store.getState().setPlaylistAutoSync(plId, false);
    expect(store.getState().playlists[0].importSource?.autoSync).toBe(false);
    store.getState().unlinkPlaylistImportSource(plId);
    expect(store.getState().playlists[0].importSource).toBeUndefined();

    // Hide & restore system playlists
    store.getState().hideSystemPlaylist('liked');
    expect(store.getState().hiddenSystemPlaylistIds).toContain('liked');
    store.getState().restoreSystemPlaylists();
    expect(store.getState().hiddenSystemPlaylistIds).toEqual([]);
  });

  it('prevents deleted playlists from resurrecting when merging stale cloud snapshots via tombstones', () => {
    const t1 = makeTrack('yt-r1111111111');
    const store = useMonolithStore;

    const plId = store.getState().createPlaylist('To Be Deleted');
    store.getState().addTrackToPlaylist(plId, t1);

    const beforeDelete = store.getState().playlists[0];
    const staleCloudSnapshot: SyncablePlaylistRef = {
      id: beforeDelete.id,
      name: beforeDelete.name,
      trackIds: beforeDelete.tracks.map((t) => t.id),
      createdAt: beforeDelete.createdAt,
      updatedAt: beforeDelete.updatedAt,
    };

    // Delete locally -> tombstone recorded in deletedPlaylistIds
    store.getState().deletePlaylist(plId);
    const { playlists: localAfterDelete, deletedPlaylistIds } = store.getState();
    expect(localAfterDelete).toEqual([]);
    expect(deletedPlaylistIds[plId]).toBeGreaterThanOrEqual(beforeDelete.updatedAt ?? 0);

    // Merge against stale cloud snapshot that still has the deleted playlist
    const merged = mergeSyncedPlaylists({
      cloudPlaylists: [staleCloudSnapshot],
      localPlaylists: [],
      cloudDeleted: {},
      localDeleted: deletedPlaylistIds,
    });

    // Deleted playlist MUST NOT resurrect
    expect(merged.playlists.find((p) => p.id === plId)).toBeUndefined();
    expect(merged.deletedPlaylistIds[plId]).toBe(deletedPlaylistIds[plId]);
  });
});

describe('store core slices - playbackSlice', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T12:00:00Z'));
    vi.stubGlobal('navigator', { onLine: true });
    vi.clearAllMocks();
    mockAudioEngine.isPlaying = false;
    resetStoreState();
  });

  afterEach(() => {
    useMonolithStore.getState().cancelSleepTimer();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('handles volume, mute, theater mode, sleep timer lifecycle, and auto-clearing playbackError', () => {
    const store = useMonolithStore;

    store.getState().setVolume(0.45);
    expect(store.getState().volume).toBe(0.45);
    store.getState().toggleMute();
    expect(store.getState().isMuted).toBe(true);
    store.getState().setTheaterMode(true);
    expect(store.getState().isTheaterMode).toBe(true);

    // playbackError auto-clears after 4500ms
    store.getState().setPlaybackError('Stream temporarily overloaded');
    expect(store.getState().playbackError).toBe('Stream temporarily overloaded');
    vi.advanceTimersByTime(4600);
    expect(store.getState().playbackError).toBeNull();

    // Sleep timer modes: 15m, end-of-track, off
    store.getState().setSleepTimer('15m');
    expect(store.getState().sleepTimerMode).toBe('15m');
    expect(store.getState().sleepTimerRemainingSec).toBe(900);
    expect(store.getState().sleepTimerEndsAt).toBeGreaterThan(Date.now());

    store.getState().setSleepTimer('end-of-track');
    expect(store.getState().sleepTimerMode).toBe('end-of-track');
    expect(store.getState().sleepTimerEndsAt).toBeNull();

    store.getState().cancelSleepTimer();
    expect(store.getState().sleepTimerMode).toBe('off');
  });

  it('updates track durations/BPM across collections while rejecting anomalous iOS 2x-duration inflation', () => {
    const track = makeTrack('yt-dur11111111', { duration: 159, bpm: 0 });
    const store = useMonolithStore;
    const plId = store.getState().createPlaylist('Meta Sync');
    store.getState().addTrackToPlaylist(plId, track);
    useMonolithStore.setState({
      currentTrack: track,
      queue: [track],
      library: [track],
      trackMetaById: { [track.id]: { duration: 159 } },
    });

    // Anomalous ~2x iOS Safari duration (318s vs 159s) MUST be rejected
    store.getState().updateCurrentTrackDuration(318);
    expect(store.getState().currentTrack?.duration).toBe(159);
    expect(store.getState().library[0].duration).toBe(159);
    expect(store.getState().playlists[0].tracks[0].duration).toBe(159);

    // Legitimate minor duration correction (162s) is accepted across all collections
    store.getState().updateCurrentTrackDuration(162);
    expect(store.getState().currentTrack?.duration).toBe(162);
    expect(store.getState().library[0].duration).toBe(162);
    expect(store.getState().playlists[0].tracks[0].duration).toBe(162);

    // BPM update propagates everywhere
    store.getState().updateCurrentTrackBpm(137);
    expect(store.getState().currentTrack?.bpm).toBe(137);
    expect(store.getState().library[0].bpm).toBe(137);
    expect(store.getState().playlists[0].tracks[0].bpm).toBe(137);

    // Batch metadata merge ignores inflated duration while still accepting valid BPM
    store.getState().mergeTrackMetaBatch({
      [track.id]: { duration: 325, bpm: 140 },
    });
    expect(store.getState().currentTrack?.duration).toBe(162);
    expect(store.getState().currentTrack?.bpm).toBe(140);
  });

  it('handles playNext across end-of-track sleep timer, repeat-one, repeat-all wrap, and repeat-off end', async () => {
    const t1 = makeTrack('yt-nxt11111111');
    const t2 = makeTrack('yt-nxt22222222');
    const store = useMonolithStore;

    // 1) Sleep timer end-of-track pauses and cancels timer instead of advancing
    useMonolithStore.setState({
      queue: [t1, t2],
      queueIndex: 0,
      currentTrack: t1,
      isPlaying: true,
      sleepTimerMode: 'end-of-track',
    });
    await store.getState().playNext(true);
    expect(mockAudioEngine.pause).toHaveBeenCalledTimes(1);
    expect(store.getState().isPlaying).toBe(false);
    expect(store.getState().sleepTimerMode).toBe('off');
    expect(store.getState().queueIndex).toBe(0);

    // 2) Repeat-one resets currentTime to 0 and replays active track without changing queueIndex
    mockAudioEngine.playURL.mockClear();
    useMonolithStore.setState({
      queue: [t1, t2],
      queueIndex: 0,
      currentTrack: t1,
      currentTime: 85,
      isPlaying: true,
      repeatMode: 'one',
    });
    await store.getState().playNext(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(store.getState().currentTime).toBe(0);
    expect(store.getState().queueIndex).toBe(0);
    expect(mockAudioEngine.playURL).toHaveBeenCalledTimes(1);

    // 3) Repeat-off at end of queue with autoRadio disabled stops playback
    useMonolithStore.setState({
      queue: [t1, t2],
      queueIndex: 1,
      currentTrack: t2,
      isPlaying: true,
      repeatMode: 'off',
      autoRadio: false,
    });
    await store.getState().playNext(true);
    expect(store.getState().isPlaying).toBe(false);
    expect(store.getState().queueIndex).toBe(1);

    // 4) Repeat-all at end of queue wraps back to index 0
    mockAudioEngine.playURL.mockImplementation(async () => {
      mockAudioEngine.isPlaying = true;
    });
    useMonolithStore.setState({
      queue: [t1, t2],
      queueIndex: 1,
      currentTrack: t2,
      isPlaying: true,
      repeatMode: 'all',
      autoRadio: false,
    });
    await store.getState().playNext(false);
    expect(store.getState().queueIndex).toBe(0);
    expect(store.getState().currentTrack?.id).toBe(t1.id);
    expect(store.getState().history[0]?.id).toBe(t2.id);
  });

  it('toggles play/pause cleanly and advances currentTime while ignoring invalid negative/NaN values', async () => {
    const t1 = makeTrack('yt-tog11111111');
    const store = useMonolithStore;

    useMonolithStore.setState({
      queue: [t1],
      queueIndex: 0,
      currentTrack: t1,
      isPlaying: true,
      currentTime: 10,
    });

    // togglePlay pauses when currently playing
    await store.getState().togglePlay();
    expect(mockAudioEngine.pause).toHaveBeenCalledTimes(1);
    expect(store.getState().isPlaying).toBe(false);

    // togglePlay resumes when paused with an active source
    mockAudioEngine.hasActiveSource.mockReturnValue(true);
    mockAudioEngine.resume.mockImplementation(async () => {
      mockAudioEngine.isPlaying = true;
    });
    await store.getState().togglePlay();
    expect(mockAudioEngine.primeForUserGesture).toHaveBeenCalled();
    expect(mockAudioEngine.resume).toHaveBeenCalledTimes(1);
    expect(store.getState().isPlaying).toBe(true);

    // togglePlay after reload (no active source, restored near end of 12s track):
    // synchronously primes user gesture before async init/playTrack and restarts from 0
    mockAudioEngine.primeForUserGesture.mockClear();
    mockAudioEngine.init.mockClear();
    mockAudioEngine.playURL.mockClear();
    mockAudioEngine.hasActiveSource.mockReturnValue(false);
    mockAudioEngine.isPlaying = false;
    const callOrder: string[] = [];
    mockAudioEngine.primeForUserGesture.mockImplementation(() => {
      callOrder.push('prime');
    });
    mockAudioEngine.playURL.mockImplementation(async () => {
      callOrder.push('playURL');
      mockAudioEngine.isPlaying = true;
    });
    const shortTrack = makeTrack('yt-short11111', { duration: 12 });
    useMonolithStore.setState({
      queue: [shortTrack],
      queueIndex: 0,
      currentTrack: shortTrack,
      isPlaying: false,
      currentTime: 11.4,
    });
    await store.getState().togglePlay();
    expect(callOrder[0]).toBe('prime');
    expect(store.getState().currentTime).toBe(0);

    // setCurrentTime ignores NaN and negative values, accepts valid progress ticks
    useMonolithStore.setState({ currentTime: 10 });
    store.getState().setCurrentTime(-5);
    store.getState().setCurrentTime(Number.NaN);
    expect(store.getState().currentTime).toBe(10);

    store.getState().setCurrentTime(11);
    vi.advanceTimersByTime(1000);
    store.getState().setCurrentTime(12);
    expect(store.getState().currentTime).toBe(12);
  });
});
