import { describe, expect, it } from 'vitest';
import type { Playlist, TrackItem } from '@/lib/store';
import type { CollabPlaylistDoc } from '@/lib/collabPlaylists';
import {
  buildCollabShareUrl,
  buildDefaultSystemPlaylists,
  canRemoveCollabTrack,
  classifyImportedTrackSource,
  countPlaylistDuplicates,
  extractCandidateCovers,
  filterAndSortPlaylistTracks,
  formatLastSyncedLabel,
  formatProviderLabel,
  hashString,
  mergeUserAndCollabPlaylists,
  type TranslateFn,
} from '@/components/playlists/playlistViewHelpers';
import {
  partitionMatchedExternalSlots,
  stripPlaylistFileExtension,
} from '@/components/playlists/playlistImportHelpers';

function makeTrack(id: string, overrides: Partial<TrackItem> = {}): TrackItem {
  return {
    id,
    title: `Track ${id}`,
    artist: `Artist ${id}`,
    album: 'Neon Archive',
    genre: 'Electronic',
    bpm: 120,
    duration: 200,
    mood: { x: 0.5, y: 0.5 },
    tags: ['energetic'],
    coverSeed: 7,
    source: 'youtube',
    streamUrl: `/api/music/stream?provider=youtube&id=${id}`,
    ...overrides,
  };
}

const stubTranslate: TranslateFn = (key, params) => {
  if (!params) return key;
  const serialized = Object.entries(params)
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  return `${key}(${serialized})`;
};

