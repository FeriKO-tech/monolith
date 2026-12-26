import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addRecentSearchToStorage,
  cleanupLegacyDemoStorage,
  clearAccountSessionStorage,
  clearGuestMigrationPending,
  clearRecentSearchesInStorage,
  flushPendingStorageNow,
  getDeviceLabel,
  getLastSignedInUid,
  getOrCreateDeviceId,
  hasGuestMigrationPending,
  hasValidAudioStreamUrl,
  isLegacyDemoTrack,
  isLegacyDemoTrackId,
  loadCustomDSPPresetsFromStorage,
  loadDeletedPlaylistIdsFromStorage,
  loadFollowedArtistsFromStorage,
  loadFriendUidsFromStorage,
  loadLikedFromStorage,
  loadOnlineTracksFromStorage,
  loadPlaylistsFromStorage,
  loadRecentSearchesFromStorage,
  loadSessionSnapshotFromStorage,
  loadSettingsFromStorage,
  markGuestMigrationPending,
  removeRecentSearchFromStorage,
  saveCustomDSPPresetsToStorage,
  saveDeletedPlaylistIdsToStorage,
  saveFollowedArtistsToStorage,
  saveFriendUidsToStorage,
  saveLikedToStorage,
  saveOnlineTracksToStorage,
  savePlaylistsToStorage,
  saveSessionSnapshotToStorage,
  saveSettingsToStorage,
  setLastSignedInUid,
  type PersistedPlaybackSession,
  type StoredOnlineTrack,
} from '@/lib/storage';

function makeTrack(id: string, overrides: Partial<StoredOnlineTrack> = {}): StoredOnlineTrack {
  return {
    id,
    title: `Track ${id}`,
    artist: 'Artist',
    album: 'Album',
    genre: 'Electronic',
    bpm: 120,
    duration: 200,
    mood: { x: 0.1, y: 0.2 },
    tags: ['youtube'],
    coverSeed: 7,
    source: 'youtube',
    streamUrl: `/api/music/stream?provider=youtube&id=${id}`,
    savedAt: 1_700_000_000_000,
    ...overrides,
  };
}

