import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TrackItem } from '@/lib/store';
import { createDefaultPulseStats, type TasteProfile } from '@/lib/tasteEngine';
import {
  buildOnRepeatMixTracks,
  computeLocalGreetingKey,
  filterVaultTracks,
  getForYouStorageKey,
  getLegacyForYouStorageKey,
  loadForYouCache,
  resolveDiscoverTableTitle,
  resolveFirstForYouShelfKind,
  saveForYouCache,
  tokenizeHighlightPhrase,
  type DiscoverTranslateFn,
} from '@/components/discover/discoverHelpers';

function makeTrack(id: string, overrides: Partial<TrackItem> = {}): TrackItem {
  return {
    id,
    title: `Song ${id}`,
    artist: `Artist ${id}`,
    album: 'Archive',
    genre: 'Electronic',
    bpm: 124,
    duration: 200,
    mood: { x: 0.5, y: 0.5 },
    tags: ['energetic'],
    coverSeed: 10,
    source: 'youtube',
    streamUrl: `/api/music/stream?provider=youtube&id=${id}`,
    ...overrides,
  };
}

const stubT: DiscoverTranslateFn = (key, params) => {
  if (!params) return key;
  return `${key}(${Object.entries(params)
    .map(([k, v]) => `${k}=${v}`)
    .join(',')})`;
};

