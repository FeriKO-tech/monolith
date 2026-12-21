import { describe, expect, it } from 'vitest';
import {
  DELETED_PLAYLIST_TOMBSTONE_TTL_MS,
  isPlaylistTombstoned,
  MAX_DELETED_PLAYLIST_TOMBSTONES,
  mergeDeletedPlaylistIds,
  mergeSyncedPlaylists,
  normalizeDeletedPlaylistIds,
  type SyncablePlaylistRef,
} from '@/lib/playlistTombstones';

describe('playlistTombstones', () => {
  const NOW = 1_750_000_000_000;

  it('normalizes tombstones by pruning expired entries (> 90d) and capping to 300 newest', () => {
    const raw: Record<string, unknown> = {
      'expired-pl': NOW - DELETED_PLAYLIST_TOMBSTONE_TTL_MS - 1_000,
      'invalid-pl': 'not-a-number',
      'zero-pl': 0,
    };

    for (let i = 0; i < MAX_DELETED_PLAYLIST_TOMBSTONES + 25; i++) {
      raw[`pl-${i}`] = NOW - i * 1_000;
    }

    const normalized = normalizeDeletedPlaylistIds(raw, NOW);
    const keys = Object.keys(normalized);

    expect(keys).toHaveLength(MAX_DELETED_PLAYLIST_TOMBSTONES);
    expect(normalized['expired-pl']).toBeUndefined();
    expect(normalized['invalid-pl']).toBeUndefined();
    expect(normalized['zero-pl']).toBeUndefined();
    // Newest entries (pl-0) survive; oldest excess entries (pl-324) are dropped
    expect(normalized['pl-0']).toBe(NOW);
    expect(normalized[`pl-${MAX_DELETED_PLAYLIST_TOMBSTONES + 24}`]).toBeUndefined();
  });

  it('merges cloud and local tombstones keeping the latest deletion timestamp', () => {
    const merged = mergeDeletedPlaylistIds(
      { 'pl-a': NOW - 5_000, 'pl-b': NOW - 10_000 },
      { 'pl-a': NOW - 1_000, 'pl-c': NOW - 2_000 },
      NOW
    );

    expect(merged).toEqual({
      'pl-a': NOW - 1_000,
      'pl-c': NOW - 2_000,
      'pl-b': NOW - 10_000,
    });
  });

  it('prevents deleted playlists from resurrecting from stale cloud or local snapshots', () => {
    const staleCloudPlaylist: SyncablePlaylistRef = {
      id: 'pl-deleted-locally',
      name: 'Old Mix',
      trackIds: ['t1', 't2'],
      createdAt: NOW - 50_000,
      updatedAt: NOW - 40_000,
    };
    const staleLocalPlaylist: SyncablePlaylistRef = {
      id: 'pl-deleted-in-cloud',
      name: 'Phone Mix',
      trackIds: ['t3'],
      createdAt: NOW - 60_000,
      updatedAt: NOW - 30_000,
    };
    const activePlaylist: SyncablePlaylistRef = {
      id: 'pl-alive',
      name: 'Night Drive',
      trackIds: ['t9'],
      createdAt: NOW - 10_000,
      updatedAt: NOW - 5_000,
    };

    const result = mergeSyncedPlaylists({
      cloudPlaylists: [staleCloudPlaylist, activePlaylist],
      localPlaylists: [staleLocalPlaylist, activePlaylist],
      cloudDeleted: { 'pl-deleted-in-cloud': NOW - 10_000 },
      localDeleted: { 'pl-deleted-locally': NOW - 20_000 },
      now: NOW,
    });

    expect(result.playlists.map((p) => p.id)).toEqual(['pl-alive']);
    expect(result.deletedPlaylistIds['pl-deleted-locally']).toBe(NOW - 20_000);
    expect(result.deletedPlaylistIds['pl-deleted-in-cloud']).toBe(NOW - 10_000);
  });

  it('allows a playlist explicitly recreated/updated strictly after its tombstone timestamp', () => {
    const tombstones = { 'pl-1': NOW - 5_000 };
    expect(isPlaylistTombstoned({ id: 'pl-1', updatedAt: NOW - 5_000 }, tombstones)).toBe(true);
    expect(isPlaylistTombstoned({ id: 'pl-1', updatedAt: NOW - 10_000 }, tombstones)).toBe(true);
    expect(isPlaylistTombstoned({ id: 'pl-1', updatedAt: NOW - 1_000 }, tombstones)).toBe(false);
  });

  it('resolves revision conflicts deterministically and unions legacy playlists without timestamps', () => {
    const result = mergeSyncedPlaylists({
      cloudPlaylists: [
        {
          id: 'pl-local-newer',
          name: 'Old Cloud Name',
          trackIds: ['t1', 't2'],
          createdAt: NOW - 20_000,
          updatedAt: NOW - 10_000,
        },
        {
          id: 'pl-cloud-newer',
          name: 'Fresh Cloud Name',
          trackIds: ['t10'],
          createdAt: NOW - 20_000,
          updatedAt: NOW - 1_000,
        },
        {
          id: 'pl-legacy',
          name: 'Legacy Favorites',
          trackIds: ['t1', 't2'],
        },
      ],
      localPlaylists: [
        {
          id: 'pl-local-newer',
          name: 'Updated Local Name',
          trackIds: ['t1', 't3', 't-bad'],
          createdAt: NOW - 25_000,
          updatedAt: NOW - 2_000,
        },
        {
          id: 'pl-cloud-newer',
          name: 'Stale Local Name',
          trackIds: ['t10', 't11'],
          createdAt: NOW - 20_000,
          updatedAt: NOW - 9_000,
        },
        {
          // Different ID, same normalized name -> deduplicated & non-destructively unioned
          id: 'pl-legacy-dup',
          name: '  legacy   favorites ',
          trackIds: ['t2', 't4'],
        },
      ],
      now: NOW,
      filterTrackId: (id) => id !== 't-bad',
    });

    const byId = new Map(result.playlists.map((p) => [p.id, p]));
    expect(result.playlists).toHaveLength(3);

    expect(byId.get('pl-local-newer')).toMatchObject({
      name: 'Updated Local Name',
      trackIds: ['t1', 't3'],
      createdAt: NOW - 25_000,
      updatedAt: NOW - 2_000,
    });
    expect(byId.get('pl-cloud-newer')).toMatchObject({
      name: 'Fresh Cloud Name',
      trackIds: ['t10'],
      updatedAt: NOW - 1_000,
    });
    expect(byId.get('pl-legacy')?.trackIds).toEqual(['t1', 't2', 't4']);
  });
});
