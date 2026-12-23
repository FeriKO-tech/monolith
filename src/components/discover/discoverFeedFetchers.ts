// ECHOLITH - Async Feed & Fallback Fetch Helpers for DiscoverSearch
import {
  buildForYouPayloadFromStore,
  type TrackItem,
} from '@/lib/store';
import { getTopSeeds } from '@/lib/tasteEngine';
import {
  markStreamNodeOnline,
  resolveApiUrl,
  searchMusicWithCache,
  type SearchArtistItem,
  type SearchPlaylistItem,
} from '@/lib/streamNode';
import {
  fetchAudiusForYouDirect,
  searchAudiusDirect,
} from '@/lib/directProviders';
import { fetchNodeJsonWithTimeout, type ProviderTab } from './discoverHelpers';

export interface SearchFeedOutcome {
  tracks: TrackItem[];
  artists: SearchArtistItem[];
  playlists: SearchPlaylistItem[];
  audiusFallback: boolean;
  loadError: boolean;
}

export interface ForYouFeedOutcome {
  tracks: TrackItem[];
  basedOn: string[];
  coldStart: boolean;
  audiusFallback: boolean;
  fetchedAt: number;
}

export function isAbortError(err: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (err instanceof DOMException && err.name === 'AbortError');
}

export async function fetchSearchWithAudiusFallback(params: {
  query: string;
  provider: string;
  canTryNode: boolean;
  bypassCache: boolean;
  signal: AbortSignal;
}): Promise<SearchFeedOutcome | null> {
  const { query, provider, canTryNode, bypassCache, signal } = params;
  try {
    if (canTryNode) {
      const data = await searchMusicWithCache({
        query,
        provider,
        filter: 'all',
        signal,
        bypassCache,
        timeoutMs: 7000,
      });
      if (signal.aborted) return null;
      return {
        tracks: data.tracks,
        artists: data.artists,
        playlists: data.playlists,
        audiusFallback: false,
        loadError: false,
      };
    }
    throw new Error('Stream node URL unavailable');
  } catch (err) {
    if (isAbortError(err, signal)) return null;
    console.warn('YouTube node search failed, falling back to Audius direct:', err);
    try {
      const direct = await searchAudiusDirect(query, 20);
      if (signal.aborted) return null;
      return {
        tracks: direct,
        artists: [],
        playlists: [],
        audiusFallback: true,
        loadError: false,
      };
    } catch (fallbackErr) {
      if (isAbortError(fallbackErr, signal)) return null;
      return {
        tracks: [],
        artists: [],
        playlists: [],
        audiusFallback: false,
        loadError: true,
      };
    }
  }
}

export async function fetchForYouWithAudiusFallback(params: {
  canTryNode: boolean;
  refresh: boolean;
  hasExistingTracks: boolean;
  signal?: AbortSignal;
}): Promise<{ outcome: ForYouFeedOutcome | null; loadError: boolean }> {
  const { canTryNode, refresh, hasExistingTracks, signal } = params;
  const payload = buildForYouPayloadFromStore();

  try {
    if (canTryNode) {
      const res = await fetchNodeJsonWithTimeout(
        resolveApiUrl('/api/music/for-you'),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          ...(signal ? { signal } : {}),
          body: JSON.stringify({ ...payload, limit: 20, refresh }),
        },
        7000
      );
      if (!res.ok) throw new Error(`For You request failed (${res.status})`);
      markStreamNodeOnline();
      const data = (await res.json()) as {
        tracks?: TrackItem[];
        basedOn?: string[];
        coldStart?: boolean;
      };
      if (signal?.aborted) return { outcome: null, loadError: false };
      if (Array.isArray(data?.tracks)) {
        return {
          outcome: {
            tracks: data.tracks,
            basedOn: Array.isArray(data.basedOn) ? data.basedOn : [],
            coldStart: Boolean(data.coldStart),
            audiusFallback: false,
            fetchedAt: Date.now(),
          },
          loadError: false,
        };
      }
      return { outcome: null, loadError: false };
    }
    throw new Error('Stream node URL unavailable');
  } catch (err) {
    if (signal && isAbortError(err, signal)) return { outcome: null, loadError: false };
    console.warn('Personalized mix error, falling back to Audius Direct:', err);
    if (hasExistingTracks) {
      return { outcome: null, loadError: false };
    }
    try {
      const { seeds, excludeIds } = getTopSeeds();
      const directWave = await fetchAudiusForYouDirect(seeds, excludeIds);
      if (signal?.aborted) return { outcome: null, loadError: false };
      if (directWave.length > 0) {
        return {
          outcome: {
            tracks: directWave,
            basedOn: [],
            coldStart: true,
            audiusFallback: true,
            fetchedAt: Date.now(),
          },
          loadError: false,
        };
      }
      return { outcome: null, loadError: true };
    } catch {
      return { outcome: null, loadError: true };
    }
  }
}

export async function fetchBrowseFeedWithFallback(params: {
  activeTab: Extract<ProviderTab, 'trending' | 'all'>;
  canTryNode: boolean;
  bypassCache: boolean;
  signal: AbortSignal;
}): Promise<{ tracks: TrackItem[]; audiusFallback: boolean; loadError: boolean } | null> {
  const { activeTab, canTryNode, bypassCache, signal } = params;
  try {
    if (canTryNode) {
      const data = await searchMusicWithCache({
        query: '',
        provider: activeTab,
        signal,
        bypassCache,
        timeoutMs: 7000,
      });
      if (signal.aborted) return null;
      return { tracks: data.tracks, audiusFallback: false, loadError: false };
    }
    throw new Error('Stream node URL unavailable');
  } catch (err) {
    if (isAbortError(err, signal)) return null;
    console.warn(
      `Failed to load ${activeTab} tracks from node, trying Audius fallback:`,
      err
    );
    try {
      const direct = await searchAudiusDirect(undefined, 20);
      if (signal.aborted) return null;
      return {
        tracks: direct,
        audiusFallback: direct.length > 0,
        loadError: direct.length === 0,
      };
    } catch {
      if (signal.aborted) return null;
      return { tracks: [], audiusFallback: false, loadError: true };
    }
  }
}
