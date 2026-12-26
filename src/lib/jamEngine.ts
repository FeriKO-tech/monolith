// MONOLITH Jam Engine — Real-Time Listen Together Synchronization via Firestore
'use client';

import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteField,
  onSnapshot,
  runTransaction,
  writeBatch,
  Unsubscribe,
} from 'firebase/firestore';
import { db, isFirebaseConfigured } from './firebase';
import { createSecureId } from './secureId';
import {
  SocialTrackSnapshot,
  mergeOrderedSocialItems,
  sanitizeForFirestore,
  toSocialTrackSnapshot,
  formatFirestoreSocialError,
} from './firestoreSocialUtils';
import type { TrackItem } from './store';
import type { SupporterTier } from './supportTypes';

export interface JamParticipant {
  name: string;
  photoURL?: string;
  supporterTier?: SupporterTier;
  joinedAt: number;
  lastSeenAt: number;
}

export interface JamTrackItem extends SocialTrackSnapshot {
  addedByUid: string;
  addedByName: string;
  addedAt: number;
  queueItemId?: string;
  order?: number;
}

export interface JamChatMessage {
  id: string;
  uid: string;
  name: string;
  text: string;
  ts: number;
}

export const JAM_REACTION_EMOJIS = ['🔥', '💜', '🤯', '🕺', '🌙'] as const;
export type JamReactionEmoji = (typeof JAM_REACTION_EMOJIS)[number];

export interface JamReactionEvent {
  id: string;
  emoji: string;
  uid: string;
  name: string;
  ts: number;
}

export interface JamSkipVotes {
  trackId: string;
  uids: string[];
}

export interface JamRoomDoc {
  roomId: string;
  hostUid: string;
  hostName: string;
  createdAt: number;
  active: boolean;
  allowGuestControl: boolean;
  currentTrack: JamTrackItem | null;
  isPlaying: boolean;
  positionSec: number;
  positionUpdatedAt: number;
  queue: JamTrackItem[];
  queueSchemaVersion?: number;
  participants: Record<string, JamParticipant>;
  messages?: JamChatMessage[];
  lastReaction?: JamReactionEvent | null;
  skipVotes?: JamSkipVotes | null;
  updatedByClientId?: string;
  updatedAt?: number;
}

export const JAM_CLIENT_ID =
  typeof window !== 'undefined'
    ? createSecureId('jam-', 8)
    : 'jam-server';

const CODE_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const HEARTBEAT_INTERVAL_MS = 45_000;
export const JAM_ACTIVE_THRESHOLD_MS = 90_000;
const JAM_LAST_ROOM_STORAGE_KEY = 'monolith_last_jam_room_id';
const SEEK_DEBOUNCE_MS = 600;
const CHAT_SPAM_COOLDOWN_MS = 1000;
const REACTION_COOLDOWN_MS = 600;
const MAX_CHAT_MESSAGES = 40;
const MAX_CHAT_TEXT_LEN = 240;

export interface RejoinableJamRoomInfo {
  roomId: string;
  hostName: string;
  participantCount: number;
}

export function saveLastActiveJamRoomId(roomId: string): void {
  if (typeof window === 'undefined' || !roomId) return;
  try {
    window.sessionStorage.setItem(JAM_LAST_ROOM_STORAGE_KEY, roomId);
  } catch {}
}

export function getLastActiveJamRoomId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(JAM_LAST_ROOM_STORAGE_KEY);
    const cleaned = raw ? normalizeJamRoomCode(raw) : '';
    return cleaned || null;
  } catch {
    return null;
  }
}

export function clearLastActiveJamRoomId(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(JAM_LAST_ROOM_STORAGE_KEY);
  } catch {}
}

export async function checkJamRoomStillActive(
  roomId: string
): Promise<RejoinableJamRoomInfo | null> {
  if (!isFirebaseConfigured || !db || !roomId) return null;
  const normalized = normalizeJamRoomCode(roomId);
  if (!normalized) return null;
  try {
    const snap = await getDoc(doc(db, 'jamRooms', normalized));
    if (!snap.exists()) {
      clearLastActiveJamRoomId();
      return null;
    }
    const data = snap.data() as JamRoomDoc;
    if (!data?.active) {
      clearLastActiveJamRoomId();
      return null;
    }
    return {
      roomId: data.roomId || normalized,
      hostName: data.hostName || 'Host',
      participantCount: Object.keys(data.participants || {}).length,
    };
  } catch {
    return null;
  }
}

let activeRoomUnsub: Unsubscribe | null = null;
let activeQueueUnsub: Unsubscribe | null = null;
let latestRawRoomDoc: JamRoomDoc | null = null;
let latestSubQueueItems: JamTrackItem[] = [];
let jamSessionGen = 0;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let visibilityCleanup: (() => void) | null = null;
let lastHeartbeatSentAt = 0;
let seekDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let lastChatSentAt = 0;
let lastReactionSentAt = 0;
let hostVoteSkipInFlightKey: string | null = null;
let lastHostVoteSkipKey: string | null = null;
let lastHostVoteSkipAt = 0;

