'use client';

import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  X,
  Radio,
  Users,
  Copy,
  Check,
  Play,
  Plus,
  Trash2,
  LogOut,
  Power,
  Search,
  Loader2,
  AlertTriangle,
  Volume2,
  Crown,
  Sliders,
  Cloud,
  MessageSquare,
  ListMusic,
  Send,
  SkipForward,
} from 'lucide-react';
import { useMonolithStore, TrackItem } from '@/lib/store';
import { isFirebaseConfigured } from '@/lib/firebaseConfig';
import {
  buildJamInviteUrl,
  getJamSkipThreshold,
  JAM_ACTIVE_THRESHOLD_MS,
  JAM_REACTION_EMOJIS,
  JamReactionEmoji,
} from '@/lib/jamEngine';
import { resolveApiUrl } from '@/lib/streamNode';
import { searchAudiusDirect } from '@/lib/directProviders';
import { canRemoveJamQueueItem, hydrateSocialTrack } from '@/lib/firestoreSocialUtils';
import { CoverArt } from '@/components/ui/CoverArt';
import { useTranslation } from '@/lib/i18n';
import { SupporterBadge } from '@/components/support/SupporterBadge';
import { MonolitikHelpButton } from '@/components/onboarding/MonolitikHelpButton';
import { useClockTick } from '@/hooks/useClientEnv';

