import { describe, expect, it } from 'vitest';
import {
  classifySoundCloudSetKind,
  cleanSoundCloudTitle,
  extractSoundCloudUrl,
  hydrateSoundCloudPlaylistTracks,
  isSoundCloudGoPlusSnipOrInvalid,
  isStrictSoundCloudArtistNameMatch,
  isUnsupportedSoundCloudTranscoding,
  isValidSoundCloudTrackId,
  normalizeSoundCloudTrack,
  parseSoundCloudNumericId,
  rankSoundCloudTranscodings,
  selectPreferredSoundCloudTranscoding,
  upgradeSoundCloudArtworkUrl,
  type RawSoundCloudTrack,
  type SoundCloudTranscoding,
} from '@/lib/soundcloud';

function makeTranscoding(overrides: Partial<SoundCloudTranscoding> = {}): SoundCloudTranscoding {
  return {
    url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:123456/stream/progressive',
    preset: 'mp3_1_0',
    snipped: false,
    format: {
      protocol: 'progressive',
      mime_type: 'audio/mpeg',
    },
    ...overrides,
  };
}

function makeRawTrack(overrides: Partial<RawSoundCloudTrack> = {}): RawSoundCloudTrack {
  return {
    id: 641083998,
    kind: 'track',
    title: 'Chrome Echo - Midnight Signal',
    duration: 215_000,
    full_duration: 215_000,
    genre: 'Synthwave',
    artwork_url: 'http://i1.sndcdn.com/artworks-000123-large.jpg',
    permalink_url: 'https://soundcloud.com/chromeecho/midnight-signal',
    streamable: true,
    policy: 'ALLOW',
    playback_count: 42_000,
    user: {
      id: 987654,
      username: 'Chrome Echo',
      permalink: 'chromeecho',
      permalink_url: 'https://soundcloud.com/chromeecho',
    },
    media: {
      transcodings: [makeTranscoding()],
    },
    ...overrides,
  };
}

