'use client';

import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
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
} from 'lucide-react';
import { useMonolithStore, TrackItem } from '@/lib/store';
import { isFirebaseConfigured } from '@/lib/firebase';
import { buildJamInviteUrl } from '@/lib/jamEngine';
import { resolveApiUrl } from '@/lib/streamNode';
import { searchAudiusDirect } from '@/lib/directProviders';
import { hydrateSocialTrack } from '@/lib/firestoreSocialUtils';
import { CoverArt } from '@/components/ui/CoverArt';
import { useTranslation } from '@/lib/i18n';
import { SupporterBadge } from '@/components/support/SupporterBadge';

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
    authUser,
    setAuthModalOpen,
    currentTrack,
    startJamSession,
    joinJamRoom,
    leaveJamRoom,
    endJamSession,
    toggleJamAllowGuestControl,
    addTrackToJam,
    removeTrackFromJam,
    tapToSyncJamAudio,
    playTrack,
    streamNodeStatus,
  } = useMonolithStore();

  const [joinCode, setJoinCode] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);

  // Quick search inside active Jam room
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<TrackItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [addedTrackId, setAddedTrackId] = useState<string | null>(null);

  useEffect(() => {
    if (isJamModalOpen && pendingJamRoomId && !joinCode) {
      setJoinCode(pendingJamRoomId);
    }
  }, [isJamModalOpen, pendingJamRoomId, joinCode]);

  const isHost = Boolean(authUser?.uid && jamRoom?.hostUid === authUser.uid);
  const canControl = Boolean(isHost || jamRoom?.allowGuestControl);
  const participantsList = jamRoom
    ? Object.entries(jamRoom.participants || {}).map(([uid, info]) => ({
        uid,
        ...info,
      }))
    : [];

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
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/80 backdrop-blur-md"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-[var(--glow-shadow)] p-5 sm:p-6 space-y-5"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-[var(--radius-md)] bg-[var(--accent)]/15 border border-[var(--accent)]/40 flex items-center justify-center text-[var(--accent)]">
                  <Radio className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="font-display text-base font-bold text-white flex items-center gap-2">
                    <span>{t('jam.title')}</span>
                    {jamRoom && (
                      <span className="px-2 py-0.5 rounded-full text-[9px] font-mono uppercase bg-[var(--accent)] text-[var(--accent-foreground)] font-bold">
                        {t('jam.liveCount', { count: participantsList.length })}
                      </span>
                    )}
                  </h2>
                  <p className="text-[10px] font-mono text-white/50">
                    {t('jam.subtitle')}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setJamModalOpen(false)}
                className="p-1.5 rounded-lg text-white/50 hover:text-white hover:bg-white/[0.08] transition-colors"
                aria-label={t('jam.closeAria')}
              >
                <X className="w-4 h-4" />
              </button>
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
              <div className="p-5 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] text-xs font-mono text-white/60">
                {t('jam.firebaseMissing')}
              </div>
            ) : !authUser ? (
              <div className="p-5 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-sm font-display font-bold text-white">
                    {pendingJamRoomId
                      ? t('jam.signInToJoin', { roomId: pendingJamRoomId })
                      : t('jam.signInToHostJoin')}
                  </div>
                  <p className="text-xs font-mono text-white/50">
                    {t('jam.signInSyncDesc')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setAuthModalOpen(true)}
                  className="flex items-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] shrink-0"
                >
                  <Cloud className="w-3.5 h-3.5" />
                  <span>{t('jam.signInBtn')}</span>
                </button>
              </div>
            ) : !jamRoom ? (
              /* NOT IN ROOM STATE */
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Host New Jam */}
                <div className="p-4 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] flex flex-col justify-between gap-4">
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono uppercase tracking-widest text-[var(--accent)]">
                      {t('jam.hostSessionLabel')}
                    </div>
                    <h3 className="font-display font-bold text-sm text-white">
                      {t('jam.startLiveRoomTitle')}
                    </h3>
                    <p className="text-xs text-white/55 leading-relaxed">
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
                    <div className="text-[10px] font-mono uppercase tracking-widest text-white/50">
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
                      className="w-full px-3 py-2 rounded-[var(--radius-sm)] bg-black/60 border border-[var(--border-subtle)] focus:border-[var(--border-active)] text-sm font-mono uppercase tracking-widest text-white placeholder-white/25 focus:outline-none"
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
            ) : (
              /* INSIDE ACTIVE JAM ROOM */
              <div className="space-y-5">
                {/* Room Identity & Actions Bar */}
                <div className="p-4 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-active)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="text-[10px] font-mono uppercase tracking-widest text-[var(--accent)]">
                      {t('jam.activeRoomCode')}
                    </div>
                    <div className="font-mono text-2xl font-black tracking-widest text-white mt-0.5">
                      {jamRoom.roomId}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleCopyInvite}
                      className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)]"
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
                        className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] text-xs font-mono text-white"
                      >
                        <Volume2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>{t('jam.syncBtn')}</span>
                      </button>
                    )}

                    {isHost ? (
                      <button
                        type="button"
                        onClick={endJamSession}
                        className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-sm)] bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-xs font-mono text-rose-200"
                      >
                        <Power className="w-3.5 h-3.5" />
                        <span>{t('jam.endSessionBtn')}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={leaveJamRoom}
                        className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-rose-500/15 border border-[var(--border-subtle)] text-xs font-mono text-white/75 hover:text-rose-200"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        <span>{t('jam.leaveBtn')}</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Host Playback Permissions Toggle */}
                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-[var(--radius-md)] bg-black/35 border border-[var(--border-subtle)]">
                  <div className="flex items-center gap-2 text-xs font-mono text-white/75">
                    <Sliders className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>{t('jam.guestsControlPlayback')}</span>
                  </div>
                  {isHost ? (
                    <button
                      type="button"
                      onClick={toggleJamAllowGuestControl}
                      className={`px-3 py-1 rounded-full text-[10px] font-mono font-bold border transition-all ${
                        jamRoom.allowGuestControl
                          ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)]'
                          : 'bg-white/[0.05] text-white/55 border-[var(--border-subtle)]'
                      }`}
                    >
                      {jamRoom.allowGuestControl ? t('jam.enabledBadge') : t('jam.hostOnlyBadge')}
                    </button>
                  ) : (
                    <span className="text-[10px] font-mono uppercase text-white/50">
                      {jamRoom.allowGuestControl ? t('jam.enabledStatus') : t('jam.hostOnlyStatus')}
                    </span>
                  )}
                </div>

                {/* Participants */}
                <div className="space-y-2">
                  <div className="text-[10px] font-mono uppercase tracking-widest text-white/45 flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>{t('jam.listenersCount', { count: participantsList.length })}</span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {participantsList.map((p) => {
                      const pIsHost = p.uid === jamRoom.hostUid;
                      return (
                        <div
                          key={p.uid}
                          className="flex items-center gap-2 px-2.5 py-1.5 rounded-full bg-black/45 border border-[var(--border-subtle)] text-xs"
                        >
                          {p.photoURL ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={p.photoURL}
                              alt={p.name}
                              className="w-5 h-5 rounded-full object-cover"
                            />
                          ) : (
                            <span className="w-5 h-5 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-[10px] flex items-center justify-center">
                              {p.name.charAt(0).toUpperCase()}
                            </span>
                          )}
                          <span className="text-white font-medium max-w-[140px] truncate">
                            {p.name}
                          </span>
                          <SupporterBadge tier={p.supporterTier} compact />
                          {pIsHost && (
                            <span className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[var(--accent)]/20 text-[var(--accent)] text-[9px] font-mono font-bold">
                              <Crown className="w-2.5 h-2.5" />
                              {t('jam.hostBadge')}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Shared Jam Queue + Quick Add */}
                <div className="space-y-3 pt-2 border-t border-[var(--border-subtle)]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[10px] font-mono uppercase tracking-widest text-white/50">
                      {t('jam.sharedQueueCount', { count: jamRoom.queue?.length || 0 })}
                    </span>
                    {currentTrack && currentTrack.streamUrl && (
                      <button
                        type="button"
                        onClick={() => handleQueueTrack(currentTrack)}
                        className="flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)]/15 hover:bg-[var(--accent)] text-[var(--accent)] hover:text-[var(--accent-foreground)] border border-[var(--border-active)] text-[11px] font-mono font-semibold transition-colors"
                      >
                        <Plus className="w-3 h-3" />
                        <span>{t('jam.addPlayingTrack')}</span>
                      </button>
                    )}
                  </div>

                  {/* Quick Search to Queue inside Jam */}
                  <form onSubmit={handleSearchTracks} className="flex gap-2">
                    <div className="relative flex-1">
                      <Search className="w-3.5 h-3.5 text-white/40 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder={t('jam.searchPlaceholder')}
                        className="w-full pl-9 pr-3 py-2 rounded-[var(--radius-sm)] bg-black/55 border border-[var(--border-subtle)] focus:border-[var(--border-active)] text-xs font-mono text-white placeholder-white/35 focus:outline-none"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={isSearching || !searchQuery.trim()}
                      className="px-3.5 py-2 rounded-[var(--radius-sm)] bg-white/[0.08] hover:bg-white/[0.14] border border-[var(--border-subtle)] text-xs font-mono text-white disabled:opacity-50"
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
                            <div className="text-[10px] font-mono text-white/45 truncate">
                              {resTrack.artist}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleQueueTrack(resTrack)}
                            className="flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-[10px] font-mono font-bold shrink-0"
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
                      <div className="p-4 text-center text-xs font-mono text-white/40 rounded-[var(--radius-sm)] bg-black/30 border border-[var(--border-subtle)]">
                        {t('jam.emptyQueue')}
                      </div>
                    ) : (
                      jamRoom.queue.map((item, idx) => {
                        const isActive = jamRoom.currentTrack?.id === item.id;
                        const canRemove =
                          isHost || item.addedByUid === authUser.uid || jamRoom.allowGuestControl;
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
                                <div className="flex items-center gap-2 text-[10px] font-mono text-white/50 truncate">
                                  <span className="truncate">{item.artist}</span>
                                  <span>•</span>
                                  <span className="text-[var(--accent)] shrink-0">
                                    {t('jam.addedBy', { name: item.addedByName })}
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
                                  className="p-1.5 rounded bg-white/[0.06] hover:bg-[var(--accent)] text-white/75 hover:text-[var(--accent-foreground)] transition-colors"
                                  title={t('jam.playInJamTooltip')}
                                >
                                  <Play className="w-3 h-3 fill-current" />
                                </button>
                              )}
                              {canRemove && (
                                <button
                                  type="button"
                                  onClick={() => removeTrackFromJam(idx)}
                                  className="p-1.5 rounded text-white/40 hover:text-rose-300 hover:bg-rose-500/15 transition-colors"
                                  title={t('jam.removeFromJamTooltip')}
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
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
