// MONOLITH — Persistent User Activity & Listening Telemetry Store (/app/data/usage.json)
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  getAccessStorePath,
  getAccessStoreSnapshot,
  getSuperAdminEmails,
  isValidEmailFormat,
  normalizeEmail,
} from './accessStore';

export type UsagePlatform = 'web' | 'mobile' | 'desktop';
export type UsagePeriod = 'all' | '7d' | 'today';

export interface DailyUsageBucket {
  activeSec: number;
  listeningSec: number;
  tracks: number;
}

export interface UserUsageRecord {
  email: string;
  displayName?: string;
  photoUrl?: string;
  totalActiveSec: number;
  totalListeningSec: number;
  tracksPlayed: number;
  sessionsCount: number;
  firstSeenAt: number;
  lastSeenAt: number;
  lastPlatform?: UsagePlatform;
  daily: Record<string, DailyUsageBucket>;
}

export interface UsageStoreData {
  users: Record<string, UserUsageRecord>;
  updatedAt: number;
}

export interface UsageHeartbeatInput {
  email: string;
  displayName?: string;
  photoUrl?: string;
  deltaActiveSec?: number;
  deltaListeningSec?: number;
  tracksDelta?: number;
  platform?: string;
  newSession?: boolean;
}

export interface AdminUsageUserRow {
  email: string;
  displayName: string;
  photoUrl?: string;
  activeSec: number;
  listeningSec: number;
  tracksPlayed: number;
  totalActiveSec: number;
  totalListeningSec: number;
  totalTracksPlayed: number;
  sessionsCount: number;
  firstSeenAt: number | null;
  lastSeenAt: number | null;
  lastPlatform: UsagePlatform | null;
  isOnline: boolean;
  isSuperAdmin: boolean;
  isWhitelisted: boolean;
}

export interface AdminUsageSummary {
  totalUsers: number;
  activeUsersInPeriod: number;
  onlineNow: number;
  totalActiveSec: number;
  totalListeningSec: number;
  totalTracksPlayed: number;
}

export interface AdminUsageReport {
  period: UsagePeriod;
  generatedAt: number;
  onlineWindowSec: number;
  storePath: string;
  summary: AdminUsageSummary;
  users: AdminUsageUserRow[];
}

const MAX_DAILY_RETENTION_DAYS = 90;
const ONLINE_WINDOW_MS = 150_000; // 2.5 minutes
const MAX_USAGE_USERS = 5000;
const FLUSH_DEBOUNCE_MS = 15_000; // At most once every 15 seconds

interface UsageMemoryState {
  loaded: boolean;
  path: string;
  store: UsageStoreData;
  dirty: boolean;
  flushTimer: ReturnType<typeof setTimeout> | null;
  lastFlushAt: number;
}

const globalUsageStore = globalThis as typeof globalThis & {
  __monolithUsageQueue?: Promise<unknown>;
  __monolithUsageMem?: UsageMemoryState;
};

export function getUsageStorePath(): string {
  const envOverride =
    process.env.MONOLITH_USAGE_PATH?.trim() || process.env.USAGE_STORE_PATH?.trim();
  if (envOverride) {
    return envOverride;
  }
  return path.join(path.dirname(getAccessStorePath()), 'usage.json');
}

function createEmptyUsageStore(): UsageStoreData {
  return {
    users: {},
    updatedAt: 0,
  };
}

function toSafeNonNegInt(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num);
}

function sanitizePlatform(raw: unknown): UsagePlatform | undefined {
  if (raw === 'mobile' || raw === 'desktop' || raw === 'web') {
    return raw;
  }
  return undefined;
}

function sanitizePhotoUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return undefined;
  return trimmed.slice(0, 400);
}

function getDateKeyUtc(ts = Date.now()): string {
  return new Date(ts).toISOString().slice(0, 10);
}

function buildRecentDateKeys(days: number, now = Date.now()): string[] {
  const keys: string[] = [];
  for (let i = 0; i < days; i++) {
    keys.push(getDateKeyUtc(now - i * 86_400_000));
  }
  return keys;
}

