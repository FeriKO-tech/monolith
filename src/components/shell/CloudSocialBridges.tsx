'use client';

import React, { useEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useMonolithStore, TrackItem, buildForYouPayloadFromStore } from '@/lib/store';
import audioEngine from '@/lib/audioEngine';
import { PENDING_FRIEND_CODE_STORAGE_KEY, parseFriendCodeParam } from '@/lib/friendDeepLink';
import { t as translateKey } from '@/lib/i18n/core';
import type { RemoteDeviceCommand } from '@/lib/remoteConnect';
import { extractDominantCoverColors } from '@/lib/themeEngine';

export const CloudSocialBridges: React.FC = React.memo(() => {
  const {
    authUser,
    isOnline,
    shareActivityPublicly,
    currentTrackId,
    isPlaying,
    playlistsCount,
    supporterTier,
    adaptiveCover,
    currentCoverUrl,
    setDynamicCoverColors,
    openFriendProfile,
  } = useMonolithStore(
    useShallow((s) => ({
      authUser: s.authUser,
      isOnline: s.isOnline,
      shareActivityPublicly: s.shareActivityPublicly,
      currentTrackId: s.currentTrack?.id ?? null,
      isPlaying: s.isPlaying,
      playlistsCount: s.playlists.length,
      supporterTier: s.supporterTier,
      adaptiveCover: s.themeConfig.adaptiveCover,
      currentCoverUrl: s.currentTrack?.coverUrl,
      setDynamicCoverColors: s.setDynamicCoverColors,
      openFriendProfile: s.openFriendProfile,
    }))
  );

  const syncedOutgoingFriendReqsRef = useRef<Set<string>>(new Set());

  // Deep-link ?profile=<uid> handler (works across web, mobile, and desktop)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const profileUid = params.get('profile')?.trim();
    if (profileUid && profileUid.length > 4) {
      openFriendProfile(profileUid);
      params.delete('profile');
      const nextUrl = `${window.location.pathname}${
        params.toString() ? `?${params.toString()}` : ''
      }${window.location.hash}`;
      window.history.replaceState(window.history.state, '', nextUrl);
    }
  }, [openFriendProfile]);

  // Mutual friend requests: consume queued /?friend= deep-link & subscribe while authenticated
  useEffect(() => {
    const uid = authUser?.uid;
    if (!uid) {
      syncedOutgoingFriendReqsRef.current.clear();
      useMonolithStore.getState().setIncomingFriendRequests([]);
      return;
    }

    if (typeof window !== 'undefined') {
      try {
        const queued = parseFriendCodeParam(
          window.sessionStorage.getItem(PENDING_FRIEND_CODE_STORAGE_KEY)
        );
        if (queued) {
          window.sessionStorage.removeItem(PENDING_FRIEND_CODE_STORAGE_KEY);
          const st = useMonolithStore.getState();
          st.setPendingFriendCode(queued);
          st.setFriendsModalOpen(true);
        }
      } catch {}
    }

    if (!isOnline) return;

    let cancelled = false;
    let unsubIncoming: (() => void) | null = null;
    let unsubOutgoing: (() => void) | null = null;

    void import('@/lib/socialProfiles').then((sp) => {
      if (cancelled) return;
      unsubIncoming = sp.subscribeIncomingFriendRequests(uid, (requests) => {
        useMonolithStore.getState().setIncomingFriendRequests(requests);
      });
      unsubOutgoing = sp.subscribeAcceptedOutgoingFriendRequests(uid, (requests) => {
        const st = useMonolithStore.getState();
        for (const req of requests) {
          if (syncedOutgoingFriendReqsRef.current.has(req.id)) continue;
          syncedOutgoingFriendReqsRef.current.add(req.id);
          const alreadyAdded = st.friendUids.includes(req.toUid);
          st.addFriendUid(req.toUid);
          if (!alreadyAdded) {
            st.showPlaylistToast(
              translateKey(st.locale, 'friends.outgoingAcceptedToast', {
                code: req.toCode || req.toUid.slice(0, 8),
              })
            );
          }
          void sp.markFriendRequestSynced(req.id);
        }
      });
    });

    return () => {
      cancelled = true;
      unsubIncoming?.();
      unsubOutgoing?.();
    };
  }, [authUser?.uid, isOnline]);

  // ECHOLITH Connect: Cross-device presence heartbeat & incoming remote command listener
  useEffect(() => {
    const uid = authUser?.uid;
    if (!uid || !isOnline) {
      if (!uid) {
        useMonolithStore.getState().setConnectDevices([]);
        useMonolithStore.getState().setRemoteTargetDeviceId(null);
      }
      return;
    }

    let cancelled = false;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    let commandPresenceTimer: ReturnType<typeof setTimeout> | null = null;
    let unsubDevices: (() => void) | null = null;
    let unsubCommands: (() => void) | null = null;

    void import('@/lib/remoteConnect').then((rc) => {
      if (cancelled) return;
      const pushPresence = () => {
        const s = useMonolithStore.getState();
        const ct = s.currentTrack;
        void rc.publishDevicePresence(uid, {
          track: ct
            ? {
                id: ct.id,
                title: ct.title,
                artist: ct.artist,
                album: ct.album,
                duration: ct.duration,
                coverUrl: ct.coverUrl,
                coverSeed: String(ct.coverSeed ?? ''),
                source: ct.source,
                streamUrl: ct.streamUrl,
              }
            : null,
          isPlaying: s.isPlaying,
          currentTime: audioEngine.isPlaying ? audioEngine.getCurrentTime() : s.currentTime,
          volume: s.isMuted ? 0 : s.volume,
        });
      };

      pushPresence();
      heartbeat = setInterval(pushPresence, 20_000);

      unsubDevices = rc.subscribeUserDevices(uid, (devices) => {
        useMonolithStore.getState().setConnectDevices(devices);
      });

      unsubCommands = rc.subscribeIncomingCommands(uid, (cmd: RemoteDeviceCommand) => {
        const s = useMonolithStore.getState();
        switch (cmd.type) {
          case 'play':
            if (!s.isPlaying) {
              if (s.currentTrack) {
                audioEngine.resume();
                s.setIsPlaying(true);
              }
            }
            break;
          case 'pause':
            if (s.isPlaying) {
              audioEngine.pause();
              s.setIsPlaying(false);
            }
            break;
          case 'toggle':
            void s.togglePlay();
            break;
          case 'next':
            s.playNext(false);
            break;
          case 'prev':
            s.playPrevious();
            break;
          case 'seek':
            if (typeof cmd.value === 'number' && Number.isFinite(cmd.value)) {
              audioEngine.seek(Math.max(0, cmd.value), s.currentTrack?.buffer);
              s.setCurrentTime(Math.max(0, cmd.value));
            }
            break;
          case 'volume':
            if (typeof cmd.value === 'number' && Number.isFinite(cmd.value)) {
              const clamped = Math.max(0, Math.min(1, cmd.value));
              s.setVolume(clamped);
              audioEngine.setVolume(clamped);
            }
            break;
          case 'playTrack':
            if (cmd.track?.id) {
              void s.playTrack({
                id: cmd.track.id,
                title: cmd.track.title,
                artist: cmd.track.artist,
                album: cmd.track.album || '',
                genre: 'Electronic',
                bpm: (cmd.track as { bpm?: number }).bpm || 0,
                duration: cmd.track.duration || 0,
                mood: { x: 0.5, y: 0.5 },
                tags: [],
                coverSeed: Number(cmd.track.coverSeed) || 42,
                coverUrl: cmd.track.coverUrl,
                waveform: [],
                source: (cmd.track.source as TrackItem['source']) || 'youtube',
                streamUrl: cmd.track.streamUrl,
              });
            }
            break;
        }
        if (commandPresenceTimer) clearTimeout(commandPresenceTimer);
        commandPresenceTimer = setTimeout(() => {
          commandPresenceTimer = null;
          pushPresence();
        }, 300);
      });
    });

    return () => {
      cancelled = true;
      if (heartbeat) clearInterval(heartbeat);
      if (commandPresenceTimer) {
        clearTimeout(commandPresenceTimer);
        commandPresenceTimer = null;
      }
      unsubDevices?.();
      unsubCommands?.();
    };
  }, [authUser?.uid, isOnline]);

  // Publish presence immediately on track or play/pause changes
  useEffect(() => {
    const uid = authUser?.uid;
    if (!uid || !isOnline) return;
    let cancelled = false;
    void import('@/lib/remoteConnect').then((rc) => {
      if (cancelled) return;
      const s = useMonolithStore.getState();
      const ct = s.currentTrack;
      void rc.publishDevicePresence(uid, {
        track: ct
          ? {
              id: ct.id,
              title: ct.title,
              artist: ct.artist,
              album: ct.album,
              duration: ct.duration,
              coverUrl: ct.coverUrl,
              coverSeed: String(ct.coverSeed ?? ''),
              source: ct.source,
              streamUrl: ct.streamUrl,
            }
          : null,
        isPlaying: s.isPlaying,
        currentTime: audioEngine.isPlaying ? audioEngine.getCurrentTime() : s.currentTime,
        volume: s.isMuted ? 0 : s.volume,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [authUser?.uid, currentTrackId, isPlaying, isOnline]);

  // Debounced public social profile publisher (~4s) + pause > 60s nowPlaying cleanup
  const lastPublishedUidRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isOnline) return;
    if (!authUser) {
      const prevUid = lastPublishedUidRef.current;
      if (prevUid) {
        lastPublishedUidRef.current = null;
        void import('@/lib/socialProfiles').then((sp) =>
          sp.clearNowPlayingPublicProfile(prevUid)
        );
      }
      return;
    }
    const uid = authUser.uid;
    lastPublishedUidRef.current = uid;

    const publishTimer = setTimeout(() => {
      const liveState = useMonolithStore.getState();
      const liveUser = liveState.authUser;
      if (!liveUser || liveUser.uid !== uid) return;
      const payload = buildForYouPayloadFromStore();
      void import('@/lib/socialProfiles').then((sp) =>
        sp.publishPublicProfile({
          uid: liveUser.uid,
          displayName:
            liveUser.displayName || liveUser.email?.split('@')[0] || 'ECHOLITH Listener',
          photoURL: liveUser.photoURL,
          supporterTier: liveState.supporterTier,
          shareActivity: liveState.shareActivityPublicly,
          currentTrack: liveState.currentTrack,
          isPlaying: liveState.isPlaying,
          topArtists: payload.favoriteArtists,
          topSeedIds: payload.seeds.map((s) => s.id),
          playlists: liveState.playlists,
        })
      );
    }, 4000);

    let pauseClearTimer: ReturnType<typeof setTimeout> | null = null;
    if (!isPlaying) {
      pauseClearTimer = setTimeout(() => {
        if (!useMonolithStore.getState().isPlaying) {
          void import('@/lib/socialProfiles').then((sp) =>
            sp.clearNowPlayingPublicProfile(uid)
          );
        }
      }, 60_000);
    }

    return () => {
      clearTimeout(publishTimer);
      if (pauseClearTimer) clearTimeout(pauseClearTimer);
    };
  }, [authUser, isOnline, shareActivityPublicly, currentTrackId, isPlaying, playlistsCount, supporterTier]);

  // Adaptive Cover Sync: dynamically extract cover colors when enabled
  useEffect(() => {
    let isCancelled = false;

    if (!adaptiveCover || !currentCoverUrl) {
      setDynamicCoverColors(null);
      return;
    }

    extractDominantCoverColors(currentCoverUrl)
      .then((colors) => {
        if (!isCancelled) {
          setDynamicCoverColors(colors);
        }
      })
      .catch(() => {
        if (!isCancelled) {
          setDynamicCoverColors(null);
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [adaptiveCover, currentCoverUrl, setDynamicCoverColors]);

  return null;
});
CloudSocialBridges.displayName = 'CloudSocialBridges';