describe('storage - persistence, debouncing, demo cleanup, and account session isolation', () => {
  const map = new Map<string, string>();
  let localStorageProxy: Storage;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T00:00:00Z'));
    map.clear();

    const backing: Record<string, unknown> = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
      clear: () => map.clear(),
      key: (idx: number) => Array.from(map.keys())[idx] ?? null,
      get length() {
        return map.size;
      },
    };
    localStorageProxy = new Proxy(backing, {
      ownKeys: () => Array.from(map.keys()),
      getOwnPropertyDescriptor: (_t, prop) => {
        if (typeof prop === 'string' && map.has(prop)) {
          return { configurable: true, enumerable: true, value: map.get(prop) };
        }
        return undefined;
      },
      get: (target, prop) => {
        if (prop in target) return target[prop as string];
        return typeof prop === 'string' ? map.get(prop) : undefined;
      },
    }) as unknown as Storage;

    vi.stubGlobal('localStorage', localStorageProxy);
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1',
    });
    clearAccountSessionStorage();
  });

  afterEach(() => {
    clearAccountSessionStorage();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('validates stream URLs, detects legacy demo tracks, and cleans legacy demo data once', async () => {
    expect(hasValidAudioStreamUrl('/api/music/stream?provider=youtube&id=1')).toBe(true);
    expect(hasValidAudioStreamUrl('https://cdn.example/track.mp3')).toBe(true);
    expect(hasValidAudioStreamUrl('blob:https://echolith.web.app/123')).toBe(true);
    expect(hasValidAudioStreamUrl('javascript:alert(1)')).toBe(false);
    expect(hasValidAudioStreamUrl('')).toBe(false);

    expect(isLegacyDemoTrackId('track-001')).toBe(true);
    expect(isLegacyDemoTrackId('yt-abc12345678')).toBe(false);
    expect(isLegacyDemoTrack({ id: 'x', source: 'demo' })).toBe(true);
    expect(isLegacyDemoTrack({ id: 'x', tags: ['synth'] })).toBe(true);
    expect(isLegacyDemoTrack({ id: 'yt-12345678901', streamUrl: '/api/music/stream?provider=youtube&id=1' })).toBe(false);

    saveOnlineTracksToStorage([
      makeTrack('track-001', { source: 'demo' }),
      makeTrack('yt-real123456'),
    ]);
    saveLikedToStorage({ 'track-001': true, 'yt-real123456': true });
    savePlaylistsToStorage(
      [
        {
          id: 'pl-1',
          name: 'Mixed',
          tracks: [makeTrack('track-001', { source: 'demo' }), makeTrack('yt-real123456')],
        },
      ],
      { immediate: true }
    );
    const session: PersistedPlaybackSession = {
      track: makeTrack('track-001', { source: 'demo' }),
      queue: [makeTrack('track-001', { source: 'demo' }), makeTrack('yt-real123456')],
      queueIds: ['track-001', 'yt-real123456'],
      queueIndex: 0,
      currentTime: 25,
      savedAt: Date.now(),
    };
    saveSessionSnapshotToStorage('guest', session);

    const removed = await cleanupLegacyDemoStorage();
    expect(removed).toContain('track-001');
    expect(loadOnlineTracksFromStorage().map((t) => t.id)).toEqual(['yt-real123456']);
    expect(loadLikedFromStorage()).toEqual({ 'yt-real123456': true });
    expect(loadPlaylistsFromStorage()[0].trackIds).toEqual(['yt-real123456']);
    expect(loadSessionSnapshotFromStorage('guest')?.track.id).toBe('yt-real123456');

    // Second run is a no-op because cleanup version flag is stored
    expect(await cleanupLegacyDemoStorage()).toEqual([]);
  });

  it('persists playlists, settings, tombstones, social lists, recent searches, and device identity', () => {
    const devId1 = getOrCreateDeviceId();
    expect(devId1.startsWith('dev-')).toBe(true);
    expect(getOrCreateDeviceId()).toBe(devId1);
    expect(getDeviceLabel()).toBe('Safari • iOS');

    markGuestMigrationPending();
    expect(hasGuestMigrationPending()).toBe(true);
    clearGuestMigrationPending();
    expect(hasGuestMigrationPending()).toBe(false);

    setLastSignedInUid('uid-42');
    expect(getLastSignedInUid()).toBe('uid-42');

    // Debounced settings & playlists flush cleanly
    saveSettingsToStorage({ volume: 0.75, locale: 'ru', dspPreset: 'cyber' });
    savePlaylistsToStorage([
      { id: 'pl-a', name: 'Night', tracks: [makeTrack('yt-11111111111')] },
    ]);
    flushPendingStorageNow();
    expect(loadSettingsFromStorage()).toMatchObject({ volume: 0.75, locale: 'ru', dspPreset: 'cyber' });
    expect(loadPlaylistsFromStorage()[0].name).toBe('Night');

    const now = Date.now();
    saveDeletedPlaylistIdsToStorage({ 'pl-old': now });
    expect(loadDeletedPlaylistIdsFromStorage()).toEqual({ 'pl-old': now });

    saveCustomDSPPresetsToStorage([
      { id: 'dsp-1', name: 'Warm', eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], playbackRate: 1, reverbWet: 0.2, is8D: false },
    ]);
    expect(loadCustomDSPPresetsFromStorage()).toHaveLength(1);

    saveFollowedArtistsToStorage([
      { id: 'UC1', name: '  Kavinsky  ', followedAt: now },
      { name: '   ', followedAt: now },
    ]);
    expect(loadFollowedArtistsFromStorage()).toHaveLength(1);
    expect(loadFollowedArtistsFromStorage()[0].name).toBe('Kavinsky');

    saveFriendUidsToStorage(['u1', 'u2', 'u1', '']);
    expect(loadFriendUidsFromStorage()).toEqual(['u1', 'u2']);

    // Recent searches dedupe case-insensitively and cap at 8
    addRecentSearchToStorage('Nightcall');
    addRecentSearchToStorage('Resonance');
    expect(addRecentSearchToStorage('nightcall')).toEqual(['nightcall', 'Resonance']);
    expect(removeRecentSearchFromStorage('RESONANCE')).toEqual(['nightcall']);
    clearRecentSearchesInStorage();
    expect(loadRecentSearchesFromStorage()).toEqual([]);

    // Account logout isolation clears personal vault/playlists while preserving volume & locale
    clearAccountSessionStorage();
    expect(loadLikedFromStorage()).toEqual({});
    expect(loadPlaylistsFromStorage()).toEqual([]);
    expect(loadFollowedArtistsFromStorage()).toEqual([]);
    expect(loadFriendUidsFromStorage()).toEqual([]);
    expect(getLastSignedInUid()).toBeNull();
    expect(loadSettingsFromStorage()).toMatchObject({ volume: 0.75, locale: 'ru' });
    expect(loadSettingsFromStorage().dspPreset).toBeUndefined();
  });
});
