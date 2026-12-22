'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  Users,
  X,
  Copy,
  Check,
  UserPlus,
  Sparkles,
  Play,
  Plus,
  Trash2,
  Radio,
  Loader2,
  AlertTriangle,
  Share2,
  Disc3,
} from 'lucide-react';
import { useMonolithStore, TrackItem, buildForYouPayloadFromStore } from '@/lib/store';
import {
  FriendRequestDoc,
  PublicUserProfile,
  buildFriendShareUrl,
  computeTasteCompatibility,
  extractProfileTargetFromInput,
  fetchPublicProfileByUid,
  findPublicProfileByCode,
  getFriendCodeForUid,
  isNowPlayingLive,
  respondToFriendRequest,
  sendFriendRequestOrAcceptReverse,
  subscribeFriendProfiles,
} from '@/lib/socialProfiles';
import { formatFirestoreSocialError, hydrateSocialTrack } from '@/lib/firestoreSocialUtils';
import { resolveApiUrl } from '@/lib/streamNode';
import { CoverArt } from '@/components/ui/CoverArt';
import { SupporterBadge } from '@/components/support/SupporterBadge';
import { useTranslation } from '@/lib/i18n';

export const FriendsModal: React.FC = () => {
  const isFriendsModalOpen = useMonolithStore((s) => s.isFriendsModalOpen);
  const authUid = useMonolithStore((s) => s.authUser?.uid ?? 'guest');

  if (!isFriendsModalOpen) return null;

  return <FriendsModalContent key={authUid} />;
};

