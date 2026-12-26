import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockAudioEngine } = vi.hoisted(() => ({
  mockAudioEngine: {
    isInitialized: true,
    isDirectElementMode: false,
    isPlaying: false,
    duration: 200,
    init: vi.fn().mockResolvedValue(undefined),
    unlockIosAudioElement: vi.fn(),
    primeForUserGesture: vi.fn(),
    playURL: vi.fn().mockResolvedValue(undefined),
    playBuffer: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(),
    resume: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn(),
    seek: vi.fn(),
    setVolume: vi.fn(),
    toggleMute: vi.fn(() => false),
    setPlaybackRate: vi.fn(),
    setPreservesPitch: vi.fn(),
    setEQBand: vi.fn(),
    setEQPreset: vi.fn(),
    setReverbWet: vi.fn(),
    toggle8D: vi.fn(() => false),
    setAutoGain: vi.fn(),
    setVocalCut: vi.fn(),
    applyDSPPreset: vi.fn(),
    setCrossfadeDuration: vi.fn(),
    setAutoDjEnabled: vi.fn(),
    setAbLoop: vi.fn(),
    clearAbLoop: vi.fn(),
    clearStandbyDeck: vi.fn(),
    cancelActiveTransition: vi.fn(),
    resetTransitionTriggers: vi.fn(),
    prepareForTrackSwitch: vi.fn(),
    preloadNextURL: vi.fn().mockResolvedValue(undefined),
    setSourceType: vi.fn(),
    setExpectedDuration: vi.fn(),
    setBpmDetectionActive: vi.fn(),
    rampMasterGain: vi.fn(),
    hasActiveSource: vi.fn(() => true),
    isStandbyReady: vi.fn(() => false),
    hasStandbyForUrl: vi.fn(() => false),
    getCurrentTime: vi.fn(() => 0),
    getStreamTelemetry: vi.fn(() => ({
      sampleRate: 48000,
      sampleRateHz: 48000,
      sourceType: 'YT STREAM' as const,
      dspActive: false,
      standbyReady: false,
      isUsingElement: true,
      activeSrc: null,
    })),
    setOnBufferingChange: vi.fn(),
    setOnTelemetryChange: vi.fn(),
    setOnTimeUpdate: vi.fn(),
    setOnDurationChange: vi.fn(),
    setOnBpmDetected: vi.fn(),
    setOnEnded: vi.fn(),
    setOnError: vi.fn(),
    setOnAutoplayBlocked: vi.fn(),
    setOnUserSeek: vi.fn(),
    setOnCrossfadeTrigger: vi.fn(),
    setOnGaplessTrigger: vi.fn(),
    setOnPreloadTrigger: vi.fn(),
    addSeekListener: vi.fn(() => () => {}),
    addMediaStateListener: vi.fn(() => () => {}),
    decodeFile: vi.fn(),
  },
}));

vi.mock('@/lib/audioEngine', () => ({
  audioEngine: mockAudioEngine,
  default: mockAudioEngine,
}));

vi.mock('@/lib/store/cloudBridge', () => ({
  scheduleCloudSyncLazy: vi.fn(),
  ensureFirebaseAuthWired: vi.fn(),
  clearLastActiveJamRoomIdSync: vi.fn(),
  getLastActiveJamRoomIdSync: vi.fn(() => null),
  loadCollabPlaylistsModule: vi.fn(),
  loadJamEngineModule: vi.fn(),
  loadShareUtilsModule: vi.fn(),
  stopJamRoomListenersLazy: vi.fn(),
}));

import { useMonolithStore, type TrackItem } from '@/lib/store';
import { DEFAULT_THEME_CONFIG, encodeThemeCode, THEME_PRESETS } from '@/lib/themeEngine';

function makeTrack(id: string, overrides: Partial<TrackItem> = {}): TrackItem {
  return {
    id,
    title: `Track ${id}`,
    artist: `Artist ${id}`,
    album: 'Night Grid',
    genre: 'Electronic',
    bpm: 124,
    duration: 210,
    mood: { x: 0.4, y: 0.6 },
    tags: ['youtube'],
    coverSeed: 7,
    source: 'youtube',
    streamUrl: `/api/music/stream?provider=youtube&id=${id.replace(/^yt-/, '')}`,
    ...overrides,
  };
}

