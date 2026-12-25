import { describe, expect, it } from 'vitest';
import { optimizeCoverUrl, pickGoogleCoverSpec } from '@/lib/coverUrl';
import { buildCoverCascade, upgradeCoverUrl } from '@/lib/coverArt';

describe('optimizeCoverUrl & pickGoogleCoverSpec', () => {
  it('selects tight 2x-DPR WebP dimensions for yt3 and lh3 googleusercontent artwork', () => {
    const yt3 = 'https://yt3.googleusercontent.com/abc123XYZ=w544-h544-l90-rj';
    const lh3 = 'https://lh3.googleusercontent.com/def456UVW=w1200-h1200-l90-rj';

    expect(optimizeCoverUrl(yt3, 44)).toBe(
      'https://yt3.googleusercontent.com/abc123XYZ=w96-h96-l80-rj-rw'
    );
    expect(optimizeCoverUrl(lh3, 48)).toBe(
      'https://lh3.googleusercontent.com/def456UVW=w96-h96-l80-rj-rw'
    );
    expect(optimizeCoverUrl(yt3, 160)).toBe(
      'https://yt3.googleusercontent.com/abc123XYZ=w288-h288-l80-rj-rw'
    );
    expect(optimizeCoverUrl(lh3, 164)).toBe(
      'https://lh3.googleusercontent.com/def456UVW=w288-h288-l80-rj-rw'
    );
    expect(optimizeCoverUrl(yt3, 320)).toBe(
      'https://yt3.googleusercontent.com/abc123XYZ=w544-h544-l90-rj-rw'
    );
    expect(optimizeCoverUrl(lh3, 600)).toBe(
      'https://lh3.googleusercontent.com/def456UVW=w800-h800-l90-rj-rw'
    );
  });

  it('respects dataSaver mode and handles =sNNN avatars and wide banners', () => {
    const yt3 = 'https://yt3.googleusercontent.com/abc123=w544-h544-l90-rj';
    expect(optimizeCoverUrl(yt3, 44, { dataSaver: true })).toBe(
      'https://yt3.googleusercontent.com/abc123=w96-h96-l75-rj-rw'
    );
    expect(optimizeCoverUrl(yt3, 160, { dataSaver: true })).toBe(
      'https://yt3.googleusercontent.com/abc123=w192-h192-l75-rj-rw'
    );
    expect(optimizeCoverUrl(yt3, 400, { dataSaver: true })).toBe(
      'https://yt3.googleusercontent.com/abc123=w360-h360-l80-rj-rw'
    );

    const avatar = 'https://yt3.ggpht.com/artistAvatar=s800-c-k-c0x00ffffff-no-rj';
    expect(optimizeCoverUrl(avatar, 48)).toBe(
      'https://yt3.ggpht.com/artistAvatar=s96-c-k-c0x00ffffff-no-rj-rw'
    );

    const banner = 'https://lh3.googleusercontent.com/artistBanner=w1200-h400-l90-rj';
    expect(optimizeCoverUrl(banner, 360)).toBe(
      'https://lh3.googleusercontent.com/artistBanner=w960-h320-l85-rj-rw'
    );

    // Explicit full-size =s0 stays untouched
    const originalS0 = 'https://lh3.googleusercontent.com/photo=s0';
    expect(optimizeCoverUrl(originalS0, 48)).toBe(originalS0);

    expect(pickGoogleCoverSpec(0)).toEqual({ px: 288, quality: 80 });
  });

  it('never mutates data:, blob:, relative paths, SoundCloud, Audius, or Spotify URLs', () => {
    const passthrough = [
      'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      'blob:https://echolith.web.app/550e8400-e29b-41d4-a716-446655440000',
      '/icons/icon-192.png',
      'https://i1.sndcdn.com/artworks-000123456-abcdef-t500x500.jpg',
      'https://creatornode.audius.co/content/abc/480x480.jpg',
      'https://i.scdn.co/image/ab67616d0000b2731234567890abcdef',
    ];
    for (const url of passthrough) {
      expect(optimizeCoverUrl(url, 44)).toBe(url);
      expect(optimizeCoverUrl(url, 320)).toBe(url);
    }

    expect(optimizeCoverUrl('', 44)).toBe('');
    expect(optimizeCoverUrl(null, 44)).toBe('');
    expect(optimizeCoverUrl(undefined, 44)).toBe('');
  });

  it('integrates cleanly with coverArt upgradeCoverUrl and buildCoverCascade', () => {
    const raw = 'https://yt3.googleusercontent.com/trackHash=w544-h544-l90-rj';
    expect(upgradeCoverUrl(raw, 44)).toBe(
      'https://yt3.googleusercontent.com/trackHash=w96-h96-l80-rj-rw'
    );
    expect(buildCoverCascade(raw, [], 164)).toEqual([
      'https://yt3.googleusercontent.com/trackHash=w288-h288-l80-rj-rw',
      raw,
    ]);
  });
});
