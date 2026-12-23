import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decayWeight,
  flushTasteProfileNow,
  getBecauseYouListenedShelf,
  getForgottenFavoritesShelf,
  getListenAgainShelf,
  getPulseSnapshot,
  getQuickPicksGrid,
  getRecommendationPayload,
  getTopSeeds,
  hasCalibratedTasteProfile,
  ingestMigratedTaste,
  loadTasteProfile,
  normalizeTasteProfile,
  recordCompletedListen,
  recordDislike,
  recordLike,
  recordListen,
  recordListenTimeChunk,
  recordPlayStart,
  recordPulsePlayStart,
  recordQuickSkip,
  resetTasteProfile,
  saveTasteProfile,
  setSelectedGenres,
  type ShelfTrackItem,
  type TasteProfile,
} from '@/lib/tasteEngine';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

class StubCustomEvent<T = unknown> {
  type: string;
  detail?: T;
  constructor(type: string, init?: { detail?: T }) {
    this.type = type;
    this.detail = init?.detail;
  }
}

function makeShelfTrack(id: string, artist: string, title: string, overrides: Partial<ShelfTrackItem> = {}): ShelfTrackItem {
  return {
    id,
    title,
    artist,
    album: 'Test Album',
    genre: 'Electronic',
    bpm: 120,
    duration: 200,
    mood: { x: 0, y: 0 },
    tags: ['youtube'],
    coverSeed: 7,
    coverUrl: `https://img.example/${id}.jpg`,
    streamUrl: `/api/music/stream?provider=youtube&id=${id.replace(/^yt-/, '')}`,
    source: 'youtube',
    ...overrides,
  };
}

