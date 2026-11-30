// MONOLITH Jam Engine — Real-Time Listen Together Synchronization via Firestore
'use client';

import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteField,
  onSnapshot,
  Unsubscribe,
} from 'firebase/firestore';
import { db, isFirebaseConfigured } from './firebase';
import {
  SocialTrackSnapshot,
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
  participants: Record<string, JamParticipant>;
  updatedByClientId?: string;
  updatedAt?: number;
}

export const JAM_CLIENT_ID =
  typeof window !== 'undefined'
    ? `jam-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`
    : 'jam-server';

const CODE_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const HEARTBEAT_INTERVAL_MS = 120_000;
const SEEK_DEBOUNCE_MS = 600;

let activeRoomUnsub: Unsubscribe | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let visibilityCleanup: (() => void) | null = null;
let lastHeartbeatSentAt = 0;
let seekDebounceTimer: ReturnType<typeof setTimeout> | null = null;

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
  if (upper.startsWith('MNL-')) return upper;
  const clean = upper.replace(/^MNL/, '');
  return `MNL-${clean}`;
}

function generateReadableRoomCode(): string {
  let suffix = '';
  for (let i = 0; i < 4; i++) {
    suffix += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  }
  return `MNL-${suffix}`;
}

export function buildJamInviteUrl(roomId: string): string {
  if (typeof window === 'undefined') return '';
  const base = `${window.location.origin}${window.location.pathname}`;
  return `${base}?jam=${encodeURIComponent(roomId)}`;
}

export function stopJamRoomListeners(): void {
  if (activeRoomUnsub) {
    try {
      activeRoomUnsub();
    } catch {}
    activeRoomUnsub = null;
  }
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

function startHeartbeat(roomId: string, uid: string): void {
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
        if (Date.now() - lastHeartbeatSentAt >= HEARTBEAT_INTERVAL_MS) {
          sendPing();
        }
        armTimer();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    visibilityCleanup = () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }
}

function subscribeToJamDoc(
  roomId: string,
  uid: string,
  onRoomUpdate: (room: JamRoomDoc | null, closedMessage?: string) => void,
  onError: (message: string) => void
): void {
  if (!db) return;
  stopJamRoomListeners();
  startHeartbeat(roomId, uid);

  activeRoomUnsub = onSnapshot(
    doc(db, 'jamRooms', roomId),
    (snap) => {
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
      lastRoomDiffSnapshot = captureRoomDiffSnapshot(data);
      onRoomUpdate(data);
    },
    (err) => {
      stopJamRoomListeners();
      onError(formatFirestoreSocialError(err, 'MONOLITH Jam'));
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
}): Promise<JamRoomDoc> {
  if (!isFirebaseConfigured || !db) {
    throw new Error('Firebase is not configured');
  }

  let roomId = generateReadableRoomCode();
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidateRef = doc(db, 'jamRooms', roomId);
    const snap = await getDoc(candidateRef);
    if (!snap.exists() || snap.data()?.active === false) {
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
    queue: serializedQueue,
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
  subscribeToJamDoc(roomId, params.host.uid, params.onRoomUpdate, params.onError);
  return docData;
}

export async function joinJamRoomSession(params: {
  roomCode: string;
  participant: { uid: string; name: string; photoURL?: string; supporterTier?: SupporterTier };
  onRoomUpdate: (room: JamRoomDoc | null, closedMessage?: string) => void;
  onError: (message: string) => void;
}): Promise<JamRoomDoc> {
  if (!isFirebaseConfigured || !db) {
    throw new Error('Firebase is not configured');
  }

  const roomId = normalizeJamRoomCode(params.roomCode);
  if (!roomId) {
    throw new Error('Enter a valid Jam room code (e.g. MNL-4K9A).');
  }

  const roomRef = doc(db, 'jamRooms', roomId);
  const snap = await getDoc(roomRef);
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

  subscribeToJamDoc(roomId, params.participant.uid, params.onRoomUpdate, params.onError);
  return data;
}

export async function leaveJamRoomSession(roomId: string, uid: string): Promise<void> {
  stopJamRoomListeners();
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
  if (lastRoomDiffSnapshot && lastRoomDiffSnapshot.roomId === roomId) {
    const nextTrackId =
      patch.currentTrack !== undefined
        ? patch.currentTrack?.id || null
        : lastRoomDiffSnapshot.trackId;
    const nextPlaying =
      patch.isPlaying !== undefined
        ? Boolean(patch.isPlaying)
        : lastRoomDiffSnapshot.isPlaying;
    const nextPosRounded =
      patch.positionSec !== undefined
        ? Math.round(Math.max(0, Number(patch.positionSec) || 0))
        : lastRoomDiffSnapshot.positionSecRounded;
    const nextAllowGuest =
      patch.allowGuestControl !== undefined
        ? Boolean(patch.allowGuestControl)
        : lastRoomDiffSnapshot.allowGuestControl;
    const nextQueueKey =
      patch.queue !== undefined
        ? patch.queue.map((t) => t.id).join(',')
        : lastRoomDiffSnapshot.queueKey;

    if (
      nextTrackId === lastRoomDiffSnapshot.trackId &&
      nextPlaying === lastRoomDiffSnapshot.isPlaying &&
      nextPosRounded === lastRoomDiffSnapshot.positionSecRounded &&
      nextAllowGuest === lastRoomDiffSnapshot.allowGuestControl &&
      nextQueueKey === lastRoomDiffSnapshot.queueKey
    ) {
      return;
    }

    lastRoomDiffSnapshot = {
      roomId,
      trackId: nextTrackId,
      isPlaying: nextPlaying,
      positionSecRounded: nextPosRounded,
      allowGuestControl: nextAllowGuest,
      queueKey: nextQueueKey,
    };
  }

  const now = Date.now();
  await updateDoc(
    doc(db, 'jamRooms', roomId),
    sanitizeForFirestore({
      ...patch,
      positionUpdatedAt: now,
      updatedByClientId: JAM_CLIENT_ID,
      updatedAt: now,
    })
  );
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

  const nextQueue = [...existingQueue, jamItem].slice(-60);
  await updateDoc(
    doc(db, 'jamRooms', roomId),
    sanitizeForFirestore({
      queue: nextQueue,
      updatedByClientId: JAM_CLIENT_ID,
      updatedAt: Date.now(),
    })
  );
  return true;
}

export async function removeTrackFromJamRoom(
  roomId: string,
  existingQueue: JamTrackItem[],
  index: number
): Promise<void> {
  if (!isFirebaseConfigured || !db || !roomId) return;
  const nextQueue = existingQueue.filter((_, i) => i !== index);
  await updateDoc(
    doc(db, 'jamRooms', roomId),
    sanitizeForFirestore({
      queue: nextQueue,
      updatedByClientId: JAM_CLIENT_ID,
      updatedAt: Date.now(),
    })
  );
}