const FriendsModalContent: React.FC = () => {
  const { t, formatTracksCount } = useTranslation();
  const {
    setFriendsModalOpen,
    activeFriendUid,
    openFriendProfile,
    authUser,
    promptAuthForAction,
    friendUids,
    incomingFriendRequests,
    pendingFriendCode,
    setPendingFriendCode,
    addFriendUid,
    removeFriendUid,
    shareActivityPublicly,
    setShareActivityPublicly,
    addImportedPlaylist,
    playTrack,
    setAutoRadio,
    showPlaylistToast,
  } = useMonolithStore(
    useShallow((s) => ({
      setFriendsModalOpen: s.setFriendsModalOpen,
      activeFriendUid: s.activeFriendUid,
      openFriendProfile: s.openFriendProfile,
      authUser: s.authUser,
      promptAuthForAction: s.promptAuthForAction,
      friendUids: s.friendUids,
      incomingFriendRequests: s.incomingFriendRequests,
      pendingFriendCode: s.pendingFriendCode,
      setPendingFriendCode: s.setPendingFriendCode,
      addFriendUid: s.addFriendUid,
      removeFriendUid: s.removeFriendUid,
      shareActivityPublicly: s.shareActivityPublicly,
      setShareActivityPublicly: s.setShareActivityPublicly,
      addImportedPlaylist: s.addImportedPlaylist,
      playTrack: s.playTrack,
      setAutoRadio: s.setAutoRadio,
      showPlaylistToast: s.showPlaylistToast,
    }))
  );

  const [tabOverride, setTabOverride] = useState<{
    forUid: string | null;
    tab: 'friends' | 'profile';
  } | null>(null);
  const [friendProfiles, setFriendProfiles] = useState<Record<string, PublicUserProfile>>({});
  const [fetchedProfiles, setFetchedProfiles] = useState<Record<string, PublicUserProfile>>({});
  const [profileFetchStatus, setProfileFetchStatus] = useState<{
    uid: string;
    done: boolean;
  }>({ uid: '', done: true });
  const [manualViewedProfile, setManualViewedProfile] = useState<PublicUserProfile | null>(null);
  const [addInput, setAddInput] = useState(() => pendingFriendCode || '');
  const [isFormLookingUp, setIsFormLookingUp] = useState(false);
  const [isBlending, setIsBlending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [busyRequestIds, setBusyRequestIds] = useState<Record<string, boolean>>({});
  const [copiedType, setCopiedType] = useState<'code' | 'link' | null>(null);

  const tab: 'friends' | 'profile' =
    tabOverride && tabOverride.forUid === activeFriendUid
      ? tabOverride.tab
      : activeFriendUid
      ? 'profile'
      : 'friends';

  const setTab = (nextTab: 'friends' | 'profile') => {
    setTabOverride({ forUid: activeFriendUid, tab: nextTab });
  };

  // Clear initial pendingFriendCode & react to deep-links arriving while already open
  useEffect(() => {
    if (pendingFriendCode) {
      setPendingFriendCode(null);
    }
    return useMonolithStore.subscribe((state, prev) => {
      if (state.pendingFriendCode && state.pendingFriendCode !== prev.pendingFriendCode) {
        setTabOverride({ forUid: state.activeFriendUid, tab: 'friends' });
        setAddInput(state.pendingFriendCode);
        setErrorMsg(null);
        setInfoMsg(null);
        state.setPendingFriendCode(null);
      }
    });
  }, [pendingFriendCode, setPendingFriendCode]);

  const myCode = authUser ? getFriendCodeForUid(authUser.uid) : '';
  const myLink = authUser ? buildFriendShareUrl(myCode) : '';

  const activeFriendProfiles = useMemo(
    () => (friendUids.length === 0 ? {} : friendProfiles),
    [friendUids.length, friendProfiles]
  );

  // Subscribe to all added friends' public profiles while modal is open
  useEffect(() => {
    if (friendUids.length === 0) return;
    const unsub = subscribeFriendProfiles(
      friendUids,
      (map) => setFriendProfiles(map),
      (err) => setErrorMsg(formatFirestoreSocialError(err, 'Friends'))
    );
    return () => unsub();
  }, [friendUids]);

  const profileNotFoundText = t('friends.profileNotFound');
  const needsProfileFetch = Boolean(
    activeFriendUid &&
      !activeFriendProfiles[activeFriendUid] &&
      !fetchedProfiles[activeFriendUid]
  );

  // Load uncached friend profile when activeFriendUid is set (e.g. via ?profile= deep-link)
  useEffect(() => {
    if (!activeFriendUid || !needsProfileFetch) return;
    let cancelled = false;
    fetchPublicProfileByUid(activeFriendUid)
      .then((prof) => {
        if (cancelled) return;
        if (prof) {
          setErrorMsg(null);
          setFetchedProfiles((prev) => ({ ...prev, [activeFriendUid]: prof }));
        } else {
          setErrorMsg(profileNotFoundText);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(formatFirestoreSocialError(err, 'Friends'));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setProfileFetchStatus({ uid: activeFriendUid, done: true });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeFriendUid, needsProfileFetch, profileNotFoundText]);

  const isLookingUp =
    isFormLookingUp ||
    (needsProfileFetch && !(profileFetchStatus.uid === activeFriendUid && profileFetchStatus.done));

  const viewedProfile: PublicUserProfile | null = useMemo(() => {
    if (activeFriendUid) {
      const fromLive = activeFriendProfiles[activeFriendUid];
      if (fromLive) return fromLive;
      const fromFetched = fetchedProfiles[activeFriendUid];
      if (fromFetched) return fromFetched;
    }
    if (manualViewedProfile?.uid) {
      return activeFriendProfiles[manualViewedProfile.uid] || manualViewedProfile;
    }
    return null;
  }, [activeFriendUid, activeFriendProfiles, fetchedProfiles, manualViewedProfile]);

  const myTastePayload = useMemo(() => buildForYouPayloadFromStore(), []);

  const compatibilityPct = useMemo(() => {
    if (!viewedProfile || !myTastePayload) return 65;
    return computeTasteCompatibility(myTastePayload.favoriteArtists, viewedProfile.topArtists || []);
  }, [viewedProfile, myTastePayload]);

  const handleCopy = async (val: string, kind: 'code' | 'link') => {
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      setCopiedType(kind);
      setTimeout(() => setCopiedType(null), 2000);
    } catch {}
  };

  const handleAddFriend = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = addInput.trim();
    if (!trimmed || isLookingUp) return;
    if (!authUser) {
      setFriendsModalOpen(false);
      promptAuthForAction('auth.guestPromptSocial');
      return;
    }
    setIsFormLookingUp(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const target = extractProfileTargetFromInput(trimmed);
      let found: PublicUserProfile | null = null;
      if (target.uid) {
        found = await fetchPublicProfileByUid(target.uid);
      } else if (target.friendCode) {
        found = await findPublicProfileByCode(target.friendCode);
      }

      if (!found) {
        setErrorMsg(t('friends.profileNotFound'));
        return;
      }
      if (found.uid === authUser.uid) {
        setErrorMsg(t('friends.cannotAddSelf'));
        return;
      }
      if (friendUids.includes(found.uid)) {
        setErrorMsg(t('friends.alreadyFriends'));
        return;
      }

      const outcome = await sendFriendRequestOrAcceptReverse({
        fromUser: authUser,
        targetProfile: found,
      });

      if (outcome === 'sent') {
        const msg = t('friends.requestSentToast', { name: found.displayName });
        setAddInput('');
        setInfoMsg(msg);
        showPlaylistToast(msg);
        return;
      }

      addFriendUid(found.uid);
      setFriendProfiles((prev) => ({ ...prev, [found!.uid]: found! }));
      setAddInput('');
      const msg =
        outcome === 'accepted_mutual'
          ? t('friends.requestAcceptedToast', { name: found.displayName })
          : t('friends.fallbackAddedToast', { name: found.displayName });
      setInfoMsg(msg);
      showPlaylistToast(msg);
      setManualViewedProfile(found);
      setTabOverride({ forUid: found.uid, tab: 'profile' });
      openFriendProfile(found.uid);
    } catch (err) {
      setErrorMsg(formatFirestoreSocialError(err, 'Friends'));
    } finally {
      setIsFormLookingUp(false);
    }
  };

  const handleRespondRequest = async (
    req: FriendRequestDoc,
    decision: 'accepted' | 'declined'
  ) => {
    if (busyRequestIds[req.id]) return;
    setBusyRequestIds((prev) => ({ ...prev, [req.id]: true }));
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      await respondToFriendRequest(req.id, decision);
      if (decision === 'accepted') {
        addFriendUid(req.fromUid);
        const msg = t('friends.requestAcceptedToast', { name: req.fromName });
        setInfoMsg(msg);
        showPlaylistToast(msg);
      }
    } catch (err) {
      setErrorMsg(formatFirestoreSocialError(err, 'Friends'));
    } finally {
      setBusyRequestIds((prev) => {
        const next = { ...prev };
        delete next[req.id];
        return next;
      });
    }
  };

  const handleCreateBlend = async () => {
    if (!viewedProfile || isBlending) return;
    setIsBlending(true);
    setErrorMsg(null);
    try {
      const myPayload = buildForYouPayloadFromStore();
      const mySeeds = myPayload.seeds.slice(0, 4);
      const friendSeeds = (viewedProfile.topSeedIds || [])
        .slice(0, 4)
        .map((id) => ({ id, weight: 4.5, artist: viewedProfile.displayName }));

      // Interleave 3-4 user seeds + 3-4 friend seeds
      const mergedSeeds: typeof mySeeds = [];
      const maxLen = Math.max(mySeeds.length, friendSeeds.length);
      for (let i = 0; i < maxLen && mergedSeeds.length < 5; i++) {
        if (mySeeds[i]) mergedSeeds.push(mySeeds[i]);
        if (mergedSeeds.length < 5 && friendSeeds[i]) mergedSeeds.push(friendSeeds[i]);
      }

      const mergedArtists = Array.from(
        new Set([...myPayload.favoriteArtists.slice(0, 6), ...(viewedProfile.topArtists || []).slice(0, 6)])
      );

      const res = await fetch(resolveApiUrl('/api/music/for-you'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          seeds: mergedSeeds,
          favoriteArtists: mergedArtists,
          dislikedIds: myPayload.dislikedIds,
          dislikedArtists: myPayload.dislikedArtists,
          limit: 20,
          refresh: true,
        }),
      });
      if (!res.ok) {
        throw new Error(`Blend API ${res.status}`);
      }
      const data = await res.json();
      const tracks = Array.isArray(data?.tracks) ? (data.tracks as TrackItem[]) : [];
      if (tracks.length === 0) {
        setErrorMsg(t('friends.blendEmptyError'));
        return;
      }

      const blendName = t('friends.blendPlaylistName', { name: viewedProfile.displayName });
      addImportedPlaylist(blendName, tracks, {
        description: t('friends.blendPlaylistDesc', {
          name: viewedProfile.displayName,
          percent: compatibilityPct,
        }),
      });
      setAutoRadio(true);
      await playTrack(tracks[0], 0, tracks);
      showPlaylistToast(t('friends.blendCreatedToast', { name: blendName }));
      setFriendsModalOpen(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('friends.blendEmptyError'));
    } finally {
      setIsBlending(false);
    }
  };

  return (
    <AnimatePresence>
      <div
        className="fixed inset-0 z-[65] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/80"
        onClick={() => setFriendsModalOpen(false)}
      >
        <motion.div
          data-mobile-sheet="true"
          initial={{ scale: 0.96, opacity: 0, y: 20 }}
          animate={{ scale: 1, opacity: 1, y: 0 }}
          exit={{ scale: 0.96, opacity: 0, y: 20 }}
          transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
          onClick={(e) => e.stopPropagation()}
          className="w-full sm:max-w-2xl rounded-t-[24px] sm:rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border-t sm:border border-[var(--border-active)] shadow-[var(--glow-shadow)] overflow-hidden flex flex-col max-h-[90dvh] sm:max-h-[88dvh]"
        >
          {/* Mobile Sheet Handle */}
          <div className="sm:hidden flex justify-center pt-2.5 pb-0.5 shrink-0" aria-hidden="true">
            <div className="w-10 h-1 rounded-full bg-white/20" />
          </div>

          {/* Header */}
          <div className="p-4 sm:p-5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5">
              <Users className="w-5 h-5 text-[var(--accent)]" />
              <h2 className="font-display font-black text-lg text-white">
                {t('friends.modalTitle')}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setFriendsModalOpen(false)}
              className="p-1.5 rounded-[var(--radius-sm)] text-white/70 hover:text-white hover:bg-white/[0.08]"
              aria-label={t('common.close')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Tabs */}
          <div className="px-5 pt-3 flex items-center gap-2 border-b border-[var(--border-subtle)] pb-3">
            <button
              type="button"
              onClick={() => setTab('friends')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[var(--radius-md)] text-xs font-mono font-bold border transition-colors ${
                tab === 'friends'
                  ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)]'
                  : 'bg-white/[0.04] text-white/65 border-[var(--border-subtle)] hover:text-white'
              }`}
            >
              <span>{t('friends.tabMyFriends', { count: friendUids.length })}</span>
              {incomingFriendRequests.length > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-xs leading-none font-mono font-black ${
                    tab === 'friends'
                      ? 'bg-black/25 text-[var(--accent-foreground)]'
                      : 'bg-[var(--accent)] text-[var(--accent-foreground)]'
                  }`}
                >
                  +{incomingFriendRequests.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setTab('profile')}
              disabled={!viewedProfile}
              className={`px-3.5 py-1.5 rounded-[var(--radius-md)] text-xs font-mono font-bold border transition-colors disabled:opacity-40 ${
                tab === 'profile'
                  ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)]'
                  : 'bg-white/[0.04] text-white/65 border-[var(--border-subtle)] hover:text-white'
              }`}
            >
              {t('friends.tabFriendBlend')}
            </button>
          </div>

          {/* Body */}
          <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-5 space-y-5">
            {errorMsg && (
              <div className="flex items-start gap-2.5 p-3 rounded-[var(--radius-md)] bg-amber-500/10 border border-amber-400/35 text-xs font-mono text-amber-200">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
                <span className="flex-1">{errorMsg}</span>
                <button
                  type="button"
                  onClick={() => setErrorMsg(null)}
                  className="text-amber-200/70 hover:text-white"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {infoMsg && (
              <div className="flex items-start gap-2.5 p-3 rounded-[var(--radius-md)] bg-emerald-500/10 border border-emerald-400/35 text-xs font-mono text-emerald-200">
                <Check className="w-4 h-4 shrink-0 mt-0.5 text-emerald-300" />
                <span className="flex-1">{infoMsg}</span>
                <button
                  type="button"
                  onClick={() => setInfoMsg(null)}
                  className="text-emerald-200/70 hover:text-white"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {tab === 'friends' ? (
              <>
                {/* My Code & Privacy Toggle */}
                {authUser ? (
                  <div className="p-4 rounded-[var(--radius-md)] bg-black/35 border border-[var(--border-subtle)] space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-mono uppercase tracking-wider text-white/65">
                          {t('friends.myFriendCodeLabel')}
                        </div>
                        <div className="font-mono text-lg font-black text-[var(--accent)] tracking-widest">
                          {myCode}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleCopy(myCode, 'code')}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] text-xs font-mono text-white"
                        >
                          {copiedType === 'code' ? (
                            <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                          ) : (
                            <Copy className="w-3.5 h-3.5 text-[var(--accent)]" />
                          )}
                          <span>
                            {copiedType === 'code' ? t('common.copied') : t('friends.copyCodeBtn')}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCopy(myLink, 'link')}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)]"
                        >
                          {copiedType === 'link' ? (
                            <Check className="w-3.5 h-3.5" />
                          ) : (
                            <Share2 className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {copiedType === 'link' ? t('common.copied') : t('friends.copyFriendLinkBtn')}
                          </span>
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-2.5 border-t border-[var(--border-subtle)]">
                      <div className="text-xs text-white/75">
                        {t('friends.shareActivityLabel')}
                      </div>
                      <button
                        type="button"
                        onClick={() => setShareActivityPublicly(!shareActivityPublicly)}
                        className={`w-9 h-5 rounded-full transition-colors p-0.5 shrink-0 ${
                          shareActivityPublicly ? 'bg-[var(--accent)]' : 'bg-white/15'
                        }`}
                        aria-label={t('friends.shareActivityLabel')}
                      >
                        <div
                          className={`w-4 h-4 rounded-full transition-transform ${
                            shareActivityPublicly
                              ? 'translate-x-4 bg-[var(--accent-foreground)]'
                              : 'translate-x-0 bg-white'
                          }`}
                        />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="p-4 rounded-[var(--radius-md)] bg-black/35 border border-[var(--border-subtle)] flex items-center justify-between gap-3">
                    <div className="text-xs font-mono text-white/65">
                      {t('friends.signInToShareHint')}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setFriendsModalOpen(false);
                        promptAuthForAction('auth.guestPromptSocial');
                      }}
                      className="px-3.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shrink-0"
                    >
                      {t('friends.signInBtn')}
                    </button>
                  </div>
                )}

                {/* Add Friend Form */}
                <form onSubmit={handleAddFriend} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={addInput}
                    onChange={(e) => setAddInput(e.target.value)}
                    placeholder={t('friends.addFriendPlaceholder')}
                    className="flex-1 px-3.5 py-2.5 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/65 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!addInput.trim() || isLookingUp}
                    className="flex items-center gap-1.5 px-4 py-2.5 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold disabled:opacity-40 shrink-0"
                  >
                    {isLookingUp ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <UserPlus className="w-3.5 h-3.5" />
                    )}
                    <span>{t('friends.sendRequestBtn')}</span>
                  </button>
                </form>

                {/* Incoming Mutual Friend Requests */}
                {incomingFriendRequests.length > 0 && (
                  <div className="space-y-2 p-3.5 rounded-[var(--radius-md)] bg-[var(--accent)]/[0.06] border border-[var(--border-active)]">
                    <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-widest text-[var(--accent)] font-bold">
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
                      <span>
                        {t('friends.incomingRequestsTitle', {
                          count: incomingFriendRequests.length,
                        })}
                      </span>
                    </div>
                    <div className="space-y-2">
                      {incomingFriendRequests.map((req) => {
                        const isBusy = Boolean(busyRequestIds[req.id]);
                        return (
                          <div
                            key={req.id}
                            className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-2.5 rounded-[var(--radius-sm)] bg-black/45 border border-[var(--border-subtle)]"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <CoverArt
                                seed={req.fromUid.length * 31}
                                coverUrl={req.fromPhoto}
                                size={36}
                                className="rounded-full shrink-0"
                                alt={req.fromName}
                              />
                              <div className="min-w-0">
                                <div className="font-display font-bold text-xs text-white truncate">
                                  {req.fromName}
                                </div>
                                <div className="text-xs font-mono text-white/65">
                                  {req.fromCode}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleRespondRequest(req, 'accepted')}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold disabled:opacity-45"
                              >
                                {isBusy ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Check className="w-3 h-3" />
                                )}
                                <span>{t('friends.acceptRequestBtn')}</span>
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleRespondRequest(req, 'declined')}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] text-xs font-mono text-white/75 hover:text-white disabled:opacity-45"
                              >
                                <X className="w-3 h-3" />
                                <span>{t('friends.declineRequestBtn')}</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Friends List */}
                {friendUids.length === 0 ? (
                  <div className="py-10 text-center space-y-2">
                    <Users className="w-8 h-8 text-white/25 mx-auto" />
                    <p className="font-display font-bold text-sm text-white/80">
                      {t('friends.emptyFriendsTitle')}
                    </p>
                    <p className="text-xs font-mono text-white/65 max-w-sm mx-auto">
                      {t('friends.emptyFriendsDesc')}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {friendUids.map((uid) => {
                      const prof = activeFriendProfiles[uid];
                      const live = prof && isNowPlayingLive(prof.nowPlaying);
                      return (
                        <div
                          key={uid}
                          onClick={() => {
                            if (prof) {
                              setManualViewedProfile(prof);
                              setTabOverride({ forUid: uid, tab: 'profile' });
                              openFriendProfile(uid);
                            }
                          }}
                          className="flex items-center justify-between gap-3 p-3 rounded-[var(--radius-md)] bg-white/[0.03] hover:bg-white/[0.07] border border-[var(--border-subtle)] hover:border-[var(--border-active)] cursor-pointer transition-all"
                        >
                          <div className="flex items-center gap-3 min-w-0 flex-1">
                            <CoverArt
                              seed={uid.length * 29}
                              coverUrl={prof?.photoURL}
                              size={42}
                              className="rounded-full shrink-0"
                              alt={prof?.displayName || uid}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-display font-bold text-sm text-white truncate">
                                  {prof?.displayName || uid.slice(0, 12)}
                                </span>
                                <SupporterBadge tier={prof?.supporterTier} compact />
                                {prof?.friendCode && (
                                  <span className="text-xs font-mono text-white/65">
                                    {prof.friendCode}
                                  </span>
                                )}
                              </div>
                              {live && prof.nowPlaying ? (
                                <div className="flex items-center gap-1.5 text-xs font-mono text-[var(--accent)] truncate">
                                  <Radio className="w-3 h-3 animate-pulse shrink-0" />
                                  <span className="truncate">
                                    {t('friends.listeningNowLabel', {
                                      artist: prof.nowPlaying.artist,
                                      title: prof.nowPlaying.title,
                                    })}
                                  </span>
                                </div>
                              ) : (
                                <div className="text-xs font-mono text-white/65 truncate">
                                  {t('friends.offlineStatus')}
                                </div>
                              )}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeFriendUid(uid);
                            }}
                            className="p-1.5 rounded text-white/65 hover:text-rose-300 hover:bg-rose-500/15 shrink-0"
                            title={t('common.delete')}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            ) : viewedProfile ? (
              <div className="space-y-5">
                {/* Friend Profile Hero + Compatibility & Blend CTA */}
                <div className="p-4 rounded-[var(--radius-lg)] bg-black/40 border border-[var(--border-active)] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <CoverArt
                      seed={viewedProfile.uid.length * 31}
                      coverUrl={viewedProfile.photoURL}
                      size={60}
                      className="rounded-full border border-[var(--border-active)] shrink-0"
                      alt={viewedProfile.displayName}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="font-display font-black text-lg text-white truncate">
                          {viewedProfile.displayName}
                        </h3>
                        <SupporterBadge tier={viewedProfile.supporterTier} />
                      </div>
                      <div className="text-xs font-mono text-[var(--accent)] font-bold">
                        {t('friends.tasteCompatibility', { percent: compatibilityPct })}
                      </div>
                      {viewedProfile.topArtists?.length > 0 && (
                        <div className="text-xs font-mono text-white/70 truncate mt-0.5">
                          {viewedProfile.topArtists.slice(0, 4).join(' • ')}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {!friendUids.includes(viewedProfile.uid) &&
                      authUser?.uid !== viewedProfile.uid && (
                        <button
                          type="button"
                          onClick={() => addFriendUid(viewedProfile.uid)}
                          className="flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-md)] bg-white/[0.07] hover:bg-white/[0.14] border border-[var(--border-subtle)] text-xs font-mono text-white"
                        >
                          <UserPlus className="w-3.5 h-3.5 text-[var(--accent)]" />
                          <span>{t('friends.addFriendBtn')}</span>
                        </button>
                      )}
                    <button
                      type="button"
                      onClick={handleCreateBlend}
                      disabled={isBlending}
                      className="flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)] hover:opacity-95 disabled:opacity-50"
                    >
                      {isBlending ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      <span>{t('friends.createBlendBtn')}</span>
                    </button>
                  </div>
                </div>

                {/* Friend's Public Playlists */}
                <div className="space-y-2.5">
                  <div className="text-xs font-mono uppercase tracking-widest text-white/70">
                    {t('friends.publicPlaylistsTitle')}
                  </div>
                  {!viewedProfile.publicPlaylists || viewedProfile.publicPlaylists.length === 0 ? (
                    <div className="p-6 rounded-[var(--radius-md)] bg-black/25 border border-[var(--border-subtle)] text-center text-xs font-mono text-white/65">
                      {t('friends.noPublicPlaylists')}
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {viewedProfile.publicPlaylists.map((pl) => {
                        const hydratedTracks = (pl.tracks || []).map(hydrateSocialTrack);
                        return (
                          <div
                            key={pl.id}
                            className="flex items-center justify-between gap-3 p-3 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)]"
                          >
                            <div className="flex items-center gap-3 min-w-0 flex-1">
                              <CoverArt
                                seed={pl.name.length * 17}
                                coverUrl={pl.coverUrl || hydratedTracks[0]?.coverUrl}
                                size={46}
                                className="rounded-[var(--radius-sm)] shrink-0"
                                alt={pl.name}
                              />
                              <div className="min-w-0">
                                <div className="font-display font-bold text-sm text-white truncate">
                                  {pl.name}
                                </div>
                                <div className="text-xs font-mono text-white/65">
                                  {formatTracksCount(hydratedTracks.length)}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                disabled={hydratedTracks.length === 0}
                                onClick={() => {
                                  if (hydratedTracks.length > 0) {
                                    void playTrack(hydratedTracks[0], 0, hydratedTracks);
                                  }
                                }}
                                className="p-2 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)]"
                                title={t('player.play')}
                              >
                                <Play className="w-3.5 h-3.5 fill-current" />
                              </button>
                              <button
                                type="button"
                                disabled={hydratedTracks.length === 0}
                                onClick={() => {
                                  addImportedPlaylist(pl.name, hydratedTracks, {
                                    description: pl.description,
                                    coverUrl: pl.coverUrl,
                                  });
                                  showPlaylistToast(t('friends.playlistSavedToast', { name: pl.name }));
                                }}
                                className="flex items-center gap-1 px-3 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.07] hover:bg-white/[0.14] border border-[var(--border-subtle)] text-xs font-mono text-white"
                              >
                                <Plus className="w-3.5 h-3.5 text-[var(--accent)]" />
                                <span>{t('friends.savePlaylistBtn')}</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="py-12 text-center">
                <Disc3 className="w-8 h-8 text-white/25 mx-auto animate-spin" />
              </div>
            )}
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};