describe('playlistViewHelpers - filtering, sorting, duplicates, covers, and collab rules', () => {
  it('counts both exact ID duplicates and case/whitespace-normalized artist::title duplicates', () => {
    const tracks: TrackItem[] = [
      makeTrack('yt-1', { title: 'Midnight Signal', artist: 'Chrome Echo' }),
      makeTrack('yt-1', { title: 'Midnight Signal', artist: 'Chrome Echo' }), // same id
      makeTrack('yt-2', { title: '  midnight   signal ', artist: 'CHROME ECHO' }), // same meta
      makeTrack('yt-3', { title: 'Static Horizon', artist: 'Glass Circuit' }),
      makeTrack('yt-4', { title: '', artist: '' }),
      makeTrack('yt-5', { title: '', artist: '' }), // empty meta should NOT collide
    ];

    expect(countPlaylistDuplicates(tracks)).toBe(2);
  });

  it('filters by title, artist, and album and sorts without mutating the source array', () => {
    const t1 = makeTrack('1', { title: 'Zeta', artist: 'Beta', album: 'Void', bpm: 95, duration: 150 });
    const t2 = makeTrack('2', { title: 'Alpha', artist: 'Gamma', album: 'Night Grid', bpm: 140, duration: 240 });
    const t3 = makeTrack('3', { title: 'Mid', artist: 'Alpha', album: 'Obsidian', bpm: 0, duration: 190 });
    const original = [t1, t2, t3];

    expect(filterAndSortPlaylistTracks(original, '', 'manual').map((t) => t.id)).toEqual(['1', '2', '3']);
    expect(filterAndSortPlaylistTracks(original, '', 'dateAdded').map((t) => t.id)).toEqual(['3', '2', '1']);
    expect(filterAndSortPlaylistTracks(original, '', 'title').map((t) => t.id)).toEqual(['2', '3', '1']);
    expect(filterAndSortPlaylistTracks(original, '', 'artist').map((t) => t.id)).toEqual(['3', '1', '2']);
    expect(filterAndSortPlaylistTracks(original, '', 'bpm').map((t) => t.id)).toEqual(['2', '1', '3']);
    expect(filterAndSortPlaylistTracks(original, '', 'duration').map((t) => t.id)).toEqual(['2', '3', '1']);

    // Album search filter
    expect(filterAndSortPlaylistTracks(original, '  night grid ', 'manual').map((t) => t.id)).toEqual(['2']);
    // Original array order stays untouched
    expect(original.map((t) => t.id)).toEqual(['1', '2', '3']);
  });

  it('extracts unique candidate covers up to the configured limit', () => {
    const tracks = [
      makeTrack('1', { coverUrl: 'https://img.example/a.jpg' }),
      makeTrack('2', { coverUrl: undefined }),
      makeTrack('3', { coverUrl: 'https://img.example/a.jpg' }), // duplicate
      makeTrack('4', { coverUrl: 'https://img.example/b.jpg' }),
      makeTrack('5', { coverUrl: 'https://img.example/c.jpg' }),
    ];

    expect(extractCandidateCovers(tracks, 2)).toEqual([
      { title: 'Track 1', url: 'https://img.example/a.jpg' },
      { title: 'Track 4', url: 'https://img.example/b.jpg' },
    ]);
  });

  it('formats provider labels and relative sync timestamps cleanly across buckets', () => {
    expect(formatProviderLabel('spotify')).toBe('Spotify');
    expect(formatProviderLabel('soundcloud')).toBe('SoundCloud');
    expect(formatProviderLabel('youtube')).toBe('YouTube');

    const now = 1_700_000_000_000;
    expect(formatLastSyncedLabel(undefined, now, stubTranslate)).toBe('playlists.syncNotSyncedYet');
    expect(formatLastSyncedLabel(now - 20_000, now, stubTranslate)).toBe('playlists.syncUpdatedJustNow');
    expect(formatLastSyncedLabel(now + 5_000, now, stubTranslate)).toBe('playlists.syncUpdatedJustNow');
    expect(formatLastSyncedLabel(now - 15 * 60_000, now, stubTranslate)).toBe(
      'playlists.syncUpdatedMinAgo(count=15)'
    );
    expect(formatLastSyncedLabel(now - 4 * 3_600_000, now, stubTranslate)).toBe(
      'playlists.syncUpdatedHoursAgo(count=4)'
    );
    expect(formatLastSyncedLabel(now - 3 * 86_400_000, now, stubTranslate)).toBe(
      'playlists.syncUpdatedDaysAgo(count=3)'
    );
  });

  it('evaluates collab share URLs, removal permissions, and imported track source buckets', () => {
    expect(buildCollabShareUrl('https://echolith.web.app', '/', 'cpl id/1')).toBe(
      'https://echolith.web.app/?collab=cpl%20id%2F1'
    );

    const collabDoc: CollabPlaylistDoc = {
      id: 'cpl_1',
      name: 'Shared Mix',
      ownerUid: 'owner-uid',
      ownerName: 'Host',
      memberUids: ['owner-uid', 'guest-uid'],
      memberNames: { 'owner-uid': 'Host', 'guest-uid': 'Guest' },
      tracks: [
        {
          id: 'yt-a',
          title: 'A',
          artist: 'Art',
          album: 'Shared',
          genre: 'Electronic',
          bpm: 120,
          duration: 180,
          mood: { x: 0.5, y: 0.5 },
          tags: ['energetic'],
          coverSeed: 1,
          source: 'youtube',
          streamUrl: '/api/music/stream?provider=youtube&id=a',
          addedByUid: 'guest-uid',
          addedByName: 'Guest',
          addedAt: 1,
        },
        {
          id: 'yt-b',
          title: 'B',
          artist: 'Art',
          album: 'Shared',
          genre: 'Electronic',
          bpm: 124,
          duration: 180,
          mood: { x: 0.5, y: 0.5 },
          tags: ['energetic'],
          coverSeed: 2,
          source: 'youtube',
          streamUrl: '/api/music/stream?provider=youtube&id=b',
          addedByUid: 'owner-uid',
          addedByName: 'Host',
          addedAt: 2,
        },
      ],
      active: true,
      createdAt: 1,
      updatedAt: 2,
    };

    expect(canRemoveCollabTrack(collabDoc, 0, 'owner-uid')).toBe(true);
    expect(canRemoveCollabTrack(collabDoc, 1, 'owner-uid')).toBe(true);
    expect(canRemoveCollabTrack(collabDoc, 0, 'guest-uid')).toBe(false);
    expect(canRemoveCollabTrack(collabDoc, 1, 'guest-uid')).toBe(false);
    expect(canRemoveCollabTrack(collabDoc, 1, 'outsider')).toBe(false);
    expect(canRemoveCollabTrack(collabDoc, -1, 'owner-uid')).toBe(false);

    // v2 subcollection items allow members to remove tracks they personally added
    const v2CollabDoc: CollabPlaylistDoc = {
      ...collabDoc,
      tracksSchemaVersion: 2,
      tracks: [
        { ...collabDoc.tracks[0], trackItemId: 'cti-guest-1', order: 1000 },
        { ...collabDoc.tracks[1], trackItemId: 'cti-owner-1', order: 2000 },
      ],
    };
    expect(canRemoveCollabTrack(v2CollabDoc, 0, 'guest-uid')).toBe(true);
    expect(canRemoveCollabTrack(v2CollabDoc, 1, 'guest-uid')).toBe(false);
    expect(canRemoveCollabTrack(v2CollabDoc, 0, 'owner-uid')).toBe(true);
    expect(canRemoveCollabTrack(v2CollabDoc, 0, 'outsider')).toBe(false);
    expect(canRemoveCollabTrack(collabDoc, 0, null)).toBe(false);

    expect(classifyImportedTrackSource(makeTrack('sp-1', { catalogMeta: true }))).toBe('catalog');
    expect(classifyImportedTrackSource(makeTrack('sc-123', { source: 'soundcloud' }))).toBe(
      'soundcloud'
    );
    expect(classifyImportedTrackSource(makeTrack('sc-999', { source: undefined }))).toBe(
      'soundcloud'
    );
    expect(classifyImportedTrackSource(makeTrack('yt-1', { source: 'youtube' }))).toBe('youtube');
    expect(hashString('echolith')).toBeGreaterThan(0);
  });

  it('builds visible system mixes and merges user playlists with linked and external collab docs without duplication', () => {
    const library = [
      makeTrack('dark-1', { tags: ['dark'], bpm: 110 }),
      makeTrack('fast-1', { tags: ['energetic'], bpm: 145 }),
    ];

    const systemVisible = buildDefaultSystemPlaylists(library, ['pl-dark-frequency']);
    expect(systemVisible.map((p) => p.id)).toEqual(['pl-kinetic-overdrive']);

    const linkedCollab: CollabPlaylistDoc = {
      id: 'cpl_linked',
      name: 'Live Collab Name',
      ownerUid: 'u1',
      ownerName: 'User 1',
      memberUids: ['u1', 'u2'],
      memberNames: { u1: 'User 1', u2: 'User 2' },
      tracks: [
        {
          id: 'yt-live',
          title: 'Live Track',
          artist: 'Live Artist',
          album: 'Live',
          genre: 'Electronic',
          bpm: 128,
          duration: 210,
          mood: { x: 0.5, y: 0.5 },
          tags: ['energetic'],
          coverSeed: 3,
          source: 'youtube',
          streamUrl: '/api/music/stream?provider=youtube&id=live',
          addedByUid: 'u1',
          addedByName: 'User 1',
          addedAt: 10,
        },
      ],
      active: true,
      createdAt: 1,
      updatedAt: 10,
    };

    const externalCollab: CollabPlaylistDoc = {
      id: 'cpl_ext',
      name: 'Friend Collab',
      ownerUid: 'friend-uid',
      ownerName: 'Friend',
      memberUids: ['friend-uid', 'u1'],
      memberNames: { 'friend-uid': 'Friend', u1: 'User 1' },
      tracks: [],
      active: true,
      createdAt: 2,
      updatedAt: 20,
    };

    const userPlaylists: Playlist[] = [
      {
        id: 'local-pl-1',
        name: 'Old Local Name',
        tracks: [],
        createdAt: 1,
        collabPlaylistId: 'cpl_linked',
      },
    ];

    const merged = mergeUserAndCollabPlaylists({
      defaultPlaylists: systemVisible,
      playlists: userPlaylists,
      collabPlaylists: [linkedCollab, externalCollab],
      authUid: 'u1',
      t: stubTranslate,
      formatTracksCount: (n) => `${n} tracks`,
    });

    expect(merged.map((p) => p.id)).toEqual(['pl-kinetic-overdrive', 'local-pl-1', 'cpl_ext']);
    expect(merged[1].name).toBe('Live Collab Name');
    expect(merged[1].tracks).toHaveLength(1);
    expect(merged[1].isJoinedCollab).toBe(false);
    expect(merged[2].isJoinedCollab).toBe(true);
  });

  it('partitions matched external import slots by source, deduplicates track IDs, and strips file extensions', () => {
    const sourceItems = [
      { title: 'Song A', artist: 'Art A', durationSec: 180 },
      { title: 'Song A Duplicate', artist: 'Art A', durationSec: 180 },
      { title: 'Song B', artist: 'Art B', durationSec: 200 },
      { title: 'Song C', artist: 'Art C', durationSec: 210 },
      { title: 'Missing Song', artist: 'Unknown', durationSec: 190 },
    ];
    const resolvedSlots = [
      makeTrack('yt-dup', { source: 'youtube' }),
      makeTrack('yt-dup', { source: 'youtube' }),
      makeTrack('sc-100', { source: 'soundcloud' }),
      makeTrack('sp-cat', { catalogMeta: true }),
      null,
    ];

    const res = partitionMatchedExternalSlots(sourceItems, resolvedSlots);
    expect(res.matched.map((tr) => tr.id)).toEqual(['yt-dup', 'sc-100', 'sp-cat']);
    expect(res.matchedYoutube).toBe(1);
    expect(res.matchedSoundcloud).toBe(1);
    expect(res.matchedCatalog).toBe(1);
    expect(res.unmatched).toEqual([{ title: 'Missing Song', artist: 'Unknown', durationSec: 190 }]);

    expect(stripPlaylistFileExtension('  My Mix.CSV  ')).toBe('My Mix');
    expect(stripPlaylistFileExtension('favorites.txt')).toBe('favorites');
  });
});
