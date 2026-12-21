import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import defaultStore, {
  buildArtistNavTargetForTrack,
  getPlaybackStartPriorityRemainingMs,
  hasSupporterPerks,
  isPlaybackStartingOrRecent,
  useMonolithStore,
  type TrackItem,
} from '@/lib/store';

function makeTrack(id: string, overrides: Partial<TrackItem> = {}): TrackItem {
  return {
    id,
    title: `Track ${id}`,
    artist: `Artist ${id}`,
    album: 'Test Album',
    genre: 'Electronic',
    bpm: 124,
    duration: 210,
    mood: { x: 0, y: 0 },
    tags: ['energetic'],
    coverSeed: 42,
    source: 'youtube',
    streamUrl: `/api/music/stream?provider=youtube&id=${id}`,
    ...overrides,
  };
}

const initialSnapshot = {
  currentTrack: null,
  isPlaying: false,
  isBuffering: false,
  playbackError: null,
  isShuffled: false,
  repeatMode: 'off' as const,
  queue: [] as TrackItem[],
  queueIndex: -1,
  history: [] as TrackItem[],
  radioContext: null,
  library: [] as TrackItem[],
  playlists: [],
  deletedPlaylistIds: {},
  likedIds: {},
  dspPreset: 'original' as const,
  eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  playbackRate: 1,
  reverbWet: 0,
  is8D: false,
  preservesPitch: true,
  radarCoords: { x: 0, y: 0 },
  radarAutoVibeEnabled: false,
  radarAutoVibeBaseline: null,
  radarAutoVibeActiveProfile: null,
  activePage: 'discover' as const,
  entityHistory: [],
  artistTarget: null,
  albumTargetId: null,
};

