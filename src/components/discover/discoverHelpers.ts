// ECHOLITH - Pure Types, Cache & Filter Helpers for DiscoverSearch
import {
  extractArtistFromTitlePrefix,
  sanitizeRealArtistName,
} from '@/lib/youtube/music/artistExtractor';
import type { Playlist, TrackItem } from '@/lib/store';
import type { TasteProfile } from '@/lib/tasteEngine';
import { isLikelyMusicTrack } from '@/lib/musicContentFilter';
import type { TranslationKey } from '@/lib/i18n';

export type ProviderTab = 'foryou' | 'trending' | 'all' | 'vault';
export type SearchResultFilter = 'all' | 'tracks' | 'artists' | 'playlists';
export type MixMode = 'wave' | 'discover' | 'repeat' | 'night' | 'energy';
export type FirstForYouShelfKind =
  | 'listenAgain'
  | 'quickPicks'
  | 'forgotten'
  | 'because'
  | 'table';

export type GreetingKey =
  | 'discover.greetingMorning'
  | 'discover.greetingAfternoon'
  | 'discover.greetingEvening'
  | 'discover.greetingNight';

export type DiscoverTranslateFn = (
  key: TranslationKey,
  params?: Record<string, string | number>
) => string;

export const FOR_YOU_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
export const EMPTY_DISCOVER_TRACKS: TrackItem[] = [];
export const EMPTY_STRING_LIST: string[] = [];

export interface CachedForYouFeed {
  tracks: TrackItem[];
  meta: {
    basedOn: string[];
    coldStart: boolean;
  };
  fetchedAt: number;
}

export interface HighlightSegment {
  text: string;
  highlighted: boolean;
}

export function computeLocalGreetingKey(hour = new Date().getHours()): GreetingKey {
  if (hour >= 5 && hour < 12) return 'discover.greetingMorning';
  if (hour >= 12 && hour < 18) return 'discover.greetingAfternoon';
  if (hour >= 18 && hour < 23) return 'discover.greetingEvening';
  return 'discover.greetingNight';
}

export function getForYouStorageKey(uid?: string | null): string {
  return `monolith_for_you_cache_v2_${uid || 'anon'}`;
}

export function getLegacyForYouStorageKey(uid?: string | null): string {
  return `monolith_for_you_cache_v1_${uid || 'anon'}`;
}