function pruneDailyBuckets(
  daily: Record<string, DailyUsageBucket>,
  now = Date.now()
): Record<string, DailyUsageBucket> {
  const cutoffKey = getDateKeyUtc(now - (MAX_DAILY_RETENTION_DAYS - 1) * 86_400_000);
  const next: Record<string, DailyUsageBucket> = {};
  for (const [dateKey, bucket] of Object.entries(daily)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || dateKey < cutoffKey) continue;
    next[dateKey] = {
      activeSec: toSafeNonNegInt(bucket.activeSec),
      listeningSec: toSafeNonNegInt(bucket.listeningSec),
      tracks: toSafeNonNegInt(bucket.tracks),
    };
  }
  return next;
}

function normalizeUsageStore(raw: unknown): UsageStoreData {
  if (!raw || typeof raw !== 'object') return createEmptyUsageStore();
  const obj = raw as Record<string, unknown>;
  const rawUsers =
    obj.users && typeof obj.users === 'object' ? (obj.users as Record<string, unknown>) : {};
  const users: Record<string, UserUsageRecord> = {};

  for (const [rawKey, rawVal] of Object.entries(rawUsers)) {
    if (!rawVal || typeof rawVal !== 'object') continue;
    const item = rawVal as Record<string, unknown>;
    const email = normalizeEmail(typeof item.email === 'string' ? item.email : rawKey);
    if (!email || !isValidEmailFormat(email)) continue;

    const rawDaily =
      item.daily && typeof item.daily === 'object' ? (item.daily as Record<string, unknown>) : {};
    const daily: Record<string, DailyUsageBucket> = {};
    for (const [dayKey, dayVal] of Object.entries(rawDaily)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey) || !dayVal || typeof dayVal !== 'object') continue;
      const b = dayVal as Record<string, unknown>;
      daily[dayKey] = {
        activeSec: toSafeNonNegInt(b.activeSec),
        listeningSec: toSafeNonNegInt(b.listeningSec),
        tracks: toSafeNonNegInt(b.tracks),
      };
    }

    const firstSeenAt = toSafeNonNegInt(item.firstSeenAt);
    const lastSeenAt = toSafeNonNegInt(item.lastSeenAt);
    const platform = sanitizePlatform(item.lastPlatform);
    const displayName =
      typeof item.displayName === 'string' && item.displayName.trim()
        ? item.displayName.trim().slice(0, 80)
        : undefined;
    const photoUrl = sanitizePhotoUrl(item.photoUrl);

    users[email] = {
      email,
      ...(displayName ? { displayName } : {}),
      ...(photoUrl ? { photoUrl } : {}),
      totalActiveSec: toSafeNonNegInt(item.totalActiveSec),
      totalListeningSec: toSafeNonNegInt(item.totalListeningSec),
      tracksPlayed: toSafeNonNegInt(item.tracksPlayed),
      sessionsCount: toSafeNonNegInt(item.sessionsCount),
      firstSeenAt,
      lastSeenAt,
      ...(platform ? { lastPlatform: platform } : {}),
      daily: pruneDailyBuckets(daily),
    };
  }

  return {
    users,
    updatedAt: toSafeNonNegInt(obj.updatedAt),
  };
}

function getUsageMemState(): UsageMemoryState {
  const currentPath = getUsageStorePath();
  if (!globalUsageStore.__monolithUsageMem || globalUsageStore.__monolithUsageMem.path !== currentPath) {
    if (globalUsageStore.__monolithUsageMem?.flushTimer) {
      clearTimeout(globalUsageStore.__monolithUsageMem.flushTimer);
    }
    globalUsageStore.__monolithUsageMem = {
      loaded: false,
      path: currentPath,
      store: createEmptyUsageStore(),
      dirty: false,
      flushTimer: null,
      lastFlushAt: 0,
    };
  }
  return globalUsageStore.__monolithUsageMem;
}

