import { describe, expect, it } from 'vitest';
import {
  buildLockscreenArtworkList,
  computeSafePositionState,
  MEDIA_SESSION_IDLE_PAUSE_DISMISS_MS,
  normalizeLockscreenArtworkUrl,
  shouldPublishMediaSession,
} from '@/lib/mediaSessionUtils';

describe('mediaSessionUtils', () => {
  it('converts YouTube WebP artwork URLs to iOS-safe JPEG and strips Google -rw WebP flags', () => {
    expect(
      normalizeLockscreenArtworkUrl('https://i.ytimg.com/vi_webp/kXYiU_JCYtU/maxresdefault.webp')
    ).toEqual({
      src: 'https://i.ytimg.com/vi/kXYiU_JCYtU/maxresdefault.jpg',
      type: 'image/jpeg',
    });

    expect(
      normalizeLockscreenArtworkUrl('https://i9.ytimg.com/vi_webp/abc12345678/hqdefault.webp')
    ).toEqual({
      src: 'https://i.ytimg.com/vi/abc12345678/hqdefault.jpg',
      type: 'image/jpeg',
    });

    expect(
      normalizeLockscreenArtworkUrl('https://lh3.googleusercontent.com/abc=w544-h544-l90-rj-rw')
    ).toEqual({
      src: 'https://lh3.googleusercontent.com/abc=w544-h544-l90-rj',
      type: 'image/jpeg',
    });

    expect(
      normalizeLockscreenArtworkUrl('http://i1.sndcdn.com/artworks-0001-large.jpg')
    ).toEqual({
      src: 'https://i1.sndcdn.com/artworks-0001-t500x500.jpg',
      type: 'image/jpeg',
    });
  });

  it('falls back to PNG app icons when artwork URL is missing or non-HTTP', () => {
    const list = buildLockscreenArtworkList('javascript:alert(1)', 'https://echolith.web.app');
    expect(list).toEqual([
      { src: 'https://echolith.web.app/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: 'https://echolith.web.app/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ]);
  });

  it('clamps setPositionState inputs (NaN, 0, negative, > duration) and guards against Safari 2x duration', () => {
    // Missing or non-positive duration -> null (caller must skip setPositionState)
    expect(
      computeSafePositionState({ engineDurationSec: 0, trackDurationSec: 0, positionSec: 10 })
    ).toBeNull();
    expect(
      computeSafePositionState({ engineDurationSec: Number.NaN, trackDurationSec: -5 })
    ).toBeNull();

    // NaN / negative position -> 0, > duration -> duration, invalid playbackRate -> 1
    expect(
      computeSafePositionState({
        engineDurationSec: 180,
        positionSec: Number.NaN,
        playbackRate: 0,
      })
    ).toEqual({ duration: 180, position: 0, playbackRate: 1 });

    expect(
      computeSafePositionState({
        engineDurationSec: 180,
        positionSec: -25,
        playbackRate: 0.05,
      })
    ).toEqual({ duration: 180, position: 0, playbackRate: 0.25 });

    expect(
      computeSafePositionState({
        engineDurationSec: 180,
        positionSec: 250,
        playbackRate: 9,
      })
    ).toEqual({ duration: 180, position: 180, playbackRate: 4 });

    // Safari 2x-duration inflation protection (engineDuration > trackDuration * 1.55)
    expect(
      computeSafePositionState({
        engineDurationSec: 318,
        trackDurationSec: 159,
        positionSec: 200,
        playbackRate: 1,
      })
    ).toEqual({ duration: 159, position: 159, playbackRate: 1 });

    // Normal slight drift (< 1.55x) trusts live engineDurationSec
    expect(
      computeSafePositionState({
        engineDurationSec: 162,
        trackDurationSec: 159,
        positionSec: 80,
        playbackRate: 1.25,
      })
    ).toEqual({ duration: 162, position: 80, playbackRate: 1.25 });
  });

  it('suppresses ghost OS media pills on cold launch while allowing active and session-paused playback', () => {
    expect(MEDIA_SESSION_IDLE_PAUSE_DISMISS_MS).toBe(90_000);

    // No track -> never publish
    expect(
      shouldPublishMediaSession({ hasTrack: false, isPlaying: true, hasPlayedInSession: true })
    ).toBe(false);

    // Cold launch with restored paused track -> do NOT wake OS pill
    expect(
      shouldPublishMediaSession({ hasTrack: true, isPlaying: false, hasPlayedInSession: false })
    ).toBe(false);

    // Actively playing -> publish
    expect(
      shouldPublishMediaSession({ hasTrack: true, isPlaying: true, hasPlayedInSession: false })
    ).toBe(true);

    // Paused after user actually played in this session -> keep briefly until idle timer fires
    expect(
      shouldPublishMediaSession({ hasTrack: true, isPlaying: false, hasPlayedInSession: true })
    ).toBe(true);
  });
});
