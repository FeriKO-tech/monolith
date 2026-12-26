import { describe, expect, it } from 'vitest';
import { t as translate } from '@/lib/i18n/core';
import {
  formatTrackAlbumGenre,
  localizeRecommendReason,
} from '@/components/discover/trackTableHelpers';
import {
  buildDiscordSubtitle,
  resolveActiveDspModeLabel,
  resolveDiscordButtonLabels,
  resolveDiscordCoverUrl,
} from '@/components/shell/discordPresenceHelpers';
import type { TrackItem } from '@/lib/store';

const tEn = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
  translate('en', key, params);

function makeTrack(overrides: Partial<TrackItem> = {}): TrackItem {
  return {
    id: 'yt-dQw4w9WgXcQ',
    title: 'Midnight Signal',
    artist: 'Chrome Echo',
    album: 'Neon Archive',
    genre: 'Synthwave',
    bpm: 124,
    duration: 214,
    mood: { x: 0.5, y: 0.5 },
    tags: ['youtube'],
    coverSeed: 10,
    source: 'youtube',
    ...overrides,
  };
}

describe('trackTableHelpers', () => {
  it('filters provider-only album/genre labels and deduplicates identical album and genre', () => {
    expect(formatTrackAlbumGenre('Neon Archive', 'Synthwave')).toEqual({
      primary: 'Neon Archive',
      secondary: 'Synthwave',
      primaryIsGenreOnly: false,
    });

    expect(formatTrackAlbumGenre('Electronic', 'electronic')).toEqual({
      primary: 'Electronic',
      secondary: null,
      primaryIsGenreOnly: false,
    });

    expect(formatTrackAlbumGenre('YouTube Music', 'Drum & Bass')).toEqual({
      primary: 'Drum & Bass',
      secondary: null,
      primaryIsGenreOnly: true,
    });

    expect(formatTrackAlbumGenre('SoundCloud', 'Stream Audio')).toEqual({
      primary: '-',
      secondary: null,
      primaryIsGenreOnly: true,
    });
  });

  it('localizes all structured recommendation reason patterns cleanly', () => {
    expect(localizeRecommendReason(undefined, tEn)).toBe('');
    expect(localizeRecommendReason('   ', tEn)).toBe('');
    expect(localizeRecommendReason('Discovery Mix • Popular Audio', tEn)).toBe(
      tEn('table.reasonDiscoveryMix')
    );
    expect(localizeRecommendReason('Direct Audius Radar • 85% Intensity', tEn)).toBe(
      tEn('table.reasonRadarIntensity', { pct: '85' })
    );
    expect(
      localizeRecommendReason('Mix • Matched across 3 seeds • Similar to Kavinsky', tEn)
    ).toBe(
      [
        tEn('table.reasonMixPrefix'),
        tEn('table.reasonMatchedSeeds', { count: '3' }),
        tEn('table.reasonSimilarTo', { subject: 'Kavinsky' }),
      ].join(' • ')
    );
    expect(localizeRecommendReason('YouTube Radio Mix', tEn)).toBe(tEn('table.reasonRadioMix'));
    expect(localizeRecommendReason('Because you listened to Gesaffelstein', tEn)).toBe(
      tEn('table.reasonBecauseYouListened', { subject: 'Gesaffelstein' })
    );
    expect(localizeRecommendReason('Because you like Carpenter Brut', tEn)).toBe(
      tEn('table.reasonBasedOn', { subject: 'Carpenter Brut' })
    );
    expect(localizeRecommendReason('Decentralized Trending Wave', tEn)).toBe(
      tEn('table.reasonTrendingWave')
    );
    expect(localizeRecommendReason('Up Next Radio', tEn)).toBe(tEn('table.reasonUpNext'));
    expect(localizeRecommendReason('Custom Curated Tag', tEn)).toBe('Custom Curated Tag');
  });
});