export function getJamSkipThreshold(activeParticipantsCount: number): number {
  return Math.max(2, Math.ceil(activeParticipantsCount / 2));
}

export interface JamSkipVoteEvaluation {
  activeParticipantUids: Set<string>;
  activeParticipantsCount: number;
  threshold: number;
  validVoteUids: string[];
  thresholdReached: boolean;
}

export function evaluateJamSkipVotes(
  room: Pick<JamRoomDoc, 'active' | 'currentTrack' | 'participants' | 'skipVotes'>,
  nowMs = Date.now(),
  guaranteedOnlineUid?: string
): JamSkipVoteEvaluation {
  const activeParticipantUids = new Set<string>();
  const participants = room.participants || {};
  for (const [pUid, info] of Object.entries(participants)) {
    const lastBeat = info?.lastSeenAt || info?.joinedAt || 0;
    if (
      pUid === guaranteedOnlineUid ||
      (lastBeat > 0 && nowMs - lastBeat < JAM_ACTIVE_THRESHOLD_MS)
    ) {
      activeParticipantUids.add(pUid);
    }
  }
  const activeParticipantsCount = activeParticipantUids.size;
  const threshold = getJamSkipThreshold(activeParticipantsCount);
  const trackId = room.currentTrack?.id || '';
  const seenVotes = new Set<string>();
  const validVoteUids: string[] = [];

  if (
    room.active &&
    trackId &&
    room.skipVotes &&
    room.skipVotes.trackId === trackId &&
    Array.isArray(room.skipVotes.uids)
  ) {
    for (const voterUid of room.skipVotes.uids) {
      if (
        typeof voterUid === 'string' &&
        activeParticipantUids.has(voterUid) &&
        !seenVotes.has(voterUid)
      ) {
        seenVotes.add(voterUid);
        validVoteUids.push(voterUid);
      }
    }
  }

  return {
    activeParticipantUids,
    activeParticipantsCount,
    threshold,
    validVoteUids,
    thresholdReached: activeParticipantsCount >= 2 && validVoteUids.length >= threshold,
  };
}

function selectNextJamTrack(queue: JamTrackItem[], currentTrackId: string): JamTrackItem | null {
  const safeQueue = Array.isArray(queue) ? queue : [];
  const currentIdx = safeQueue.findIndex((t) => t.id === currentTrackId);
  if (currentIdx >= 0 && currentIdx + 1 < safeQueue.length) {
    return safeQueue[currentIdx + 1];
  }
  if (safeQueue.length > 1) {
    return safeQueue.find((t) => t.id !== currentTrackId) || null;
  }
  return null;
}

interface BroadcastDiffSnapshot {
  roomId: string;
  trackId: string | null;
  isPlaying: boolean;
  positionSecRounded: number;
  allowGuestControl: boolean;
  queueKey: string;
}

let lastRoomDiffSnapshot: BroadcastDiffSnapshot | null = null;

export function normalizeJamRoomCode(raw: string): string {
  const upper = raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (!upper) return '';
  const suffix = upper.startsWith('MNL-')
    ? upper.slice(4).replace(/-/g, '')
    : upper.replace(/^MNL/, '').replace(/-/g, '');
  // Accept both legacy 4-char codes and new 8-char cryptographic room codes
  if (!/^[A-Z0-9]{4,10}$/.test(suffix)) return '';
  return `MNL-${suffix}`;
}

export function generateReadableRoomCode(): string {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (!c || typeof c.getRandomValues !== 'function') {
    throw new Error('Secure cryptographic random generator is unavailable in this environment.');
  }
  const bytes = new Uint8Array(8);
  c.getRandomValues(bytes);
  let suffix = '';
  // CODE_CHARS has length 32 (power of 2), so masking with 31 is completely uniform
  for (let i = 0; i < bytes.length; i++) {
    suffix += CODE_CHARS[bytes[i] & 31];
  }
  return `MNL-${suffix}`;
}

export function buildJamInviteUrl(roomId: string): string {
  if (typeof window === 'undefined') return '';
  const base = `${window.location.origin}${window.location.pathname}`;
  return `${base}?jam=${encodeURIComponent(roomId)}`;
}

function clearJamRoomResources(): void {
  if (activeRoomUnsub) {
    try {
      activeRoomUnsub();
    } catch {}
    activeRoomUnsub = null;
  }
  if (activeQueueUnsub) {
    try {
      activeQueueUnsub();
    } catch {}
    activeQueueUnsub = null;
  }
  latestRawRoomDoc = null;
  latestSubQueueItems = [];
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (visibilityCleanup) {
    visibilityCleanup();
    visibilityCleanup = null;
  }
  if (seekDebounceTimer) {
    clearTimeout(seekDebounceTimer);
    seekDebounceTimer = null;
  }
  lastRoomDiffSnapshot = null;
  hostVoteSkipInFlightKey = null;
  lastHostVoteSkipKey = null;
  lastHostVoteSkipAt = 0;
}