function pruneExcessUsers(store: UsageStoreData): boolean {
  const emails = Object.keys(store.users);
  if (emails.length <= MAX_USAGE_USERS) return false;

  const superAdminSet = new Set(getSuperAdminEmails());
  // Evict oldest inactive non-admin users first
  const candidates = emails
    .filter((email) => !superAdminSet.has(email))
    .sort((a, b) => {
      const recA = store.users[a];
      const recB = store.users[b];
      const tsA = recA?.lastSeenAt || recA?.firstSeenAt || 0;
      const tsB = recB?.lastSeenAt || recB?.firstSeenAt || 0;
      return tsA - tsB;
    });

  let excess = emails.length - MAX_USAGE_USERS;
  for (const email of candidates) {
    if (excess <= 0) break;
    delete store.users[email];
    excess -= 1;
  }
  return true;
}

function runSerialized<T>(fn: () => Promise<T>): Promise<T> {
  const prev = globalUsageStore.__monolithUsageQueue || Promise.resolve();
  const next = prev.then(fn, fn);
  globalUsageStore.__monolithUsageQueue = next.catch(() => {});
  return next;
}

async function readUsageStoreUnlocked(): Promise<UsageStoreData> {
  const mem = getUsageMemState();
  if (mem.loaded) {
    return mem.store;
  }

  const targetPath = mem.path;
  try {
    const raw = await fs.readFile(/*turbopackIgnore: true*/ targetPath, 'utf8');
    mem.store = normalizeUsageStore(JSON.parse(raw));
    if (pruneExcessUsers(mem.store)) {
      mem.dirty = true;
      scheduleUsageFlush();
    }
    mem.loaded = true;
    return mem.store;
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === 'ENOENT') {
      mem.store = createEmptyUsageStore();
      mem.loaded = true;
      return mem.store;
    }
    console.warn('[USAGE STORE] Failed reading usage.json, starting empty:', err);
    mem.store = createEmptyUsageStore();
    mem.loaded = true;
    return mem.store;
  }
}

