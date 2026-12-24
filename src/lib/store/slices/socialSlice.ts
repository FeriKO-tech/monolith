// ECHOLITH - Auth, Cloud Handoff, Friends, Support, Stream Node, Share Params & Jam Slice
import { redeemInviteWithNode, setPendingInviteCode } from '../../accessClient';
import audioEngine from '../../audioEngine';
import type { HandoffTrackSnapshot } from '../../cloudSync';
import { getHealthyAudiusHost } from '../../directProviders';
import {
  formatFirestoreSocialError,
  getDisplayNameForUser,
  hydrateSocialTrack,
} from '../../firestoreSocialUtils';
import { t } from '../../i18n/core';
import {
  clearLastActiveJamRoomIdSync,
  ensureFirebaseAuthWired,
  getLastActiveJamRoomIdSync,
  loadCollabPlaylistsModule,
  loadJamEngineModule,
  loadShareUtilsModule,
  scheduleCloudSyncLazy as scheduleCloudSync,
  stopJamRoomListenersLazy,
} from '../cloudBridge';
import { saveFriendUidsToStorage, saveSettingsToStorage } from '../../storage';
import {
  awaitStreamNodeResolution,
  isLocalOrigin,
  resolveApiUrl,
} from '../../streamNode';
import { normalizeSupporterTier, type PublicSupportConfig } from '../../supportTypes';
import { extractYtVideoId } from '../../tasteEngine';
import { generateSyntheticWaveform } from '../../waveformUtils';
import type {
  MonolithSliceCreator,
  MoodTag,
  SocialSlice,
  TrackItem,
} from '../types';
import {
  hydrateTrackWithCachedBpm,
  isNodeBackedStreamTrack,
  PENDING_COLLAB_SESSION_KEY,
  PENDING_JAM_SESSION_KEY,
  readPendingSessionKey,
  stripUrlQueryParams,
  writePendingSessionKey,
} from '../helpers';
import {
  applyJamAutoSeekIfAllowed,
  applyRemoteJamRoomUpdate,
  computeJamTargetPositionSec,
  resyncActiveJamOnForeground,
  storeRuntime,
} from '../shared';