describe('soundcloud helpers - Go+ SNIP filtering, transcoding ranking, and normalization', () => {
  it('rejects Go+ SNIP, BLOCK, unstreamable, truncated previews, and unsupported-only transcodings', () => {
    expect(isSoundCloudGoPlusSnipOrInvalid(makeRawTrack())).toBe(false);
    expect(isSoundCloudGoPlusSnipOrInvalid(makeRawTrack({ policy: 'SNIP' }))).toBe(true);
    expect(isSoundCloudGoPlusSnipOrInvalid(makeRawTrack({ policy: 'BLOCK' }))).toBe(true);
    expect(isSoundCloudGoPlusSnipOrInvalid(makeRawTrack({ streamable: false }))).toBe(true);
    expect(isSoundCloudGoPlusSnipOrInvalid(makeRawTrack({ duration: 15_000, full_duration: 15_000 }))).toBe(true);
    expect(
      isSoundCloudGoPlusSnipOrInvalid(
        makeRawTrack({
          duration: 30_000,
          full_duration: 210_000,
          monetization_model: 'SUB_HIGH_TIER',
        })
      )
    ).toBe(true);
    expect(
      isSoundCloudGoPlusSnipOrInvalid(
        makeRawTrack({
          media: {
            transcodings: [
              makeTranscoding({
                preset: 'abr_sq',
                format: { protocol: 'hls', mime_type: 'audio/mpegurl' },
              }),
            ],
          },
        })
      )
    ).toBe(true);
  });

  it('ranks transcodings strictly: progressive MP3 -> HLS AAC 160k -> HLS MP3 -> HLS AAC 96k -> HLS OGG', () => {
    const abrBroken = makeTranscoding({
      url: 'https://api-v2.soundcloud.com/media/1/abr',
      preset: 'abr_sq',
      format: { protocol: 'hls', mime_type: 'audio/mpegurl' },
    });
    const snippedProg = makeTranscoding({
      url: 'https://api-v2.soundcloud.com/media/1/snip',
      snipped: true,
    });
    const hlsOgg = makeTranscoding({
      url: 'https://api-v2.soundcloud.com/media/1/ogg',
      preset: 'opus_0_0',
      format: { protocol: 'hls', mime_type: 'audio/ogg; codecs="opus"' },
    });
    const hlsAac96 = makeTranscoding({
      url: 'https://api-v2.soundcloud.com/media/1/aac96',
      preset: 'aac_96k',
      format: { protocol: 'hls', mime_type: 'audio/mp4; codecs="mp4a.40.2"' },
    });
    const hlsMp3 = makeTranscoding({
      url: 'https://api-v2.soundcloud.com/media/1/hlsmp3',
      preset: 'mp3_1_0',
      format: { protocol: 'hls', mime_type: 'audio/mpeg' },
    });
    const hlsAac160 = makeTranscoding({
      url: 'https://api-v2.soundcloud.com/media/1/aac160',
      preset: 'aac_160k',
      format: { protocol: 'hls', mime_type: 'audio/mp4; codecs="mp4a.40.2"' },
    });
    const progMp3 = makeTranscoding({
      url: 'https://api-v2.soundcloud.com/media/1/progmp3',
      preset: 'mp3_1_0',
      format: { protocol: 'progressive', mime_type: 'audio/mpeg' },
    });

    expect(isUnsupportedSoundCloudTranscoding(abrBroken)).toBe(true);
    expect(isUnsupportedSoundCloudTranscoding(snippedProg)).toBe(true);
    expect(isUnsupportedSoundCloudTranscoding(hlsAac160)).toBe(false);

    const ranked = rankSoundCloudTranscodings([
      abrBroken,
      snippedProg,
      hlsOgg,
      hlsAac96,
      hlsMp3,
      hlsAac160,
      progMp3,
    ]);
    expect(ranked.map((t) => t.url)).toEqual([
      progMp3.url,
      hlsAac160.url,
      hlsMp3.url,
      hlsAac96.url,
      hlsOgg.url,
    ]);
    expect(selectPreferredSoundCloudTranscoding([hlsOgg, hlsAac160, hlsAac96])?.url).toBe(
      hlsAac160.url
    );
  });

  it('normalizes playable tracks and converts Go+ SNIP tracks into catalog-resolvable entries when allowed', () => {
    const playable = normalizeSoundCloudTrack(makeRawTrack());
    expect(playable).not.toBeNull();
    expect(playable?.id).toBe('sc-641083998');
    expect(playable?.title).toBe('Midnight Signal');
    expect(playable?.artist).toBe('Chrome Echo');
    expect(playable?.artistId).toBe('sc-user-987654');
    expect(playable?.coverUrl).toBe('https://i1.sndcdn.com/artworks-000123-t500x500.jpg');
    expect(playable?.streamUrl).toBe('/api/music/stream?provider=soundcloud&id=641083998');
    expect(playable?.catalogMeta).toBeUndefined();

    const snipRaw = makeRawTrack({
      id: 777888999,
      policy: 'SNIP',
      duration: 30_000,
      full_duration: 242_000,
    });
    expect(normalizeSoundCloudTrack(snipRaw)).toBeNull();

    const catalogTrack = normalizeSoundCloudTrack(snipRaw, { allowCatalogFallback: true });
    expect(catalogTrack).not.toBeNull();
    expect(catalogTrack?.id).toBe('sc-cat-777888999');
    expect(catalogTrack?.duration).toBe(242);
    expect(catalogTrack?.catalogMeta).toBe(true);
    expect(catalogTrack?.streamUrl).toContain('/api/music/resolve-track?');
  });

  it('hydrates stub playlist items, splits SNIP entries, and validates URLs, IDs, and artist matching', () => {
    const stubPlayable: RawSoundCloudTrack = { id: 10001 };
    const stubSnip: RawSoundCloudTrack = { id: 10002 };
    const hydratedById = new Map<string, RawSoundCloudTrack>([
      ['10001', makeRawTrack({ id: 10001, title: 'Track One' })],
      ['10002', makeRawTrack({ id: 10002, title: 'Go Plus Song', policy: 'SNIP', duration: 30_000, full_duration: 195_000 })],
    ]);

    const { tracks, snipTracks } = hydrateSoundCloudPlaylistTracks(
      [stubPlayable, stubPlayable, stubSnip],
      hydratedById
    );
    expect(tracks.map((t) => t.id)).toEqual(['sc-10001']);
    expect(snipTracks).toHaveLength(1);
    expect(snipTracks[0].durationSec).toBe(195);

    expect(cleanSoundCloudTitle('Chrome Echo - Night Drive', 'Chrome Echo')).toBe('Night Drive');
    expect(cleanSoundCloudTitle('Other Artist - Night Drive', 'Chrome Echo')).toBe(
      'Other Artist - Night Drive'
    );
    expect(upgradeSoundCloudArtworkUrl('http://i1.sndcdn.com/art-small.jpg')).toBe(
      'https://i1.sndcdn.com/art-t500x500.jpg'
    );
    expect(upgradeSoundCloudArtworkUrl('https://a1.sndcdn.com/images/default_avatar_large.png')).toBeUndefined();

    expect(extractSoundCloudUrl('http://on.soundcloud.com/abc123')).toBe(
      'https://on.soundcloud.com/abc123'
    );
    expect(extractSoundCloudUrl('https://evil.example.com/artist/track')).toBeNull();
    expect(isValidSoundCloudTrackId('641083998')).toBe(true);
    expect(isValidSoundCloudTrackId('abc')).toBe(false);
    expect(parseSoundCloudNumericId('sc-user-12345', 'sc-user-')).toBe('12345');
    expect(parseSoundCloudNumericId('sc-pl-99999', 'sc-pl-')).toBe('99999');

    expect(isStrictSoundCloudArtistNameMatch('Пошлая Молли', 'Пошлая Молли Official')).toBe(true);
    expect(isStrictSoundCloudArtistNameMatch('Daft Punk', 'Random Fan Mix')).toBe(false);
    expect(classifySoundCloudSetKind({ is_album: false, set_type: 'ep' })).toBe('album');
    expect(classifySoundCloudSetKind({ is_album: false, set_type: 'playlist' })).toBe('playlist');
  });
});
