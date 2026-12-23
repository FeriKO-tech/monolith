// ECHOLITH - Pure Types & Helpers for PlaylistsView Decomposition
import type { Playlist, TrackItem } from '@/lib/store';
import type { CollabPlaylistDoc } from '@/lib/collabPlaylists';
import type { PlaylistImportProvider, PlaylistImportSource } from '@/lib/playlistSync';
import { hydrateSocialTrack } from '@/lib/firestoreSocialUtils';
import type { TranslationKey } from '@/lib/i18n';

export type PlaylistSortMode =
  | 'manual'
  | 'dateAdded'
  | 'title'
  | 'artist'
  | 'bpm'
  | 'duration';

export type TranslateFn = (
  key: TranslationKey,
  params?: Record<string, string | number>
) => string;

export interface ResolvedPlaylistViewItem {
  id: string;
  name: string;
  description: string;
  coverUrl?: string;
  tracks: TrackItem[];
  seed: number;
  isSystem: boolean;
  collabDoc?: CollabPlaylistDoc;
  importSource?: PlaylistImportSource;
  isJoinedCollab: boolean;
}

export interface CoverCandidate {
  title: string;
  url: string;
}

export function hashString(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}

export function formatProviderLabel(provider: PlaylistImportProvider): string {
  if (provider === 'spotify') return 'Spotify';
  if (provider === 'soundcloud') return 'SoundCloud';
  return 'YouTube';
}

export function formatLastSyncedLabel(
  lastSyncedAt: number | undefined,
  nowMs: number,
  t: TranslateFn
): string {
  if (!lastSyncedAt || lastSyncedAt <= 0) {
    return t('playlists.syncNotSyncedYet');
  }
  const diffMs = Math.max(0, nowMs - lastSyncedAt);
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return t('playlists.syncUpdatedJustNow');
  if (diffMin < 60) return t('playlists.syncUpdatedMinAgo', { count: diffMin });
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return t('playlists.syncUpdatedHoursAgo', { count: diffHours });
  const diffDays = Math.floor(diffHours / 24);
  return t('playlists.syncUpdatedDaysAgo', { count: diffDays });
}

