import { describe, expect, it } from 'vitest';
import {
  buildSyntheticArtistRefId,
  extractSongEntityTiers,
  extractTrackArtistEntries,
  isJunkNonMusicPlaylist,
  isSyntheticArtistRefId,
  normalizeArtistKey,
  parseAudienceCount,
  parsePlaylistTrackCount,
  rankSearchArtistsBySongTiers,
  rankSearchPlaylistsBySongTiers,
  textMentionsArtist,
  type SearchRankArtistInput,
  type SearchRankPlaylistInput,
  type SearchRankTrackInput,
} from '@/lib/searchEntityRanking';

describe('searchEntityRanking - 3-tier song-aware artist and playlist ranking', () => {
  it('parses multilingual audience counts, playlist track counts, junk titles, and safe artist mentions', () => {
    expect(parseAudienceCount('1.5M subscribers')).toBe(1_500_000);
    expect(parseAudienceCount('120 тыс. подписчиков')).toBe(120_000);
    expect(parseAudienceCount('4.2K followers')).toBe(4_200);
    expect(parseAudienceCount('2B')).toBe(2_000_000_000);
    expect(parseAudienceCount(undefined, 9876)).toBe(9876);
    expect(parseAudienceCount('no digits')).toBe(0);

    expect(parsePlaylistTrackCount('42 tracks')).toBe(42);
    expect(parsePlaylistTrackCount(undefined, 18)).toBe(18);
    expect(parsePlaylistTrackCount(undefined, undefined)).toBe(0);

    expect(isJunkNonMusicPlaylist('Pitiful Baby Monkeys Compilation')).toBe(true);
    expect(isJunkNonMusicPlaylist('Приколы 2026')).toBe(true);
    expect(isJunkNonMusicPlaylist('Night Mix', 'Kids TV')).toBe(true);
    expect(isJunkNonMusicPlaylist('This Is Kavinsky', 'YouTube Music')).toBe(false);

    // Short 2-char artist names must not match inside unrelated words
    expect(textMentionsArtist('Rain in Tokyo', 'ai')).toBe(false);
    expect(textMentionsArtist('AI Best Hits', 'ai')).toBe(true);
    expect(textMentionsArtist('Best of Poshlaya Molly', 'poshlaya molly')).toBe(true);

    const refId = buildSyntheticArtistRefId('Kavinsky - Topic');
    expect(isSyntheticArtistRefId(refId)).toBe(true);
    expect(isSyntheticArtistRefId('UC12345')).toBe(false);
    expect(normalizeArtistKey('Kavinsky - Topic')).toBe('kavinsky');
  });

  it('extracts primary and featured artists from YT artistRefs, collab strings, and title tags', () => {
    const track: SearchRankTrackInput = {
      id: 'yt-1',
      title: 'Pitiful (feat. Guest Star)',
      artist: 'Main Act, Co Lead',
      artistRefs: [
        { name: 'Main Act', id: 'UCmain1' },
        { name: 'Co Lead', id: 'UCco2' },
      ],
      source: 'youtube',
      coverUrl: 'https://img.example/1.jpg',
    };

    const entries = extractTrackArtistEntries(track);
    expect(entries.map((e) => ({ name: e.name, isPrimary: e.isPrimary, isFeatured: e.isFeatured }))).toEqual([
      { name: 'Main Act', isPrimary: true, isFeatured: false },
      { name: 'Co Lead', isPrimary: false, isFeatured: false },
      { name: 'Guest Star', isPrimary: false, isFeatured: true },
    ]);
    expect(entries[0].id).toBe('UCmain1');
  });

  it('ranks Tier 1 main artists first, Tier 2 collaborators second, and Tier 3 random channels by audience', () => {
    const tracks: SearchRankTrackInput[] = [
      {
        id: 'yt-song-1',
        title: 'Pitiful (feat. Collab One)',
        artist: 'Real Singer',
        artistId: 'UCreal',
        source: 'youtube',
        coverUrl: 'https://img.example/real.jpg',
      },
      {
        id: 'yt-song-2',
        title: 'Another Song',
        artist: 'Real Singer, Collab Two',
        source: 'youtube',
      },
    ];

    const rawArtists: SearchRankArtistInput[] = [
      { id: 'sc-noise-1', name: 'Pitiful Spawn 1', followersCount: 4, source: 'soundcloud' },
      { id: 'yt-big-random', name: 'Pitiful Orchestra', subscribers: '85K subscribers', source: 'youtube' },
      { id: 'yt-collab-1', name: 'Collab One', subscribers: '12K subscribers', source: 'youtube' },
      { id: 'yt-real-yt', name: 'Real Singer', subscribers: '500K subscribers', source: 'youtube' },
      { id: 'sc-real-sc', name: 'Real Singer', followersCount: 120_000, source: 'soundcloud', scUserId: '9911' },
    ];

    const tiers = extractSongEntityTiers({ query: 'pitiful', tracks, rawArtists });
    expect(tiers.primaryArtists[0].name).toBe('Real Singer');
    expect(tiers.collaboratorArtists.map((c) => c.name)).toEqual(
      expect.arrayContaining(['Collab One', 'Collab Two'])
    );

    const ranked = rankSearchArtistsBySongTiers({
      query: 'pitiful',
      tracks,
      rawArtists,
      maxTotal: 10,
    });

    // Tier 1 main artist first (with merged SC user ID)
    expect(ranked[0].name).toBe('Real Singer');
    expect(ranked[0].scUserId).toBe('9911');
    // Tier 2 collaborators come before random query-named channels
    const collab1Idx = ranked.findIndex((a) => a.name === 'Collab One');
    const collab2Idx = ranked.findIndex((a) => a.name === 'Collab Two');
    const bigRandomIdx = ranked.findIndex((a) => a.name === 'Pitiful Orchestra');
    const tinyNoiseIdx = ranked.findIndex((a) => a.name === 'Pitiful Spawn 1');
    expect(collab1Idx).toBeGreaterThan(0);
    expect(collab1Idx).toBeLessThan(bigRandomIdx);
    expect(collab2Idx).toBeLessThan(bigRandomIdx);
    // Tier 3 orders real audience (85K) ahead of 4-follower noise
    expect(bigRandomIdx).toBeLessThan(tinyNoiseIdx);
  });

  it('ranks playlists into Tier 1 (main artist), Tier 2 (collaborators), and Tier 3 while stripping junk', () => {
    const tracks: SearchRankTrackInput[] = [
      {
        id: 'yt-song-1',
        title: 'Pitiful (feat. Collab One)',
        artist: 'Real Singer',
        source: 'youtube',
      },
    ];

    const rawPlaylists: SearchRankPlaylistInput[] = [
      { id: 'pl-junk', title: 'Pitiful Baby Monkeys', author: 'Random', itemCount: '90 tracks' },
      { id: 'pl-tier3', title: 'Pitiful Vibes', author: 'Someone', itemCount: '12 tracks' },
      { id: 'pl-tier2', title: 'Best of Collab One', author: 'YouTube Music', itemCount: '30 tracks' },
      { id: 'pl-tier1', title: 'This Is Real Singer', author: 'YouTube Music', itemCount: '50 tracks' },
    ];

    const ranked = rankSearchPlaylistsBySongTiers({
      query: 'pitiful',
      tracks,
      rawPlaylists,
      artistTargetedPlaylists: [
        { id: 'pl-target-1', title: 'Essentials Mix', author: 'Curator', trackCount: 25 },
      ],
      collabTargetedPlaylists: [
        { id: 'pl-target-2', title: 'Late Night Collab Set', author: 'Curator', trackCount: 15 },
      ],
    });

    expect(ranked.some((p) => p.id === 'pl-junk')).toBe(false);
    expect(ranked[0].id).toBe('pl-tier1');
    const idxTarget1 = ranked.findIndex((p) => p.id === 'pl-target-1');
    const idxTier2 = ranked.findIndex((p) => p.id === 'pl-tier2');
    const idxTarget2 = ranked.findIndex((p) => p.id === 'pl-target-2');
    const idxTier3 = ranked.findIndex((p) => p.id === 'pl-tier3');
    expect(idxTarget1).toBeLessThan(idxTier2);
    expect(idxTier2).toBeLessThan(idxTier3);
    expect(idxTarget2).toBeLessThan(idxTier3);
  });
});