export function stopJamRoomListeners(): void {
  jamSessionGen += 1;
  clearJamRoomResources();
}

function captureRoomDiffSnapshot(room: JamRoomDoc): BroadcastDiffSnapshot {
  return {
    roomId: room.roomId,
    trackId: room.currentTrack?.id || null,
    isPlaying: Boolean(room.isPlaying),
    positionSecRounded: Math.round(Math.max(0, Number(room.positionSec) || 0)),
    allowGuestControl: Boolean(room.allowGuestControl),
    queueKey: Array.isArray(room.queue) ? room.queue.map((t) => t.id).join(',') : '',
  };
}

function startHeartbeat(
  roomId: string,
  uid: string,
  onResumeFromBackground?: () => void
): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (visibilityCleanup) {
    visibilityCleanup();
    visibilityCleanup = null;
  }

  const sendPing = () => {
    if (!db) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }
    lastHeartbeatSentAt = Date.now();
    updateDoc(doc(db, 'jamRooms', roomId), {
      [`participants.${uid}.lastSeenAt`]: lastHeartbeatSentAt,
    }).catch(() => {});
  };

  const armTimer = () => {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      heartbeatTimer = null;
      return;
    }
    heartbeatTimer = setInterval(sendPing, HEARTBEAT_INTERVAL_MS);
  };

  lastHeartbeatSentAt = Date.now();
  armTimer();

  if (typeof document !== 'undefined') {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
      } else {
        // Immediately refresh participant presence & re-sync playback position on wake/foreground
        sendPing();
        onResumeFromBackground?.();
        armTimer();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    visibilityCleanup = () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }
}

function parseJamQueueSnapshot(snap: {
  forEach: (cb: (d: { id: string; data: () => unknown }) => void) => void;
}): JamTrackItem[] {
  const items: JamTrackItem[] = [];
  snap.forEach((docSnap) => {
    const raw = docSnap.data() as Partial<JamTrackItem> | undefined;
    if (!raw || typeof raw.id !== 'string' || !raw.id) return;
    items.push({
      ...(raw as JamTrackItem),
      queueItemId: docSnap.id,
    });
  });
  return items;
}

function getNextJamQueueOrder(items: readonly JamTrackItem[]): number {
  let maxOrder = 0;
  for (const item of items) {
    const candidate =
      typeof item.order === 'number' && Number.isFinite(item.order)
        ? item.order
        : Number(item.addedAt) || 0;
    if (candidate > maxOrder) maxOrder = candidate;
  }
  return maxOrder > 0 ? maxOrder + 1000 : Date.now();
}

function subscribeToJamDoc(
  roomId: string,
  uid: string,
  onRoomUpdate: (room: JamRoomDoc | null, closedMessage?: string) => void,
  onError: (message: string) => void,
  onResumeFromBackground?: () => void,
  expectedGen?: number,
  initialSubQueue: JamTrackItem[] = []
): void {
  if (!db) return;
  if (expectedGen !== undefined && expectedGen !== jamSessionGen) return;
  const activeGen = expectedGen ?? ++jamSessionGen;
  clearJamRoomResources();
  latestSubQueueItems = [...initialSubQueue];
  startHeartbeat(roomId, uid, onResumeFromBackground);

  const emitMergedRoom = () => {
    if (activeGen !== jamSessionGen || !latestRawRoomDoc) return;
    const mergedRoom: JamRoomDoc = {
      ...latestRawRoomDoc,
      queue: mergeOrderedSocialItems(latestRawRoomDoc.queue, latestSubQueueItems, 60),
    };
    lastRoomDiffSnapshot = captureRoomDiffSnapshot(mergedRoom);
    if (mergedRoom.hostUid === uid && mergedRoom.currentTrack?.id) {
      const now = Date.now();
      const evalState = evaluateJamSkipVotes(mergedRoom, now, uid);
      if (evalState.thresholdReached) {
        const skipKey = `${roomId}:${mergedRoom.currentTrack.id}:${mergedRoom.positionUpdatedAt || 0}`;
        const recentlyHandled =
          lastHostVoteSkipKey === skipKey && now - lastHostVoteSkipAt < 5_000;
        if (hostVoteSkipInFlightKey !== skipKey && !recentlyHandled) {
          void executeHostVoteSkip(roomId, mergedRoom.currentTrack.id, uid, skipKey, activeGen);
        }
      }
    }
    onRoomUpdate(mergedRoom);
  };

  activeRoomUnsub = onSnapshot(
    doc(db, 'jamRooms', roomId),
    (snap) => {
      if (activeGen !== jamSessionGen) return;
      if (!snap.exists()) {
        stopJamRoomListeners();
        onRoomUpdate(null, 'Jam room was closed.');
        return;
      }
      const data = snap.data() as JamRoomDoc;
      if (!data.active) {
        stopJamRoomListeners();
        onRoomUpdate(null, 'Host ended this Jam session.');
        return;
      }
      latestRawRoomDoc = data;
      emitMergedRoom();
    },
    (err) => {
      if (activeGen !== jamSessionGen) return;
      stopJamRoomListeners();
      onError(formatFirestoreSocialError(err, 'ECHOLITH Jam'));
    }
  );

  activeQueueUnsub = onSnapshot(
    collection(db, 'jamRooms', roomId, 'queueItems'),
    (snap) => {
      if (activeGen !== jamSessionGen) return;
      latestSubQueueItems = parseJamQueueSnapshot(snap);
      emitMergedRoom();
    },
    () => {
      // Keep parent room stream alive if subcollection read fails transiently
    }
  );
}