export const createSocialSlice: MonolithSliceCreator<SocialSlice> = (set, get) => ({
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
  cloudSyncStatus: 'idle',
  authRestrictedError: null,
  authPromptReason: null,
  isAuthModalOpen: false,
  isFeedbackModalOpen: false,
  isScrobbleModalOpen: false,
  connectDevices: [],
  remoteTargetDeviceId: null,
  pendingInviteCode: null,
  streamNodeStatus: 'local',
  streamNodeUrl: '',
  firestoreNodeUrl: '',
  customNodeUrl: '',
  isNodeModalOpen: false,
  isJamModalOpen: false,
  jamRoom: null,
  jamError: null,
  jamAutoplayBlocked: false,
  pendingJamRoomId: null,
  rejoinableJamRoom: null,

  setShareActivityPublicly: (enabled) => {
    set({ shareActivityPublicly: Boolean(enabled) });
    saveSettingsToStorage({ shareActivityPublicly: Boolean(enabled) });
    scheduleCloudSync();
  },

  addFriendUid: (uid) => {
    const clean = uid.trim();
    if (!clean || clean === get().authUser?.uid) return;
    const current = get().friendUids;
    if (current.includes(clean)) return;
    const next = [clean, ...current].slice(0, 100);
    set({ friendUids: next });
    saveFriendUidsToStorage(next);
    scheduleCloudSync();
  },

  removeFriendUid: (uid) => {
    const clean = uid.trim();
    const next = get().friendUids.filter((id) => id !== clean);
    set({
      friendUids: next,
      ...(get().activeFriendUid === clean ? { activeFriendUid: null } : {}),
    });
    saveFriendUidsToStorage(next);
    scheduleCloudSync();
  },

  setIncomingFriendRequests: (requests) => set({ incomingFriendRequests: requests }),

  setPendingFriendCode: (code) => set({ pendingFriendCode: code }),

  setFriendsModalOpen: (open) => {
    if (open) {
      ensureFirebaseAuthWired();
    }
    if (open && !get().authUser) {
      get().promptAuthForAction(t(get().locale, 'auth.guestPromptSocial'));
      return;
    }
    set({
      isFriendsModalOpen: open,
      ...(!open ? { activeFriendUid: null } : {}),
    });
  },

  openFriendProfile: (uid) => {
    ensureFirebaseAuthWired();
    if (!get().authUser) {
      get().promptAuthForAction(t(get().locale, 'auth.guestPromptSocial'));
      return;
    }
    set({
      activeFriendUid: uid,
      isFriendsModalOpen: true,
    });
  },

  setSupportModalOpen: (open) => {
    set({ isSupportModalOpen: open });
    if (open) {
      void get().loadSupportConfig();
    }
  },

  setSupporterTier: (tier) => {
    set({ supporterTier: normalizeSupporterTier(tier) });
  },

  loadSupportConfig: async () => {
    if (typeof window === 'undefined') return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    try {
      const node = await awaitStreamNodeResolution(4500);
      const canCallNode =
        isLocalOrigin() || (node.status === 'online' && Boolean(node.activeUrl));
      if (!canCallNode) return;

      const email = get().authUser?.email?.trim().toLowerCase() || '';
      const qs = email ? `?email=${encodeURIComponent(email)}` : '';
      const res = await fetch(resolveApiUrl(`/api/support/config${qs}`), {
        method: 'GET',
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = (await res.json()) as PublicSupportConfig;
      if (data && typeof data === 'object') {
        set({
          supportConfig: data,
          ...(email && data.myTier
            ? { supporterTier: normalizeSupporterTier(data.myTier) }
            : {}),
        });
      }
    } catch {
      // Non-fatal when offline or node unreachable
    }
  },

  resumeFromHandoff: async () => {
    const candidate = get().handoffCandidate;
    if (!candidate?.track?.id) return;

    const hydrateSnap = (s: HandoffTrackSnapshot): TrackItem =>
      hydrateTrackWithCachedBpm({
        ...s,
        tags: (s.tags || ['stream']) as MoodTag[],
        waveform: generateSyntheticWaveform(s.id, 100),
      });

    const targetTrack = hydrateSnap(candidate.track);
    const hydratedQueue =
      candidate.queueSnapshot && candidate.queueSnapshot.length > 0
        ? candidate.queueSnapshot.map(hydrateSnap)
        : [targetTrack];
    const safeIdx = Math.max(
      0,
      Math.min(hydratedQueue.length - 1, candidate.queueIndex ?? 0)
    );

    set({
      handoffCandidate: null,
      handoffDismissedAt: candidate.updatedAt,
    });

    await get().playTrack(targetTrack, safeIdx, hydratedQueue);

    const seekPos = Number(candidate.positionSec || 0);
    if (seekPos > 1) {
      const el = audioEngine.activeAudioElement;
      if (el && el.readyState < 1) {
        const applyDelayedSeek = () => {
          audioEngine.seek(seekPos, targetTrack.buffer);
          get().setCurrentTime(seekPos);
        };
        el.addEventListener('loadedmetadata', applyDelayedSeek, { once: true });
      } else {
        audioEngine.seek(seekPos, targetTrack.buffer);
        get().setCurrentTime(seekPos);
      }
    }
  },

  dismissHandoff: () => {
    const candidate = get().handoffCandidate;
    set({
      handoffCandidate: null,
      handoffDismissedAt: candidate?.updatedAt || Date.now(),
    });
  },

  setAuthModalOpen: (open) => {
    if (open) {
      ensureFirebaseAuthWired();
    }
    set({
      isAuthModalOpen: open,
      ...(!open ? { authPromptReason: null } : {}),
    });
  },

  promptAuthForAction: (reason) => {
    ensureFirebaseAuthWired();
    set({
      authPromptReason: reason || t(get().locale, 'auth.guestPromptDefault'),
      isAuthModalOpen: true,
    });
  },

  setFeedbackModalOpen: (open) => set({ isFeedbackModalOpen: open }),
  setScrobbleModalOpen: (open) => set({ isScrobbleModalOpen: open }),
  setConnectDevices: (devices) => set({ connectDevices: devices }),
  setRemoteTargetDeviceId: (deviceId) => set({ remoteTargetDeviceId: deviceId }),
  setAuthRestrictedError: (err) => set({ authRestrictedError: err }),

  setPendingInviteCodeState: (code) => {
    const clean = code ? code.trim().toUpperCase() : null;
    setPendingInviteCode(clean);
    set({ pendingInviteCode: clean || null });
  },

  setNodeModalOpen: (open) => set({ isNodeModalOpen: open }),

  handleUrlShareParams: async () => {
    if (typeof window === 'undefined') return;
    const search = window.location.search;
    const hash = window.location.hash;
    const params = new URLSearchParams(search);
    const sharedTrackParam = params.get('track')?.trim();
    const sharedPlaylistParam = params.get('playlist')?.trim();
    const jamParam = params.get('jam')?.trim();
    const collabParam = params.get('collab')?.trim();
    const inviteParam = params.get('invite')?.trim();
    const hasHashShare = hash.includes('share=');

    const sessionJamFallback = !jamParam ? readPendingSessionKey(PENDING_JAM_SESSION_KEY) : null;
    const sessionCollabFallback = !collabParam
      ? readPendingSessionKey(PENDING_COLLAB_SESSION_KEY)
      : null;

    if (
      !sharedTrackParam &&
      !sharedPlaylistParam &&
      !jamParam &&
      !collabParam &&
      !inviteParam &&
      !hasHashShare &&
      !sessionJamFallback &&
      !sessionCollabFallback
    ) {
      return;
    }

    if (
      sharedTrackParam ||
      sharedPlaylistParam ||
      jamParam ||
      collabParam ||
      hasHashShare ||
      sessionJamFallback ||
      sessionCollabFallback
    ) {
      storeRuntime.hasDirectShareLaunchParam = true;
    }

    if (inviteParam) {
      ensureFirebaseAuthWired();
      const normalizedCode = inviteParam.toUpperCase();
      set({ pendingInviteCode: normalizedCode, authRestrictedError: null });
      const signedEmail = get().authUser?.email;
      if (signedEmail) {
        setPendingInviteCode(normalizedCode);
        const res = await redeemInviteWithNode(normalizedCode, signedEmail);
        if (res.ok) {
          setPendingInviteCode(null);
          set({ pendingInviteCode: null });
        }
      } else {
        set({ isAuthModalOpen: true });
        setPendingInviteCode(normalizedCode);
      }
      if (
        !jamParam &&
        !sessionJamFallback &&
        !collabParam &&
        !sessionCollabFallback &&
        !sharedPlaylistParam &&
        !sharedTrackParam &&
        !hasHashShare
      ) {
        return;
      }
    }

    const effectiveJamRaw = jamParam || sessionJamFallback;
    if (effectiveJamRaw) {
      ensureFirebaseAuthWired();
      const jam = await loadJamEngineModule();
      const normalizedJam = jam.normalizeJamRoomCode(effectiveJamRaw) || effectiveJamRaw;
      writePendingSessionKey(PENDING_JAM_SESSION_KEY, normalizedJam);
      set({
        pendingJamRoomId: normalizedJam,
        jamError: null,
        isJamModalOpen: true,
      });
      if (jamParam) {
        stripUrlQueryParams(['jam']);
      }
      if (get().authUser) {
        await get().joinJamRoom(normalizedJam);
      }
      return;
    }

    const effectiveCollabId = collabParam || sessionCollabFallback;
    if (effectiveCollabId) {
      ensureFirebaseAuthWired();
      writePendingSessionKey(PENDING_COLLAB_SESSION_KEY, effectiveCollabId);
      set({ activePage: 'playlists', pendingCollabId: effectiveCollabId, collabError: null });
      if (collabParam) {
        stripUrlQueryParams(['collab']);
      }
      try {
        const collab = await loadCollabPlaylistsModule();
        const preview = await collab.fetchCollabPlaylistPreview(effectiveCollabId);
        if (preview) {
          set({ incomingCollabPlaylist: preview });
          const signedUid = get().authUser?.uid;
          if (signedUid && preview.memberUids.includes(signedUid)) {
            const linkedPl = get().playlists.find((p) => p.collabPlaylistId === preview.id);
            const openId = linkedPl?.id || preview.id;
            try {
              window.sessionStorage.setItem('monolith_open_playlist_id', openId);
            } catch {}
            window.dispatchEvent(new CustomEvent('monolith-open-playlist', { detail: openId }));
          }
        } else if (get().authUser) {
          writePendingSessionKey(PENDING_COLLAB_SESSION_KEY, null);
          set({
            pendingCollabId: null,
            collabError: 'Collaborative playlist not found or sharing was closed.',
          });
        }
      } catch (err) {
        if (get().authUser) {
          set({ collabError: formatFirestoreSocialError(err, 'Collaborative Playlists') });
        }
      }
      return;
    }

    if (sharedPlaylistParam || hasHashShare) {
      ensureFirebaseAuthWired();
      const shareUtils = await loadShareUtilsModule();
      const snapshot = await shareUtils.loadSharedPlaylistFromParams(search, hash);
      if (snapshot && snapshot.tracks.length > 0) {
        set({ incomingSharedPlaylist: snapshot, activePage: 'playlists' });
      }
      stripUrlQueryParams(['playlist'], hasHashShare);
      return;
    }

    if (sharedTrackParam) {
      const cleanParam = sharedTrackParam;
      const sharedTitle = params.get('title')?.trim();
      const sharedArtist = params.get('artist')?.trim();
      const ytVid = extractYtVideoId(cleanParam);
      const canonicalYtId = ytVid ? `yt-${ytVid}` : null;

      const inVault =
        get().library.find(
          (tr) => tr.id === cleanParam || (canonicalYtId ? tr.id === canonicalYtId : false)
        ) ||
        get()
          .playlists.flatMap((p) => p.tracks)
          .find(
            (tr) => tr.id === cleanParam || (canonicalYtId ? tr.id === canonicalYtId : false)
          );

      if (inVault) {
        if (
          !isLocalOrigin() &&
          isNodeBackedStreamTrack(inVault) &&
          typeof navigator !== 'undefined' &&
          navigator.onLine
        ) {
          await awaitStreamNodeResolution(3500);
        }
        stripUrlQueryParams(['track', 'title', 'artist']);
        await get().playTrack(inVault);
        return;
      }

      if (/^sc-\d{4,16}$/.test(cleanParam)) {
        const rawScId = cleanParam.slice(3);
        const scTrack: TrackItem = {
          id: cleanParam,
          title: sharedTitle || `SoundCloud Track (${rawScId})`,
          artist: sharedArtist || 'SoundCloud',
          album: 'SoundCloud',
          genre: 'SoundCloud',
          bpm: 0,
          duration: 0,
          mood: { x: 0.4, y: 0.4 },
          tags: ['chill'],
          coverSeed: rawScId.split('').reduce((a, c) => a + c.charCodeAt(0), 0),
          waveform: generateSyntheticWaveform(cleanParam, 100),
          streamUrl: `/api/music/stream?provider=soundcloud&id=${encodeURIComponent(rawScId)}`,
          source: 'soundcloud',
          bitrate: '128-256 kbps SC',
          sampleRate: '44.1 kHz',
        };
        set({ currentTrack: scTrack, queue: [scTrack], queueIndex: 0 });
        if (!isLocalOrigin() && typeof navigator !== 'undefined' && navigator.onLine) {
          await awaitStreamNodeResolution(3500);
        }
        stripUrlQueryParams(['track', 'title', 'artist']);
        void get().playTrack(scTrack);
        return;
      }

      if (ytVid) {
        const trackId = `yt-${ytVid}`;
        const resolvedTrack: TrackItem = {
          id: trackId,
          title: sharedTitle || `YouTube Stream (${ytVid})`,
          artist: sharedArtist || 'Shared Track',
          album: '',
          genre: 'YouTube',
          bpm: 0,
          duration: 0,
          mood: { x: 0.5, y: 0.5 },
          tags: ['energetic'],
          coverSeed: ytVid.split('').reduce((a, c) => a + c.charCodeAt(0), 0),
          coverUrl: `https://i.ytimg.com/vi/${ytVid}/hqdefault.jpg`,
          coverFallbacks: [`https://i.ytimg.com/vi/${ytVid}/mqdefault.jpg`],
          waveform: generateSyntheticWaveform(trackId, 100),
          streamUrl: `/api/music/stream?provider=youtube&id=${ytVid}`,
          source: 'youtube',
          bitrate: '160 kbps OPUS',
          sampleRate: '48.0 kHz',
        };

        // Ensure currentTrack is immediately visible in DockPlayer while stream node resolves
        set({ currentTrack: resolvedTrack, queue: [resolvedTrack], queueIndex: 0 });
        if (!isLocalOrigin() && typeof navigator !== 'undefined' && navigator.onLine) {
          await awaitStreamNodeResolution(3500);
        }
        stripUrlQueryParams(['track', 'title', 'artist']);
        void get().playTrack(resolvedTrack);

        // Enrich shared track metadata async if query didn't specify title
        if (!sharedTitle && (isLocalOrigin() || get().streamNodeStatus !== 'offline')) {
          fetch(
            resolveApiUrl(`/api/music/search?q=${encodeURIComponent(ytVid)}&provider=youtube`)
          )
            .then((r) => r.json())
            .then((data) => {
              const hit = Array.isArray(data?.tracks)
                ? data.tracks.find((tr: TrackItem) => tr.id === trackId) || data.tracks[0]
                : null;
              if (hit && get().currentTrack?.id === trackId) {
                set({ currentTrack: { ...resolvedTrack, ...hit, id: trackId } });
              }
            })
            .catch(() => {});
        }
        return;
      }

      if (cleanParam.startsWith('audius-')) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          stripUrlQueryParams(['track', 'title', 'artist']);
          return;
        }
        const rawAudiusId = cleanParam.replace(/^audius-/, '');
        try {
          const host = await getHealthyAudiusHost();
          const res = await fetch(`${host}/v1/tracks/${encodeURIComponent(rawAudiusId)}`);
          const json = await res.json();
          const audiusItem = json?.data;
          if (audiusItem?.id) {
            const trackObj: TrackItem = {
              id: `audius-${audiusItem.id}`,
              title: audiusItem.title || sharedTitle || 'Audius Track',
              artist: audiusItem.user?.name || sharedArtist || 'Audius Artist',
              album: 'Audius Decentralized',
              genre: audiusItem.genre || 'Electronic',
              bpm: Number(audiusItem.bpm) > 0 ? Math.round(Number(audiusItem.bpm)) : 0,
              duration:
                Number(audiusItem.duration) > 0 ? Math.round(Number(audiusItem.duration)) : 0,
              mood: { x: 0.5, y: 0.5 },
              tags: ['energetic'],
              coverSeed: 42,
              coverUrl: audiusItem.artwork?.['480x480'] || audiusItem.artwork?.['150x150'],
              waveform: generateSyntheticWaveform(`audius-${audiusItem.id}`, 100),
              streamUrl: `${host}/v1/tracks/${audiusItem.id}/stream`,
              source: 'audius',
              bitrate: '320 kbps MP3',
              sampleRate: '48.0 kHz',
            };
            stripUrlQueryParams(['track', 'title', 'artist']);
            void get().playTrack(trackObj);
            return;
          }
        } catch {}
        stripUrlQueryParams(['track', 'title', 'artist']);
      }
    }
  },

  setJamModalOpen: (open) => {
    if (open) {
      ensureFirebaseAuthWired();
    }
    if (open && !get().authUser) {
      get().promptAuthForAction(t(get().locale, 'auth.guestPromptJam'));
      return;
    }
    set({ isJamModalOpen: open });
  },

  clearJamError: () => set({ jamError: null }),

  clearPendingJamRoom: () => {
    writePendingSessionKey(PENDING_JAM_SESSION_KEY, null);
    set({ pendingJamRoomId: null });
  },

  dismissRejoinJam: () => {
    clearLastActiveJamRoomIdSync();
    set({ rejoinableJamRoom: null });
  },

  rejoinLastJamRoom: async () => {
    const info = get().rejoinableJamRoom;
    const roomId = info?.roomId || getLastActiveJamRoomIdSync();
    if (!roomId) {
      set({ rejoinableJamRoom: null });
      return;
    }
    set({ rejoinableJamRoom: null });
    await get().joinJamRoom(roomId);
  },

  startJamSession: async () => {
    ensureFirebaseAuthWired();
    const { authUser, currentTrack, isPlaying, currentTime, queue } = get();
    if (!authUser) {
      const msg = t(get().locale, 'auth.guestPromptJam');
      set({
        isAuthModalOpen: true,
        authPromptReason: msg,
        jamError: msg,
      });
      return;
    }

    set({ jamError: null });
    try {
      const jam = await loadJamEngineModule();
      const room = await jam.createJamRoomSession({
        host: {
          uid: authUser.uid,
          name: getDisplayNameForUser(authUser),
          ...(authUser.photoURL ? { photoURL: authUser.photoURL } : {}),
          supporterTier: get().supporterTier,
        },
        currentTrack,
        isPlaying,
        positionSec: currentTime,
        queue,
        allowGuestControl: false,
        onRoomUpdate: (updatedRoom, closedMsg) => {
          void applyRemoteJamRoomUpdate(updatedRoom, closedMsg);
        },
        onError: (errMsg) => set({ jamError: errMsg }),
        onResumeFromBackground: () => {
          resyncActiveJamOnForeground();
        },
      });
      jam.saveLastActiveJamRoomId(room.roomId);
      set({ jamRoom: room, jamError: null, pendingJamRoomId: null, rejoinableJamRoom: null });
    } catch (err) {
      set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
    }
  },

  joinJamRoom: async (roomCode) => {
    ensureFirebaseAuthWired();
    const jam = await loadJamEngineModule();
    const normalizedCode = jam.normalizeJamRoomCode(roomCode) || roomCode.trim();
    const { authUser } = get();
    if (!authUser) {
      const msg = t(get().locale, 'auth.guestPromptJam');
      writePendingSessionKey(PENDING_JAM_SESSION_KEY, normalizedCode);
      set({
        pendingJamRoomId: normalizedCode,
        isJamModalOpen: true,
        isAuthModalOpen: true,
        authPromptReason: msg,
        jamError: msg,
      });
      return;
    }

    set({ jamError: null, isJamModalOpen: true });
    try {
      const room = await jam.joinJamRoomSession({
        roomCode: normalizedCode,
        participant: {
          uid: authUser.uid,
          name: getDisplayNameForUser(authUser),
          ...(authUser.photoURL ? { photoURL: authUser.photoURL } : {}),
          supporterTier: get().supporterTier,
        },
        onRoomUpdate: (updatedRoom, closedMsg) => {
          void applyRemoteJamRoomUpdate(updatedRoom, closedMsg);
        },
        onError: (errMsg) => set({ jamError: errMsg }),
        onResumeFromBackground: () => {
          resyncActiveJamOnForeground();
        },
      });
      writePendingSessionKey(PENDING_JAM_SESSION_KEY, null);
      jam.saveLastActiveJamRoomId(room.roomId);
      set({ jamRoom: room, pendingJamRoomId: null, rejoinableJamRoom: null });
      await applyRemoteJamRoomUpdate(room);
    } catch (err) {
      writePendingSessionKey(PENDING_JAM_SESSION_KEY, null);
      set({
        pendingJamRoomId: null,
        isJamModalOpen: true,
        jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam'),
      });
    }
  },

  leaveJamRoom: async () => {
    const { jamRoom, authUser } = get();
    clearLastActiveJamRoomIdSync();
    writePendingSessionKey(PENDING_JAM_SESSION_KEY, null);
    if (jamRoom && authUser) {
      const jam = await loadJamEngineModule();
      await jam.leaveJamRoomSession(jamRoom.roomId, authUser.uid);
    } else {
      stopJamRoomListenersLazy();
    }
    set({
      jamRoom: null,
      jamError: null,
      jamAutoplayBlocked: false,
      pendingJamRoomId: null,
      rejoinableJamRoom: null,
    });
  },

  endJamSession: async () => {
    const { jamRoom, authUser } = get();
    if (!jamRoom || !authUser || jamRoom.hostUid !== authUser.uid) return;
    try {
      clearLastActiveJamRoomIdSync();
      const jam = await loadJamEngineModule();
      await jam.endJamRoomSession(jamRoom.roomId);
      set({
        jamRoom: null,
        jamError: null,
        jamAutoplayBlocked: false,
        rejoinableJamRoom: null,
      });
    } catch (err) {
      set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
    }
  },

  toggleJamAllowGuestControl: async () => {
    const { jamRoom, authUser } = get();
    if (!jamRoom || !authUser || jamRoom.hostUid !== authUser.uid) return;
    try {
      const nextVal = !jamRoom.allowGuestControl;
      const jam = await loadJamEngineModule();
      await jam.pushJamPlaybackState(jamRoom.roomId, { allowGuestControl: nextVal });
    } catch (err) {
      set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
    }
  },

  addTrackToJam: async (track) => {
    const { jamRoom, authUser } = get();
    if (!jamRoom || !authUser) return false;
    try {
      const jam = await loadJamEngineModule();
      await jam.appendTrackToJamRoom(jamRoom.roomId, jamRoom.queue, track, {
        uid: authUser.uid,
        name: getDisplayNameForUser(authUser),
      });
      set({ jamError: null });
      return true;
    } catch (err) {
      set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
      return false;
    }
  },

  removeTrackFromJam: async (index) => {
    const { jamRoom, authUser } = get();
    if (!jamRoom || !authUser) return;
    if (index < 0 || index >= jamRoom.queue.length) return;
    const isHost = jamRoom.hostUid === authUser.uid;
    if (!isHost && !jamRoom.allowGuestControl) return;
    try {
      const jam = await loadJamEngineModule();
      await jam.removeTrackFromJamRoom(jamRoom.roomId, jamRoom.queue, index);
    } catch (err) {
      set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
    }
  },

  sendJamChat: async (text) => {
    const { jamRoom, authUser } = get();
    if (!jamRoom || !authUser) return false;
    try {
      const jam = await loadJamEngineModule();
      return await jam.sendJamChatMessage(
        jamRoom.roomId,
        jamRoom.messages,
        {
          uid: authUser.uid,
          name: getDisplayNameForUser(authUser),
        },
        text
      );
    } catch (err) {
      set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
      return false;
    }
  },

  sendJamEmojiReaction: async (emoji) => {
    const { jamRoom, authUser } = get();
    if (!jamRoom || !authUser) return false;
    try {
      const jam = await loadJamEngineModule();
      return await jam.sendJamReaction(
        jamRoom.roomId,
        {
          uid: authUser.uid,
          name: getDisplayNameForUser(authUser),
        },
        emoji
      );
    } catch (err) {
      set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
      return false;
    }
  },

  voteSkipJamTrack: async () => {
    const { jamRoom, authUser } = get();
    if (!jamRoom || !authUser || !jamRoom.currentTrack?.id) {
      return { voted: false, skipped: false };
    }
    try {
      const jam = await loadJamEngineModule();
      const res = await jam.voteSkipInJamRoom(
        jamRoom.roomId,
        jamRoom.currentTrack.id,
        authUser.uid
      );
      return { voted: res.voted, skipped: res.skipped };
    } catch (err) {
      set({ jamError: formatFirestoreSocialError(err, 'ECHOLITH Jam') });
      return { voted: false, skipped: false };
    }
  },

  tapToSyncJamAudio: async () => {
    const { jamRoom, currentTrack } = get();
    if (!jamRoom) return;
    set({ jamAutoplayBlocked: false });

    if (!audioEngine.isInitialized) {
      await audioEngine.init();
    }

    const targetSec = computeJamTargetPositionSec(jamRoom, currentTrack?.duration || 0);

    storeRuntime.isApplyingRemoteJamUpdate = true;
    try {
      if (
        jamRoom.currentTrack &&
        (!currentTrack || currentTrack.id !== jamRoom.currentTrack.id)
      ) {
        const trackObj = hydrateSocialTrack(jamRoom.currentTrack);
        const jamQueue = (jamRoom.queue || []).map(hydrateSocialTrack);
        const matchIdx = jamQueue.findIndex((tr) => tr.id === trackObj.id);
        const syncQueue = matchIdx >= 0 ? jamQueue : [trackObj, ...jamQueue];
        await get().playTrack(trackObj, matchIdx >= 0 ? matchIdx : 0, syncQueue);
      } else {
        await audioEngine.resume(currentTrack?.buffer, targetSec);
        if (jamRoom.isPlaying) {
          set({ isPlaying: true });
        }
      }

      if (targetSec > 0.5) {
        applyJamAutoSeekIfAllowed(targetSec, get().currentTrack?.buffer, true);
      }
      if (!jamRoom.isPlaying) {
        audioEngine.pause();
        set({ isPlaying: false });
      }
    } finally {
      storeRuntime.isApplyingRemoteJamUpdate = false;
    }
  },
});