export function loadForYouCache(uid?: string | null): CachedForYouFeed | null {
  if (typeof window === 'undefined') return null;
  try {
    // Purge legacy v1 cache that could contain pre-filter non-music videos
    localStorage.removeItem(getLegacyForYouStorageKey(uid));
    const raw = localStorage.getItem(getForYouStorageKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedForYouFeed> | null;
    if (!parsed || !Array.isArray(parsed.tracks) || parsed.tracks.length === 0) {
      return null;
    }
    const cleanTracks = parsed.tracks.filter(
      (tr) =>
        tr &&
        (tr.source !== 'youtube' ||
          isLikelyMusicTrack(
            { title: tr.title, artist: tr.artist, duration: tr.duration },
            { origin: 'ytmusic-song' }
          ))
    );
    if (cleanTracks.length === 0) {
      return null;
    }
    const fetchedAt =
      typeof parsed.fetchedAt === 'number' && Number.isFinite(parsed.fetchedAt)
        ? parsed.fetchedAt
        : 0;
    const basedOn = Array.isArray(parsed.meta?.basedOn)
      ? parsed.meta.basedOn.filter((v): v is string => typeof v === 'string')
      : [];
    const coldStart = Boolean(parsed.meta?.coldStart);
    return {
      tracks: cleanTracks,
      meta: { basedOn, coldStart },
      fetchedAt,
    };
  } catch {
    return null;
  }
}

export function saveForYouCache(
  uid: string | null | undefined,
  data: { tracks: TrackItem[]; basedOn: string[]; coldStart: boolean; fetchedAt?: number }
): void {
  if (typeof window === 'undefined' || !Array.isArray(data.tracks) || data.tracks.length === 0) {
    return;
  }
  try {
    const serializableTracks = data.tracks.slice(0, 30).map((tr) => {
      const copy = { ...tr };
      delete copy.buffer;
      return copy;
    });
    const entry: CachedForYouFeed = {
      tracks: serializableTracks,
      meta: {
        basedOn: Array.isArray(data.basedOn) ? data.basedOn.slice(0, 6) : [],
        coldStart: Boolean(data.coldStart),
      },
      fetchedAt: data.fetchedAt ?? Date.now(),
    };
    localStorage.setItem(getForYouStorageKey(uid), JSON.stringify(entry));
  } catch {
    // Ignore localStorage quota errors
  }
}

export function filterVaultTracks(library: TrackItem[], query: string): TrackItem[] {
  const clean = query.trim().toLowerCase();
  if (!clean) return library;
  return library.filter(
    (tr) =>
      (tr.title || '').toLowerCase().includes(clean) ||
      (tr.artist || '').toLowerCase().includes(clean) ||
      (tr.genre || '').toLowerCase().includes(clean)
  );
}

export function tokenizeHighlightPhrase(snippet: string, phrase: string): HighlightSegment[] {
  if (!snippet) return [];
  const tokens = phrase
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (tokens.length === 0) {
    return [{ text: snippet, highlighted: false }];
  }
  const regex = new RegExp(`(${tokens.join('|')})`, 'gi');
  return snippet.split(regex).map((part, idx) => ({
    text: part,
    highlighted: idx % 2 === 1,
  }));
}

export function resolveDiscoverTableTitle(params: {
  activeTab: ProviderTab;
  activeTabLabel: string;
  debouncedQuery: string;
  activeMixMode: MixMode;
  t: DiscoverTranslateFn;
}): string {
  const { activeTab, activeTabLabel, debouncedQuery, activeMixMode, t } = params;
  if (activeTab === 'vault') {
    return t('discover.titleVault');
  }
  if (activeTab === 'foryou' && !debouncedQuery) {
    if (activeMixMode === 'discover') return t('discover.mixDiscoveryTitle');
    if (activeMixMode === 'repeat') return t('discover.mixRepeatTitle');
    if (activeMixMode === 'night') return t('discover.mixNightTitle');
    if (activeMixMode === 'energy') return t('discover.mixEnergyTitle');
    return t('discover.titlePersonalMixGraph');
  }
  if (debouncedQuery) {
    return t('discover.titleSearchResults', {
      query: debouncedQuery,
      tab: activeTabLabel,
    });
  }
  if (activeTab === 'trending') return t('discover.titleTrending');
  if (activeTab === 'all') return t('discover.titleAll');
  return t('discover.titlePersonalizedWave');
}

export function resolveFirstForYouShelfKind(params: {
  showForYouShelves: boolean;
  hasListenAgain: boolean;
  quickPicksCount: number;
  hasForgotten: boolean;
  becauseCount: number;
}): FirstForYouShelfKind {
  if (!params.showForYouShelves) return 'table';
  if (params.hasListenAgain) return 'listenAgain';
  if (params.quickPicksCount >= 4) return 'quickPicks';
  if (params.hasForgotten) return 'forgotten';
  if (params.becauseCount > 0) return 'because';
  return 'table';
}

export function buildOnRepeatMixTracks(params: {
  profile: TasteProfile;
  library: TrackItem[];
  history: TrackItem[];
  playlists: Playlist[];
  forYouTracks: TrackItem[];
  likedIds: Record<string, boolean>;
  limit?: number;
}): TrackItem[] {
  const { profile, library, history, playlists, forYouTracks, likedIds, limit = 20 } = params;
  const lookup = new Map<string, TrackItem>();
  for (const tr of [
    ...library,
    ...history,
    ...playlists.flatMap((p) => p.tracks),
    ...forYouTracks,
  ]) {
    if (!lookup.has(tr.id)) lookup.set(tr.id, tr);
  }

  const picked: TrackItem[] = [];
  const seen = new Set<string>();

  const sortedRecent = [...profile.recentPlays].sort(
    (a, b) =>
      (b.playCount || 1) +
      (b.completedCount || 0) * 2 -
      ((a.playCount || 1) + (a.completedCount || 0) * 2)
  );

  for (const rp of sortedRecent) {
    const candidateId = `yt-${rp.videoId}`;
    const found = lookup.get(candidateId) || lookup.get(rp.videoId);
    if (found && !seen.has(found.id)) {
      seen.add(found.id);
      picked.push(found);
    } else if (!seen.has(candidateId)) {
      const rawTitle = rp.title || 'YouTube Track';
      const cleanStoredArtist = sanitizeRealArtistName(rp.artist);
      const titleSplit = !cleanStoredArtist ? extractArtistFromTitlePrefix(rawTitle) : null;
      seen.add(candidateId);
      picked.push({
        id: candidateId,
        title: titleSplit ? titleSplit.title : rawTitle,
        artist: cleanStoredArtist || titleSplit?.artist || 'YouTube Artist',
        album: 'On Repeat',
        genre: 'Electronic',
        bpm: 0,
        duration: 0,
        mood: { x: 0.5, y: 0.5 },
        tags: ['energetic'],
        coverSeed: rp.videoId.length * 19,
        coverUrl: `https://i.ytimg.com/vi/${rp.videoId}/hqdefault.jpg`,
        streamUrl: `/api/music/stream?provider=youtube&id=${rp.videoId}`,
        source: 'youtube',
      });
    }
    if (picked.length >= limit) break;
  }

  if (picked.length < limit) {
    for (const [id, liked] of Object.entries(likedIds)) {
      if (!liked || seen.has(id)) continue;
      const found = lookup.get(id);
      if (found) {
        seen.add(id);
        picked.push(found);
      }
      if (picked.length >= limit) break;
    }
  }

  return picked;
}

export async function fetchNodeJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 7000
): Promise<Response> {
  const extSignal = init.signal;
  const timeoutController = new AbortController();
  const onExtAbort = () => timeoutController.abort(extSignal?.reason);
  if (extSignal) {
    if (extSignal.aborted) {
      timeoutController.abort(extSignal.reason);
    } else {
      extSignal.addEventListener('abort', onExtAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    timeoutController.abort(new DOMException('Request timed out', 'TimeoutError'));
  }, timeoutMs);
  try {
    return await fetch(url, { ...init, signal: timeoutController.signal });
  } finally {
    clearTimeout(timer);
    if (extSignal) extSignal.removeEventListener('abort', onExtAbort);
  }
}
