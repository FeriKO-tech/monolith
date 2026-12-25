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

  it('downscales SoundCloud -t500x500 covers for small slots (<= 200px) and preserves large covers', () => {
    const scJpg = 'https://i1.sndcdn.com/artworks-000123456-abcdef-t500x500.jpg';
    const scPngQuery = 'https://i4.sndcdn.com/artworks-xyz-t500x500.png?v=2';
    const scOriginal = 'https://i1.sndcdn.com/artworks-000123456-abcdef-original.jpg';

    expect(optimizeCoverUrl(scJpg, 44)).toBe(
      'https://i1.sndcdn.com/artworks-000123456-abcdef-t200x200.jpg'
    );
    expect(optimizeCoverUrl(scJpg, 164)).toBe(
      'https://i1.sndcdn.com/artworks-000123456-abcdef-t200x200.jpg'
    );
    expect(optimizeCoverUrl(scJpg, 200)).toBe(
      'https://i1.sndcdn.com/artworks-000123456-abcdef-t200x200.jpg'
    );
    expect(optimizeCoverUrl(scPngQuery, 92)).toBe(
      'https://i4.sndcdn.com/artworks-xyz-t200x200.png?v=2'
    );

    // Large slots (> 200px: TheaterMode, Hero, ShareCard, PlaylistGrid) stay full-res
    expect(optimizeCoverUrl(scJpg, 201)).toBe(scJpg);
    expect(optimizeCoverUrl(scJpg, 320)).toBe(scJpg);
    expect(optimizeCoverUrl(scJpg, 500)).toBe(scJpg);

    // Non-standard SoundCloud suffixes stay untouched
    expect(optimizeCoverUrl(scOriginal, 44)).toBe(scOriginal);
  });

  it('downscales Audius 480x480 / 1000x1000 covers across official and decentralized nodes for small slots', () => {
    const official480 = 'https://creatornode.audius.co/content/abc/480x480.jpg';
    const official1000 = 'https://audius-creator-7.theblueprint.xyz/content/baeaaaiq1234567890abcdefghij/1000x1000.jpg';
    const decentralizedCidV1 =
      'https://v.monophonic.digital/content/baeaaaiq34abcdefghij23456789/480x480.jpg';
    const decentralizedValidator =
      'https://val016.open-audio-validator.com/content/QmXoypizjW3WknFiJnKLwHCnL72vedxjQkDDP1mXWo6uco/1000x1000.webp';
    const unrelatedHost = 'https://cdn.example.com/images/album/480x480.jpg';

    expect(optimizeCoverUrl(official480, 44)).toBe(
      'https://creatornode.audius.co/content/abc/150x150.jpg'
    );
    expect(optimizeCoverUrl(official1000, 164)).toBe(
      'https://audius-creator-7.theblueprint.xyz/content/baeaaaiq1234567890abcdefghij/150x150.jpg'
    );
    expect(optimizeCoverUrl(decentralizedCidV1, 200)).toBe(
      'https://v.monophonic.digital/content/baeaaaiq34abcdefghij23456789/150x150.jpg'
    );
    expect(optimizeCoverUrl(decentralizedValidator, 48)).toBe(
      'https://val016.open-audio-validator.com/content/QmXoypizjW3WknFiJnKLwHCnL72vedxjQkDDP1mXWo6uco/150x150.webp'
    );

    // Large slots (> 200px) stay full-res
    expect(optimizeCoverUrl(official480, 201)).toBe(official480);
    expect(optimizeCoverUrl(official1000, 480)).toBe(official1000);
    expect(optimizeCoverUrl(decentralizedCidV1, 340)).toBe(decentralizedCidV1);

    // Non-Audius generic paths remain untouched
    expect(optimizeCoverUrl(unrelatedHost, 44)).toBe(unrelatedHost);
  });

  it('never mutates data:, blob:, relative paths, Spotify, or non-standard URLs', () => {
    const passthrough = [
      'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      'blob:https://echolith.web.app/550e8400-e29b-41d4-a716-446655440000',
      '/icons/icon-192.png',
      './covers/local.jpg',
      'https://i.scdn.co/image/ab67616d0000b2731234567890abcdef',
      'https://images.example.org/custom-art.jpg',
    ];
    for (const url of passthrough) {
      expect(optimizeCoverUrl(url, 44)).toBe(url);
      expect(optimizeCoverUrl(url, 320)).toBe(url);
    }

    expect(optimizeCoverUrl('', 44)).toBe('');
    expect(optimizeCoverUrl(null, 44)).toBe('');
    expect(optimizeCoverUrl(undefined, 44)).toBe('');
  });

  it('integrates cleanly with coverArt upgradeCoverUrl and buildCoverCascade with original fallbacks', () => {
    const rawGoogle = 'https://yt3.googleusercontent.com/trackHash=w544-h544-l90-rj';
    expect(upgradeCoverUrl(rawGoogle, 44)).toBe(
      'https://yt3.googleusercontent.com/trackHash=w96-h96-l80-rj-rw'
    );
    expect(buildCoverCascade(rawGoogle, [], 164)).toEqual([
      'https://yt3.googleusercontent.com/trackHash=w288-h288-l80-rj-rw',
      rawGoogle,
    ]);

    const rawSc = 'https://i1.sndcdn.com/artworks-abc-t500x500.jpg';
    expect(upgradeCoverUrl(rawSc, 44)).toBe('https://i1.sndcdn.com/artworks-abc-t200x200.jpg');
    expect(upgradeCoverUrl(rawSc, 'xl')).toBe(rawSc);
    expect(buildCoverCascade(rawSc, [], 164)).toEqual([
      'https://i1.sndcdn.com/artworks-abc-t200x200.jpg',
      rawSc,
    ]);
    expect(buildCoverCascade(rawSc, [], 'xl')).toEqual([rawSc]);

    const rawAudius =
      'https://v.monophonic.digital/content/baeaaaiq34abcdefghij23456789/480x480.jpg';
    expect(upgradeCoverUrl(rawAudius, 44)).toBe(
      'https://v.monophonic.digital/content/baeaaaiq34abcdefghij23456789/150x150.jpg'
    );
    expect(upgradeCoverUrl(rawAudius, 'lg')).toBe(rawAudius);
    expect(buildCoverCascade(rawAudius, [], 44)).toEqual([
      'https://v.monophonic.digital/content/baeaaaiq34abcdefghij23456789/150x150.jpg',
      rawAudius,
    ]);
    expect(buildCoverCascade(rawAudius, [], 480)).toEqual([rawAudius]);
  });
});