export const JamModal: React.FC = () => {
  const { t } = useTranslation();
  const {
    isJamModalOpen,
    setJamModalOpen,
    jamRoom,
    jamError,
    clearJamError,
    jamAutoplayBlocked,
    pendingJamRoomId,
    rejoinableJamRoom,
    rejoinLastJamRoom,
    dismissRejoinJam,
    authUser,
    promptAuthForAction,
    currentTrack,
    startJamSession,
    joinJamRoom,
    leaveJamRoom,
    endJamSession,
    toggleJamAllowGuestControl,
    addTrackToJam,
    removeTrackFromJam,
    sendJamChat,
    sendJamEmojiReaction,
    voteSkipJamTrack,
    tapToSyncJamAudio,
    playTrack,
    streamNodeStatus,
  } = useMonolithStore(
    useShallow((s) => ({
      isJamModalOpen: s.isJamModalOpen,
      setJamModalOpen: s.setJamModalOpen,
      jamRoom: s.jamRoom,
      jamError: s.jamError,
      clearJamError: s.clearJamError,
      jamAutoplayBlocked: s.jamAutoplayBlocked,
      pendingJamRoomId: s.pendingJamRoomId,
      rejoinableJamRoom: s.rejoinableJamRoom,
      rejoinLastJamRoom: s.rejoinLastJamRoom,
      dismissRejoinJam: s.dismissRejoinJam,
      authUser: s.authUser,
      promptAuthForAction: s.promptAuthForAction,
      currentTrack: s.currentTrack,
      startJamSession: s.startJamSession,
      joinJamRoom: s.joinJamRoom,
      leaveJamRoom: s.leaveJamRoom,
      endJamSession: s.endJamSession,
      toggleJamAllowGuestControl: s.toggleJamAllowGuestControl,
      addTrackToJam: s.addTrackToJam,
      removeTrackFromJam: s.removeTrackFromJam,
      sendJamChat: s.sendJamChat,
      sendJamEmojiReaction: s.sendJamEmojiReaction,
      voteSkipJamTrack: s.voteSkipJamTrack,
      tapToSyncJamAudio: s.tapToSyncJamAudio,
      playTrack: s.playTrack,
      streamNodeStatus: s.streamNodeStatus,
    }))
  );

  const [joinCodeDraft, setJoinCodeDraft] = useState<{
    pendingKey: string | null;
    value: string;
  } | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);

  // Quick search inside active Jam room
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<TrackItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [addedTrackId, setAddedTrackId] = useState<string | null>(null);

  // Live Chat, Floating Reactions & Vote-to-Skip UI state
  const currentRoomId = jamRoom?.roomId ?? null;
  const [roomTabState, setRoomTabState] = useState<{
    roomId: string | null;
    tab: 'queue' | 'chat';
  }>({ roomId: null, tab: 'queue' });
  const activeRoomTab: 'queue' | 'chat' =
    roomTabState.roomId === currentRoomId ? roomTabState.tab : 'queue';

  const [chatInput, setChatInput] = useState('');
  const [isSendingChat, setIsSendingChat] = useState(false);
  const [isVotingSkip, setIsVotingSkip] = useState(false);
  const [seenMessageByRoom, setSeenMessageByRoom] = useState<Record<string, string | null>>({});
  const [floatingReactions, setFloatingReactions] = useState<
    Array<{ key: string; roomId: string; emoji: string; name: string; offsetPct: number }>
  >([]);

  const lastSeenReactionIdRef = useRef<string | null>(null);
  const lastScrolledMessageIdRef = useRef<string | null>(null);
  const chatBottomRef = useRef<HTMLDivElement | null>(null);
  const reactionTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const joinCode =
    joinCodeDraft && joinCodeDraft.pendingKey === (isJamModalOpen ? pendingJamRoomId : null)
      ? joinCodeDraft.value
      : isJamModalOpen && pendingJamRoomId
      ? pendingJamRoomId
      : '';

  const setJoinCode = (value: string) => {
    setJoinCodeDraft({
      pendingKey: isJamModalOpen ? pendingJamRoomId : null,
      value,
    });
  };

  useEffect(() => {
    const timers = reactionTimersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  // Reset reaction timers and scroll marker when switching or leaving rooms
  useEffect(() => {
    reactionTimersRef.current.forEach((timer) => clearTimeout(timer));
    reactionTimersRef.current.clear();
    const currentRoom = useMonolithStore.getState().jamRoom;
    lastSeenReactionIdRef.current = currentRoom?.lastReaction?.id || null;
    const msgs = currentRoom?.messages || [];
    lastScrolledMessageIdRef.current = msgs.length > 0 ? msgs[msgs.length - 1].id : null;
  }, [currentRoomId]);

  // Subscribe to fresh Jam reactions & room transitions from store without sync setState in effects
  useEffect(() => {
    return useMonolithStore.subscribe((state, prev) => {
      const nextRoom = state.jamRoom;
      const prevRoom = prev.jamRoom;

      if (nextRoom?.roomId !== prevRoom?.roomId) {
        if (nextRoom?.roomId) {
          const msgs = nextRoom.messages || [];
          const baselineId = msgs.length > 0 ? msgs[msgs.length - 1].id : null;
          setSeenMessageByRoom((cur) =>
            nextRoom.roomId in cur ? cur : { ...cur, [nextRoom.roomId]: baselineId }
          );
        }
        lastSeenReactionIdRef.current = nextRoom?.lastReaction?.id || null;
        return;
      }

      const rx = nextRoom?.lastReaction;
      if (!nextRoom?.roomId || !rx?.id || rx.id === lastSeenReactionIdRef.current) return;
      lastSeenReactionIdRef.current = rx.id;

      if (Date.now() - rx.ts > 8000) return;

      const key = `${rx.id}-${Math.random().toString(36).slice(2, 6)}`;
      const offsetPct = 18 + Math.round(Math.random() * 64);
      const targetRoomId = nextRoom.roomId;
      setFloatingReactions((cur) => [
        ...cur.filter((item) => item.roomId === targetRoomId).slice(-6),
        { key, roomId: targetRoomId, emoji: rx.emoji, name: rx.name, offsetPct },
      ]);

      const timer = setTimeout(() => {
        reactionTimersRef.current.delete(key);
        setFloatingReactions((cur) => cur.filter((item) => item.key !== key));
      }, 2300);
      reactionTimersRef.current.set(key, timer);
    });
  }, []);

  const visibleFloatingReactions = currentRoomId
    ? floatingReactions.filter((item) => item.roomId === currentRoomId)
    : [];

  // Track unread chat messages via derived state & auto-scroll chat list on new message
  const jamMessages = jamRoom?.messages || [];
  const latestMessageId = jamMessages.length > 0 ? jamMessages[jamMessages.length - 1].id : null;

  const unreadChatCount = (() => {
    if (!currentRoomId || !latestMessageId) return 0;
    if (activeRoomTab === 'chat' && isJamModalOpen) return 0;
    const seenId = seenMessageByRoom[currentRoomId];
    if (seenId === undefined) return 0;
    if (seenId === latestMessageId) return 0;
    const prevIdx = seenId ? jamMessages.findIndex((m) => m.id === seenId) : -1;
    return prevIdx >= 0
      ? Math.max(1, jamMessages.length - 1 - prevIdx)
      : Math.min(9, jamMessages.length);
  })();

  useEffect(() => {
    if (!latestMessageId || !currentRoomId) return;
    if (activeRoomTab === 'chat' && isJamModalOpen) {
      if (lastScrolledMessageIdRef.current !== latestMessageId) {
        lastScrolledMessageIdRef.current = latestMessageId;
        requestAnimationFrame(() => {
          setSeenMessageByRoom((cur) =>
            cur[currentRoomId] === latestMessageId
              ? cur
              : { ...cur, [currentRoomId]: latestMessageId }
          );
          chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
        });
      }
    }
  }, [latestMessageId, currentRoomId, activeRoomTab, isJamModalOpen]);

  const handleSelectRoomTab = (tab: 'queue' | 'chat') => {
    setRoomTabState({ roomId: currentRoomId, tab });
    if (tab === 'chat' && currentRoomId) {
      if (latestMessageId) {
        lastScrolledMessageIdRef.current = latestMessageId;
        setSeenMessageByRoom((cur) => ({ ...cur, [currentRoomId]: latestMessageId }));
      }
      setTimeout(() => {
        chatBottomRef.current?.scrollIntoView({ behavior: 'auto' });
      }, 40);
    }
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = chatInput.trim();
    if (!trimmed || isSendingChat) return;
    setIsSendingChat(true);
    try {
      const ok = await sendJamChat(trimmed);
      if (ok) {
        setChatInput('');
      }
    } finally {
      setIsSendingChat(false);
    }
  };

  const handleSendReaction = (emoji: JamReactionEmoji) => {
    void sendJamEmojiReaction(emoji);
  };

  const handleVoteSkip = async () => {
    if (isVotingSkip) return;
    setIsVotingSkip(true);
    try {
      await voteSkipJamTrack();
    } finally {
      setIsVotingSkip(false);
    }
  };

  const formatChatTime = (ts: number): string => {
    try {
      const d = new Date(ts);
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    } catch {
      return '';
    }
  };

  const presenceNowMs = useClockTick(Boolean(isJamModalOpen && jamRoom), 15_000);

  const isHost = Boolean(authUser?.uid && jamRoom?.hostUid === authUser.uid);
  const canControl = Boolean(isHost || jamRoom?.allowGuestControl);
  const participantsList = jamRoom
    ? Object.entries(jamRoom.participants || {})
        .map(([uid, info]) => {
          const lastBeat = info.lastSeenAt || info.joinedAt || 0;
          const isOnlineActive =
            uid === authUser?.uid ||
            (lastBeat > 0 && presenceNowMs - lastBeat < JAM_ACTIVE_THRESHOLD_MS);
          return {
            uid,
            ...info,
            isOnlineActive,
          };
        })
        .sort((a, b) => {
          const aHost = a.uid === jamRoom.hostUid ? 1 : 0;
          const bHost = b.uid === jamRoom.hostUid ? 1 : 0;
          if (aHost !== bHost) return bHost - aHost;
          if (a.isOnlineActive !== b.isOnlineActive) return a.isOnlineActive ? -1 : 1;
          return (b.lastSeenAt || 0) - (a.lastSeenAt || 0);
        })
    : [];
  const activeParticipantsCount = participantsList.filter((p) => p.isOnlineActive).length;
  const activeSkipTrackId = jamRoom?.currentTrack?.id || null;
  const activeSkipUids =
    activeSkipTrackId && jamRoom?.skipVotes?.trackId === activeSkipTrackId
      ? jamRoom.skipVotes.uids || []
      : [];
  const skipThreshold = getJamSkipThreshold(activeParticipantsCount);
  const hasVotedSkip = Boolean(authUser?.uid && activeSkipUids.includes(authUser.uid));

  const handleRejoinLastRoom = async () => {
    setIsBusy(true);
    try {
      await rejoinLastJamRoom();
    } finally {
      setIsBusy(false);
    }
  };

  const handleStartSession = async () => {
    setIsBusy(true);
    try {
      await startJamSession();
    } finally {
      setIsBusy(false);
    }
  };

  const handleJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinCode.trim()) return;
    setIsBusy(true);
    try {
      await joinJamRoom(joinCode);
    } finally {
      setIsBusy(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!jamRoom) return;
    const url = buildJamInviteUrl(jamRoom.roomId);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2000);
    } catch {}
  };

  const handleSearchTracks = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) return;
    setIsSearching(true);
    try {
      if (streamNodeStatus === 'offline') {
        const direct = await searchAudiusDirect(q, 10);
        setSearchResults(direct);
      } else {
        const res = await fetch(
          resolveApiUrl(`/api/music/search?q=${encodeURIComponent(q)}&provider=all`)
        );
        if (res.ok) {
          const data = await res.json();
          setSearchResults(Array.isArray(data?.tracks) ? data.tracks.slice(0, 10) : []);
        }
      }
    } catch {
      try {
        const fallback = await searchAudiusDirect(q, 8);
        setSearchResults(fallback);
      } catch {}
    } finally {
      setIsSearching(false);
    }
  };

  const handleQueueTrack = async (track: TrackItem) => {
    const ok = await addTrackToJam(track);
    if (ok) {
      setAddedTrackId(track.id);
      setTimeout(() => setAddedTrackId(null), 1600);
    }
  };

  return (
    <AnimatePresence>
      {isJamModalOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => setJamModalOpen(false)}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-5 bg-black/80"
        >
          <motion.div
            data-mobile-sheet="true"
            data-jam-modal="true"
            data-firebase-configured={isFirebaseConfigured ? 'true' : 'false'}
            initial={{ opacity: 0, scale: 0.96, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 20 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-2xl max-h-[90dvh] overflow-y-auto overscroll-contain rounded-t-[24px] sm:rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border-t sm:border border-[var(--border-active)] shadow-[var(--glow-shadow)] p-4 sm:p-6 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-6 space-y-4 sm:space-y-5"
          >
            {/* Mobile Sheet Handle */}
            <div className="sm:hidden flex justify-center -mt-1.5 pb-0.5" aria-hidden="true">
              <div className="w-10 h-1 rounded-full bg-white/20" />
            </div>

            {/* Header */}
            <div className="flex items-center justify-between gap-2.5 pb-3 border-b border-[var(--border-subtle)]">
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <div className="w-8 h-8 rounded-[var(--radius-md)] bg-[var(--accent)]/15 border border-[var(--accent)]/40 flex items-center justify-center text-[var(--accent)] shrink-0">
                  <Radio className="w-4 h-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="font-display text-base font-bold text-white flex items-center gap-2 flex-wrap">
                    <span className="truncate">{t('jam.title')}</span>
                    {jamRoom && (
                      <span className="px-2 py-0.5 rounded-full text-xs font-mono uppercase bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shrink-0">
                        {t('jam.liveCount', { count: activeParticipantsCount })}
                      </span>
                    )}
                  </h2>
                  <p className="text-xs font-mono text-white/70 truncate">
                    {t('jam.subtitle')}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <MonolitikHelpButton topicId="jam" size="md" />
                <button
                  type="button"
                  onClick={() => setJamModalOpen(false)}
                  className="w-9 h-9 flex items-center justify-center rounded-lg text-white/70 hover:text-white hover:bg-white/[0.08] transition-colors shrink-0"
                  aria-label={t('jam.closeAria')}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Firestore Error / Permission Notice */}
            {jamError && (
              <div className="flex items-start justify-between gap-2.5 p-3 rounded-[var(--radius-md)] bg-amber-500/10 border border-amber-400/35 text-xs font-mono text-amber-200">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                  <span>{jamError}</span>
                </div>
                <button
                  type="button"
                  onClick={clearJamError}
                  className="text-amber-200/70 hover:text-white shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Browser Autoplay Recovery Banner */}
            {jamRoom && jamAutoplayBlocked && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-[var(--radius-md)] bg-[var(--accent)]/15 border border-[var(--border-active)]">
                <div className="flex items-center gap-2.5 text-xs font-mono text-white">
                  <Volume2 className="w-4 h-4 text-[var(--accent)] shrink-0 animate-pulse" />
                  <span>{t('jam.autoplayBanner')}</span>
                </div>
                <button
                  type="button"
                  onClick={tapToSyncJamAudio}
                  className="px-3.5 py-2 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] shrink-0"
                >
                  {t('jam.tapToSync')}
                </button>
              </div>
            )}

            {!isFirebaseConfigured ? (
              <div
                data-jam-zero-config="true"
                className="p-5 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] space-y-2.5 text-xs font-mono text-white/70"
              >
                <p>{t('jam.firebaseMissing')}</p>
                {pendingJamRoomId && (
                  <div className="inline-flex items-center px-2.5 py-1 rounded-[var(--radius-sm)] bg-white/[0.06] border border-[var(--border-subtle)] text-white/90 tracking-widest">
                    {pendingJamRoomId}
                  </div>
                )}
              </div>
            ) : !authUser ? (
              <div className="p-5 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-sm font-display font-bold text-white">
                    {pendingJamRoomId
                      ? t('jam.signInToJoin', { roomId: pendingJamRoomId })
                      : t('jam.signInToHostJoin')}
                  </div>
                  <p className="text-xs font-mono text-white/70">
                    {t('jam.signInSyncDesc')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => promptAuthForAction('auth.guestPromptJam')}
                  className="flex items-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] shrink-0"
                >
                  <Cloud className="w-3.5 h-3.5" />
                  <span>{t('jam.signInBtn')}</span>
                </button>
              </div>
            ) : !jamRoom ? (
              /* NOT IN ROOM STATE */
              <div className="space-y-4">
                {rejoinableJamRoom && (
                  <div className="p-3.5 rounded-[var(--radius-md)] bg-[var(--accent)]/12 border border-[var(--border-active)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)] animate-pulse shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-display font-bold text-white truncate">
                          {t('jam.rejoinCardTitle', { roomId: rejoinableJamRoom.roomId })}
                        </div>
                        <div className="text-xs font-mono text-white/60 truncate">
                          {t('jam.rejoinCardDesc', {
                            host: rejoinableJamRoom.hostName,
                            count: rejoinableJamRoom.participantCount,
                          })}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={handleRejoinLastRoom}
                        className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] hover:opacity-95 disabled:opacity-50"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Radio className="w-3.5 h-3.5" />
                        )}
                        <span>{t('jam.returnToJamBtn')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={dismissRejoinJam}
                        className="p-2 rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-white/[0.12] text-white/60 hover:text-white transition-colors"
                        aria-label={t('common.close')}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Host New Jam */}
                <div className="p-4 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] flex flex-col justify-between gap-4">
                  <div className="space-y-1.5">
                    <div className="text-xs font-mono uppercase tracking-widest text-[var(--accent)]">
                      {t('jam.hostSessionLabel')}
                    </div>
                    <h3 className="font-display font-bold text-sm text-white">
                      {t('jam.startLiveRoomTitle')}
                    </h3>
                    <p className="text-xs text-white/70 leading-relaxed">
                      {t('jam.startLiveRoomDesc')}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={handleStartSession}
                    className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] hover:opacity-95 transition-opacity disabled:opacity-50"
                  >
                    {isBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Radio className="w-3.5 h-3.5" />
                    )}
                    <span>{t('jam.startSessionBtn')}</span>
                  </button>
                </div>

                {/* Join Existing Jam */}
                <form
                  onSubmit={handleJoinSubmit}
                  className="p-4 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2">
                    <div className="text-xs font-mono uppercase tracking-widest text-white/70">
                      {t('jam.joinSessionLabel')}
                    </div>
                    <h3 className="font-display font-bold text-sm text-white">
                      {t('jam.joinByCodeTitle')}
                    </h3>
                    <input
                      type="text"
                      value={joinCode}
                      onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                      placeholder="MNL-4K9A"
                      maxLength={12}
                      className="w-full px-3 py-2 rounded-[var(--radius-sm)] bg-black/60 border border-[var(--border-subtle)] focus:border-[var(--border-active)] text-sm font-mono uppercase tracking-widest text-white placeholder-white/65 focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={isBusy || !joinCode.trim()}
                    className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-[var(--radius-md)] bg-white/[0.08] hover:bg-white/[0.14] border border-[var(--border-active)] text-white text-xs font-mono font-bold transition-colors disabled:opacity-50"
                  >
                    <Users className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>{t('jam.joinRoomBtn')}</span>
                  </button>
                </form>
                </div>
              </div>
            ) : (
              /* INSIDE ACTIVE JAM ROOM */
              <div className="relative space-y-4">
                {/* Floating Animated Emoji Reactions Layer */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-0 h-28 overflow-visible z-30"
                >
                  <AnimatePresence>
                    {visibleFloatingReactions.map((rx) => (
                      <motion.div
                        key={rx.key}
                        initial={{ opacity: 0, y: 36, scale: 0.7 }}
                        animate={{ opacity: [0, 1, 1, 0], y: -44, scale: [0.75, 1.15, 1, 0.92] }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 2.1, ease: 'easeOut' }}
                        style={{ left: `${rx.offsetPct}%` }}
                        className="absolute -translate-x-1/2 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--bg-base)]/90 border border-[var(--border-active)] shadow-[var(--glow-shadow)] backdrop-blur-md whitespace-nowrap"
                      >
                        <span className="text-base leading-none">{rx.emoji}</span>
                        <span className="text-xs font-mono text-white/85 max-w-[100px] truncate">
                          {rx.name}
                        </span>
                      </motion.div>
                    ))}
                  </AnimatePresence>
                </div>

                {/* Room Identity & Actions Bar */}
                <div className="p-3.5 sm:p-4 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-active)] flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0">
                  <div className="min-w-0">
                    <div className="text-xs font-mono uppercase tracking-widest text-[var(--accent)] truncate">
                      {t('jam.activeRoomCode')}
                    </div>
                    <div className="font-mono text-xl sm:text-2xl font-black tracking-widest text-white mt-0.5 truncate">
                      {jamRoom.roomId}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={handleCopyInvite}
                      className="flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)]"
                    >
                      {copiedInvite ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>{t('jam.copiedInvite')}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>{t('jam.copyInvite')}</span>
                        </>
                      )}
                    </button>

                    {!isHost && (
                      <button
                        type="button"
                        onClick={tapToSyncJamAudio}
                        className="flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] text-xs font-mono text-white"
                      >
                        <Volume2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>{t('jam.syncBtn')}</span>
                      </button>
                    )}

                    {isHost ? (
                      <button
                        type="button"
                        onClick={endJamSession}
                        className="flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-[var(--radius-sm)] bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-xs font-mono text-rose-200"
                      >
                        <Power className="w-3.5 h-3.5" />
                        <span>{t('jam.endSessionBtn')}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={leaveJamRoom}
                        className="flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-rose-500/15 border border-[var(--border-subtle)] text-xs font-mono text-white/75 hover:text-rose-200"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        <span>{t('jam.leaveBtn')}</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Host Playback Permissions Toggle */}
                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-[var(--radius-md)] bg-black/35 border border-[var(--border-subtle)] min-w-0">
                  <div className="flex items-center gap-2 text-xs font-mono text-white/75 min-w-0">
                    <Sliders className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span className="truncate">{t('jam.guestsControlPlayback')}</span>
                  </div>
                  {isHost ? (
                    <button
                      type="button"
                      onClick={toggleJamAllowGuestControl}
                      className={`px-3 py-1.5 rounded-full text-xs font-mono font-bold border transition-all shrink-0 ${
                        jamRoom.allowGuestControl
                          ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)]'
                          : 'bg-white/[0.05] text-white/70 border-[var(--border-subtle)]'
                      }`}
                    >
                      {jamRoom.allowGuestControl ? t('jam.enabledBadge') : t('jam.hostOnlyBadge')}
                    </button>
                  ) : (
                    <span className="text-xs font-mono uppercase text-white/70 shrink-0">
                      {jamRoom.allowGuestControl ? t('jam.enabledStatus') : t('jam.hostOnlyStatus')}
                    </span>
                  )}
                </div>

                {/* Participants (Active < 90s vs Away/Offline) */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs font-mono uppercase tracking-widest text-white/65">
                    <span className="flex items-center gap-1.5 min-w-0 truncate">
                      <Users className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                      <span className="truncate">
                        {t('jam.listenersCount', { count: participantsList.length })}
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-emerald-300/90 shrink-0">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]" />
                      <span>
                        {t('jam.activeStatusCount', {
                          active: activeParticipantsCount,
                          total: participantsList.length,
                        })}
                      </span>
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {participantsList.map((p) => {
                      const pIsHost = p.uid === jamRoom.hostUid;
                      return (
                        <div
                          key={p.uid}
                          className={`flex items-center gap-2 px-2.5 py-1.5 rounded-full border text-xs transition-opacity ${
                            p.isOnlineActive
                              ? 'bg-black/45 border-[var(--border-subtle)] opacity-100'
                              : 'bg-black/25 border-white/[0.06] opacity-55'
                          }`}
                        >
                          <span className="relative shrink-0">
                            {p.photoURL ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={p.photoURL}
                                alt={p.name}
                                className="w-5 h-5 rounded-full object-cover"
                              />
                            ) : (
                              <span className="w-5 h-5 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs flex items-center justify-center">
                                {p.name.charAt(0).toUpperCase()}
                              </span>
                            )}
                            <span
                              title={p.isOnlineActive ? t('jam.activeBadge') : t('jam.awayBadge')}
                              className={`absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full border border-[#0b0c12] ${
                                p.isOnlineActive
                                  ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.95)]'
                                  : 'bg-white/35'
                              }`}
                            />
                          </span>
                          <span className="text-white font-medium max-w-[125px] sm:max-w-[140px] truncate">
                            {p.name}
                          </span>
                          <SupporterBadge tier={p.supporterTier} compact />
                          {pIsHost && (
                            <span className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[var(--accent)]/20 text-[var(--accent)] text-xs font-mono font-bold shrink-0">
                              <Crown className="w-2.5 h-2.5" />
                              {t('jam.hostBadge')}
                            </span>
                          )}
                          {!p.isOnlineActive && (
                            <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-white/70 text-xs font-mono shrink-0">
                              {t('jam.awayBadge')}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Now Playing Strip + Vote-to-Skip + Quick Drop Reactions */}
                <div className="p-3 rounded-[var(--radius-md)] bg-black/40 border border-[var(--border-subtle)] space-y-2.5">
                  {jamRoom.currentTrack && (
                    <div className="flex items-center justify-between gap-2.5">
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <CoverArt
                          seed={jamRoom.currentTrack.coverSeed}
                          coverUrl={jamRoom.currentTrack.coverUrl}
                          size={38}
                          className="rounded-[var(--radius-sm)] shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-white truncate">
                            {jamRoom.currentTrack.title}
                          </div>
                          <div className="text-xs font-mono text-white/70 truncate">
                            {jamRoom.currentTrack.artist}
                          </div>
                        </div>
                      </div>

                      {activeParticipantsCount >= 2 && (
                        <button
                          type="button"
                          disabled={hasVotedSkip || isVotingSkip}
                          onClick={() => void handleVoteSkip()}
                          title={t('jam.voteSkipTooltip')}
                          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] border text-xs font-mono transition-all shrink-0 ${
                            hasVotedSkip
                              ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] font-bold shadow-[var(--glow-shadow)]'
                              : 'bg-white/[0.06] hover:bg-white/[0.12] border-[var(--border-active)] text-white/85'
                          } disabled:opacity-80`}
                        >
                          {isVotingSkip ? (
                            <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                          ) : (
                            <SkipForward className="w-3 h-3 shrink-0" />
                          )}
                          <span>
                            {t('jam.voteSkipBtn', {
                              votes: activeSkipUids.length,
                              threshold: skipThreshold,
                            })}
                          </span>
                        </button>
                      )}
                    </div>
                  )}

                  {/* Quick Reactions Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-white/[0.06] min-w-0">
                    <span className="text-xs font-mono uppercase tracking-wider text-white/65 shrink-0">
                      {t('jam.reactionsLabel')}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {JAM_REACTION_EMOJIS.map((emoji) => (
                        <motion.button
                          key={emoji}
                          type="button"
                          whileTap={{ scale: 0.82 }}
                          onClick={() => handleSendReaction(emoji)}
                          title={t('jam.sendReactionTooltip', { emoji })}
                          className="min-w-[36px] h-8 px-2 rounded-[var(--radius-pill)] bg-white/[0.05] hover:bg-[var(--accent)]/20 border border-[var(--border-subtle)] hover:border-[var(--border-active)] flex items-center justify-center text-sm transition-colors cursor-pointer"
                        >
                          {emoji}
                        </motion.button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Queue / Live Chat Tabs */}
                <div className="space-y-3 pt-1 border-t border-[var(--border-subtle)]">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="inline-flex items-center p-0.5 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)]">
                      <button
                        type="button"
                        onClick={() => handleSelectRoomTab('queue')}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] text-xs font-mono font-semibold transition-all ${
                          activeRoomTab === 'queue'
                            ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                            : 'text-white/60 hover:text-white'
                        }`}
                      >
                        <ListMusic className="w-3.5 h-3.5 shrink-0" />
                        <span>{t('jam.tabQueue')}</span>
                        <span className="opacity-75">({jamRoom.queue?.length || 0})</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleSelectRoomTab('chat')}
                        className={`relative flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] text-xs font-mono font-semibold transition-all ${
                          activeRoomTab === 'chat'
                            ? 'bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[var(--glow-shadow)]'
                            : 'text-white/60 hover:text-white'
                        }`}
                      >
                        <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                        <span>{t('jam.tabChat')}</span>
                        {unreadChatCount > 0 && activeRoomTab !== 'chat' && (
                          <span className="inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-bold">
                            {unreadChatCount > 9 ? '9+' : unreadChatCount}
                          </span>
                        )}
                      </button>
                    </div>

                    {activeRoomTab === 'queue' && currentTrack && currentTrack.streamUrl && (
                      <button
                        type="button"
                        onClick={() => handleQueueTrack(currentTrack)}
                        className="flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)]/15 hover:bg-[var(--accent)] text-[var(--accent)] hover:text-[var(--accent-foreground)] border border-[var(--border-active)] text-xs font-mono font-semibold transition-colors"
                      >
                        <Plus className="w-3 h-3" />
                        <span>{t('jam.addPlayingTrack')}</span>
                      </button>
                    )}
                  </div>

                  {activeRoomTab === 'queue' ? (
                    <>
                      {/* Quick Search to Queue inside Jam */}
                      <form onSubmit={handleSearchTracks} className="flex gap-2 min-w-0">
                        <div className="relative flex-1 min-w-0">
                          <Search className="w-3.5 h-3.5 text-white/65 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            type="text"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder={t('jam.searchPlaceholder')}
                            className="w-full min-w-0 pl-9 pr-3 py-2 rounded-[var(--radius-sm)] bg-black/55 border border-[var(--border-subtle)] focus:border-[var(--border-active)] text-xs font-mono text-white placeholder-white/65 focus:outline-none"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={isSearching || !searchQuery.trim()}
                          className="px-3.5 py-2 rounded-[var(--radius-sm)] bg-white/[0.08] hover:bg-white/[0.14] border border-[var(--border-subtle)] text-xs font-mono text-white disabled:opacity-50 shrink-0"
                        >
                          {isSearching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : t('jam.searchBtn')}
                        </button>
                      </form>

                      {searchResults.length > 0 && (
                        <div className="max-h-40 overflow-y-auto rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] divide-y divide-white/[0.05]">
                          {searchResults.map((resTrack) => (
                            <div
                              key={`jam-search-${resTrack.id}`}
                              className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="text-white font-semibold truncate">{resTrack.title}</div>
                                <div className="text-xs font-mono text-white/65 truncate">
                                  {resTrack.artist}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleQueueTrack(resTrack)}
                                className="flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shrink-0"
                              >
                                {addedTrackId === resTrack.id ? (
                                  <>
                                    <Check className="w-3 h-3" />
                                    <span>{t('jam.addedBtn')}</span>
                                  </>
                                ) : (
                                  <>
                                    <Plus className="w-3 h-3" />
                                    <span>{t('jam.queueBtn')}</span>
                                  </>
                                )}
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Queue Rows */}
                      <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                        {(jamRoom.queue || []).length === 0 ? (
                          <div className="p-4 text-center text-xs font-mono text-white/65 rounded-[var(--radius-sm)] bg-black/30 border border-[var(--border-subtle)]">
                            {t('jam.emptyQueue')}
                          </div>
                        ) : (
                          jamRoom.queue.map((item, idx) => {
                            const isActive = jamRoom.currentTrack?.id === item.id;
                            const canRemove = canRemoveJamQueueItem(jamRoom, idx, authUser?.uid);
                            return (
                              <div
                                key={`${item.id}-${idx}`}
                                className={`flex items-center justify-between gap-2.5 px-3 py-2 rounded-[var(--radius-sm)] border text-xs ${
                                  isActive
                                    ? 'bg-[var(--accent)]/15 border-[var(--border-active)]'
                                    : 'bg-black/35 border-[var(--border-subtle)]'
                                }`}
                              >
                                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                  <CoverArt
                                    seed={item.coverSeed}
                                    coverUrl={item.coverUrl}
                                    size={32}
                                    className="rounded shrink-0"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <div className="font-semibold text-white truncate">
                                      {item.title}
                                    </div>
                                    <div className="flex items-center gap-1.5 text-xs font-mono text-white/70 min-w-0">
                                      <span className="truncate min-w-0">{item.artist}</span>
                                      <span className="shrink-0">•</span>
                                      <span className="text-[var(--accent)] truncate max-w-[120px] sm:max-w-[160px] shrink-0">
                                        {t('jam.addedBy', { name: item.addedByName || 'Guest' })}
                                      </span>
                                    </div>
                                  </div>
                                </div>

                                <div className="flex items-center gap-1 shrink-0">
                                  {canControl && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        playTrack(
                                          hydrateSocialTrack(item),
                                          idx,
                                          jamRoom.queue.map(hydrateSocialTrack)
                                        )
                                      }
                                      className="w-8 h-8 flex items-center justify-center rounded bg-white/[0.06] hover:bg-[var(--accent)] text-white/75 hover:text-[var(--accent-foreground)] transition-colors"
                                      title={t('jam.playInJamTooltip')}
                                    >
                                      <Play className="w-3.5 h-3.5 fill-current" />
                                    </button>
                                  )}
                                  {canRemove && (
                                    <button
                                      type="button"
                                      onClick={() => removeTrackFromJam(idx)}
                                      className="w-8 h-8 flex items-center justify-center rounded text-white/65 hover:text-rose-300 hover:bg-rose-500/15 transition-colors"
                                      title={t('jam.removeFromJamTooltip')}
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </>
                  ) : (
                    /* LIVE CHAT TAB */
                    <div className="space-y-2.5">
                      <div className="h-60 overflow-y-auto rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] p-3 space-y-2">
                        {jamMessages.length === 0 ? (
                          <div className="h-full flex flex-col items-center justify-center text-center gap-1.5 text-white/65">
                            <MessageSquare className="w-5 h-5 opacity-60" />
                            <p className="text-xs font-mono">{t('jam.chatEmpty')}</p>
                          </div>
                        ) : (
                          jamMessages.map((msg) => {
                            const isMine = msg.uid === authUser.uid;
                            return (
                              <div
                                key={msg.id}
                                className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                              >
                                <div className="flex items-center gap-1.5 text-xs font-mono text-white/65 mb-0.5 px-1">
                                  <span className={isMine ? 'text-[var(--accent)] font-semibold' : 'text-white/70 font-semibold'}>
                                    {msg.name}
                                  </span>
                                  <span>{formatChatTime(msg.ts)}</span>
                                </div>
                                <div
                                  className={`max-w-[85%] px-3 py-1.5 rounded-[var(--radius-md)] text-xs leading-snug break-words border ${
                                    isMine
                                      ? 'bg-[var(--accent)]/18 border-[var(--border-active)] text-white'
                                      : 'bg-white/[0.05] border-[var(--border-subtle)] text-white/90'
                                  }`}
                                >
                                  {msg.text}
                                </div>
                              </div>
                            );
                          })
                        )}
                        <div ref={chatBottomRef} />
                      </div>

                      <form onSubmit={handleSendChat} className="flex items-center gap-2 min-w-0">
                        <input
                          type="text"
                          value={chatInput}
                          onChange={(e) => setChatInput(e.target.value)}
                          maxLength={240}
                          placeholder={t('jam.chatPlaceholder')}
                          className="min-w-0 flex-1 px-3 py-2 rounded-[var(--radius-sm)] bg-black/55 border border-[var(--border-subtle)] focus:border-[var(--border-active)] text-xs text-white placeholder-white/65 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={isSendingChat || !chatInput.trim()}
                          aria-label={t('jam.chatSendBtn')}
                          className="flex items-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] hover:opacity-95 disabled:opacity-45 transition-opacity shrink-0"
                        >
                          {isSendingChat ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Send className="w-3.5 h-3.5" />
                          )}
                          <span className="hidden sm:inline">{t('jam.chatSendBtn')}</span>
                        </button>
                      </form>
                    </div>
                  )}
                </div>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default JamModal;
