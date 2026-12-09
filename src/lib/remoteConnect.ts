// MONOLITH Connect — Cross-Device Presence & Remote Control over Firestore
'use client';

import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  setDoc,
  Unsubscribe,
} from 'firebase/firestore';
import { db, isFirebaseConfigured } from './firebase';
import { isCapacitor, isDesktopApp } from './platform';

export interface RemoteDeviceTrack {
  id: string;
  title: string;
  artist: string;
  album?: string;
  duration?: number;
  coverUrl?: string;
  coverSeed?: string;
  source?: string;
  streamUrl?: string;
  youtubeId?: string;
}

export type RemoteDeviceCommandType =
  | 'play'
  | 'pause'
  | 'toggle'
  | 'next'
  | 'prev'
  | 'seek'
  | 'volume'
  | 'playTrack';

export interface RemoteDeviceCommand {
  id: string;
  type: RemoteDeviceCommandType;
  value?: number;
  track?: RemoteDeviceTrack;
  fromDeviceId: string;
  ts: number;
}

export interface RemoteDeviceDoc {
  id: string;
  name: string;
  platform: string;
  track: RemoteDeviceTrack | null;
  isPlaying: boolean;
  currentTime: number;
  volume: number;
  updatedAt: number;
  pendingCommand?: RemoteDeviceCommand | null;
}

const DEVICE_ID_SESSION_KEY = 'monolith_connect_device_id';
const ONLINE_WINDOW_MS = 60_000;
const COMMAND_TTL_MS = 15_000;
const STALE_DEVICE_PRUNE_MS = 24 * 60 * 60 * 1000;

let cachedDeviceId: string | null = null;
let connectPermissionDenied = false;
const handledCommandIds = new Set<string>();
const prunedDeviceIds = new Set<string>();

function isPermissionDeniedError(err: unknown): boolean {
  const code = String((err as { code?: unknown })?.code || '').toLowerCase();
  const msg = String((err as { message?: unknown })?.message || '').toLowerCase();
  return code.includes('permission-denied') || msg.includes('missing or insufficient permissions');
}

export function resetConnectPermissionState(): void {
  connectPermissionDenied = false;
  handledCommandIds.clear();
  prunedDeviceIds.clear();
}

export function getLocalDeviceId(): string {
  if (cachedDeviceId) return cachedDeviceId;
  if (typeof window === 'undefined') return 'server';
  try {
    const existing = sessionStorage.getItem(DEVICE_ID_SESSION_KEY);
    if (existing && existing.length >= 6) {
      cachedDeviceId = existing;
      return existing;
    }
    const generated = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    sessionStorage.setItem(DEVICE_ID_SESSION_KEY, generated);
    cachedDeviceId = generated;
    return generated;
  } catch {
    cachedDeviceId = `dev_${Math.random().toString(36).slice(2, 10)}`;
    return cachedDeviceId;
  }
}

export function getLocalDeviceMeta(): { id: string; name: string; platform: string } {
  const id = getLocalDeviceId();
  if (typeof navigator === 'undefined') {
    return { id, name: 'ECHOLITH Web', platform: 'web' };
  }
  const ua = navigator.userAgent || '';

  if (isDesktopApp()) {
    if (/Mac/i.test(ua)) return { id, name: 'macOS Desktop', platform: 'desktop' };
    if (/Linux/i.test(ua)) return { id, name: 'Linux Desktop', platform: 'desktop' };
    return { id, name: 'Windows Desktop', platform: 'desktop' };
  }

  if (isCapacitor()) {
    if (/iPhone|iPad|iPod/i.test(ua)) return { id, name: 'iOS App', platform: 'ios' };
    return { id, name: 'Android App', platform: 'android' };
  }

  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  let browser = 'Web';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';
  else if (/Chrome\//i.test(ua)) browser = 'Chrome';

  if (isMobile) {
    const os = /iPhone|iPad|iPod/i.test(ua) ? 'iOS' : 'Android';
    return { id, name: `${os} ${browser}`, platform: 'mobile-web' };
  }
  return { id, name: `${browser} Web`, platform: 'web' };
}

export function isDeviceOnline(device: RemoteDeviceDoc, now: number = Date.now()): boolean {
  return typeof device.updatedAt === 'number' && now - device.updatedAt < ONLINE_WINDOW_MS;
}

function sanitizeTrack(track: RemoteDeviceTrack | null | undefined): RemoteDeviceTrack | null {
  if (!track || !track.id) return null;
  const clean: RemoteDeviceTrack = {
    id: String(track.id),
    title: String(track.title || 'Unknown Title'),
    artist: String(track.artist || 'Unknown Artist'),
  };
  if (track.album) clean.album = String(track.album);
  if (typeof track.duration === 'number' && Number.isFinite(track.duration)) {
    clean.duration = Math.round(track.duration);
  }
  if (track.coverUrl) clean.coverUrl = String(track.coverUrl);
  if (track.coverSeed) clean.coverSeed = String(track.coverSeed);
  if (track.source) clean.source = String(track.source);
  if (track.streamUrl) clean.streamUrl = String(track.streamUrl);
  if (track.youtubeId) clean.youtubeId = String(track.youtubeId);
  return clean;
}

export async function publishDevicePresence(
  uid: string,
  state: {
    track: RemoteDeviceTrack | null;
    isPlaying: boolean;
    currentTime: number;
    volume: number;
  }
): Promise<void> {
  if (!uid || !db || !isFirebaseConfigured || connectPermissionDenied) return;
  const meta = getLocalDeviceMeta();
  const ref = doc(db, 'users', uid, 'devices', meta.id);

  try {
    await setDoc(
      ref,
      {
        id: meta.id,
        name: meta.name,
        platform: meta.platform,
        track: sanitizeTrack(state.track),
        isPlaying: Boolean(state.isPlaying),
        currentTime: Number.isFinite(state.currentTime) ? Math.max(0, state.currentTime) : 0,
        volume: Number.isFinite(state.volume) ? Math.max(0, Math.min(1, state.volume)) : 0.8,
        updatedAt: Date.now(),
      },
      { merge: true }
    );
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      connectPermissionDenied = true;
    }
  }
}