async function writeUsageStoreUnlocked(data: UsageStoreData): Promise<void> {
  const targetPath = getUsageStorePath();
  const dir = path.dirname(targetPath);
  await fs.mkdir(/*turbopackIgnore: true*/ dir, { recursive: true });

  const tmpPath = `${targetPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    await fs.writeFile(
      /*turbopackIgnore: true*/ tmpPath,
      `${JSON.stringify(data, null, 2)}\n`,
      'utf8'
    );
    await fs.rename(/*turbopackIgnore: true*/ tmpPath, /*turbopackIgnore: true*/ targetPath);
  } catch (err) {
    await fs.unlink(/*turbopackIgnore: true*/ tmpPath).catch(() => {});
    throw err;
  }
}

async function flushUsageStoreNow(): Promise<void> {
  const mem = getUsageMemState();
  if (!mem.dirty || !mem.loaded) return;
  mem.dirty = false;
  mem.lastFlushAt = Date.now();
  pruneExcessUsers(mem.store);

  try {
    await writeUsageStoreUnlocked(mem.store);
  } catch (err) {
    mem.dirty = true;
    console.warn('[USAGE STORE] Debounced disk flush failed:', err);
  }
}

function scheduleUsageFlush(): void {
  const mem = getUsageMemState();
  mem.dirty = true;
  if (mem.flushTimer) {
    return; // Already scheduled within the 15s throttle window
  }
  const elapsed = Date.now() - mem.lastFlushAt;
  const delay = Math.max(1000, FLUSH_DEBOUNCE_MS - elapsed);

  mem.flushTimer = setTimeout(() => {
    mem.flushTimer = null;
    void runSerialized(() => flushUsageStoreNow());
  }, delay);
  if (typeof mem.flushTimer.unref === 'function') {
    mem.flushTimer.unref();
  }
}

function clampHeartbeatDelta(raw: unknown, maxVal: number): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(maxVal, Math.round(num));
}

export async function recordUsageHeartbeat(
  input: UsageHeartbeatInput
): Promise<UserUsageRecord> {
  const email = normalizeEmail(input.email);
  if (!email || !isValidEmailFormat(email)) {
    throw new Error('Valid user email is required.');
  }

  const deltaActiveSec = clampHeartbeatDelta(input.deltaActiveSec, 120);
  const deltaListeningSec = clampHeartbeatDelta(input.deltaListeningSec, 120);
  const tracksDelta = clampHeartbeatDelta(input.tracksDelta, 5);
  const platform = sanitizePlatform(input.platform) || 'web';
  const displayName =
    typeof input.displayName === 'string' && input.displayName.trim()
      ? input.displayName.trim().slice(0, 80)
      : undefined;
  const photoUrl = sanitizePhotoUrl(input.photoUrl);

  return runSerialized(async () => {
    const store = await readUsageStoreUnlocked();
    const now = Date.now();
    const todayKey = getDateKeyUtc(now);
    const existing = store.users[email];

    const daily = pruneDailyBuckets(existing?.daily ? { ...existing.daily } : {}, now);
    const prevToday = daily[todayKey] || { activeSec: 0, listeningSec: 0, tracks: 0 };

    daily[todayKey] = {
      activeSec: prevToday.activeSec + deltaActiveSec,
      listeningSec: prevToday.listeningSec + deltaListeningSec,
      tracks: prevToday.tracks + tracksDelta,
    };

    const hasActivity =
      deltaActiveSec > 0 || deltaListeningSec > 0 || tracksDelta > 0 || Boolean(input.newSession);
    const nextSessions = existing
      ? existing.sessionsCount === 0
        ? hasActivity
          ? 1
          : 0
        : existing.sessionsCount + (input.newSession ? 1 : 0)
      : 1;

    const updatedRecord: UserUsageRecord = {
      email,
      ...(displayName || existing?.displayName
        ? { displayName: displayName || existing?.displayName }
        : {}),
      ...(photoUrl || existing?.photoUrl ? { photoUrl: photoUrl || existing?.photoUrl } : {}),
      totalActiveSec: (existing?.totalActiveSec || 0) + deltaActiveSec,
      totalListeningSec: (existing?.totalListeningSec || 0) + deltaListeningSec,
      tracksPlayed: (existing?.tracksPlayed || 0) + tracksDelta,
      sessionsCount: nextSessions,
      firstSeenAt: existing?.firstSeenAt || now,
      lastSeenAt: now,
      lastPlatform: platform,
      daily,
    };

    store.users[email] = updatedRecord;
    store.updatedAt = now;
    pruneExcessUsers(store);
    scheduleUsageFlush();
    return updatedRecord;
  });
}

/**
 * Idempotently ensures an allowed user exists in usage.json (with zero counters)
 * so openAccess / invited users immediately appear in Top Users without faking activity.
 */
export async function ensureUserInUsageStore(
  rawEmail: string,
  rawDisplayName?: string
): Promise<void> {
  const email = normalizeEmail(rawEmail);
  if (!email || !isValidEmailFormat(email)) return;

  const cleanDisplayName =
    typeof rawDisplayName === 'string' && rawDisplayName.trim()
      ? rawDisplayName.trim().slice(0, 80)
      : undefined;

  return runSerialized(async () => {
    const store = await readUsageStoreUnlocked();
    const existing = store.users[email];

    if (!existing) {
      const now = Date.now();
      store.users[email] = {
        email,
        ...(cleanDisplayName ? { displayName: cleanDisplayName } : {}),
        totalActiveSec: 0,
        totalListeningSec: 0,
        tracksPlayed: 0,
        sessionsCount: 0,
        firstSeenAt: now,
        lastSeenAt: 0,
        daily: {},
      };
      store.updatedAt = now;
      pruneExcessUsers(store);
      scheduleUsageFlush();
      return;
    }

    if (cleanDisplayName && !existing.displayName) {
      store.users[email] = {
        ...existing,
        displayName: cleanDisplayName,
      };
      store.updatedAt = Date.now();
      scheduleUsageFlush();
    }
  });
}

function sumPeriodMetrics(
  rec: UserUsageRecord | undefined,
  period: UsagePeriod,
  todayKey: string,
  last7Keys: string[]
): { activeSec: number; listeningSec: number; tracksPlayed: number } {
  if (!rec) {
    return { activeSec: 0, listeningSec: 0, tracksPlayed: 0 };
  }
  if (period === 'all') {
    return {
      activeSec: rec.totalActiveSec,
      listeningSec: rec.totalListeningSec,
      tracksPlayed: rec.tracksPlayed,
    };
  }
  if (period === 'today') {
    const bucket = rec.daily[todayKey];
    return {
      activeSec: bucket?.activeSec || 0,
      listeningSec: bucket?.listeningSec || 0,
      tracksPlayed: bucket?.tracks || 0,
    };
  }

  let activeSec = 0;
  let listeningSec = 0;
  let tracksPlayed = 0;
  for (const key of last7Keys) {
    const bucket = rec.daily[key];
    if (!bucket) continue;
    activeSec += bucket.activeSec;
    listeningSec += bucket.listeningSec;
    tracksPlayed += bucket.tracks;
  }
  return { activeSec, listeningSec, tracksPlayed };
}

export async function getAdminUsageReport(
  period: UsagePeriod = 'all'
): Promise<AdminUsageReport> {
  const [usageStore, accessStore] = await Promise.all([
    runSerialized(() => readUsageStoreUnlocked()),
    getAccessStoreSnapshot(),
  ]);

  const now = Date.now();
  const todayKey = getDateKeyUtc(now);
  const last7Keys = buildRecentDateKeys(7, now);

  const superAdminSet = new Set(getSuperAdminEmails());
  const whitelistedSet = new Set(accessStore.allowedEmails);
  const allEmails = new Set<string>([
    ...Object.keys(usageStore.users),
    ...accessStore.allowedEmails,
    ...superAdminSet,
  ]);

  const rows: AdminUsageUserRow[] = [];
  let onlineNow = 0;
  let activeUsersInPeriod = 0;
  let totalActiveSec = 0;
  let totalListeningSec = 0;
  let totalTracksPlayed = 0;

  for (const email of allEmails) {
    const rec = usageStore.users[email];
    const metrics = sumPeriodMetrics(rec, period, todayKey, last7Keys);
    const isOnline = Boolean(rec && rec.lastSeenAt > 0 && now - rec.lastSeenAt <= ONLINE_WINDOW_MS);

    if (isOnline) onlineNow += 1;
    if (metrics.activeSec > 0 || metrics.listeningSec > 0 || metrics.tracksPlayed > 0) {
      activeUsersInPeriod += 1;
    }

    totalActiveSec += metrics.activeSec;
    totalListeningSec += metrics.listeningSec;
    totalTracksPlayed += metrics.tracksPlayed;

    rows.push({
      email,
      displayName: rec?.displayName || email.split('@')[0] || email,
      ...(rec?.photoUrl ? { photoUrl: rec.photoUrl } : {}),
      activeSec: metrics.activeSec,
      listeningSec: metrics.listeningSec,
      tracksPlayed: metrics.tracksPlayed,
      totalActiveSec: rec?.totalActiveSec || 0,
      totalListeningSec: rec?.totalListeningSec || 0,
      totalTracksPlayed: rec?.tracksPlayed || 0,
      sessionsCount: rec?.sessionsCount || 0,
      firstSeenAt: rec?.firstSeenAt || null,
      lastSeenAt: rec?.lastSeenAt || null,
      lastPlatform: rec?.lastPlatform || null,
      isOnline,
      isSuperAdmin: superAdminSet.has(email),
      isWhitelisted: whitelistedSet.has(email),
    });
  }

  rows.sort((a, b) => {
    if (b.activeSec !== a.activeSec) return b.activeSec - a.activeSec;
    if (b.listeningSec !== a.listeningSec) return b.listeningSec - a.listeningSec;
    if ((b.lastSeenAt || 0) !== (a.lastSeenAt || 0)) {
      return (b.lastSeenAt || 0) - (a.lastSeenAt || 0);
    }
    return a.email.localeCompare(b.email);
  });

  return {
    period,
    generatedAt: now,
    onlineWindowSec: Math.round(ONLINE_WINDOW_MS / 1000),
    storePath: getUsageStorePath(),
    summary: {
      totalUsers: rows.length,
      activeUsersInPeriod,
      onlineNow,
      totalActiveSec,
      totalListeningSec,
      totalTracksPlayed,
    },
    users: rows,
  };
}
