import { describe, expect, it } from 'vitest';
import {
  AUTO_CACHE_MAX_BYTES,
  AUTO_CACHE_MAX_TRACKS,
  isQuotaExceededError,
  isValidOfflineAudioMime,
  selectAutoCacheEvictionVictims,
  selectOldestAutoCacheVictim,
  type OfflineLruCandidate,
} from '@/lib/offlineCacheLru';

const MB = 1024 * 1024;

describe('offlineCacheLru', () => {
  it('uses iOS-safe default ceilings of 8 tracks and 60 MB', () => {
    expect(AUTO_CACHE_MAX_TRACKS).toBe(8);
    expect(AUTO_CACHE_MAX_BYTES).toBe(60 * MB);
  });

  it('evicts oldest autoCached tracks when exceeding 8 tracks while strictly protecting manual tracks', () => {
    const entries: OfflineLruCandidate[] = [
      // 10 manually saved tracks that are older and huge: MUST NEVER be evicted
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `manual-${i}`,
        autoCached: false,
        lastPlayedAt: 100 + i,
        sizeBytes: 20 * MB,
      })),
      // 10 auto-cached tracks (exceeds 8-track auto cap by 2)
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `auto-${i}`,
        autoCached: true,
        lastPlayedAt: 1000 + i * 10,
        sizeBytes: 3 * MB,
      })),
    ];

    const victims = selectAutoCacheEvictionVictims(entries);
    expect(victims).toEqual(['auto-0', 'auto-1']);
    expect(victims.some((id) => id.startsWith('manual-'))).toBe(false);
  });

  it('evicts oldest autoCached tracks when total auto bytes exceed 60 MB without counting manual bytes', () => {
    const entries: OfflineLruCandidate[] = [
      { id: 'manual-huge', autoCached: false, lastPlayedAt: 1, sizeBytes: 120 * MB },
      { id: 'auto-old', autoCached: true, lastPlayedAt: 100, sizeBytes: 18 * MB },
      { id: 'auto-mid', autoCached: true, lastPlayedAt: 200, sizeBytes: 18 * MB },
      { id: 'auto-new-1', autoCached: true, lastPlayedAt: 300, sizeBytes: 18 * MB },
      { id: 'auto-new-2', autoCached: true, lastPlayedAt: 400, sizeBytes: 18 * MB },
    ];
    // Total auto = 72 MB > 60 MB -> evicting auto-old leaves 54 MB <= 60 MB
    expect(selectAutoCacheEvictionVictims(entries)).toEqual(['auto-old']);
  });

  it('never evicts auto tracks when auto usage is under limits even if manual tracks exceed 60 MB', () => {
    const entries: OfflineLruCandidate[] = [
      { id: 'manual-1', autoCached: false, lastPlayedAt: 1, sizeBytes: 90 * MB },
      { id: 'auto-1', autoCached: true, lastPlayedAt: 500, sizeBytes: 5 * MB },
    ];

    expect(selectAutoCacheEvictionVictims(entries)).toEqual([]);
  });

  it('selects oldest autoCached victim on QuotaExceededError, skipping excluded and manual tracks', () => {
    const entries: OfflineLruCandidate[] = [
      { id: 'manual-oldest', autoCached: false, lastPlayedAt: 1, sizeBytes: 10 * MB },
      { id: 'auto-current', autoCached: true, lastPlayedAt: 10, sizeBytes: 5 * MB },
      { id: 'auto-victim', autoCached: true, lastPlayedAt: 20, sizeBytes: 5 * MB },
      { id: 'auto-recent', autoCached: true, lastPlayedAt: 30, sizeBytes: 5 * MB },
    ];

    expect(selectOldestAutoCacheVictim(entries, 'auto-current')).toBe('auto-victim');
    expect(
      selectOldestAutoCacheVictim([
        { id: 'manual-only', autoCached: false, lastPlayedAt: 1, sizeBytes: 10 * MB },
      ])
    ).toBeNull();
  });

  it('identifies QuotaExceededError across browser shapes', () => {
    expect(isQuotaExceededError({ name: 'QuotaExceededError' })).toBe(true);
    expect(isQuotaExceededError({ name: 'NS_ERROR_DOM_QUOTA_REACHED' })).toBe(true);
    expect(isQuotaExceededError({ code: 22 })).toBe(true);
    expect(isQuotaExceededError(new Error('Storage quota exceeded'))).toBe(true);
    expect(isQuotaExceededError(new Error('Network timeout'))).toBe(false);
    expect(isQuotaExceededError(null)).toBe(false);
  });

  it('enforces iOS MIME allowlist while rejecting playlists/HTML and WebM/Opus on iOS', () => {
    // iOS device
    expect(isValidOfflineAudioMime('audio/mp4', true)).toBe(true);
    expect(isValidOfflineAudioMime('audio/mp4; codecs="mp4a.40.2"', true)).toBe(true);
    expect(isValidOfflineAudioMime('audio/x-m4a', true)).toBe(true);
    expect(isValidOfflineAudioMime('audio/aac', true)).toBe(true);
    expect(isValidOfflineAudioMime('audio/mpeg', true)).toBe(true);

    expect(isValidOfflineAudioMime('audio/webm; codecs="opus"', true)).toBe(false);
    expect(isValidOfflineAudioMime('audio/ogg', true)).toBe(false);
    expect(isValidOfflineAudioMime('application/octet-stream', true)).toBe(false);
    expect(isValidOfflineAudioMime('application/vnd.apple.mpegurl', true)).toBe(false);
    expect(isValidOfflineAudioMime('text/html', true)).toBe(false);
    expect(isValidOfflineAudioMime('', true)).toBe(false);

    // Non-iOS (Desktop / Android)
    expect(isValidOfflineAudioMime('audio/webm; codecs="opus"', false)).toBe(true);
    expect(isValidOfflineAudioMime('audio/ogg', false)).toBe(true);
    expect(isValidOfflineAudioMime('application/octet-stream', false)).toBe(true);
    expect(isValidOfflineAudioMime('application/vnd.apple.mpegurl', false)).toBe(false);
    expect(isValidOfflineAudioMime('application/json', false)).toBe(false);
  });
});