export function toJamTrackItem(
  track: TrackItem,
  actor: { uid: string; name: string }
): JamTrackItem | null {
  const base = toSocialTrackSnapshot(track);
  if (!base) return null;
  return sanitizeForFirestore({
    ...base,
    addedByUid: actor.uid,
    addedByName: actor.name,
    addedAt: Date.now(),
  });
}

export async function createJamRoomSession(params: {
  host: { uid: string; name: string; photoURL?: string; supporterTier?: SupporterTier };
  currentTrack: TrackItem | null;
  isPlaying: boolean;
  positionSec: number;
  queue: TrackItem[];
  allowGuestControl?: boolean;
  onRoomUpdate: (room: JamRoomDoc | null, closedMessage?: string) => void;
  onError: (message: string) => void;
  onResumeFromBackground?: () => void;
}): Promise<JamRoomDoc> {
  if (!isFirebaseConfigured || !db) {
    throw new Error('Firebase is not configured');
  }

  const sessionGen = ++jamSessionGen;

  let roomId = generateReadableRoomCode();
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidateRef = doc(db, 'jamRooms', roomId);
    const snap = await getDoc(candidateRef);
    if (sessionGen !== jamSessionGen) {
      throw new Error('Jam session request was cancelled.');
    }
    if (!snap.exists()) {
      break;
    }
    roomId = generateReadableRoomCode();
  }

  const now = Date.now();
  const actor = { uid: params.host.uid, name: params.host.name };
  const serializedCurrent = params.currentTrack ? toJamTrackItem(params.currentTrack, actor) : null;
  const serializedQueue = params.queue
    .map((t) => toJamTrackItem(t, actor))
    .filter((t): t is JamTrackItem => Boolean(t))
    .slice(0, 60);

  if (serializedCurrent && !serializedQueue.some((t) => t.id === serializedCurrent.id)) {
    serializedQueue.unshift(serializedCurrent);
  }

  const initialSubQueue: JamTrackItem[] = serializedQueue.map((item, idx) =>
    sanitizeForFirestore({
      ...item,
      queueItemId: createSecureId('jqi-', 8),
      order: (idx + 1) * 1000,
    })
  );

  const docData: JamRoomDoc = sanitizeForFirestore({
    roomId,
    hostUid: params.host.uid,
    hostName: params.host.name,
    createdAt: now,
    active: true,
    allowGuestControl: Boolean(params.allowGuestControl),
    currentTrack: serializedCurrent,
    isPlaying: Boolean(serializedCurrent && params.isPlaying),
    positionSec: Math.max(0, Number(params.positionSec) || 0),
    positionUpdatedAt: now,
    queue: [],
    queueSchemaVersion: 2,
    participants: {
      [params.host.uid]: {
        name: params.host.name,
        ...(params.host.photoURL ? { photoURL: params.host.photoURL } : {}),
        ...(params.host.supporterTier && params.host.supporterTier !== 'none'
          ? { supporterTier: params.host.supporterTier }
          : {}),
        joinedAt: now,
        lastSeenAt: now,
      },
    },
    updatedByClientId: JAM_CLIENT_ID,
    updatedAt: now,
  });

  await setDoc(doc(db, 'jamRooms', roomId), docData);
  if (initialSubQueue.length > 0) {
    const batch = writeBatch(db);
    for (const item of initialSubQueue) {
      batch.set(doc(db, 'jamRooms', roomId, 'queueItems', item.queueItemId!), item);
    }
    await batch.commit();
  }
  const hydratedDoc: JamRoomDoc = {
    ...docData,
    queue: initialSubQueue,
  };
  if (sessionGen !== jamSessionGen) {
    return hydratedDoc;
  }
  subscribeToJamDoc(
    roomId,
    params.host.uid,
    params.onRoomUpdate,
    params.onError,
    params.onResumeFromBackground,
    sessionGen,
    initialSubQueue
  );
  return hydratedDoc;
}

