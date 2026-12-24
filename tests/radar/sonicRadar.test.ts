import { describe, expect, it, vi } from 'vitest';
import {
  balanceRadarDualSourceTracks,
  fetchRadarSoundCloudWithFallback,
  getRadarVectorProfile,
  isValidRadarTrack,
  type RadarTrackLike,
} from '@/lib/sonicRadarEngine';

function makeTrack(
  id: string,
  overrides: Partial<RadarTrackLike> = {}
): RadarTrackLike {
  const isSc = id.startsWith('sc-');
  return {
    id,
    title: overrides.title ?? `Track ${id}`,
    artist: overrides.artist ?? (isSc ? 'SC Underground' : 'YT Artist'),
    duration: overrides.duration ?? 185,
    bpm: overrides.bpm ?? 132,
    source: overrides.source ?? (isSc ? 'soundcloud' : 'youtube'),
    ...overrides,
  };
}

describe('sonicRadarEngine - SoundCloud fallback queries and dual-source balancing', () => {
  it('provides concise high-yield primary and fallback SoundCloud tags for every quadrant', () => {
    const coords = [
      { x: -0.7, y: 0.7 },
      { x: 0.7, y: 0.7 },
      { x: -0.7, y: -0.7 },
      { x: 0.7, y: -0.7 },
      { x: 0, y: 0 },
    ];

    for (const pt of coords) {
      const profile = getRadarVectorProfile(pt.x, pt.y);
      expect(profile.scKeywords.split(/\s+/).length).toBeLessThanOrEqual(2);
      expect(profile.scFallbackQueries.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('falls back to quadrant SoundCloud tags when personalized primary query returns 0 or invalid tracks', async () => {
    const vector = getRadarVectorProfile(-0.7, 0.75); // dark-energetic
    const seenQueries: string[] = [];

    const searchFn = vi.fn(async (query: string) => {
      seenQueries.push(query);
      if (query.startsWith('Radiohead')) {
        return [];
      }
      if (query === vector.scKeywords) {
        // Only invalid tracks (livestream + snippet) -> must keep falling back
        return [
          makeTrack('sc-live-1', { title: '24/7 Live Radio Stream', duration: 180 }),
          makeTrack('sc-snip-2', { title: 'Short Clip', duration: 20 }),
        ];
      }
      if (query === vector.scFallbackQueries[0]) {
        return [
          makeTrack('sc-101', { title: 'Night Overdrive', artist: 'Kordhell', duration: 174 }),
          makeTrack('sc-102', { title: 'Cyber Tekk', artist: 'KXNVRA', duration: 192 }),
          makeTrack('sc-103', { title: 'Shadow Bass', artist: 'DVRST', duration: 165 }),
          makeTrack('sc-104', { title: 'Midnight Drift', artist: 'LXST CXNTURY', duration: 208 }),
        ];
      }
      return [];
    });

    const tracks = await fetchRadarSoundCloudWithFallback({
      vector,
      primaryQuery: 'Radiohead drift phonk',
      minValidCount: 4,
      limit: 10,
      searchFn,
    });

    expect(seenQueries).toEqual([
      'Radiohead drift phonk',
      vector.scKeywords,
      vector.scFallbackQueries[0],
    ]);
    expect(tracks).toHaveLength(4);
    expect(tracks.every((tr) => tr.source === 'soundcloud')).toBe(true);
    expect(tracks.every((tr) => isValidRadarTrack(tr))).toBe(true);
  });

  it('short-circuits without extra searches when seed related SoundCloud tracks already satisfy quota', async () => {
    const vector = getRadarVectorProfile(-0.65, -0.65); // dark-calm
    const searchFn = vi.fn(async () => []);

    const seedRelated = [
      makeTrack('sc-201', { duration: 200 }),
      makeTrack('sc-202', { duration: 210 }),
      makeTrack('sc-203', { duration: 195 }),
      makeTrack('sc-204', { duration: 225 }),
    ];

    const tracks = await fetchRadarSoundCloudWithFallback({
      vector,
      primaryQuery: 'Slowed Night',
      seedRelatedTracks: seedRelated,
      minValidCount: 4,
      limit: 8,
      searchFn,
    });

    expect(searchFn).not.toHaveBeenCalled();
    expect(tracks.map((t) => t.id)).toEqual(['sc-201', 'sc-202', 'sc-203', 'sc-204']);
  });

  it('balances YouTube and SoundCloud tracks so SoundCloud quota is never zero when valid SC candidates exist', () => {
    const ytRanked = Array.from({ length: 16 }, (_, i) => ({
      track: makeTrack(`yt-video00000${i}`.slice(0, 14)),
      score: 40 - i,
    }));
    const scRanked = Array.from({ length: 6 }, (_, i) => ({
      track: makeTrack(`sc-${1000 + i}`),
      score: 18 - i,
    }));

    const darkMixed = balanceRadarDualSourceTracks({
      ytRanked,
      scRanked,
      limit: 18,
      targetScRatio: 0.52,
    });
    const darkScCount = darkMixed
      .slice(0, 18)
      .filter((tr) => tr.source === 'soundcloud').length;
    expect(darkScCount).toBeGreaterThanOrEqual(5);

    const balancedMixed = balanceRadarDualSourceTracks({
      ytRanked,
      scRanked: scRanked.slice(0, 2),
      limit: 18,
      targetScRatio: 0.25,
    });
    const balancedScCount = balancedMixed
      .slice(0, 18)
      .filter((tr) => tr.source === 'soundcloud').length;
    expect(balancedScCount).toBe(2);
  });
});
