import { describe, expect, it } from 'vitest';
import {
  AUTO_SYNC_COOLDOWN_MS,
  buildCompactMetaPair,
  buildExistingTrackSourceKeys,
  buildIncomingItemSourceIdentity,
  buildInitialKnownSourceKeys,
  compactSourceKeys,
  computePlaylistSyncDelta,
  extractSoundCloudTrackId,
  extractSpotifyTrackId,
  extractYouTubeVideoId,
  isPlaylistAutoSyncDue,
  mergeKnownSourceKeys,
  mergePlaylistImportSources,
  normalizePlaylistImportSource,
  normalizeSyncText,
} from '@/lib/playlistSync';

describe('playlistSync - delta sync, provider ID extraction, cooldowns, and tombstones', () => {
  it('extracts YouTube, SoundCloud, and Spotify track IDs across URL, URI, and prefix formats', () => {
    expect(normalizeSyncText('  Hello\u00a0  World  ')).toBe('hello world');
    expect(buildCompactMetaPair('Kavinsky', 'Nightcall')).toBe('kavinsky::nightcall');
    expect(buildCompactMetaPair('Kavinsky', '')).toBeNull();

    expect(extractYouTubeVideoId({ videoId: 'dQw4w9WgXcQ' })).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeVideoId({ id: 'yt-dQw4w9WgXcQ' })).toBe('dQw4w9WgXcQ');
    expect(
      extractYouTubeVideoId({ streamUrl: '/api/music/stream?provider=youtube&id=abcDEF12345' })
    ).toBe('abcDEF12345');
    expect(
      extractYouTubeVideoId({ externalUrl: 'https://youtu.be/xyz98765432?t=10' })
    ).toBe('xyz98765432');
    expect(extractYouTubeVideoId({ externalUrl: 'https://youtube.com/watch?v=qwe12345678' })).toBe(
      'qwe12345678'
    );

    expect(extractSoundCloudTrackId({ trackId: 641083998 })).toBe('641083998');
    expect(extractSoundCloudTrackId({ id: 'sc-641083998' })).toBe('641083998');
    expect(
      extractSoundCloudTrackId({
        nativeTrack: { streamUrl: '/api/music/stream?provider=soundcloud&id=99887766' },
      })
    ).toBe('99887766');

    expect(extractSpotifyTrackId({ spotifyId: '4uLU6hMCjMI75M1A2tKUQC' })).toBe(
      '4uLU6hMCjMI75M1A2tKUQC'
    );
    expect(extractSpotifyTrackId({ uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC' })).toBe(
      '4uLU6hMCjMI75M1A2tKUQC'
    );
    expect(extractSpotifyTrackId({ id: 'sp-4uLU6hMCjMI75M1A2tKUQC' })).toBe(
      '4uLU6hMCjMI75M1A2tKUQC'
    );
    expect(
      extractSpotifyTrackId({ catalogMeta: { spotifyId: '1A2B3C4D5E6F7G8H' } })
    ).toBe('1A2B3C4D5E6F7G8H');
  });

  it('normalizes, merges, caps known source keys, and enforces 30-minute auto-sync cooldowns', () => {
    expect(compactSourceKeys([' a ', 'a', '', 'b', 'c'], 2)).toEqual(['b', 'c']);
    expect(mergeKnownSourceKeys(['yt:1'], ['yt:2', 'yt:1'])).toEqual(['yt:1', 'yt:2']);

    expect(normalizePlaylistImportSource({ provider: 'unknown', url: 'https://x' })).toBeUndefined();
    expect(normalizePlaylistImportSource({ provider: 'spotify', url: '' })).toBeUndefined();

    const merged = mergePlaylistImportSources(
      {
        provider: 'spotify',
        url: 'https://open.spotify.com/playlist/123',
        autoSync: false,
        lastSyncedAt: 1000,
        knownSourceKeys: ['sp:aaa'],
      },
      {
        provider: 'spotify',
        url: 'https://open.spotify.com/playlist/123',
        autoSync: true,
        lastSyncedAt: 2000,
        knownSourceKeys: ['sp:bbb'],
      }
    );
    expect(merged).toEqual({
      provider: 'spotify',
      url: 'https://open.spotify.com/playlist/123',
      autoSync: true,
      lastSyncedAt: 2000,
      knownSourceKeys: ['sp:aaa', 'sp:bbb'],
    });

    const now = 10_000_000;
    expect(isPlaylistAutoSyncDue(null, now)).toBe(false);
    expect(
      isPlaylistAutoSyncDue(
        { provider: 'youtube', url: 'https://youtube.com/playlist?list=PL1', autoSync: false },
        now
      )
    ).toBe(false);
    expect(
      isPlaylistAutoSyncDue(
        { provider: 'youtube', url: 'https://youtube.com/playlist?list=PL1', autoSync: true },
        now
      )
    ).toBe(true);
    expect(
      isPlaylistAutoSyncDue(
        {
          provider: 'youtube',
          url: 'https://youtube.com/playlist?list=PL1',
          autoSync: true,
          lastSyncedAt: now - AUTO_SYNC_COOLDOWN_MS + 1000,
        },
        now
      )
    ).toBe(false);
    expect(
      isPlaylistAutoSyncDue(
        {
          provider: 'youtube',
          url: 'https://youtube.com/playlist?list=PL1',
          autoSync: true,
          lastSyncedAt: now - AUTO_SYNC_COOLDOWN_MS,
        },
        now
      )
    ).toBe(true);
  });

  it('computes strict playlist sync deltas across YouTube, SoundCloud, and Spotify without resurrecting deleted tracks', () => {
    const spInitial = buildInitialKnownSourceKeys('spotify', [
      { spotifyTrackId: '111111111111', artist: 'Kavinsky', title: 'Nightcall' },
    ]);
    expect(spInitial).toEqual(['sp:111111111111', 'sp-meta:kavinsky::nightcall']);

    const scIdentity = buildIncomingItemSourceIdentity('soundcloud', {
      trackId: 12345678,
      artist: 'Artist SC',
      title: 'Track SC',
    });
    expect(scIdentity.primaryKey).toBe('sc:12345678');

    const existingKeys = buildExistingTrackSourceKeys('youtube', {
      id: 'yt-abc12345678',
      artist: 'HOME',
      title: 'Resonance',
    });
    expect(existingKeys).toEqual(['yt:abc12345678', 'yt-meta:home::resonance']);

    const delta = computePlaylistSyncDelta({
      provider: 'youtube',
      existingTracks: [
        { id: 'yt-existing001', artist: 'HOME', title: 'Resonance' },
      ],
      knownSourceKeys: ['yt:deleted0001'],
      incomingItems: [
        { videoId: 'existing001', artist: 'HOME', title: 'Resonance' }, // already in playlist
        { videoId: 'deleted0001', artist: 'Old', title: 'Removed Track' }, // previously deleted tombstone
        { videoId: 'freshNew001', artist: 'Kavinsky', title: 'Nightcall' }, // genuinely new
        { videoId: 'freshNew001', artist: 'Kavinsky', title: 'Nightcall' }, // duplicate in upstream payload
      ],
    });

    expect(delta.newItems.map((i) => i.videoId)).toEqual(['freshNew001']);
    expect(delta.newItemPrimaryKeys).toEqual(['yt:freshNew001']);
    expect(delta.skippedExisting).toBe(2);
    expect(delta.skippedKnownDeleted).toBe(1);
    expect(delta.allSourceKeys).toEqual(
      expect.arrayContaining(['yt:deleted0001', 'yt:existing001', 'yt:freshNew001'])
    );
    expect(delta.baseKnownKeys).not.toContain('yt:freshNew001');
  });
});
