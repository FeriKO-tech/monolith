import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CircuitBreakerOpenError,
  resetAllCircuitBreakers,
} from '@/lib/music/circuitBreaker';
import {
  createMusicSourceAdapter,
  getMusicSource,
  listMusicSourceHealth,
  listMusicSources,
  MUSIC_SOURCE_IDS,
  type MusicSourceTrack,
} from '@/lib/music/musicSource';

function makeMockTrack(id: string): MusicSourceTrack {
  return {
    id,
    title: `Track ${id}`,
    artist: 'Test Artist',
    album: 'Test Album',
    genre: 'Electronic',
    bpm: 120,
    duration: 200,
    mood: { x: 0.1, y: 0.1 },
    tags: ['test'],
    coverSeed: 42,
    waveform: [0.5, 0.7],
    streamUrl: `/api/music/stream?provider=soundcloud&id=${id}`,
    source: 'soundcloud',
    bitrate: '128-256 kbps SC',
    sampleRate: '44.1 kHz',
  };
}

describe('MusicSource - provider registry contract and circuit breaker fail-fast behavior', () => {
  afterEach(() => {
    resetAllCircuitBreakers();
  });

  it('registers all 4 built-in providers with capabilities and health snapshots', () => {
    const sources = listMusicSources();
    expect(sources.map((s) => s.id)).toEqual([...MUSIC_SOURCE_IDS]);

    for (const id of MUSIC_SOURCE_IDS) {
      const source = getMusicSource(id);
      expect(source.id).toBe(id);
      expect(source.capabilities.tracks).toBe(true);
      expect(source.getHealthSnapshot().state).toBe('closed');
    }

    const health = listMusicSourceHealth();
    expect(Object.keys(health).sort()).toEqual(['audius', 'soundcloud', 'spotify', 'youtube']);
    expect(health.youtube.providerId).toBe('youtube');
    expect(health.soundcloud.providerId).toBe('soundcloud');
  });

  it('fails fast without hitting a downed provider while open and recovers cleanly after cooldown', async () => {
    let now = 20_000;
    let shouldFail = true;
    const providerSearch = vi.fn(async (query: string) => {
      if (shouldFail) {
        throw new Error(`upstream 503 for ${query}`);
      }
      return [makeMockTrack('sc-1001')];
    });

    const adapter = createMusicSourceAdapter({
      id: 'soundcloud',
      capabilities: {
        tracks: true,
        artists: true,
        playlists: true,
        artistProfile: true,
        playlistDetail: true,
        urlResolve: true,
      },
      breakerConfig: {
        failureThreshold: 2,
        cooldownMs: 15_000,
        now: () => now,
      },
      searchTracks: providerSearch,
    });

    // 2 upstream failures trip the circuit breaker open
    await expect(adapter.searchTracks('synthwave')).rejects.toThrow('upstream 503');
    await expect(adapter.searchTracks('synthwave')).rejects.toThrow('upstream 503');
    expect(providerSearch).toHaveBeenCalledTimes(2);
    expect(adapter.getHealthSnapshot().state).toBe('open');

    // Next 3 calls must fail fast WITHOUT calling providerSearch again
    await expect(adapter.searchTracks('synthwave')).rejects.toBeInstanceOf(CircuitBreakerOpenError);
    await expect(adapter.searchTracks('darkwave')).rejects.toBeInstanceOf(CircuitBreakerOpenError);
    await expect(adapter.searchTracks('phonk')).rejects.toBeInstanceOf(CircuitBreakerOpenError);
    expect(providerSearch).toHaveBeenCalledTimes(2);
    expect(adapter.getHealthSnapshot().totalShortCircuits).toBe(3);

    // Advance past cooldown -> provider recovers on probe
    now += 15_000;
    shouldFail = false;
    const results = await adapter.searchTracks('synthwave');
    expect(providerSearch).toHaveBeenCalledTimes(3);
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe('sc-1001');
    expect(adapter.getHealthSnapshot().state).toBe('closed');
    expect(adapter.getHealthSnapshot().consecutiveFailures).toBe(0);
  });

  it('does not open the circuit breaker on caller AbortError cancellations', async () => {
    const abortingSearch = vi.fn(async () => {
      throw new DOMException('Request aborted', 'AbortError');
    });

    const adapter = createMusicSourceAdapter({
      id: 'youtube',
      capabilities: {
        tracks: true,
        artists: true,
        playlists: true,
        artistProfile: true,
        playlistDetail: true,
        urlResolve: true,
      },
      breakerConfig: { failureThreshold: 1, cooldownMs: 10_000 },
      searchTracks: abortingSearch,
    });

    await expect(adapter.searchTracks('cancelled')).rejects.toThrow();
    await expect(adapter.searchTracks('cancelled')).rejects.toThrow();
    expect(adapter.getHealthSnapshot().state).toBe('closed');
    expect(adapter.getHealthSnapshot().totalFailures).toBe(0);
  });
});