describe('discordPresenceHelpers', () => {
  it('normalizes Google/HTTPS covers and falls back to hqdefault for local/blob/proxy YouTube tracks', () => {
    expect(
      resolveDiscordCoverUrl(
        makeTrack({ coverUrl: 'https://lh3.googleusercontent.com/abc=w120-h120-l90-rj' })
      )
    ).toBe('https://lh3.googleusercontent.com/abc=w544-h544-l90-rj');

    expect(
      resolveDiscordCoverUrl(
        makeTrack({ coverUrl: 'https://lh3.googleusercontent.com/avatar=s96-c' })
      )
    ).toBe('https://lh3.googleusercontent.com/avatar=w544-h544-l90-rj');

    expect(
      resolveDiscordCoverUrl(
        makeTrack({ coverUrl: 'https://i1.sndcdn.com/artworks-abc-t500x500.jpg' })
      )
    ).toBe('https://i1.sndcdn.com/artworks-abc-t500x500.jpg');

    expect(
      resolveDiscordCoverUrl(makeTrack({ coverUrl: 'blob:https://echolith.web.app/1234' }))
    ).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');

    expect(
      resolveDiscordCoverUrl(
        makeTrack({ id: 'local-123', source: 'local', coverUrl: 'data:image/png;base64,AAA' })
      )
    ).toBeUndefined();
  });

  it('resolves DSP mode labels across presets and manual parameter thresholds', () => {
    const base = {
      dspPreset: 'flat',
      playbackRate: 1,
      reverbWet: 0,
      is8D: false,
      vocalCutEnabled: false,
      eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    };

    expect(resolveActiveDspModeLabel(base)).toBeNull();
    expect(resolveActiveDspModeLabel({ ...base, dspPreset: 'slowed-reverb' })).toBe(
      'Slowed + Reverb'
    );
    expect(resolveActiveDspModeLabel({ ...base, dspPreset: 'sped-up' })).toBe('Nightcore');
    expect(resolveActiveDspModeLabel({ ...base, is8D: true })).toBe('8D Spatial');
    expect(resolveActiveDspModeLabel({ ...base, dspPreset: 'bass-boosted' })).toBe('Bass Boost');
    expect(resolveActiveDspModeLabel({ ...base, vocalCutEnabled: true })).toBe('Vocal Cut');
    expect(resolveActiveDspModeLabel({ ...base, playbackRate: 0.88, reverbWet: 0.25 })).toBe(
      'Slowed + Reverb'
    );
    expect(resolveActiveDspModeLabel({ ...base, playbackRate: 0.9 })).toBe('Slowed');
    expect(resolveActiveDspModeLabel({ ...base, playbackRate: 1.15 })).toBe('Nightcore');
    expect(resolveActiveDspModeLabel({ ...base, reverbWet: 0.35 })).toBe('Reverb');
    expect(resolveActiveDspModeLabel({ ...base, eqGains: [5, 0, 0, 0, 0] })).toBe('Bass Boost');
    expect(
      resolveActiveDspModeLabel({ ...base, dspPreset: 'custom', eqGains: [0, 0, 4, 0, 0] })
    ).toBe('Custom EQ');
  });

  it('builds compact <= 3 segment subtitles and localized Discord button labels', () => {
    const tr = makeTrack({ album: 'Neon Archive' });
    expect(buildDiscordSubtitle(tr, 'Midnight Signal', 124, 'Slowed + Reverb', true)).toBe(
      '124 BPM • Slowed + Reverb • Live Jam'
    );
    expect(buildDiscordSubtitle(tr, 'Midnight Signal', 124, null, false)).toBe(
      'Neon Archive • 124 BPM'
    );
    expect(
      buildDiscordSubtitle(makeTrack({ album: 'YouTube Music' }), 'Midnight Signal', 0, null, false)
    ).toBe('ECHOLITH // Audio Lab');

    expect(resolveDiscordButtonLabels('en', false)).toEqual({ trackLabel: 'Listen in ECHOLITH' });
    expect(resolveDiscordButtonLabels('en', true)).toEqual({
      jamLabel: 'Join Live Jam',
      trackLabel: 'Open Track',
    });
    expect(resolveDiscordButtonLabels('ru', true)).toEqual({
      jamLabel: 'Слушать вместе',
      trackLabel: 'Открыть в ECHOLITH',
    });
    expect(resolveDiscordButtonLabels('uk', true)).toEqual({
      jamLabel: 'Слухати разом (Jam)',
      trackLabel: 'Відкрити в ECHOLITH',
    });
  });
});