export async function joinJamRoomSession(params: {
  roomCode: string;
  participant: { uid: string; name: string; photoURL?: string; supporterTier?: SupporterTier };
  onRoomUpdate: (room: JamRoomDoc | null, closedMessage?: string) => void;
  onError: (message: string) => void;
  onResumeFromBackground?: () => void;
}): Promise<JamRoomDoc> {
  if (!isFirebaseConfigured || !db) {
    throw new Error('Firebase is not configured');
  }

  const roomId = normalizeJamRoomCode(params.roomCode);
  if (!roomId) {
    throw new Error('Enter a valid Jam room code (e.g. MNL-4K9A7B2C).');
  }

  const sessionGen = ++jamSessionGen;
  const roomRef = doc(db, 'jamRooms', roomId);
  const snap = await getDoc(roomRef);
  if (sessionGen !== jamSessionGen) {
    throw new Error('Jam session request was cancelled.');
  }
  if (!snap.exists()) {
    throw new Error(`Jam room ${roomId} was not found.`);
  }

  const data = snap.data() as JamRoomDoc;
  if (!data.active) {
    throw new Error(`Jam room ${roomId} has already ended.`);
  }

  const now = Date.now();
  await updateDoc(roomRef, {
    [`participants.${params.participant.uid}`]: sanitizeForFirestore({
      name: params.participant.name,
      ...(params.participant.photoURL ? { photoURL: params.participant.photoURL } : {}),
      ...(params.participant.supporterTier && params.participant.supporterTier !== 'none'
        ? { supporterTier: params.participant.supporterTier }
        : {}),
      joinedAt: now,
      lastSeenAt: now,
    }),
  });

  let initialSubQueue: JamTrackItem[] = [];
  try {
    const queueSnap = await getDocs(collection(db, 'jamRooms', roomId, 'queueItems'));
    initialSubQueue = parseJamQueueSnapshot(queueSnap);
  } catch {
    initialSubQueue = [];
  }

  const hydratedData: JamRoomDoc = {
    ...data,
    queue: mergeOrderedSocialItems(data.queue, initialSubQueue, 60),
  };

  if (sessionGen !== jamSessionGen) {
    return hydratedData;
  }

  subscribeToJamDoc(
    roomId,
    params.participant.uid,
    params.onRoomUpdate,
    params.onError,
    params.onResumeFromBackground,
    sessionGen,
    initialSubQueue
  );
  return hydratedData;
}

export async function leaveJamRoomSession(roomId: string, uid: string): Promise<void> {
  stopJamRoomListeners();
  clearLastActiveJamRoomId();
  if (!isFirebaseConfigured || !db || !roomId || !uid) return;
  try {
    await updateDoc(doc(db, 'jamRooms', roomId), {
      [`participants.${uid}`]: deleteField(),
    });
  } catch {
    // Ignore errors when leaving a room that was already deleted/ended
  }
}

export async function endJamRoomSession(roomId: string): Promise<void> {
  stopJamRoomListeners();
  clearLastActiveJamRoomId();
  if (!isFirebaseConfigured || !db || !roomId) return;
  await updateDoc(doc(db, 'jamRooms', roomId), {
    active: false,
    isPlaying: false,
    updatedByClientId: JAM_CLIENT_ID,
    updatedAt: Date.now(),
  });
}