export async function sendRemoteCommand(
  uid: string,
  targetDeviceId: string,
  command: {
    type: RemoteDeviceCommandType;
    value?: number;
    track?: RemoteDeviceTrack;
  }
): Promise<boolean> {
  if (!uid || !targetDeviceId || !db || !isFirebaseConfigured || connectPermissionDenied) {
    return false;
  }
  const fromDeviceId = getLocalDeviceId();
  const ref = doc(db, 'users', uid, 'devices', targetDeviceId);
  const payload: RemoteDeviceCommand = {
    id: `cmd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    type: command.type,
    fromDeviceId,
    ts: Date.now(),
    ...(typeof command.value === 'number' && Number.isFinite(command.value)
      ? { value: command.value }
      : {}),
    ...(command.track ? { track: sanitizeTrack(command.track) || undefined } : {}),
  };

  try {
    await setDoc(ref, { pendingCommand: payload }, { merge: true });
    return true;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      connectPermissionDenied = true;
    }
    return false;
  }
}

export async function clearPendingCommand(uid: string): Promise<void> {
  if (!uid || !db || !isFirebaseConfigured || connectPermissionDenied) return;
  const ref = doc(db, 'users', uid, 'devices', getLocalDeviceId());
  try {
    await setDoc(ref, { pendingCommand: null }, { merge: true });
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      connectPermissionDenied = true;
    }
  }
}

export function subscribeUserDevices(
  uid: string,
  onDevices: (devices: RemoteDeviceDoc[]) => void
): Unsubscribe {
  if (!uid || !db || !isFirebaseConfigured || connectPermissionDenied) {
    onDevices([]);
    return () => {};
  }

  const colRef = collection(db, 'users', uid, 'devices');
  const myId = getLocalDeviceId();
  return onSnapshot(
    colRef,
    (snap) => {
      const now = Date.now();
      const list: RemoteDeviceDoc[] = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data() as Partial<RemoteDeviceDoc>;
        if (!data || typeof data.updatedAt !== 'number') return;
        if (docSnap.id !== myId && now - data.updatedAt > STALE_DEVICE_PRUNE_MS) {
          if (!prunedDeviceIds.has(docSnap.id) && db) {
            prunedDeviceIds.add(docSnap.id);
            void deleteDoc(doc(db, 'users', uid, 'devices', docSnap.id)).catch(() => {});
          }
          return;
        }
        list.push({
          id: data.id || docSnap.id,
          name: data.name || 'ECHOLITH Device',
          platform: data.platform || 'web',
          track: data.track || null,
          isPlaying: Boolean(data.isPlaying),
          currentTime: typeof data.currentTime === 'number' ? data.currentTime : 0,
          volume: typeof data.volume === 'number' ? data.volume : 0.8,
          updatedAt: data.updatedAt,
          pendingCommand: data.pendingCommand || null,
        });
      });
      list.sort((a, b) => b.updatedAt - a.updatedAt);
      onDevices(list);
    },
    (err) => {
      if (isPermissionDeniedError(err)) {
        connectPermissionDenied = true;
      }
      onDevices([]);
    }
  );
}

export function subscribeIncomingCommands(
  uid: string,
  onCommand: (cmd: RemoteDeviceCommand) => void
): Unsubscribe {
  if (!uid || !db || !isFirebaseConfigured || connectPermissionDenied) {
    return () => {};
  }

  const myId = getLocalDeviceId();
  const docRef = doc(db, 'users', uid, 'devices', myId);
  return onSnapshot(
    docRef,
    (snap) => {
      if (!snap.exists()) return;
      const data = snap.data() as Partial<RemoteDeviceDoc>;
      const cmd = data?.pendingCommand;
      if (!cmd || !cmd.id || !cmd.type) return;
      if (cmd.fromDeviceId === myId) return;
      if (handledCommandIds.has(cmd.id)) return;

      handledCommandIds.add(cmd.id);
      if (handledCommandIds.size > 60) {
        const first = handledCommandIds.values().next().value;
        if (first) handledCommandIds.delete(first);
      }

      const isFresh = typeof cmd.ts === 'number' && Date.now() - cmd.ts < COMMAND_TTL_MS;
      void clearPendingCommand(uid);
      if (isFresh) {
        onCommand(cmd);
      }
    },
    (err) => {
      if (isPermissionDeniedError(err)) {
        connectPermissionDenied = true;
      }
    }
  );
}
