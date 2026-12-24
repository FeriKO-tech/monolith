import { describe, expect, it } from 'vitest';
import {
  extractArtistFromTitlePrefix,
  extractInnertubeArtistInfo,
  sanitizeRealArtistName,
} from '@/lib/youtube/music/artistExtractor';
import {
  buildCatalogFallbackTrackFromYtAlbumItem,
  buildTrackFromYtItem,
  collectArtistsAndPlaylistsFromItem,
  collectMusicItemsFromSearchPayload,
  extractBrowseId,
  extractRawChannelName,
  extractText,
  extractThumbnails,
  normalizePlaylistId,
  parseDurationSeconds,
  parseDurationTextToSeconds,
} from '@/lib/youtube/music/nodeParsers';
import { isAcceptableYtAudioTrack, isLiveYtItem } from '@/lib/youtube/music/trackFilters';
import {
  extractAlbumPlaylistFallbackId,
  normalizeAlbumTitleCompare,
} from '@/lib/youtube/music/artistAlbumHelpers';
import { isUnavailableYtPlaylistItem } from '@/lib/youtube/music/playlistRecommendHelpers';
import type { ArtistSummary, PlaylistSummary } from '@/lib/youtube/music/types';

describe('youtube/music nodeParsers - Innertube AST parsing, durations, live filters, and fallbacks', () => {
  it('parses text, deduplicated thumbnails sorted by width, browseIds, and playlist prefixes', () => {
    expect(extractText({ text: '  Midnight Signal  ' })).toBe('Midnight Signal');
    expect(
      extractThumbnails({
        thumbnails: [
          { url: 'https://img.example/small.jpg', width: 120 },
          { url: 'https://img.example/large.jpg', width: 544 },
          { url: 'https://img.example/large.jpg', width: 544 },
          { url: 'javascript:alert(1)', width: 999 },
        ],
      })
    ).toEqual(['https://img.example/large.jpg', 'https://img.example/small.jpg']);

    expect(extractBrowseId({ endpoint: { payload: { browseId: 'UC1234567890' } } })).toBe(
      'UC1234567890'
    );
    expect(normalizePlaylistId('VLPL1234567890abcdef')).toBe('PL1234567890abcdef');
    expect(normalizePlaylistId('OLAK5uy_abc')).toBe('OLAK5uy_abc');
  });

  it('extracts duration seconds across numeric, ms, mm:ss, hh:mm:ss, overlays, and table columns', () => {
    expect(parseDurationTextToSeconds('3:45')).toBe(225);
    expect(parseDurationTextToSeconds('1:02:05')).toBe(3725);
    expect(parseDurationTextToSeconds({ runs: [{ text: 'Song' }, { text: '4:12' }] })).toBe(252);

    expect(parseDurationSeconds({ duration: { seconds: 198 } })).toBe(198);
    expect(parseDurationSeconds({ approxDurationMs: 245_000 })).toBe(245);
    expect(
      parseDurationSeconds({
        thumbnail_overlays: [{ thumbnailOverlayTimeStatusRenderer: { text: '2:59' } }],
      })
    ).toBe(179);
    expect(parseDurationSeconds({ fixed_columns: [{ title: { text: '5:01' } }] })).toBe(301);
    expect(
      parseDurationSeconds({
        flex_columns: [{ title: 'Track Name' }, { title: 'Artist • 3:20' }],
      })
    ).toBe(200);
  });

  it('detects live broadcasts via flags, badges, and overlays and filters non-music tracks', () => {
    expect(isLiveYtItem({ is_live: true })).toBe(true);
    expect(isLiveYtItem({ badges: [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_LIVE_NOW' } }] })).toBe(true);
    expect(isLiveYtItem({ thumbnail_overlays: [{ style: 'LIVE', text: 'LIVE' }] })).toBe(true);
    expect(isLiveYtItem({ title: 'Studio Track', duration: { seconds: 210 } })).toBe(false);

    expect(
      isAcceptableYtAudioTrack(210, 'Midnight Signal', { is_live: false }, { artist: 'Chrome Echo' })
    ).toBe(true);
    expect(
      isAcceptableYtAudioTrack(210, 'Midnight Signal', { is_live: true }, { artist: 'Chrome Echo' })
    ).toBe(false);
    expect(
      isAcceptableYtAudioTrack(3600, '10 Hours Rain Sleep Mix', {}, { artist: 'Ambient' })
    ).toBe(false);
  });

  it('builds normalized YouTube tracks and catalog fallback rows when videoId is missing', () => {
    const built = buildTrackFromYtItem({
      id: 'dQw4w9WgXcQ',
      title: { text: 'Never Gonna Give You Up' },
      artists: [{ name: 'Rick Astley', channel_id: 'UCuAXFkgsw1L7xaCfnd5JJOw' }],
      album: { name: 'Whenever You Need Somebody' },
      duration: { seconds: 213 },
      thumbnails: [{ url: 'https://lh3.googleusercontent.com/cover=w120-h120', width: 120 }],
    });

    expect(built).not.toBeNull();
    expect(built?.id).toBe('yt-dQw4w9WgXcQ');
    expect(built?.artist).toBe('Rick Astley');
    expect(built?.artistId).toBe('UCuAXFkgsw1L7xaCfnd5JJOw');
    expect(built?.duration).toBe(213);
    expect(built?.streamUrl).toBe('/api/music/stream?provider=youtube&id=dQw4w9WgXcQ');

    // Missing videoId -> buildTrackFromYtItem returns null, catalog fallback emits resolve-track item
    const regionLockedRow = {
      title: { text: 'Bonus Track' },
      artists: [{ name: 'Chrome Echo' }],
      fixed_columns: [{ title: { text: '3:15' } }],
    };
    expect(buildTrackFromYtItem(regionLockedRow)).toBeNull();

    const fallback = buildCatalogFallbackTrackFromYtAlbumItem(
      regionLockedRow,
      undefined,
      'Deluxe LP',
      'https://img.example/album.jpg'
    );
    expect(fallback).not.toBeNull();
    expect(fallback?.id).toMatch(/^yt-cat-/);
    expect(fallback?.catalogMeta).toBe(true);
    expect(fallback?.duration).toBe(195);
    expect(fallback?.streamUrl).toContain('/api/music/resolve-track?');
  });

  it('collects entities, filters search buckets, normalizes album titles, and flags unavailable rows', () => {
    const artists: ArtistSummary[] = [];
    const playlists: PlaylistSummary[] = [];
    const seenArtists = new Set<string>();
    const seenPlaylists = new Set<string>();

    collectArtistsAndPlaylistsFromItem(
      { id: 'UCabc123456', name: 'Daft Punk - Topic', subscribers: '4.1M' },
      'artist',
      artists,
      playlists,
      seenArtists,
      seenPlaylists
    );
    collectArtistsAndPlaylistsFromItem(
      { id: 'VLPL999888777666', title: 'Synth Essentials', author: { name: 'Curator' } },
      'playlist',
      artists,
      playlists,
      seenArtists,
      seenPlaylists
    );

    expect(artists).toHaveLength(1);
    expect(artists[0].name).toBe('Daft Punk');
    expect(playlists).toHaveLength(1);
    expect(playlists[0].id).toBe('PL999888777666');

    const songBucket = collectMusicItemsFromSearchPayload(
      {
        contents: [
          {
            contents: [
              { id: 'aaa11122233', item_type: 'song' },
              { id: 'bbb11122233', item_type: 'video' },
              { id: 'UCartist123', item_type: 'artist' },
            ],
          },
        ],
      },
      'songs'
    );
    expect(songBucket.map((n) => n.id)).toEqual(['aaa11122233']);

    expect(
      extractAlbumPlaylistFallbackId(
        { url: 'https://music.youtube.com/playlist?list=OLAK5uy_1234567890' },
        {}
      )
    ).toBe('OLAK5uy_1234567890');
    expect(normalizeAlbumTitleCompare('Discovery (Deluxe Edition)')).toBe('discovery');
    expect(isUnavailableYtPlaylistItem({ title: '[Deleted video]' })).toBe(true);
    expect(isUnavailableYtPlaylistItem({ title: '[Private video]' })).toBe(true);
    expect(isUnavailableYtPlaylistItem({ title: 'Valid Song' })).toBe(false);
  });

  it('extracts real artists from author.name, ownerText, longBylineText, subtitle, fallbackArtist, and title prefixes instead of falling back to YouTube Artist', () => {
    expect(sanitizeRealArtistName('')).toBe('');
    expect(sanitizeRealArtistName('YouTube Artist')).toBe('');
    expect(sanitizeRealArtistName('Crystal Castles - Topic')).toBe('Crystal Castles');

    // 1. author.name object
    const fromAuthorObj = extractInnertubeArtistInfo(
      { author: { name: 'Molchat Doma - Topic', channel_id: 'UCmolchat123456' } },
      'Sudno'
    );
    expect(fromAuthorObj.artist).toBe('Molchat Doma');
    expect(fromAuthorObj.artistRefs[0]?.id).toBe('UCmolchat123456');

    // 2. ownerText / longBylineText / subtitle runs
    const fromOwnerText = extractInnertubeArtistInfo(
      { ownerText: { runs: [{ text: 'Poshlaya Molly' }] } },
      'Kontrakt'
    );
    expect(fromOwnerText.artist).toBe('Poshlaya Molly');

    const fromLongByline = extractInnertubeArtistInfo(
      {
        longBylineText: {
          runs: [
            { text: 'Song' },
            { text: ' • ' },
            { text: 'IC3PEAK', endpoint: { payload: { browseId: 'UCic3peak987654' } } },
            { text: ' • ' },
            { text: '3:12' },
          ],
        },
      },
      'Sad Bitch'
    );
    expect(fromLongByline.artist).toBe('IC3PEAK');
    expect(fromLongByline.artistRefs[0]?.id).toBe('UCic3peak987654');

    const fromSubtitle = extractInnertubeArtistInfo(
      { subtitle: 'Song • Pastel Ghost • Abyss • 3:44' },
      'Dark Beach'
    );
    expect(fromSubtitle.artist).toBe('Pastel Ghost');

    // 3. buildTrackFromYtItem must preserve fallbackArtist when author is missing
    const withFallback = buildTrackFromYtItem(
      {
        id: 'abc12345678',
        title: { text: 'Track Without Author' },
        duration: { seconds: 190 },
      },
      'Boards of Canada'
    );
    expect(withFallback?.artist).toBe('Boards of Canada');

    // 4. Title "Artist - Track" extraction before generic fallback
    expect(extractArtistFromTitlePrefix('Poshlaya Molly - Kontrakt')).toEqual({
      artist: 'Poshlaya Molly',
      title: 'Kontrakt',
    });
    expect(extractArtistFromTitlePrefix('Official Video - Track Name')).toBeNull();

    const fromTitleSplit = buildTrackFromYtItem({
      id: 'xyz98765432',
      title: { text: 'Crystal Castles - Crimewave' },
      duration: { seconds: 258 },
    });
    expect(fromTitleSplit?.artist).toBe('Crystal Castles');
    expect(fromTitleSplit?.title).toBe('Crimewave');

    // 5. extractRawChannelName reads ownerText / longBylineText
    expect(
      extractRawChannelName({
        longBylineText: { runs: [{ text: 'Kino' }, { text: ' • ' }, { text: '4:15' }] },
      })
    ).toBe('Kino');
  });
});