export async function pushJamPlaybackState(
  roomId: string,
  patch: Partial<{
    currentTrack: JamTrackItem | null;
    isPlaying: boolean;
    positionSec: number;
    queue: JamTrackItem[];
    allowGuestControl: boolean;
  }>
): Promise<void> {
  if (!isFirebaseConfigured || !db || !roomId) return;

  // Cancel queued debounced seek when an explicit playback update fires
  if (patch.currentTrack !== undefined || patch.queue !== undefined) {
    if (seekDebounceTimer) {
      clearTimeout(seekDebounceTimer);
      seekDebounceTimer = null;
    }
  }

  // Diff guard against last known snapshot to preserve Firebase Spark daily write quota
  const prevSnapshot =
    lastRoomDiffSnapshot && lastRoomDiffSnapshot.roomId === roomId
      ? lastRoomDiffSnapshot
      : null;

  let nextSnapshot: BroadcastDiffSnapshot | null = null;
  if (prevSnapshot) {
    const nextTrackId =
      patch.currentTrack !== undefined
        ? patch.currentTrack?.id || null
        : prevSnapshot.trackId;
    const nextPlaying =
      patch.isPlaying !== undefined
        ? Boolean(patch.isPlaying)
        : prevSnapshot.isPlaying;
    const nextPosRounded =
      patch.positionSec !== undefined
        ? Math.round(Math.max(0, Number(patch.positionSec) || 0))
        : prevSnapshot.positionSecRounded;
    const nextAllowGuest =
      patch.allowGuestControl !== undefined
        ? Boolean(patch.allowGuestControl)
        : prevSnapshot.allowGuestControl;
    const nextQueueKey =
      patch.queue !== undefined
        ? patch.queue.map((t) => t.id).join(',')
        : prevSnapshot.queueKey;

    if (
      nextTrackId === prevSnapshot.trackId &&
      nextPlaying === prevSnapshot.isPlaying &&
      nextPosRounded === prevSnapshot.positionSecRounded &&
      nextAllowGuest === prevSnapshot.allowGuestControl &&
      nextQueueKey === prevSnapshot.queueKey
    ) {
      return;
    }

    nextSnapshot = {
      roomId,
      trackId: nextTrackId,
      isPlaying: nextPlaying,
      positionSecRounded: nextPosRounded,
      allowGuestControl: nextAllowGuest,
      queueKey: nextQueueKey,
    };
  }

  const now = Date.now();
  const trackChanged =
    patch.currentTrack !== undefined &&
    (patch.currentTrack?.id || null) !== (prevSnapshot?.trackId ?? null);
  const shouldUpdatePositionTimestamp =
    patch.positionSec !== undefined ||
    trackChanged ||
    (patch.isPlaying !== undefined &&
      (prevSnapshot ? Boolean(patch.isPlaying) !== prevSnapshot.isPlaying : true));

  const isV2Room =
    latestRawRoomDoc?.roomId === roomId &&
    ((latestRawRoomDoc.queueSchemaVersion ?? 0) >= 2 || latestSubQueueItems.length > 0);

  const firestore = db;
  const parentPatch = { ...patch };
  if (patch.queue !== undefined && isV2Room) {
    delete parentPatch.queue;
    const desired = patch.queue.slice(0, 60);
    const desiredIds = new Set(
      desired.map((item) => item.queueItemId).filter((id): id is string => Boolean(id))
    );
    const existingById = new Map<string, JamTrackItem>();
    for (const existing of latestSubQueueItems) {
      if (existing.queueItemId) existingById.set(existing.queueItemId, existing);
    }
    const batch = writeBatch(firestore);
    let batchOps = 0;
    for (const existing of latestSubQueueItems) {
      if (existing.queueItemId && !desiredIds.has(existing.queueItemId)) {
        batch.delete(doc(firestore, 'jamRooms', roomId, 'queueItems', existing.queueItemId));
        batchOps += 1;
      }
    }
    const nextSubItems: JamTrackItem[] = [];
    desired.forEach((item, idx) => {
      const targetOrder = (idx + 1) * 1000;
      if (item.queueItemId && existingById.has(item.queueItemId)) {
        const prev = existingById.get(item.queueItemId)!;
        if (prev.order !== targetOrder) {
          batch.update(doc(firestore, 'jamRooms', roomId, 'queueItems', item.queueItemId), {
            order: targetOrder,
          });
          batchOps += 1;
        }
        nextSubItems.push({ ...prev, order: targetOrder });
      } else {
        const newId = item.queueItemId || createSecureId('jqi-', 8);
        const newItem: JamTrackItem = sanitizeForFirestore({
          ...item,
          queueItemId: newId,
          order: targetOrder,
        });
        batch.set(doc(firestore, 'jamRooms', roomId, 'queueItems', newId), newItem);
        batchOps += 1;
        nextSubItems.push(newItem);
      }
    });
    if (batchOps > 0) {
      await batch.commit();
      latestSubQueueItems = nextSubItems;
    }
  }

  const hasParentFieldChanges = Object.keys(parentPatch).length > 0;
  if (hasParentFieldChanges) {
    await updateDoc(
      doc(db, 'jamRooms', roomId),
      sanitizeForFirestore({
        ...parentPatch,
        ...(trackChanged ? { skipVotes: null } : {}),
        ...(shouldUpdatePositionTimestamp ? { positionUpdatedAt: now } : {}),
        updatedByClientId: JAM_CLIENT_ID,
        updatedAt: now,
      })
    );
  }

  if (nextSnapshot) {
    lastRoomDiffSnapshot = nextSnapshot;
  }
}

/**
 * Debounced (600ms) seek broadcast with diff guard to avoid flooding Firestore during waveform scrubbing.
 */
export function scheduleJamSeekBroadcast(
  roomId: string,
  positionSec: number,
  isPlaying: boolean,
  onError?: (err: unknown) => void
): void {
  if (!isFirebaseConfigured || !db || !roomId) return;
  if (seekDebounceTimer) {
    clearTimeout(seekDebounceTimer);
  }
  seekDebounceTimer = setTimeout(() => {
    seekDebounceTimer = null;
    pushJamPlaybackState(roomId, {
      positionSec: Math.max(0, positionSec),
      isPlaying,
    }).catch((err) => {
      onError?.(err);
    });
  }, SEEK_DEBOUNCE_MS);
}

export async function appendTrackToJamRoom(
  roomId: string,
  existingQueue: JamTrackItem[],
  track: TrackItem,
  actor: { uid: string; name: string }
): Promise<boolean> {
  if (!isFirebaseConfigured || !db || !roomId) return false;
  const jamItem = toJamTrackItem(track, actor);
  if (!jamItem) {
    throw new Error('Local audio files without stream URLs cannot be shared in Jam.');
  }

  const roomRef = doc(db, 'jamRooms', roomId);
  const snap = await getDoc(roomRef);
  if (!snap.exists()) return false;
  const data = snap.data() as JamRoomDoc;
  if (!data.active) return false;

  const queueItemId = createSecureId('jqi-', 8);
  const order = getNextJamQueueOrder(
    existingQueue.length > 0 ? existingQueue : latestSubQueueItems
  );
  const subDoc: JamTrackItem = sanitizeForFirestore({
    ...jamItem,
    queueItemId,
    order,
  });

  await setDoc(doc(db, 'jamRooms', roomId, 'queueItems', queueItemId), subDoc);
  return true;
}

