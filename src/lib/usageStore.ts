// ECHOLITH — Persistent User Activity & Listening Telemetry Store (SQLite WAL)
import { getSuperAdminEmails, isValidEmailFormat, normalizeEmail } from './accessStore';
import { getDatabase, getDatabasePath, runInTransaction, type SqliteDatabase } from './db/sqlite';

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

interface UsageUserRow extends Record<string, unknown> {
  email: string;
  display_name: string | null;
  photo_url: string | null;
  total_active_sec: number;
  total_listening_sec: number;
  tracks_played: number;
  sessions_count: number;
  first_seen_at: number;
  last_seen_at: number;
  last_platform: string | null;
}

interface UsageDailyRow extends Record<string, unknown> {
  date_key: string;
  active_sec: number;
  listening_sec: number;
  tracks: number;
}

interface PeriodMetricRow extends Record<string, unknown> {
  email: string;
  active_sec: number;
  listening_sec: number;
  tracks: number;
}

export const MAX_DAILY_RETENTION_DAYS = 90;
const ONLINE_WINDOW_MS = 150_000; // 2.5 minutes
const MAX_USAGE_USERS = 5000;

export function getUsageStorePath(): string {
  return getDatabasePath();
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

export function getDailyRetentionCutoffKey(now = Date.now()): string {
  return getDateKeyUtc(now - (MAX_DAILY_RETENTION_DAYS - 1) * 86_400_000);
}

function clampHeartbeatDelta(raw: unknown, maxVal: number): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(maxVal, Math.round(num));
}

function pruneExcessUsersSync(db: SqliteDatabase): void {
  const countRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM usage_users')
    .get<{ cnt?: number | bigint }>();
  const totalCount = Number(countRow?.cnt ?? 0);
  if (totalCount <= MAX_USAGE_USERS) return;

  const superAdminSet = new Set(getSuperAdminEmails());
  let excess = totalCount - MAX_USAGE_USERS;

  // Evict oldest inactive non-admin users first; ON DELETE CASCADE cleans usage_daily
  const candidates = db
    .prepare(
      `SELECT email
       FROM usage_users
       ORDER BY CASE WHEN last_seen_at > 0 THEN last_seen_at ELSE first_seen_at END ASC`
    )
    .all<{ email: string }>();

  const deleteStmt = db.prepare('DELETE FROM usage_users WHERE email = ?');
  for (const row of candidates) {
    if (excess <= 0) break;
    if (superAdminSet.has(row.email)) continue;
    deleteStmt.run(row.email);
    excess -= 1;
  }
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

  const db = getDatabase();
  return runInTransaction(
    db,
    () => {
      const now = Date.now();
      const todayKey = getDateKeyUtc(now);
      const cutoffKey = getDailyRetentionCutoffKey(now);

      const existing = db
        .prepare(
          `SELECT email, display_name, photo_url, total_active_sec, total_listening_sec,
                  tracks_played, sessions_count, first_seen_at, last_seen_at, last_platform
           FROM usage_users
           WHERE email = ?`
        )
        .get<UsageUserRow>(email);

      const hasActivity =
        deltaActiveSec > 0 ||
        deltaListeningSec > 0 ||
        tracksDelta > 0 ||
        Boolean(input.newSession);

      const existingSessions = toSafeNonNegInt(existing?.sessions_count);
      const nextSessions = existing
        ? existingSessions === 0
          ? hasActivity
            ? 1
            : 0
          : existingSessions + (input.newSession ? 1 : 0)
        : 1;

      const nextDisplayName = displayName ?? (existing?.display_name || undefined);
      const nextPhotoUrl = photoUrl ?? (existing?.photo_url || undefined);
      const nextTotalActive = toSafeNonNegInt(existing?.total_active_sec) + deltaActiveSec;
      const nextTotalListening =
        toSafeNonNegInt(existing?.total_listening_sec) + deltaListeningSec;
      const nextTracksPlayed = toSafeNonNegInt(existing?.tracks_played) + tracksDelta;
      const nextFirstSeenAt = toSafeNonNegInt(existing?.first_seen_at) || now;

      db.prepare(
        `INSERT INTO usage_users
           (email, display_name, photo_url, total_active_sec, total_listening_sec,
            tracks_played, sessions_count, first_seen_at, last_seen_at, last_platform)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(email) DO UPDATE SET
           display_name = excluded.display_name,
           photo_url = excluded.photo_url,
           total_active_sec = excluded.total_active_sec,
           total_listening_sec = excluded.total_listening_sec,
           tracks_played = excluded.tracks_played,
           sessions_count = excluded.sessions_count,
           first_seen_at = excluded.first_seen_at,
           last_seen_at = excluded.last_seen_at,
           last_platform = excluded.last_platform`
      ).run(
        email,
        nextDisplayName ?? null,
        nextPhotoUrl ?? null,
        nextTotalActive,
        nextTotalListening,
        nextTracksPlayed,
        nextSessions,
        nextFirstSeenAt,
        now,
        platform
      );

      db.prepare(
        `INSERT INTO usage_daily (email, date_key, active_sec, listening_sec, tracks)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(email, date_key) DO UPDATE SET
           active_sec = active_sec + excluded.active_sec,
           listening_sec = listening_sec + excluded.listening_sec,
           tracks = tracks + excluded.tracks`
      ).run(email, todayKey, deltaActiveSec, deltaListeningSec, tracksDelta);

      // Indexed 90-day rolling retention cleanup
      db.prepare('DELETE FROM usage_daily WHERE date_key < ?').run(cutoffKey);

      pruneExcessUsersSync(db);

      const dailyRows = db
        .prepare(
          `SELECT date_key, active_sec, listening_sec, tracks
           FROM usage_daily
           WHERE email = ? AND date_key >= ?`
        )
        .all<UsageDailyRow>(email, cutoffKey);

      const daily: Record<string, DailyUsageBucket> = {};
      for (const row of dailyRows) {
        daily[row.date_key] = {
          activeSec: toSafeNonNegInt(row.active_sec),
          listeningSec: toSafeNonNegInt(row.listening_sec),
          tracks: toSafeNonNegInt(row.tracks),
        };
      }

      return {
        email,
        ...(nextDisplayName ? { displayName: nextDisplayName } : {}),
        ...(nextPhotoUrl ? { photoUrl: nextPhotoUrl } : {}),
        totalActiveSec: nextTotalActive,
        totalListeningSec: nextTotalListening,
        tracksPlayed: nextTracksPlayed,
        sessionsCount: nextSessions,
        firstSeenAt: nextFirstSeenAt,
        lastSeenAt: now,
        lastPlatform: platform,
        daily,
      };
    },
    'IMMEDIATE'
  );
}