describe('modular Zustand store slices', () => {
  beforeEach(() => {
    useMonolithStore.setState({
      ...initialSnapshot,
      eqGains: [...initialSnapshot.eqGains],
      queue: [],
      history: [],
      library: [],
      playlists: [],
      deletedPlaylistIds: {},
      likedIds: {},
      entityHistory: [],
    });
  });

  it('creates and reads useMonolithStore safely in Node (SSR environment) with intact public facade', () => {
    expect(typeof window).toBe('undefined');
    expect(defaultStore).toBe(useMonolithStore);

    const state = useMonolithStore.getState();
    expect(state.currentTrack).toBeNull();
    expect(state.queue).toEqual([]);
    expect(state.queueIndex).toBe(-1);
    expect(state.repeatMode).toBe('off');
    expect(state.isShuffled).toBe(false);
    expect(state.dspPreset).toBe('original');
    expect(state.activePage).toBe('discover');
    expect(state.streamNodeStatus).toBe('local');
    expect(typeof state.playTrack).toBe('function');
    expect(typeof state.hydrateStorage).toBe('function');
    expect(typeof state.syncPlaylistFromSource).toBe('function');

    expect(hasSupporterPerks('supporter')).toBe(true);
    expect(hasSupporterPerks('founder')).toBe(true);
    expect(hasSupporterPerks('none')).toBe(false);
    expect(getPlaybackStartPriorityRemainingMs()).toBe(0);
    expect(isPlaybackStartingOrRecent()).toBe(false);

    expect(
      buildArtistNavTargetForTrack(
        {
          artist: 'Daft Punk',
          artistId: 'sc-123',
          artistUrl: 'https://soundcloud.com/daft-punk',
          source: 'soundcloud',
        },
        'Daft Punk'
      )
    ).toEqual({
      id: 'sc-123',
      name: 'Daft Punk',
      source: 'soundcloud',
      artistUrl: 'https://soundcloud.com/daft-punk',
    });
  });

  it('creates and deletes playlists while recording deletion tombstones in deletedPlaylistIds', () => {
    const t1 = makeTrack('yt-aaaaaaaaaaa');
    const t2 = makeTrack('yt-bbbbbbbbbbb');
    useMonolithStore.setState({ library: [t1, t2], likedIds: { [t1.id]: true } });

    const createdId = useMonolithStore.getState().createPlaylist('Night Drive', true);
    expect(createdId).toMatch(/^playlist-/);

    const afterCreate = useMonolithStore.getState();
    expect(afterCreate.playlists).toHaveLength(1);
    expect(afterCreate.playlists[0].id).toBe(createdId);
    expect(afterCreate.playlists[0].name).toBe('Night Drive');
    expect(afterCreate.playlists[0].tracks.map((tr) => tr.id)).toEqual([t1.id]);

    const added = useMonolithStore.getState().addTrackToPlaylist(createdId, t2);
    expect(added).toBe(true);
    expect(useMonolithStore.getState().playlists[0].tracks.map((tr) => tr.id)).toEqual([
      t1.id,
      t2.id,
    ]);

    const beforeDeleteTs = Date.now();
    useMonolithStore.getState().deletePlaylist(createdId);

    const afterDelete = useMonolithStore.getState();
    expect(afterDelete.playlists).toEqual([]);
    expect(typeof afterDelete.deletedPlaylistIds[createdId]).toBe('number');
    expect(afterDelete.deletedPlaylistIds[createdId]).toBeGreaterThanOrEqual(beforeDeleteTs);
  });

  it('cycles repeat modes (off -> all -> one -> off) and toggles shuffle', () => {
    const store = useMonolithStore;

    expect(store.getState().repeatMode).toBe('off');
    store.getState().cycleRepeat();
    expect(store.getState().repeatMode).toBe('all');
    store.getState().cycleRepeat();
    expect(store.getState().repeatMode).toBe('one');
    store.getState().cycleRepeat();
    expect(store.getState().repeatMode).toBe('off');

    expect(store.getState().isShuffled).toBe(false);
    store.getState().toggleShuffle();
    expect(store.getState().isShuffled).toBe(true);
    store.getState().toggleShuffle();
    expect(store.getState().isShuffled).toBe(false);
  });

  it('applies Sonic Radar Auto-Vibe DSP profile and cleanly rolls back to manual baseline', () => {
    const store = useMonolithStore;
    const manualEq = [2, 1, 0, -1, 0, 1, 2, 0, -1, 1];
    store.setState({
      dspPreset: 'custom',
      eqGains: [...manualEq],
      playbackRate: 1.05,
      reverbWet: 0.12,
      is8D: false,
      preservesPitch: true,
    });

    // Dark-calm quadrant (-0.8, -0.8) maps to night-slowed Auto-Vibe profile
    store.getState().setRadarAutoVibeEnabled(true, { x: -0.8, y: -0.8 });
    const active = store.getState();
    expect(active.radarAutoVibeEnabled).toBe(true);
    expect(active.radarAutoVibeActiveProfile).toBe('night-slowed');
    expect(active.radarAutoVibeBaseline).not.toBeNull();
    expect(active.radarAutoVibeBaseline?.playbackRate).toBe(1.05);
    expect(active.radarAutoVibeBaseline?.eqGains).toEqual(manualEq);
    expect(active.playbackRate).not.toBe(1.05);

    // Moving coordinates into dark-energetic quadrant switches profile without losing baseline
    store.getState().setRadarCoords({ x: -0.75, y: 0.8 });
    const shifted = store.getState();
    expect(shifted.radarAutoVibeActiveProfile).toBe('overdrive-bass');
    expect(shifted.radarAutoVibeBaseline?.playbackRate).toBe(1.05);

    // Turning Auto-Vibe off rolls DSP state back to exact manual baseline
    store.getState().setRadarAutoVibeEnabled(false);
    const rolledBack = store.getState();
    expect(rolledBack.radarAutoVibeEnabled).toBe(false);
    expect(rolledBack.radarAutoVibeBaseline).toBeNull();
    expect(rolledBack.radarAutoVibeActiveProfile).toBeNull();
    expect(rolledBack.dspPreset).toBe('custom');
    expect(rolledBack.eqGains).toEqual(manualEq);
    expect(rolledBack.playbackRate).toBe(1.05);
    expect(rolledBack.reverbWet).toBe(0.12);
    expect(rolledBack.is8D).toBe(false);
    expect(rolledBack.preservesPitch).toBe(true);
  });

  it('clears queue while keeping currentTrack if playing or emptying completely when idle', () => {
    const t1 = makeTrack('yt-11111111111');
    const t2 = makeTrack('yt-22222222222');
    const t3 = makeTrack('yt-33333333333');

    useMonolithStore.setState({
      currentTrack: t2,
      queue: [t1, t2, t3],
      queueIndex: 1,
      radioContext: {
        seedTrack: t1,
        title: 'Test Radio',
        filter: 'all',
        isActive: true,
        isLoading: false,
        similarArtists: [],
      },
    });

    useMonolithStore.getState().clearQueue();
    let state = useMonolithStore.getState();
    expect(state.queue).toEqual([t2]);
    expect(state.queueIndex).toBe(0);
    expect(state.radioContext).toBeNull();

    useMonolithStore.setState({
      currentTrack: null,
      queue: [t1, t3],
      queueIndex: 0,
    });
    useMonolithStore.getState().clearQueue();
    state = useMonolithStore.getState();
    expect(state.queue).toEqual([]);
    expect(state.queueIndex).toBe(-1);
    expect(state.radioContext).toBeNull();
  });

  it('maintains a strictly acyclic import graph across src/lib/store.ts and src/lib/store/**', () => {
    const storeRoot = path.resolve(process.cwd(), 'src/lib');
    const storeDir = path.join(storeRoot, 'store');
    const files: string[] = [path.join(storeRoot, 'store.ts')];

    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && entry.name.endsWith('.ts')) files.push(full);
      }
    };
    walk(storeDir);

    const fileSet = new Set(files.map((f) => path.normalize(f)));
    const importRe = /(?:import|export)\s+(?:type\s+)?[\s\S]*?\s+from\s+['"]([^'"]+)['"]/g;
    const adj = new Map<string, string[]>();

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      const deps: string[] = [];
      let match: RegExpExecArray | null;
      while ((match = importRe.exec(content)) !== null) {
        const spec = match[1];
        if (!spec.startsWith('.')) continue;
        const base = path.resolve(path.dirname(file), spec);
        const candidates = [`${base}.ts`, path.join(base, 'index.ts')];
        const hit = candidates.map((c) => path.normalize(c)).find((c) => fileSet.has(c));
        if (hit) deps.push(hit);
      }
      adj.set(path.normalize(file), deps);
    }

    const state = new Map<string, 'visiting' | 'visited'>();
    const cycles: string[][] = [];

    const dfs = (node: string, stack: string[]) => {
      state.set(node, 'visiting');
      stack.push(node);
      for (const next of adj.get(node) || []) {
        const nextState = state.get(next);
        if (nextState === 'visiting') {
          const idx = stack.indexOf(next);
          cycles.push([...stack.slice(idx), next]);
        } else if (!nextState) {
          dfs(next, stack);
        }
      }
      stack.pop();
      state.set(node, 'visited');
    };

    for (const node of adj.keys()) {
      if (!state.get(node)) dfs(node, []);
    }

    expect(cycles).toEqual([]);
  });
});