describe('discoverHelpers - greetings, vault filtering, highlighting, shelves, cache, and On Repeat', () => {
  let storageMap: Map<string, string>;

  beforeEach(() => {
    storageMap = new Map<string, string>();
    vi.stubGlobal('window', {});
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, val: string) => {
        storageMap.set(key, val);
      },
      removeItem: (key: string) => {
        storageMap.delete(key);
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('computes greeting keys across day/night boundary hours', () => {
    expect(computeLocalGreetingKey(5)).toBe('discover.greetingMorning');
    expect(computeLocalGreetingKey(11)).toBe('discover.greetingMorning');
    expect(computeLocalGreetingKey(12)).toBe('discover.greetingAfternoon');
    expect(computeLocalGreetingKey(17)).toBe('discover.greetingAfternoon');
    expect(computeLocalGreetingKey(18)).toBe('discover.greetingEvening');
    expect(computeLocalGreetingKey(22)).toBe('discover.greetingEvening');
    expect(computeLocalGreetingKey(23)).toBe('discover.greetingNight');
    expect(computeLocalGreetingKey(0)).toBe('discover.greetingNight');
    expect(computeLocalGreetingKey(4)).toBe('discover.greetingNight');
  });

  it('saves and loads For You cache, purges legacy v1 key, caps arrays, and filters non-music entries', () => {
    const uid = 'user-42';
    storageMap.set(getLegacyForYouStorageKey(uid), JSON.stringify({ tracks: [makeTrack('old')] }));

    const validMusic = makeTrack('yt-music1', {
      title: 'Midnight Signal',
      artist: 'Chrome Echo',
      duration: 210,
    });
    const nonMusicTalk = makeTrack('yt-pod1', {
      title: 'Full 2 Hour Tech Podcast Interview Episode #42',
      artist: 'Talk Show',
      duration: 7200,
    });

    saveForYouCache(uid, {
      tracks: [validMusic, nonMusicTalk],
      basedOn: ['A', 'B', 'C', 'D', 'E', 'F', 'G'],
      coldStart: false,
      fetchedAt: 1_700_000_000_000,
    });

    const loaded = loadForYouCache(uid);
    expect(storageMap.has(getLegacyForYouStorageKey(uid))).toBe(false);
    expect(loaded).not.toBeNull();
    expect(loaded?.tracks.map((tr) => tr.id)).toEqual(['yt-music1']);
    expect(loaded?.meta.basedOn).toHaveLength(6);
    expect(loaded?.fetchedAt).toBe(1_700_000_000_000);

    // Corrupt JSON returns null gracefully
    storageMap.set(getForYouStorageKey('broken'), '{not-valid-json');
    expect(loadForYouCache('broken')).toBeNull();
  });

  it('filters vault tracks case-insensitively across title, artist, and genre', () => {
    const lib = [
      makeTrack('1', { title: 'Midnight Signal', artist: 'Chrome Echo', genre: 'Synthwave' }),
      makeTrack('2', { title: 'Glass Rain', artist: 'Velvet Wire', genre: 'Ambient' }),
      makeTrack('3', { title: 'Subzero', artist: 'Drift', genre: '' }),
    ];

    expect(filterVaultTracks(lib, '   ')).toBe(lib);
    expect(filterVaultTracks(lib, 'synthwave').map((t) => t.id)).toEqual(['1']);
    expect(filterVaultTracks(lib, 'VELVET').map((t) => t.id)).toEqual(['2']);
    expect(filterVaultTracks(lib, 'subzero').map((t) => t.id)).toEqual(['3']);
  });

  it('tokenizes highlighted lyric snippets safely with regex metacharacters', () => {
    const segments = tokenizeHighlightPhrase(
      'Lost inside the (neon+) city lights tonight',
      '(neon+) lights a'
    );
    const highlightedTexts = segments.filter((s) => s.highlighted).map((s) => s.text.toLowerCase());
    expect(highlightedTexts).toEqual(['(neon+)', 'lights']);

    // Short 1-char query falls back to a single non-highlighted segment
    expect(tokenizeHighlightPhrase('Hello world', 'a')).toEqual([
      { text: 'Hello world', highlighted: false },
    ]);
    expect(tokenizeHighlightPhrase('', 'hello')).toEqual([]);
  });

  it('resolves table titles and first music shelf priority deterministically', () => {
    expect(
      resolveDiscoverTableTitle({
        activeTab: 'vault',
        activeTabLabel: 'VAULT',
        debouncedQuery: '',
        activeMixMode: 'wave',
        t: stubT,
      })
    ).toBe('discover.titleVault');

    expect(
      resolveDiscoverTableTitle({
        activeTab: 'foryou',
        activeTabLabel: 'FOR YOU',
        debouncedQuery: '',
        activeMixMode: 'night',
        t: stubT,
      })
    ).toBe('discover.mixNightTitle');

    expect(
      resolveDiscoverTableTitle({
        activeTab: 'all',
        activeTabLabel: 'SEARCH / ALL',
        debouncedQuery: 'daft punk',
        activeMixMode: 'wave',
        t: stubT,
      })
    ).toBe('discover.titleSearchResults(query=daft punk,tab=SEARCH / ALL)');

    expect(
      resolveFirstForYouShelfKind({
        showForYouShelves: false,
        hasListenAgain: true,
        quickPicksCount: 8,
        hasForgotten: true,
        becauseCount: 2,
      })
    ).toBe('table');

    expect(
      resolveFirstForYouShelfKind({
        showForYouShelves: true,
        hasListenAgain: false,
        quickPicksCount: 3,
        hasForgotten: true,
        becauseCount: 1,
      })
    ).toBe('forgotten');

    expect(
      resolveFirstForYouShelfKind({
        showForYouShelves: true,
        hasListenAgain: false,
        quickPicksCount: 6,
        hasForgotten: true,
        becauseCount: 1,
      })
    ).toBe('quickPicks');
  });

  it('builds On Repeat mix ranked by playCount + 2*completedCount and pads from liked tracks without duplicates', () => {
    const libraryTrack = makeTrack('yt-high', { title: 'Heavy Rotation', artist: 'Daft' });
    const likedTrack = makeTrack('yt-liked', { title: 'Saved Gem', artist: 'Justice' });

    const profile: TasteProfile = {
      artistWeights: {},
      artistUpdatedAt: {},
      genreWeights: {},
      recentPlays: [
        {
          videoId: 'low',
          title: 'Played Once',
          artist: 'Artist Low',
          lastPlayedAt: 1000,
          playCount: 1,
          completedCount: 0,
          skipCount: 0,
        },
        {
          videoId: 'high',
          title: 'Heavy Rotation',
          artist: 'Daft',
          lastPlayedAt: 2000,
          playCount: 3,
          completedCount: 4,
          skipCount: 0,
        },
      ],
      listeningHistory: [],
      recentSeeds: [],
      dislikedIds: [],
      dislikedArtists: [],
      dislikeArtistCounts: {},
      recentlySkipped: {},
      selectedGenres: [],
      pulseStats: createDefaultPulseStats(),
    };

    const result = buildOnRepeatMixTracks({
      profile,
      library: [libraryTrack, likedTrack],
      history: [],
      playlists: [],
      forYouTracks: [],
      likedIds: { 'yt-high': true, 'yt-liked': true },
      limit: 5,
    });

    expect(result.map((tr) => tr.id)).toEqual(['yt-high', 'yt-low', 'yt-liked']);
    expect(result[0]).toBe(libraryTrack);
    expect(result[1].streamUrl).toBe('/api/music/stream?provider=youtube&id=low');
  });
});