export async function removeTrackFromJamRoom(
  roomId: string,
  existingQueue: JamTrackItem[],
  index: number
): Promise<void> {
  if (!isFirebaseConfigured || !db || !roomId) return;
  const target = existingQueue[index];
  if (target?.queueItemId) {
    await deleteDoc(doc(db, 'jamRooms', roomId, 'queueItems', target.queueItemId));
    return;
  }

  // Legacy v1 array fallback for rooms created before subcollection migration
  const roomRef = doc(db, 'jamRooms', roomId);
  const targetTrackId = target?.id;
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(roomRef);
    if (!snap.exists()) return;
    const data = snap.data() as JamRoomDoc;
    if (!data.active) return;
    const baseQueue = Array.isArray(data.queue) ? data.queue : [];
    let removeIdx = -1;
    if (targetTrackId) {
      if (baseQueue[index]?.id === targetTrackId) {
        removeIdx = index;
      } else {
        removeIdx = baseQueue.findIndex((t) => t.id === targetTrackId);
      }
    } else if (index >= 0 && index < baseQueue.length) {
      removeIdx = index;
    }
    if (removeIdx < 0) return;
    const nextQueue = baseQueue.filter((_, i) => i !== removeIdx);
    tx.update(
      roomRef,
      sanitizeForFirestore({
        queue: nextQueue,
        updatedByClientId: JAM_CLIENT_ID,
        updatedAt: Date.now(),
      })
    );
  });
}

export async function sendJamChatMessage(
  roomId: string,
  _existingMessages: JamChatMessage[] | undefined,
  actor: { uid: string; name: string },
  rawText: string
): Promise<boolean> {
  if (!isFirebaseConfigured || !db || !roomId || !actor.uid) return false;

  const now = Date.now();
  if (now - lastChatSentAt < CHAT_SPAM_COOLDOWN_MS) {
    return false;
  }

  const sanitized = rawText
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_CHAT_TEXT_LEN);

  if (!sanitized) return false;
  lastChatSentAt = now;

  const newMessage: JamChatMessage = {
    id: createSecureId(`msg-${now.toString(36)}-`, 6),
    uid: actor.uid,
    name: (actor.name || 'Listener').trim().slice(0, 40),
    text: sanitized,
    ts: now,
  };

  const roomRef = doc(db, 'jamRooms', roomId);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(roomRef);
    if (!snap.exists()) return false;
    const data = snap.data() as JamRoomDoc;
    if (!data.active) return false;
    const base = Array.isArray(data.messages) ? data.messages : [];
    const nextMessages = [...base, newMessage].slice(-MAX_CHAT_MESSAGES);
    tx.update(
      roomRef,
      sanitizeForFirestore({
        messages: nextMessages,
        updatedAt: now,
      })
    );
    return true;
  });
}

export async function sendJamReaction(
  roomId: string,
  actor: { uid: string; name: string },
  emoji: JamReactionEmoji
): Promise<boolean> {
  if (!isFirebaseConfigured || !db || !roomId || !actor.uid) return false;
  if (!(JAM_REACTION_EMOJIS as readonly string[]).includes(emoji)) return false;

  const now = Date.now();
  if (now - lastReactionSentAt < REACTION_COOLDOWN_MS) {
    return false;
  }
  lastReactionSentAt = now;

  const reaction: JamReactionEvent = {
    id: createSecureId(`rx-${now.toString(36)}-`, 6),
    emoji,
    uid: actor.uid,
    name: (actor.name || 'Listener').trim().slice(0, 32),
    ts: now,
  };

  await updateDoc(
    doc(db, 'jamRooms', roomId),
    sanitizeForFirestore({
      lastReaction: reaction,
      updatedAt: now,
    })
  );
  return true;
}