/**
 * Idempotently ensures an allowed user exists in SQLite usage_users (with zero counters)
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

  const db = getDatabase();
  runInTransaction(
    db,
    () => {
      const existing = db
        .prepare('SELECT email, display_name FROM usage_users WHERE email = ?')
        .get<{ email: string; display_name: string | null }>(email);

      if (!existing) {
        const now = Date.now();
        db.prepare(
          `INSERT OR IGNORE INTO usage_users
             (email, display_name, photo_url, total_active_sec, total_listening_sec,
              tracks_played, sessions_count, first_seen_at, last_seen_at, last_platform)
           VALUES (?, ?, NULL, 0, 0, 0, 0, ?, 0, NULL)`
        ).run(email, cleanDisplayName ?? null, now);
        pruneExcessUsersSync(db);
        return;
      }

      if (cleanDisplayName && !existing.display_name) {
        db.prepare('UPDATE usage_users SET display_name = ? WHERE email = ?').run(
          cleanDisplayName,
          email
        );
      }
    },
    'IMMEDIATE'
  );
}

export async function getAdminUsageReport(
  period: UsagePeriod = 'all'
): Promise<AdminUsageReport> {
  const db = getDatabase();
  const now = Date.now();
  const todayKey = getDateKeyUtc(now);
  const sevenDayStartKey = getDateKeyUtc(now - 6 * 86_400_000);
  const superAdminSet = new Set(getSuperAdminEmails());

  return runInTransaction(
    db,
    () => {
      const userRows = db
        .prepare(
          `SELECT email, display_name, photo_url, total_active_sec, total_listening_sec,
                  tracks_played, sessions_count, first_seen_at, last_seen_at, last_platform
           FROM usage_users`
        )
        .all<UsageUserRow>();

      const whitelistedRows = db
        .prepare('SELECT email FROM allowed_emails')
        .all<{ email: string }>();

      const usersByEmail = new Map<string, UsageUserRow>();
      for (const row of userRows) {
        usersByEmail.set(row.email, row);
      }

      const whitelistedSet = new Set(whitelistedRows.map((r) => r.email));
      const allEmails = new Set<string>([
        ...usersByEmail.keys(),
        ...whitelistedSet,
        ...superAdminSet,
      ]);

      const periodMetricsByEmail = new Map<
        string,
        { activeSec: number; listeningSec: number; tracksPlayed: number }
      >();

      if (period === 'today') {
        const dailyRows = db
          .prepare(
            `SELECT email, active_sec, listening_sec, tracks
             FROM usage_daily
             WHERE date_key = ?`
          )
          .all<PeriodMetricRow>(todayKey);
        for (const r of dailyRows) {
          periodMetricsByEmail.set(r.email, {
            activeSec: toSafeNonNegInt(r.active_sec),
            listeningSec: toSafeNonNegInt(r.listening_sec),
            tracksPlayed: toSafeNonNegInt(r.tracks),
          });
        }
      } else if (period === '7d') {
        const rangeRows = db
          .prepare(
            `SELECT email,
                    SUM(active_sec) AS active_sec,
                    SUM(listening_sec) AS listening_sec,
                    SUM(tracks) AS tracks
             FROM usage_daily
             WHERE date_key >= ? AND date_key <= ?
             GROUP BY email`
          )
          .all<PeriodMetricRow>(sevenDayStartKey, todayKey);
        for (const r of rangeRows) {
          periodMetricsByEmail.set(r.email, {
            activeSec: toSafeNonNegInt(r.active_sec),
            listeningSec: toSafeNonNegInt(r.listening_sec),
            tracksPlayed: toSafeNonNegInt(r.tracks),
          });
        }
      }

      const rows: AdminUsageUserRow[] = [];
      let onlineNow = 0;
      let activeUsersInPeriod = 0;
      let totalActiveSec = 0;
      let totalListeningSec = 0;
      let totalTracksPlayed = 0;

      for (const email of allEmails) {
        const rec = usersByEmail.get(email);
        const recTotalActive = toSafeNonNegInt(rec?.total_active_sec);
        const recTotalListening = toSafeNonNegInt(rec?.total_listening_sec);
        const recTotalTracks = toSafeNonNegInt(rec?.tracks_played);
        const recLastSeenAt = toSafeNonNegInt(rec?.last_seen_at);
        const recFirstSeenAt = toSafeNonNegInt(rec?.first_seen_at);

        const metrics =
          period === 'all'
            ? {
                activeSec: recTotalActive,
                listeningSec: recTotalListening,
                tracksPlayed: recTotalTracks,
              }
            : periodMetricsByEmail.get(email) || {
                activeSec: 0,
                listeningSec: 0,
                tracksPlayed: 0,
              };

        const isOnline = Boolean(recLastSeenAt > 0 && now - recLastSeenAt <= ONLINE_WINDOW_MS);

        if (isOnline) onlineNow += 1;
        if (metrics.activeSec > 0 || metrics.listeningSec > 0 || metrics.tracksPlayed > 0) {
          activeUsersInPeriod += 1;
        }

        totalActiveSec += metrics.activeSec;
        totalListeningSec += metrics.listeningSec;
        totalTracksPlayed += metrics.tracksPlayed;

        rows.push({
          email,
          displayName: rec?.display_name || email.split('@')[0] || email,
          ...(rec?.photo_url ? { photoUrl: rec.photo_url } : {}),
          activeSec: metrics.activeSec,
          listeningSec: metrics.listeningSec,
          tracksPlayed: metrics.tracksPlayed,
          totalActiveSec: recTotalActive,
          totalListeningSec: recTotalListening,
          totalTracksPlayed: recTotalTracks,
          sessionsCount: toSafeNonNegInt(rec?.sessions_count),
          firstSeenAt: recFirstSeenAt || null,
          lastSeenAt: recLastSeenAt || null,
          lastPlatform: sanitizePlatform(rec?.last_platform) || null,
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
    },
    'DEFERRED'
  );
}

export interface DeletedAccountRecordsSummary {
  email: string;
  deletedUsageUsers: number;
  deletedUsageDaily: number;
  deletedAllowedEmails: number;
}

/**
 * Atomically deletes a user's Stream Node SQLite rows from usage_daily, usage_users,
 * and allowed_emails (if present) inside a single transaction.
 */
export async function deleteUserAccountRecords(
  rawEmail: string
): Promise<DeletedAccountRecordsSummary> {
  const email = normalizeEmail(rawEmail);
  if (!email || !isValidEmailFormat(email)) {
    throw new Error('Valid user email is required.');
  }

  const db = getDatabase();
  return runInTransaction(
    db,
    () => {
      const dailyRes = db.prepare('DELETE FROM usage_daily WHERE email = ?').run(email);
      const userRes = db.prepare('DELETE FROM usage_users WHERE email = ?').run(email);
      const allowedRes = db.prepare('DELETE FROM allowed_emails WHERE email = ?').run(email);

      return {
        email,
        deletedUsageUsers: Number(userRes.changes ?? 0),
        deletedUsageDaily: Number(dailyRes.changes ?? 0),
        deletedAllowedEmails: Number(allowedRes.changes ?? 0),
      };
    },
    'IMMEDIATE'
  );
}