export function countPlaylistDuplicates(tracks: TrackItem[]): number {
  const seenIds = new Set<string>();
  const seenMeta = new Set<string>();
  let dups = 0;
  for (const tr of tracks) {
    const artistKey = (tr.artist || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const titleKey = (tr.title || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const metaKey = artistKey && titleKey ? `${artistKey}::${titleKey}` : '';
    if (seenIds.has(tr.id) || (metaKey && seenMeta.has(metaKey))) {
      dups += 1;
    } else {
      seenIds.add(tr.id);
      if (metaKey) seenMeta.add(metaKey);
    }
  }
  return dups;
}

export function filterAndSortPlaylistTracks(
  tracks: TrackItem[],
  query: string,
  sort: PlaylistSortMode
): TrackItem[] {
  const q = query.trim().toLowerCase();
  const base = !q
    ? [...tracks]
    : tracks.filter(
        (tr) =>
          tr.title.toLowerCase().includes(q) ||
          tr.artist.toLowerCase().includes(q) ||
          (tr.album || '').toLowerCase().includes(q)
      );

  switch (sort) {
    case 'dateAdded':
      return base.reverse();
    case 'title':
      return base.sort((a, b) => a.title.localeCompare(b.title));
    case 'artist':
      return base.sort((a, b) => a.artist.localeCompare(b.artist));
    case 'bpm':
      return base.sort((a, b) => (b.bpm || 0) - (a.bpm || 0));
    case 'duration':
      return base.sort((a, b) => (b.duration || 0) - (a.duration || 0));
    case 'manual':
    default:
      return base;
  }
}

export function extractCandidateCovers(tracks: TrackItem[], limit = 12): CoverCandidate[] {
  const seen = new Set<string>();
  const list: CoverCandidate[] = [];
  for (const track of tracks) {
    if (track.coverUrl && !seen.has(track.coverUrl)) {
      seen.add(track.coverUrl);
      list.push({ title: track.title, url: track.coverUrl });
      if (list.length >= limit) break;
    }
  }
  return list;
}

export function buildCollabShareUrl(
  origin: string,
  pathname: string,
  collabId: string
): string {
  return `${origin}${pathname}?collab=${encodeURIComponent(collabId)}`;
}

export function canRemoveCollabTrack(
  collabDoc: CollabPlaylistDoc,
  trackIndex: number,
  uid?: string | null
): boolean {
  if (!uid || trackIndex < 0 || trackIndex >= collabDoc.tracks.length) return false;
  const ct = collabDoc.tracks[trackIndex];
  return Boolean(collabDoc.ownerUid === uid || ct?.addedByUid === uid);
}

export function classifyImportedTrackSource(
  track: TrackItem
): 'catalog' | 'soundcloud' | 'youtube' {
  if (track.catalogMeta) return 'catalog';
  if (track.source === 'soundcloud' || track.id.startsWith('sc-')) return 'soundcloud';
  return 'youtube';
}

export function buildDefaultSystemPlaylists(
  library: TrackItem[],
  hiddenSystemPlaylistIds: string[]
): ResolvedPlaylistViewItem[] {
  return [
    {
      id: 'pl-dark-frequency',
      name: 'DEEP NIGHT // FREQUENCY OVERRIDE',
      description: 'Heavy 808s, Phonk, and industrial synth basslines.',
      coverUrl: undefined,
      tracks: library.filter(
        (tr) => tr.tags.includes('dark') || tr.tags.includes('aggressive')
      ),
      seed: 9482,
      isSystem: true,
      collabDoc: undefined,
      importSource: undefined,
      isJoinedCollab: false,
    },
    {
      id: 'pl-ambient-void',
      name: 'NEO-TOKYO LIMINAL DRIFT',
      description: 'Hypnotic ambient soundscapes and atmospheric lo-fi beats.',
      coverUrl: undefined,
      tracks: library.filter(
        (tr) => tr.tags.includes('atmospheric') || tr.tags.includes('chill')
      ),
      seed: 1847,
      isSystem: true,
      collabDoc: undefined,
      importSource: undefined,
      isJoinedCollab: false,
    },
    {
      id: 'pl-kinetic-overdrive',
      name: 'HIGH VELOCITY OVERCLOCK',
      description: '130+ BPM pure techno, breakbeat, and drum & bass.',
      coverUrl: undefined,
      tracks: library.filter((tr) => tr.bpm >= 130),
      seed: 5291,
      isSystem: true,
      collabDoc: undefined,
      importSource: undefined,
      isJoinedCollab: false,
    },
  ].filter(
    (pl) => pl.tracks.length > 0 && !hiddenSystemPlaylistIds.includes(pl.id)
  );
}

export function mergeUserAndCollabPlaylists(params: {
  defaultPlaylists: ResolvedPlaylistViewItem[];
  playlists: Playlist[];
  collabPlaylists: CollabPlaylistDoc[];
  authUid?: string | null;
  t: TranslateFn;
  formatTracksCount: (count: number) => string;
}): ResolvedPlaylistViewItem[] {
  const { defaultPlaylists, playlists, collabPlaylists, authUid, t, formatTracksCount } = params;
  const collabById = new Map<string, CollabPlaylistDoc>();
  collabPlaylists.forEach((docItem) => collabById.set(docItem.id, docItem));

  const linkedCollabIds = new Set<string>();

  const mappedUser: ResolvedPlaylistViewItem[] = playlists.map((pl) => {
    const collabDoc = pl.collabPlaylistId ? collabById.get(pl.collabPlaylistId) : undefined;
    if (collabDoc) {
      linkedCollabIds.add(collabDoc.id);
    }
    const resolvedTracks = collabDoc
      ? collabDoc.tracks.map((ct) => hydrateSocialTrack(ct))
      : pl.tracks;

    return {
      id: pl.id,
      name: collabDoc?.name || pl.name,
      description:
        collabDoc?.description ||
        pl.description ||
        t('playlists.userVaultDesc', {
          tracksLabel: formatTracksCount(resolvedTracks.length),
        }),
      coverUrl: collabDoc?.coverUrl || pl.coverUrl,
      tracks: resolvedTracks,
      seed: hashString(pl.id || pl.name),
      isSystem: false,
      collabDoc,
      importSource: pl.importSource,
      isJoinedCollab: false,
    };
  });

  const mappedExternal: ResolvedPlaylistViewItem[] = collabPlaylists
    .filter((c) => !linkedCollabIds.has(c.id))
    .map((c) => ({
      id: c.id,
      name: c.name,
      description:
        c.description ||
        t('playlists.collabByDesc', {
          name: c.ownerName,
          tracksLabel: formatTracksCount(c.tracks.length),
        }),
      coverUrl: c.coverUrl,
      tracks: c.tracks.map((ct) => hydrateSocialTrack(ct)),
      seed: hashString(c.id || c.name),
      isSystem: false,
      collabDoc: c,
      importSource: undefined,
      isJoinedCollab: c.ownerUid !== authUid,
    }));

  return [...defaultPlaylists, ...mappedUser, ...mappedExternal];
}

export function compressCoverImageFile(
  file: File,
  onDataUrl: (url: string) => void
): void {
  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = typeof reader.result === 'string' ? reader.result : '';
    if (!dataUrl) return;
    const img = new window.Image();
    img.onload = () => {
      try {
        const size = 384;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        const compressed = canvas.toDataURL('image/jpeg', 0.78);
        onDataUrl(compressed);
      } catch {
        onDataUrl(dataUrl);
      }
    };
    img.src = dataUrl;
  };
  reader.readAsDataURL(file);
}