async function executeHostVoteSkip(
  roomId: string,
  expectedTrackId: string,
  hostUid: string,
  skipKey: string,
  expectedGen: number
): Promise<boolean> {
  if (!isFirebaseConfigured || !db || !roomId || !expectedTrackId || !hostUid) {
    return false;
  }
  if (expectedGen !== jamSessionGen) return false;
  if (hostVoteSkipInFlightKey === skipKey) return false;

  hostVoteSkipInFlightKey = skipKey;
  const roomRef = doc(db, 'jamRooms', roomId);

  try {
    const outcome = await runTransaction(db, async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists()) {
        return { skipped: false, nextTrack: null as JamTrackItem | null };
      }
      const data = snap.data() as JamRoomDoc;
      if (
        !data.active ||
        data.hostUid !== hostUid ||
        !data.currentTrack ||
        data.currentTrack.id !== expectedTrackId
      ) {
        return { skipped: false, nextTrack: null as JamTrackItem | null };
      }

      const now = Date.now();
      const evalState = evaluateJamSkipVotes(data, now, hostUid);
      if (!evalState.thresholdReached) {
        return { skipped: false, nextTrack: null as JamTrackItem | null };
      }

      const effectiveQueue = mergeOrderedSocialItems(data.queue, latestSubQueueItems, 60);
      const nextTrack = selectNextJamTrack(effectiveQueue, expectedTrackId);
      tx.update(
        roomRef,
        sanitizeForFirestore({
          currentTrack: nextTrack,
          isPlaying: Boolean(nextTrack),
          positionSec: 0,
          positionUpdatedAt: now,
          skipVotes: null,
          updatedByClientId: 'jam-vote-skip',
          updatedAt: now,
        })
      );
      return { skipped: true, nextTrack };
    });

    if (outcome.skipped) {
      lastHostVoteSkipKey = skipKey;
      lastHostVoteSkipAt = Date.now();
      if (lastRoomDiffSnapshot && lastRoomDiffSnapshot.roomId === roomId) {
        lastRoomDiffSnapshot = {
          ...lastRoomDiffSnapshot,
          trackId: outcome.nextTrack?.id || null,
          isPlaying: Boolean(outcome.nextTrack),
          positionSecRounded: 0,
        };
      }
    }
    return outcome.skipped;
  } catch (err) {
    console.warn('[JAM VOTE SKIP] Host skip transition skipped:', err);
    return false;
  } finally {
    if (hostVoteSkipInFlightKey === skipKey) {
      hostVoteSkipInFlightKey = null;
    }
  }
}

export async function voteSkipInJamRoom(
  roomId: string,
  trackId: string,
  uid: string
): Promise<{ voted: boolean; skipped: boolean; votes: number; threshold: number }> {
  if (!isFirebaseConfigured || !db || !roomId || !trackId || !uid) {
    return { voted: false, skipped: false, votes: 0, threshold: 2 };
  }

  const roomRef = doc(db, 'jamRooms', roomId);
  const result = await runTransaction(db, async (tx) => {
    const snap = await tx.get(roomRef);
    if (!snap.exists()) {
      return {
        voted: false,
        skipped: false,
        votes: 0,
        threshold: 2,
        nextTrack: null as JamTrackItem | null,
      };
    }

    const data = snap.data() as JamRoomDoc;
    if (!data.active || !data.currentTrack || data.currentTrack.id !== trackId) {
      return {
        voted: false,
        skipped: false,
        votes: 0,
        threshold: 2,
        nextTrack: null as JamTrackItem | null,
      };
    }

    const now = Date.now();
    const evalState = evaluateJamSkipVotes(data, now, uid);
    if (evalState.activeParticipantsCount < 2) {
      return {
        voted: false,
        skipped: false,
        votes: 0,
        threshold: evalState.threshold,
        nextTrack: null as JamTrackItem | null,
      };
    }

    const nextUids = evalState.validVoteUids.includes(uid)
      ? evalState.validVoteUids
      : [...evalState.validVoteUids, uid];
    const isHost = data.hostUid === uid;

    // Only the host mutates playback state directly; guests only write their skip vote
    // and the host's onSnapshot listener executes the skip when threshold is reached.
    if (isHost && nextUids.length >= evalState.threshold) {
      const effectiveQueue = mergeOrderedSocialItems(data.queue, latestSubQueueItems, 60);
      const nextTrack = selectNextJamTrack(effectiveQueue, trackId);
      tx.update(
        roomRef,
        sanitizeForFirestore({
          currentTrack: nextTrack,
          isPlaying: Boolean(nextTrack),
          positionSec: 0,
          positionUpdatedAt: now,
          skipVotes: null,
          updatedByClientId: 'jam-vote-skip',
          updatedAt: now,
        })
      );

      return {
        voted: true,
        skipped: true,
        votes: nextUids.length,
        threshold: evalState.threshold,
        nextTrack,
      };
    }

    tx.update(
      roomRef,
      sanitizeForFirestore({
        skipVotes: {
          trackId,
          uids: nextUids,
        },
        updatedByClientId: JAM_CLIENT_ID,
        updatedAt: now,
      })
    );

    return {
      voted: true,
      skipped: false,
      votes: nextUids.length,
      threshold: evalState.threshold,
      nextTrack: null as JamTrackItem | null,
    };
  });

  if (result.skipped && lastRoomDiffSnapshot && lastRoomDiffSnapshot.roomId === roomId) {
    lastRoomDiffSnapshot = {
      ...lastRoomDiffSnapshot,
      trackId: result.nextTrack?.id || null,
      isPlaying: Boolean(result.nextTrack),
      positionSecRounded: 0,
    };
  }

  return {
    voted: result.voted,
    skipped: result.skipped,
    votes: result.votes,
    threshold: result.threshold,
  };
}