function resetSlices(): void {
  useMonolithStore.setState({
    activePage: 'discover',
    artistTarget: null,
    albumTargetId: null,
    entityHistory: [],
    libraryFilterTab: 'all',
    rightPanel: null,
    sidebarCollapsed: false,
    commandPaletteOpen: false,
    isMonochromeCover: true,
    tracksLoaded: false,
    isPulseModalOpen: false,
    isShortcutsModalOpen: false,
    isGuideModalOpen: false,
    isTasteMigrationOpen: false,
    guideTopicId: null,
    isAdminModalOpen: false,
    isShareCardModalOpen: false,
    isCarModeOpen: false,
    edgeModeOpen: false,
    edgeColorMode: 'accent',
    edgeCustomColor: '#a855f7',
    edgeStyle: 'aurora',
    edgeThickness: 2,
    edgeAndroidLockscreen: false,
    shareCardLinesSnapshot: null,
    locale: 'en',
    themeConfig: { ...DEFAULT_THEME_CONFIG },
    dynamicCoverColors: null,
    isThemeStudioOpen: false,
    library: [],
    likedIds: {},
    followedArtists: [],
    audioQuality: 'high',
    autoCacheLikesWifi: false,
    tasteOnboardingDone: true,
    isOnline: true,
    offlineTrackIds: [],
    pinnedOfflineIds: [],
    autoOfflineIds: [],
    downloadingTrackIds: [],
    downloadProgress: {},
    queue: [],
    queueIndex: -1,
    history: [],
    forYouTracks: [],
    playlists: [],
    currentTrack: null,
    isPlaying: false,
    shareActivityPublicly: true,
    friendUids: [],
    incomingFriendRequests: [],
    pendingFriendCode: null,
    isFriendsModalOpen: false,
    activeFriendUid: null,
    supporterTier: 'none',
    supportConfig: null,
    isSupportModalOpen: false,
    handoffCandidate: null,
    handoffDismissedAt: 0,
    authUser: null,
    authPromptReason: null,
    isAuthModalOpen: false,
    pendingInviteCode: null,
  });
}