describe('tasteEngine - core profile, decay, signals, ranking, pulse, and local shelves', () => {
  let memoryStorage: Storage;
  const dispatchedEvents: string[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T14:00:00Z'));
    memoryStorage = createMemoryStorage();
    dispatchedEvents.length = 0;

    vi.stubGlobal('localStorage', memoryStorage);
    vi.stubGlobal('CustomEvent', StubCustomEvent);
    vi.stubGlobal('window', {
      localStorage: memoryStorage,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: (ev: { type?: string }) => {
        if (ev?.type) dispatchedEvents.push(ev.type);
        return true;
      },
    });
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      addEventListener: vi.fn(),
    });

    resetTasteProfile(true);
  });

  afterEach(() => {
    resetTasteProfile(true);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('starts cleanly from an empty cold-start profile', () => {
    const profile = loadTasteProfile();
    expect(profile.artistWeights).toEqual({});
    expect(profile.genreWeights).toEqual({});
    expect(profile.recentPlays).toEqual([]);
    expect(profile.listeningHistory).toEqual([]);
    expect(profile.dislikedIds).toEqual([]);
    expect(hasCalibratedTasteProfile()).toBe(false);

    const payload = getRecommendationPayload();
    expect(payload.seeds).toEqual([]);
    expect(payload.favoriteArtists).toEqual([]);
    expect(payload.dislikedIds).toEqual([]);
    expect(payload.dislikedArtists).toEqual([]);

    const coldSeeds = getTopSeeds();
    expect(coldSeeds.excludeIds).toEqual([]);
    expect(coldSeeds.seeds.length).toBeGreaterThanOrEqual(2);

    const pulse = getPulseSnapshot();
    expect(pulse.totalListenSeconds).toBe(0);
    expect(pulse.tracksPlayedCount).toBe(0);
    expect(pulse.topArtists).toEqual([]);
    expect(pulse.topTracks).toEqual([]);

    expect(getListenAgainShelf({})).toBeNull();
    expect(getForgottenFavoritesShelf({})).toBeNull();
    expect(getQuickPicksGrid({}, [])).toEqual([]);
    expect(getBecauseYouListenedShelf({}, [])).toEqual([]);
  });

  it('applies 14-day half-life exponential decay and guards invalid/NaN inputs', () => {
    const now = Date.now();
    const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;

    expect(decayWeight(10, now, now)).toBeCloseTo(10, 6);
    expect(decayWeight(10, now - fourteenDaysMs, now)).toBeCloseTo(5, 5);
    expect(decayWeight(10, now - 2 * fourteenDaysMs, now)).toBeCloseTo(2.5, 5);
    // Future timestamps clamp age to 0
    expect(decayWeight(8, now + 100_000, now)).toBeCloseTo(8, 6);
    // Missing timestamp defaults to un-decayed weight
    expect(decayWeight(6, undefined, now)).toBe(6);
    // Negative weights also decay symmetrically toward 0 over 14-day half-life
    expect(decayWeight(-8, now - fourteenDaysMs, now)).toBeCloseTo(-4, 5);
    // Zero and non-finite weights return 0
    expect(decayWeight(0, now, now)).toBe(0);
    expect(decayWeight(Number.NaN, now, now)).toBe(0);
    expect(decayWeight(Number.POSITIVE_INFINITY, now, now)).toBe(0);
  });

  it('normalizes corrupt, legacy, expired, and partial profiles without throwing', () => {
    const now = Date.now();
    const expiredSkipTs = now - 16 * 24 * 60 * 60 * 1000; // > 14d TTL
    const recentSkipTs = now - 2 * 60 * 60 * 1000; // 2h ago

    expect(normalizeTasteProfile(null).recentPlays).toEqual([]);
    expect(normalizeTasteProfile('corrupt-string').artistWeights).toEqual({});

    const normalized = normalizeTasteProfile({
      artistWeights: {
        'Daft Punk - Topic': 12,
        BadArtist: Number.NaN,
        '': 99,
      },
      genreWeights: {
        Electronic: 7,
        Broken: Number.POSITIVE_INFINITY,
      },
      // Legacy object shape for dislikedIds
      dislikedIds: { dQw4w9WgXcQ: true, 'yt-abc12345678': true, ignored: false },
      dislikedArtists: ['Bad Band', ''],
      recentlySkipped: {
        expiredVid1: expiredSkipTs,
        freshVid123: recentSkipTs,
      },
      recentPlays: [
        {
          videoId: 'kXYiU_JCYtU',
          title: 'Numb',
          artist: 'Linkin Park',
          playCount: 3,
          completedCount: 2,
          skipCount: 0,
          lastPlayedAt: now - 1000,
        },
        {
          videoId: 'invalid',
          title: 'Bad',
          artist: 'Bad',
        },
      ],
      selectedGenres: ['Synthwave', 'Ambient', 123],
      pulseStats: {
        totalListenSeconds: 320,
        tracksPlayedCount: 4,
        streakDays: 2,
        lastActiveDate: '2026-06-15',
        timeBuckets: { morning: 100, afternoon: 220, evening: Number.NaN, night: -10 },
      },
    });

    expect(normalized.artistWeights['daft punk']).toBe(12);
    expect(normalized.artistWeights['badartist']).toBeUndefined();
    expect(normalized.genreWeights['electronic']).toBe(7);
    expect(normalized.genreWeights['broken']).toBeUndefined();
    expect(normalized.dislikedIds).toContain('dQw4w9WgXcQ');
    expect(normalized.dislikedIds).toContain('abc12345678');
    expect(normalized.dislikedArtists).toContain('bad band');
    expect(normalized.recentlySkipped['expiredVid1']).toBeUndefined();
    expect(normalized.recentlySkipped['freshVid123']).toBe(recentSkipTs);
    // Backfills listeningHistory from recentPlays when listeningHistory is absent
    expect(normalized.listeningHistory).toHaveLength(1);
    expect(normalized.listeningHistory[0].id).toBe('yt-kXYiU_JCYtU');
    expect(normalized.selectedGenres).toEqual(['Synthwave', 'Ambient']);
    expect(normalized.pulseStats?.timeBuckets.evening).toBe(0);
    expect(normalized.pulseStats?.timeBuckets.night).toBe(0);
  });

  it('tracks play starts, completions, quick skips, likes, dislikes, artist bans, and migrated taste', () => {
    const trackA = {
      id: 'yt-aaaaaaaaaaa',
      title: 'Around The World',
      artist: 'Daft Punk',
      genre: 'Electronic',
      source: 'youtube',
      duration: 240,
    };
    const trackB = {
      id: 'yt-bbbbbbbbbbb',
      title: 'Skip Track',
      artist: 'Skipper',
      genre: 'Pop',
      source: 'youtube',
      duration: 180,
    };
    const trackC1 = {
      id: 'yt-ccccccccccc',
      title: 'Bad Song 1',
      artist: 'Spam Band',
      genre: 'Noise',
      source: 'youtube',
    };
    const trackC2 = {
      id: 'yt-ddddddddddd',
      title: 'Bad Song 2',
      artist: 'Spam Band',
      genre: 'Noise',
      source: 'youtube',
    };

    // First play start does not boost artist weight; second play start boosts +1.5
    recordPlayStart(trackA);
    expect(loadTasteProfile().artistWeights['daft punk']).toBeUndefined();
    recordPlayStart(trackA);
    expect(loadTasteProfile().artistWeights['daft punk']).toBeCloseTo(1.5, 4);

    // Quick skip penalizes artist (-2) and marks recentlySkipped
    recordQuickSkip(trackB);
    let profile = loadTasteProfile();
    expect(profile.artistWeights['skipper']).toBeLessThan(0);
    expect(profile.recentlySkipped['bbbbbbbbbbb']).toBeGreaterThan(0);

    // Completed listen boosts artist (+3) & genre (+2) and clears skip mark
    recordCompletedListen(trackB);
    profile = loadTasteProfile();
    expect(profile.recentlySkipped['bbbbbbbbbbb']).toBeUndefined();
    expect(profile.genreWeights['pop']).toBe(2);

    // recordListen thresholds: >= 20s completes, 1..14s skips, < 1s ignored
    recordListen(trackA, 0.5, 240);
    const playsBefore = loadTasteProfile().recentPlays.find((p) => p.videoId === 'aaaaaaaaaaa')!.completedCount;
    recordListen(trackA, 25, 240);
    expect(
      loadTasteProfile().recentPlays.find((p) => p.videoId === 'aaaaaaaaaaa')!.completedCount
    ).toBe(playsBefore + 1);
    recordListen(trackB, 5, 180);
    expect(loadTasteProfile().recentlySkipped['bbbbbbbbbbb']).toBeGreaterThan(0);

    // Two dislikes on same artist ban the artist and exclude both videoIds
    recordDislike(trackC1);
    expect(loadTasteProfile().dislikedIds).toContain('ccccccccccc');
    expect(loadTasteProfile().dislikedArtists).not.toContain('spam band');
    recordDislike(trackC2);
    expect(loadTasteProfile().dislikedIds).toContain('ddddddddddd');
    expect(loadTasteProfile().dislikedArtists).toContain('spam band');

    // Liking a track by the previously banned artist unbans the artist and removes videoId dislike
    recordLike(trackC1);
    profile = loadTasteProfile();
    expect(profile.dislikedIds).not.toContain('ccccccccccc');
    expect(profile.dislikedArtists).not.toContain('spam band');

    // Selected genres fallback
    setSelectedGenres(['Phonk', 'Drum and Bass']);
    expect(loadTasteProfile().selectedGenres).toEqual(['Phonk', 'Drum and Bass']);
    expect(loadTasteProfile().genreWeights['phonk']).toBe(3);

    // Migrated taste immediately calibrates profile and clamps extreme weights
    const migrated = ingestMigratedTaste({
      topArtists: [{ name: 'Kavinsky', weight: 999 }],
      seedTracks: [
        {
          id: 'yt-eeeeeeeeeee',
          title: 'Nightcall',
          artist: 'Kavinsky',
          genre: 'Synthwave',
          source: 'youtube',
        },
      ],
    });
    expect(migrated.artistWeights['kavinsky']).toBeLessThanOrEqual(25);
    expect(hasCalibratedTasteProfile()).toBe(true);
    expect(dispatchedEvents).toContain('monolith-taste-updated');
  });

  it('produces deterministic, priority-ranked, artist-diverse recommendation payloads while honoring exclusions', () => {
    const bannedTrack = {
      id: 'yt-ban11111111',
      title: 'Banned Song',
      artist: 'Banned Artist',
      source: 'youtube',
    };
    recordDislike(bannedTrack);
    recordDislike({ ...bannedTrack, id: 'yt-ban22222222' });

    const skippedOnly = {
      id: 'yt-skip1111111',
      title: 'Skipped Fast',
      artist: 'Skip Artist',
      source: 'youtube',
    };
    recordQuickSkip(skippedOnly);

    const likedTracks = [
      { id: 'yt-like1111111', title: 'Like 1', artist: 'Artist Alpha', source: 'youtube' },
      { id: 'yt-like2222222', title: 'Like 2', artist: 'Artist Alpha', source: 'youtube' },
      { id: 'yt-like3333333', title: 'Like 3', artist: 'Artist Alpha', source: 'youtube' },
      { id: 'yt-like4444444', title: 'Like 4', artist: 'Artist Beta', source: 'youtube' },
    ];
    const playlistTracks = [
      { id: 'yt-pl111111111', title: 'PL 1', artist: 'Artist Gamma', source: 'youtube' },
      { id: 'yt-pl222222222', title: 'PL 2', artist: 'Artist Delta', source: 'youtube' },
      { id: 'yt-ban33333333', title: 'Should Be Filtered', artist: 'Banned Artist', source: 'youtube' },
    ];
    const libraryTracks = [
      { id: 'yt-lib11111111', title: 'Lib 1', artist: 'Artist Epsilon', source: 'youtube' },
      { id: 'yt-lib22222222', title: 'Lib 2', artist: 'Artist Zeta', source: 'youtube' },
      { id: 'yt-lib33333333', title: 'Lib 3', artist: 'Artist Eta', source: 'youtube' },
      { id: 'yt-lib44444444', title: 'Lib 4', artist: 'Artist Theta', source: 'youtube' },
      { id: 'yt-lib55555555', title: 'Lib 5', artist: 'Artist Iota', source: 'youtube' },
    ];

    const likedIds: Record<string, boolean> = {};
    for (const tr of likedTracks) likedIds[tr.id] = true;

    const context = {
      playlists: [{ tracks: playlistTracks }],
      library: [...likedTracks, ...libraryTracks],
      followedArtists: [{ name: 'Followed Star' }],
    };

    const payload1 = getRecommendationPayload(likedIds, context);
    const payload2 = getRecommendationPayload(likedIds, context);

    // Deterministic across invocations
    expect(payload1).toEqual(payload2);

    // Max 8 seeds total
    expect(payload1.seeds.length).toBeLessThanOrEqual(8);
    expect(payload1.seeds.length).toBe(8);

    // Max 2 seeds per artist (Artist Alpha had 3 liked tracks -> capped at 2!)
    const alphaCount = payload1.seeds.filter((s) => s.artist === 'Artist Alpha').length;
    expect(alphaCount).toBeLessThanOrEqual(2);

    // Highest weight seeds (liked = 5) appear ahead of playlist (4) and library (2)
    expect(payload1.seeds[0].weight).toBe(5);

    // Disliked IDs, banned artists, and skip-only tracks are completely excluded
    const seedIds = payload1.seeds.map((s) => s.id);
    expect(seedIds).not.toContain('ban11111111');
    expect(seedIds).not.toContain('ban33333333');
    expect(seedIds).not.toContain('skip1111111');
    expect(payload1.dislikedArtists).toContain('banned artist');
    expect(payload1.favoriteArtists).toContain('followed star');

    // getTopSeeds respects weights and exclusions
    recordLike(likedTracks[0]);
    const topSeeds = getTopSeeds();
    expect(topSeeds.seeds.length).toBeGreaterThanOrEqual(1);
    expect(topSeeds.seeds[0].artist).toBe('Artist Alpha');
    expect(topSeeds.excludeIds).toContain('yt-ban11111111');
  });

  it('tracks Pulse listening stats, consecutive day streaks, streak resets, and isolated storage scopes', () => {
    const track = {
      id: 'yt-pulse111111',
      title: 'Pulse Anthem',
      artist: 'Synth Hero',
      source: 'youtube' as const,
      duration: 210,
    };

    // Day 1
    recordPulsePlayStart(track);
    recordListenTimeChunk(track, 45, true);
    let snap = getPulseSnapshot();
    expect(snap.tracksPlayedCount).toBe(1);
    expect(snap.totalListenSeconds).toBe(45);
    expect(snap.streakDays).toBe(1);
    expect(snap.topArtists[0]?.name).toBe('Synth Hero');
    expect(snap.topTracks[0]?.id).toBe('yt-pulse111111');

    // Day 2 (consecutive) -> streak = 2
    vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    recordPulsePlayStart(track);
    recordListenTimeChunk(track, 30, false);
    flushTasteProfileNow();
    snap = getPulseSnapshot();
    expect(snap.streakDays).toBe(2);
    expect(snap.totalListenSeconds).toBe(75);

    // Day 5 (gap > 1 day) -> streak resets to 1
    vi.advanceTimersByTime(3 * 24 * 60 * 60 * 1000);
    recordPulsePlayStart(track);
    snap = getPulseSnapshot();
    expect(snap.streakDays).toBe(1);

    // Persisting and resetting profile cleanly restores defaults
    const snapshotBeforeReset = loadTasteProfile();
    resetTasteProfile(true);
    expect(getPulseSnapshot().tracksPlayedCount).toBe(0);
    saveTasteProfile(snapshotBeforeReset, true);
    expect(getPulseSnapshot().tracksPlayedCount).toBe(3);
  });

  it('computes Listen Again, Forgotten Favorites, Quick Picks, and Because You Listened local shelves accurately', () => {
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;

    const recentTracks = [
      makeShelfTrack('yt-rec11111111', 'Daft Punk', 'Voyager'),
      makeShelfTrack('yt-rec22222222', 'Justice', 'Genesis'),
    ];
    const oldTracks = [
      makeShelfTrack('yt-old11111111', 'M83', 'Midnight City'),
      makeShelfTrack('yt-old22222222', 'Kavinsky', 'Odd Look'),
      makeShelfTrack('yt-old33333333', 'Gesaffelstein', 'Pursuit'),
    ];

    const profile: TasteProfile = {
      ...loadTasteProfile(),
      dislikedIds: ['disliked111'],
      dislikedArtists: ['banned guy'],
      listeningHistory: [
        {
          id: 'yt-rec11111111',
          source: 'youtube',
          title: 'Voyager',
          artist: 'Daft Punk',
          coverUrl: recentTracks[0].coverUrl,
          duration: 220,
          playCount: 4,
          completedCount: 3,
          skipCount: 0,
          firstPlayedAt: now - 5 * dayMs,
          lastPlayedAt: now - 1 * dayMs,
        },
        {
          id: 'yt-rec22222222',
          source: 'youtube',
          title: 'Genesis',
          artist: 'Justice',
          coverUrl: recentTracks[1].coverUrl,
          duration: 210,
          playCount: 2,
          completedCount: 2,
          skipCount: 0,
          firstPlayedAt: now - 4 * dayMs,
          lastPlayedAt: now - 2 * dayMs,
        },
        // Skip-only track must be excluded from Listen Again
        {
          id: 'yt-skiponly111',
          source: 'youtube',
          title: 'Nope',
          artist: 'Skipper',
          duration: 180,
          playCount: 1,
          completedCount: 0,
          skipCount: 1,
          firstPlayedAt: now - dayMs,
          lastPlayedAt: now - dayMs,
        },
        // 3 old favorites (> 14 days ago)
        ...oldTracks.map((tr, idx) => ({
          id: tr.id,
          source: 'youtube' as const,
          title: tr.title,
          artist: tr.artist,
          coverUrl: tr.coverUrl,
          duration: tr.duration,
          playCount: 3,
          completedCount: 2,
          skipCount: 0,
          firstPlayedAt: now - (30 + idx) * dayMs,
          lastPlayedAt: now - (20 + idx) * dayMs,
        })),
      ],
    };

    const shelfInput = {
      profile,
      likedIds: { 'yt-rec11111111': true },
      library: [...recentTracks, ...oldTracks],
      now,
    };

    const listenAgain = getListenAgainShelf(shelfInput);
    expect(listenAgain).not.toBeNull();
    expect(listenAgain!.tracks.map((t) => t.id)).toEqual(['yt-rec11111111', 'yt-rec22222222']);
    expect(listenAgain!.artists.map((a) => a.name)).toEqual(['Daft Punk', 'Justice']);
    expect(listenAgain!.mix.kind).toBe('replay');
    expect(listenAgain!.mix.collageCovers).toHaveLength(2);

    const forgotten = getForgottenFavoritesShelf(shelfInput);
    expect(forgotten).not.toBeNull();
    expect(forgotten!.mix.kind).toBe('archive');
    expect(forgotten!.tracks).toHaveLength(3);

    // Fewer than 3 old entries must return null
    const tooFewOld: TasteProfile = {
      ...profile,
      listeningHistory: profile.listeningHistory.filter((e) => e.id !== 'yt-old33333333'),
    };
    expect(getForgottenFavoritesShelf({ ...shelfInput, profile: tooFewOld })).toBeNull();

    // Quick Picks blends For You + likes, dedupes, and filters dislikes
    const forYouTracks: ShelfTrackItem[] = [
      makeShelfTrack('yt-fy111111111', 'Daft Punk', 'Face to Face'),
      makeShelfTrack('yt-fy222222222', 'Daft Punk', 'Digital Love'),
      makeShelfTrack('yt-fy333333333', 'Justice', 'D.A.N.C.E.'),
      makeShelfTrack('yt-fy444444444', 'Justice', 'Stress'),
      makeShelfTrack('yt-disliked111', 'Some Artist', 'Disliked Track'),
      makeShelfTrack('yt-bannedtrk11', 'Banned Guy', 'Blocked Track'),
    ];
    const quickPicks = getQuickPicksGrid(shelfInput, forYouTracks);
    expect(quickPicks.map((t) => t.id)).not.toContain('yt-disliked111');
    expect(quickPicks.map((t) => t.id)).not.toContain('yt-bannedtrk11');
    expect(quickPicks.map((t) => t.id)).toContain('yt-rec11111111');

    // Because You Listened groups matching For You tracks by top recent anchor artists
    const becauseShelves = getBecauseYouListenedShelf(shelfInput, forYouTracks);
    expect(becauseShelves).toHaveLength(2);
    expect(becauseShelves[0].anchorName).toBe('Daft Punk');
    expect(becauseShelves[0].tracks).toHaveLength(2);
    expect(becauseShelves[1].anchorName).toBe('Justice');
    expect(becauseShelves[1].tracks).toHaveLength(2);
  });
});
