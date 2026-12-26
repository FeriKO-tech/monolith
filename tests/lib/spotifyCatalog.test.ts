import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  searchYoutubeFastJSON: vi.fn(),
  searchYoutubeWebVideos: vi.fn(),
  findBestSoundCloudMatch: vi.fn(),
}));

vi.mock('@/lib/yt-music-helpers', () => ({
  searchYoutubeFastJSON: mocks.searchYoutubeFastJSON,
  isLiveYtItem: (item: { isLive?: boolean }) => Boolean(item?.isLive),
}));

vi.mock('@/lib/youtube/webSearch', () => ({
  searchYoutubeWebVideos: mocks.searchYoutubeWebVideos,
}));

vi.mock('@/lib/soundcloud', () => ({
  findBestSoundCloudMatch: mocks.findBestSoundCloudMatch,
}));

import {
  extractSpotifyTrackId,
  fetchSpotifyTrackMetadata,
  resolveCatalogTrackAudio,
  searchSpotifyCatalog,
} from '@/lib/spotifyCatalog';

describe('spotifyCatalog - metadata extraction, catalog search, and cross-provider audio cascade', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    const g = globalThis as typeof globalThis & { __monolithSpotifyCatalog?: unknown };
    delete g.__monolithSpotifyCatalog;
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    const g = globalThis as typeof globalThis & { __monolithSpotifyCatalog?: unknown };
    delete g.__monolithSpotifyCatalog;
  });

  it('extracts Spotify track IDs and fetches metadata from embed __NEXT_DATA__ or oEmbed fallback with LRU cache', async () => {
    expect(
      extractSpotifyTrackId('https://open.spotify.com/intl-ru/track/4uLU6hMCjMI75M1A2tKUQC?si=abc')
    ).toBe('4uLU6hMCjMI75M1A2tKUQC');
    expect(extractSpotifyTrackId('spotify:track:4uLU6hMCjMI75M1A2tKUQC')).toBe(
      '4uLU6hMCjMI75M1A2tKUQC'
    );
    expect(extractSpotifyTrackId('https://example.com/track/123')).toBeNull();
    expect(await fetchSpotifyTrackMetadata('bad')).toBeNull();

    // 1) Primary embed __NEXT_DATA__ extraction + cache hit
    const embedHtml = `<html><script id="__NEXT_DATA__">${JSON.stringify({
      props: {
        pageProps: {
          state: {
            data: {
              entity: {
                type: 'track',
                name: 'Nightcall',
                duration: 258000,
                artists: [{ name: 'Kavinsky' }],
                album: { name: 'OutRun', images: [{ url: 'https://i.scdn.co/image/cover1' }] },
              },
            },
          },
        },
      },
    })}</script></html>`;
    fetchMock.mockResolvedValueOnce(new Response(embedHtml, { status: 200 }));

    const meta1 = await fetchSpotifyTrackMetadata('4uLU6hMCjMI75M1A2tKUQC');
    expect(meta1).toEqual({
      spotifyId: '4uLU6hMCjMI75M1A2tKUQC',
      title: 'Nightcall',
      artist: 'Kavinsky',
      album: 'OutRun',
      coverUrl: 'https://i.scdn.co/image/cover1',
      durationSec: 258,
    });
    // Cached second call makes zero extra network calls
    const meta1Cached = await fetchSpotifyTrackMetadata('4uLU6hMCjMI75M1A2tKUQC');
    expect(meta1Cached).toEqual(meta1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 2) Embed fails -> falls back to keyless oEmbed
    fetchMock
      .mockResolvedValueOnce(new Response('blocked', { status: 500 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            title: 'Resonance',
            thumbnail_url: 'https://i.scdn.co/image/oembed-cover',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      );
    const meta2 = await fetchSpotifyTrackMetadata('1A2B3C4D5E6F7G8H9I0J');
    expect(meta2).toMatchObject({
      spotifyId: '1A2B3C4D5E6F7G8H9I0J',
      title: 'Resonance',
      coverUrl: 'https://i.scdn.co/image/oembed-cover',
    });
  });

  it('searches Deezer public catalog first, falls back to iTunes when Deezer is empty, and caches queries', async () => {
    expect(await searchSpotifyCatalog('   ')).toEqual([]);

    // 1) Deezer primary hit
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 777111,
              title: 'After Dark',
              duration: 259,
              link: 'https://www.deezer.com/track/777111',
              artist: { name: 'Mr.Kitty' },
              album: {
                title: 'Time',
                cover_big: 'https://cdn.deezer.com/500x500.jpg',
                cover_medium: 'https://cdn.deezer.com/250x250.jpg',
              },
            },
          ],
        }),
        { status: 200 }
      )
    );
    const dzTracks = await searchSpotifyCatalog('Mr.Kitty After Dark', { limit: 5 });
    expect(dzTracks).toHaveLength(1);
    expect(dzTracks[0]).toMatchObject({
      id: 'cat-dz-777111',
      title: 'After Dark',
      artist: 'Mr.Kitty',
      duration: 259,
      source: 'spotify',
      catalogMeta: true,
    });
    expect(dzTracks[0].streamUrl).toContain('/api/music/resolve-track?');

    // Second identical search serves from LRU cache
    await searchSpotifyCatalog('Mr.Kitty After Dark', { limit: 5 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 2) Deezer empty -> iTunes fallback upgrades artwork to 500x500bb
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            results: [
              {
                trackId: 998877,
                trackName: 'Midnight City',
                artistName: 'M83',
                collectionName: 'Hurry Up',
                primaryGenreName: 'Electronic',
                trackTimeMillis: 243000,
                artworkUrl100: 'https://is1.mzstatic.com/image/100x100bb.jpg',
              },
            ],
          }),
          { status: 200 }
        )
      );

    const itTracks = await searchSpotifyCatalog('M83 Midnight City');
    expect(itTracks).toHaveLength(1);
    expect(itTracks[0]).toMatchObject({
      id: 'cat-it-998877',
      title: 'Midnight City',
      artist: 'M83',
      duration: 243,
      coverUrl: 'https://is1.mzstatic.com/image/500x500bb.jpg',
    });
  });

  it('cascades cross-provider audio resolution through YT Music, YT UGC, SoundCloud, and Audius preserving studio cover', async () => {
    // 1) YT Music wins and studio cover is preserved
    mocks.searchYoutubeFastJSON.mockResolvedValueOnce({
      tracks: [
        {
          id: 'yt-abc12345678',
          title: 'Nightcall',
          artist: 'Kavinsky',
          album: 'OutRun',
          genre: 'Synthwave',
          bpm: 0,
          duration: 258,
          mood: { x: 0, y: 0 },
          tags: ['youtube'],
          coverSeed: 1,
          coverUrl: 'https://i.ytimg.com/vi/abc12345678/hqdefault.jpg',
          waveform: [0.5],
          streamUrl: '/api/music/stream?provider=youtube&id=abc12345678',
          source: 'youtube',
          bitrate: '256 kbps',
          sampleRate: '48.0 kHz',
        },
      ],
    });
    mocks.findBestSoundCloudMatch.mockResolvedValueOnce(null);

    const ytWin = await resolveCatalogTrackAudio({
      title: 'Nightcall',
      artist: 'Kavinsky',
      durationSec: 258,
      coverUrl: 'https://i.scdn.co/image/studio-cover',
      album: 'OutRun',
    });
    expect(ytWin).not.toBeNull();
    expect(ytWin?.id).toBe('yt-abc12345678');
    expect(ytWin?.coverUrl).toBe('https://i.scdn.co/image/studio-cover');
    expect(ytWin?.coverFallbacks).toContain('https://i.ytimg.com/vi/abc12345678/hqdefault.jpg');
    expect(ytWin?.catalogMeta).toBe(false);

    // 2) YT Music + YT UGC miss -> SoundCloud Native wins
    mocks.searchYoutubeFastJSON.mockResolvedValueOnce({ tracks: [] });
    mocks.searchYoutubeWebVideos.mockResolvedValueOnce({ videos: [] });
    mocks.findBestSoundCloudMatch.mockResolvedValueOnce({
      score: 78,
      track: {
        id: 'sc-555666',
        title: 'Rare Demo',
        artist: 'Underground Act',
        album: 'SoundCloud',
        genre: 'Electronic',
        bpm: 0,
        duration: 190,
        mood: { x: 0, y: 0 },
        tags: ['soundcloud'],
        coverSeed: 2,
        waveform: [0.5],
        streamUrl: '/api/music/stream?provider=soundcloud&id=555666',
        source: 'soundcloud',
        bitrate: '160 kbps',
        sampleRate: '48.0 kHz',
      },
    });

    const scWin = await resolveCatalogTrackAudio({
      title: 'Rare Demo',
      artist: 'Underground Act',
      durationSec: 190,
    });
    expect(scWin?.id).toBe('sc-555666');
    expect(scWin?.source).toBe('soundcloud');

    // 3) YT Music + UGC + SC all miss -> Audius last-resort fallback wins
    mocks.searchYoutubeFastJSON.mockResolvedValueOnce({ tracks: [] });
    mocks.searchYoutubeWebVideos.mockResolvedValueOnce({ videos: [] });
    mocks.findBestSoundCloudMatch.mockResolvedValueOnce(null);
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'aud999',
              title: 'Neon Drift',
              duration: 210,
              genre: 'Electronic',
              user: { name: 'Indie Producer' },
              artwork: { '480x480': 'https://audius.co/art/480x480.jpg' },
            },
          ],
        }),
        { status: 200 }
      )
    );

    const audiusWin = await resolveCatalogTrackAudio({
      title: 'Neon Drift',
      artist: 'Indie Producer',
      durationSec: 210,
    });
    expect(audiusWin?.id).toBe('audius-aud999');
    expect(audiusWin?.source).toBe('audius');
  });
});