describe('Zustand uiSlice, librarySlice, and socialSlice behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSlices();
  });

  afterEach(() => {
    resetSlices();
  });

  it('uiSlice manages entity navigation stack (artist/album back history bounded to 20) and clears on top-level tabs', () => {
    const store = useMonolithStore.getState();

    // Empty targets are ignored
    store.openArtistPage({ name: '   ' });
    expect(useMonolithStore.getState().activePage).toBe('discover');

    store.openArtistPage({ id: 'UC123', name: 'Daft Punk', source: 'youtube' });
    expect(useMonolithStore.getState().activePage).toBe('artist');
    expect(useMonolithStore.getState().artistTarget).toEqual({
      id: 'UC123',
      name: 'Daft Punk',
      source: 'youtube',
      artistUrl: undefined,
    });

    store.openAlbumPage('MPREb_123');
    expect(useMonolithStore.getState().activePage).toBe('album');
    expect(useMonolithStore.getState().albumTargetId).toBe('MPREb_123');
    expect(useMonolithStore.getState().entityHistory).toHaveLength(2);

    // Go back restores artist -> discover -> discover fallback
    store.goBackFromEntityPage();
    expect(useMonolithStore.getState().activePage).toBe('artist');
    expect(useMonolithStore.getState().artistTarget?.name).toBe('Daft Punk');

    store.goBackFromEntityPage();
    expect(useMonolithStore.getState().activePage).toBe('discover');
    expect(useMonolithStore.getState().entityHistory).toHaveLength(0);

    // Push 25 navigations to verify 20-entry stack cap
    for (let i = 0; i < 25; i++) {
      useMonolithStore.getState().openAlbumPage(`ALB_${i}`);
    }
    expect(useMonolithStore.getState().entityHistory).toHaveLength(20);

    // Switching to library clears entityHistory
    useMonolithStore.getState().setActivePage('library');
    expect(useMonolithStore.getState().entityHistory).toHaveLength(0);
  });

  it('uiSlice validates edge visualizer settings, theme presets/codes, modals, and panel toggles', () => {
    const s = useMonolithStore.getState();

    s.toggleRightPanel('dsp');
    expect(useMonolithStore.getState().rightPanel).toBe('dsp');
    useMonolithStore.getState().toggleRightPanel('dsp');
    expect(useMonolithStore.getState().rightPanel).toBeNull();

    s.toggleSidebar();
    expect(useMonolithStore.getState().sidebarCollapsed).toBe(true);

    // Edge visualizer validation & clamping
    s.setEdgeColorMode('custom');
    s.setEdgeCustomColor('#FF00AA');
    expect(useMonolithStore.getState().edgeColorMode).toBe('custom');
    expect(useMonolithStore.getState().edgeCustomColor).toBe('#ff00aa');

    // Invalid hex color is ignored
    s.setEdgeCustomColor('not-a-color');
    expect(useMonolithStore.getState().edgeCustomColor).toBe('#ff00aa');

    s.setEdgeStyle('pulse' as unknown as 'aurora');
    expect(useMonolithStore.getState().edgeStyle).toBe('aurora');
    s.setEdgeStyle('bars');
    expect(useMonolithStore.getState().edgeStyle).toBe('bars');

    s.setEdgeThickness(9.5);
    expect(useMonolithStore.getState().edgeThickness).toBe(3);
    s.setEdgeThickness(0.1);
    expect(useMonolithStore.getState().edgeThickness).toBe(1);
    s.setEdgeThickness(Number.NaN);
    expect(useMonolithStore.getState().edgeThickness).toBe(1);

    // Theme config, presets, dynamic cover colors, and theme code import
    s.setThemeConfig({ accent: '#22d3ee', adaptiveCover: true });
    expect(useMonolithStore.getState().themeConfig.presetId).toBe('custom');

    s.setDynamicCoverColors({ accent: '#112233', accentSecondary: '#445566' });
    expect(useMonolithStore.getState().dynamicCoverColors?.accent).toBe('#112233');

    const preset = THEME_PRESETS[1] || THEME_PRESETS[0];
    s.applyThemePreset(preset.id);
    expect(useMonolithStore.getState().themeConfig.presetId).toBe(preset.id);
    expect(useMonolithStore.getState().dynamicCoverColors).toBeNull();

    const code = encodeThemeCode(useMonolithStore.getState().themeConfig);
    expect(s.importThemeFromCode(code)).toBe(true);
    expect(s.importThemeFromCode('invalid-code')).toBe(false);

    s.resetThemeToDefault();
    expect(useMonolithStore.getState().themeConfig.presetId).toBe(DEFAULT_THEME_CONFIG.presetId);

    // Guide & ShareCard modal helpers
    s.openGuideTopic('dsp');
    expect(useMonolithStore.getState().isGuideModalOpen).toBe(true);
    expect(useMonolithStore.getState().guideTopicId).toBe('dsp');
    s.setGuideModalOpen(false);
    expect(useMonolithStore.getState().guideTopicId).toBeNull();

    s.setShareCardModalOpen(true, ['Line 1', 'Line 2']);
    expect(useMonolithStore.getState().shareCardLinesSnapshot).toEqual(['Line 1', 'Line 2']);
    s.setShareCardModalOpen(false);
    expect(useMonolithStore.getState().shareCardLinesSnapshot).toBeNull();
  });

  it('librarySlice handles artist follow toggle deduping, audio quality, likes, and vault save/remove cleanup', async () => {
    const s = useMonolithStore.getState();

    // Audio quality sanitization
    s.setAudioQuality('saver');
    expect(useMonolithStore.getState().audioQuality).toBe('saver');
    s.setAudioQuality('unknown' as 'high');
    expect(useMonolithStore.getState().audioQuality).toBe('high');

    // Follow / unfollow artist case-insensitive dedupe
    expect(s.toggleFollowArtist({ name: '  ' })).toBe(false);
    expect(s.toggleFollowArtist({ id: 'a1', name: 'Kavinsky', source: 'youtube' })).toBe(true);
    expect(useMonolithStore.getState().followedArtists).toHaveLength(1);
    expect(useMonolithStore.getState().toggleFollowArtist({ name: 'kavinsky' })).toBe(false);
    expect(useMonolithStore.getState().followedArtists).toHaveLength(0);

    // Save online track to library + toggleLike + removeTrackFromVault
    const tr1 = makeTrack('yt-dQw4w9WgXcQ');
    const tr2 = makeTrack('yt-kXYiU_JCYtU');
    s.saveOnlineTrackToLibrary(tr1);
    s.saveOnlineTrackToLibrary(tr1); // idempotent
    expect(useMonolithStore.getState().library).toHaveLength(1);
    expect(useMonolithStore.getState().isOnlineTrackSaved(tr1.id)).toBe(true);

    useMonolithStore.setState({
      queue: [tr1, tr2],
      queueIndex: 0,
      currentTrack: tr1,
      isPlaying: true,
    });

    useMonolithStore.getState().toggleLike(tr1.id, tr1);
    expect(useMonolithStore.getState().likedIds[tr1.id]).toBe(true);

    await useMonolithStore.getState().removeTrackFromVault(tr1.id);
    const afterRemove = useMonolithStore.getState();
    expect(afterRemove.library).toHaveLength(0);
    expect(afterRemove.likedIds[tr1.id]).toBeUndefined();
    expect(afterRemove.currentTrack).toBeNull();
    expect(afterRemove.isPlaying).toBe(false);
    expect(afterRemove.queue.map((t) => t.id)).toEqual([tr2.id]);
    expect(mockAudioEngine.stop).toHaveBeenCalled();
  });

  it('socialSlice enforces guest auth gating, friend UID dedupe/self-guard, handoff dismiss, and invite code normalization', () => {
    const s = useMonolithStore.getState();

    // Guest clicking Friends opens AuthModal instead of FriendsModal
    s.setFriendsModalOpen(true);
    expect(useMonolithStore.getState().isFriendsModalOpen).toBe(false);
    expect(useMonolithStore.getState().isAuthModalOpen).toBe(true);
    expect(useMonolithStore.getState().authPromptReason).toBeTruthy();

    s.setAuthModalOpen(false);
    expect(useMonolithStore.getState().authPromptReason).toBeNull();

    // Guest opening friend profile triggers AuthModal
    s.openFriendProfile('friend-uid-1');
    expect(useMonolithStore.getState().isAuthModalOpen).toBe(true);
    expect(useMonolithStore.getState().isFriendsModalOpen).toBe(false);

    // Authenticated user can open FriendsModal & manage friend UIDs safely
    useMonolithStore.setState({
      authUser: {
        uid: 'me-uid',
        email: 'me@echolith.test',
        displayName: 'Listener',
        photoURL: null,
      },
      isAuthModalOpen: false,
    });

    useMonolithStore.getState().addFriendUid('me-uid'); // self blocked
    useMonolithStore.getState().addFriendUid('   '); // blank blocked
    useMonolithStore.getState().addFriendUid('friend-1');
    useMonolithStore.getState().addFriendUid('friend-1'); // duplicate blocked
    useMonolithStore.getState().addFriendUid('friend-2');
    expect(useMonolithStore.getState().friendUids).toEqual(['friend-2', 'friend-1']);

    useMonolithStore.getState().openFriendProfile('friend-1');
    expect(useMonolithStore.getState().isFriendsModalOpen).toBe(true);
    expect(useMonolithStore.getState().activeFriendUid).toBe('friend-1');

    useMonolithStore.getState().removeFriendUid('friend-1');
    expect(useMonolithStore.getState().friendUids).toEqual(['friend-2']);
    expect(useMonolithStore.getState().activeFriendUid).toBeNull();

    // Supporter tier normalization, handoff dismissal, invite code uppercase
    useMonolithStore.getState().setSupporterTier('founder');
    expect(useMonolithStore.getState().supporterTier).toBe('founder');
    useMonolithStore.getState().setPendingInviteCodeState('  mnl-ab12  ');
    expect(useMonolithStore.getState().pendingInviteCode).toBe('MNL-AB12');

    useMonolithStore.setState({
      handoffCandidate: {
        deviceId: 'dev-2',
        deviceLabel: 'iPhone',
        updatedAt: 1_700_000_000_000,
        positionSec: 42,
        queueSnapshot: [],
        queueIndex: 0,
        track: {
          id: 'yt-dQw4w9WgXcQ',
          title: 'Track',
          artist: 'Artist',
          album: 'Album',
          genre: 'Electronic',
          bpm: 120,
          duration: 200,
          mood: { x: 0, y: 0 },
          tags: ['youtube'],
          coverSeed: 1,
        },
      },
    });
    useMonolithStore.getState().dismissHandoff();
    expect(useMonolithStore.getState().handoffCandidate).toBeNull();
    expect(useMonolithStore.getState().handoffDismissedAt).toBe(1_700_000_000_000);
  });
});
