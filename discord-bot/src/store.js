import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';

const SAVE_DEBOUNCE_MS = 2000;
const MAX_DEDUPE_IDS = 5000;

const USER_STAT_FIELDS = [
  'tracksShared',
  'themesShared',
  'bugsFixed',
  'featuresShipped',
  'invitesCount',
  'hallOfFameCount',
];

function createEmptyUser() {
  return {
    tracksShared: 0,
    themesShared: 0,
    bugsFixed: 0,
    featuresShipped: 0,
    invitesCount: 0,
    hallOfFameCount: 0,
  };
}

function normalizeUser(raw) {
  const out = createEmptyUser();
  if (!raw || typeof raw !== 'object') return out;
  for (const field of USER_STAT_FIELDS) {
    const v = raw[field];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
      out[field] = Math.floor(v);
    }
  }
  return out;
}

function normalizeIdList(raw) {
  if (!Array.isArray(raw)) return [];
  const unique = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== 'string' || !item) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    unique.push(item);
  }
  return unique.length > MAX_DEDUPE_IDS ? unique.slice(-MAX_DEDUPE_IDS) : unique;
}

export function createStore(dataDir, debounceMs = SAVE_DEBOUNCE_MS) {
  const dirPath = path.resolve(dataDir || './data');
  const filePath = path.join(dirPath, 'state.json');
  const tmpPath = path.join(dirPath, 'state.json.tmp');

  let data = {
    users: {},
    invitedBy: {},
    rewardedThreads: [],
    hallOfFameMessages: [],
  };
  let rewardedSet = new Set();
  let hofSet = new Set();
  let saveTimer = null;
  let dirty = false;
  let writeChain = Promise.resolve();

  function ensureDirSync() {
    fs.mkdirSync(dirPath, { recursive: true });
  }

  function serialize() {
    return JSON.stringify(data, null, 2) + '\n';
  }

  function load() {
    ensureDirSync();
    if (!fs.existsSync(filePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const users = {};
      if (raw?.users && typeof raw.users === 'object') {
        for (const [uid, stats] of Object.entries(raw.users)) {
          if (uid) users[uid] = normalizeUser(stats);
        }
      }
      const invitedBy = {};
      if (raw?.invitedBy && typeof raw.invitedBy === 'object') {
        for (const [memberId, inviterId] of Object.entries(raw.invitedBy)) {
          if (memberId && typeof inviterId === 'string' && inviterId) {
            invitedBy[memberId] = inviterId;
          }
        }
      }
      const rewardedThreads = normalizeIdList(raw?.rewardedThreads);
      const hallOfFameMessages = normalizeIdList(raw?.hallOfFameMessages);
      data = { users, invitedBy, rewardedThreads, hallOfFameMessages };
      rewardedSet = new Set(rewardedThreads);
      hofSet = new Set(hallOfFameMessages);
      console.log(
        `[STORE] Loaded ${Object.keys(users).length} user profiles from ${filePath}`
      );
    } catch (err) {
      console.warn('[STORE] Corrupted state.json, starting fresh:', err?.message || err);
      try {
        fs.copyFileSync(filePath, `${filePath}.corrupt`);
      } catch {}
    }
  }

  function flushNow() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!dirty) return writeChain;
    dirty = false;
    const payload = serialize();
    writeChain = writeChain
      .then(async () => {
        await fsp.mkdir(dirPath, { recursive: true });
        await fsp.writeFile(tmpPath, payload, 'utf8');
        await fsp.rename(tmpPath, filePath);
      })
      .catch((err) => {
        dirty = true;
        console.warn('[STORE] Async save error:', err?.message || err);
      });
    return writeChain;
  }

  function flushSync() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!dirty) return;
    try {
      ensureDirSync();
      fs.writeFileSync(tmpPath, serialize(), 'utf8');
      fs.renameSync(tmpPath, filePath);
      dirty = false;
    } catch (err) {
      console.warn('[STORE] Sync save error:', err?.message || err);
    }
  }

  function scheduleSave() {
    dirty = true;
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void flushNow();
    }, debounceMs);
  }

  function ensureUser(userId) {
    if (!data.users[userId]) {
      data.users[userId] = createEmptyUser();
    }
    return data.users[userId];
  }

  function getUserStats(userId) {
    if (!userId || !data.users[userId]) return createEmptyUser();
    return { ...data.users[userId] };
  }

  function incrementUserStat(userId, field, delta = 1) {
    if (!userId || !USER_STAT_FIELDS.includes(field)) return 0;
    const step = Number.isFinite(delta) ? Math.max(0, Math.floor(delta)) : 0;
    if (step === 0) return getUserStats(userId)[field];
    const profile = ensureUser(userId);
    profile[field] += step;
    scheduleSave();
    return profile[field];
  }

  function recordInvite(memberId, inviterId) {
    if (!memberId || !inviterId || memberId === inviterId) {
      return { recorded: false, newCount: getUserStats(inviterId).invitesCount };
    }
    if (data.invitedBy[memberId]) {
      return { recorded: false, newCount: getUserStats(inviterId).invitesCount };
    }
    data.invitedBy[memberId] = inviterId;
    const profile = ensureUser(inviterId);
    profile.invitesCount += 1;
    scheduleSave();
    return { recorded: true, newCount: profile.invitesCount };
  }

  function hasRewardedThread(threadId) {
    return rewardedSet.has(threadId);
  }

  function markThreadRewarded(threadId) {
    if (!threadId || rewardedSet.has(threadId)) return false;
    rewardedSet.add(threadId);
    data.rewardedThreads.push(threadId);
    if (data.rewardedThreads.length > MAX_DEDUPE_IDS) {
      const removed = data.rewardedThreads.shift();
      if (removed) rewardedSet.delete(removed);
    }
    scheduleSave();
    return true;
  }

  function hasHallOfFame(messageId) {
    return hofSet.has(messageId);
  }

  function markHallOfFame(messageId) {
    if (!messageId || hofSet.has(messageId)) return false;
    hofSet.add(messageId);
    data.hallOfFameMessages.push(messageId);
    if (data.hallOfFameMessages.length > MAX_DEDUPE_IDS) {
      const removed = data.hallOfFameMessages.shift();
      if (removed) hofSet.delete(removed);
    }
    scheduleSave();
    return true;
  }

  return {
    filePath,
    load,
    flushNow,
    flushSync,
    getUserStats,
    incrementUserStat,
    recordInvite,
    hasRewardedThread,
    markThreadRewarded,
    hasHallOfFame,
    markHallOfFame,
  };
}

export const store = createStore(config.dataDir);
