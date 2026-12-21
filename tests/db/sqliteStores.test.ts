import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkEmailAccess,
  getAccessStoreSnapshot,
  mutateAccessStore,
  redeemInviteCode,
} from '@/lib/accessStore';
import {
  closeDatabase,
  createConsistentBackup,
  CURRENT_SCHEMA_VERSION,
  getDatabase,
  getSchemaVersion,
  openSqliteConnection,
  runMigrations,
} from '@/lib/db/sqlite';
import {
  getSupportConfigSnapshot,
  getSupporterTierForEmail,
  mutateSupportStore,
} from '@/lib/supportStore';
import {
  getAdminUsageReport,
  recordUsageHeartbeat,
} from '@/lib/usageStore';

describe('db/sqliteStores (SQLite WAL persistence)', () => {
  let tmpDir: string;
  let dbPath: string;
  const prevDbPath = process.env.MONOLITH_DB_PATH;
  const prevAllowedEmails = process.env.NEXT_PUBLIC_ALLOWED_EMAILS;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'echolith-sqlite-test-'));
    dbPath = path.join(tmpDir, 'echolith.db');
    process.env.MONOLITH_DB_PATH = dbPath;
    process.env.NEXT_PUBLIC_ALLOWED_EMAILS = '';
    closeDatabase();
  });

  afterEach(() => {
    vi.useRealTimers();
    closeDatabase();
    if (prevDbPath === undefined) {
      delete process.env.MONOLITH_DB_PATH;
    } else {
      process.env.MONOLITH_DB_PATH = prevDbPath;
    }
    if (prevAllowedEmails === undefined) {
      delete process.env.NEXT_PUBLIC_ALLOWED_EMAILS;
    } else {
      process.env.NEXT_PUBLIC_ALLOWED_EMAILS = prevAllowedEmails;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('applies WAL pragmas, runs versioned schema migrations, and handles idempotent re-init', async () => {
    const db = getDatabase();

    expect(getSchemaVersion(db)).toBe(CURRENT_SCHEMA_VERSION);
    expect(CURRENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(1);

    const journal = db.prepare('PRAGMA journal_mode').get<{ journal_mode?: string }>();
    const fk = db.prepare('PRAGMA foreign_keys').get<{ foreign_keys?: number }>();
    const cacheSize = db.prepare('PRAGMA cache_size').get<{ cache_size?: number }>();
    const busyTimeout = db.prepare('PRAGMA busy_timeout').get<{ timeout?: number; busy_timeout?: number }>();

    expect(String(journal?.journal_mode || '').toLowerCase()).toBe('wal');
    expect(Number(fk?.foreign_keys)).toBe(1);
    expect(Number(cacheSize?.cache_size)).toBe(-4000);
    expect(Number(busyTimeout?.timeout ?? busyTimeout?.busy_timeout)).toBe(5000);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all<{ name: string }>()
      .map((r) => r.name);
    expect(tables).toEqual(
      expect.arrayContaining([
        'app_settings',
        'allowed_emails',
        'access_invites',
        'usage_users',
        'usage_daily',
      ])
    );

    const indexes = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all<{ name: string }>()
      .map((r) => r.name);
    expect(indexes).toEqual(
      expect.arrayContaining([
        'idx_access_invites_code',
        'idx_usage_users_last_seen_at',
        'idx_usage_daily_date_key',
      ])
    );

    // Seed data, re-run migrations and reopen connection
    await mutateAccessStore({ action: 'addEmail', email: 'persist@example.com' });
    expect(runMigrations(db)).toBe(CURRENT_SCHEMA_VERSION);

    closeDatabase();
    const reopened = getDatabase();
    expect(getSchemaVersion(reopened)).toBe(CURRENT_SCHEMA_VERSION);

    const snap = await getAccessStoreSnapshot();
    expect(snap.allowedEmails).toContain('persist@example.com');
  });

  it('redeems invites atomically: maxUses=1 succeeds once and expired invites return 410', async () => {
    vi.useFakeTimers();
    const baseTime = Date.UTC(2026, 5, 15, 12, 0, 0);
    vi.setSystemTime(baseTime);

    // 1. Single-use invite
    const { createdInvite } = await mutateAccessStore({
      action: 'createInvite',
      label: 'Single Slot',
      maxUses: 1,
    });
    expect(createdInvite).toBeDefined();
    const code = createdInvite!.code;

    const [first, second] = await Promise.all([
      redeemInviteCode(code, 'winner@example.com'),
      redeemInviteCode(code, 'runnerup@example.com'),
    ]);

    const outcomes = [first, second];
    const successes = outcomes.filter((r) => r.ok);
    const failures = outcomes.filter((r) => !r.ok);

    expect(successes).toHaveLength(1);
    expect(successes[0].status).toBe(200);
    expect(failures).toHaveLength(1);
    expect(failures[0].status).toBe(410);

    const snapAfterSingle = await getAccessStoreSnapshot();
    const updatedInvite = snapAfterSingle.invites.find((i) => i.code === code);
    expect(updatedInvite?.usedCount).toBe(1);
    expect(snapAfterSingle.allowedEmails).toEqual([successes[0].email]);

    // 2. Expiring invite returns 410 after expiry
    const { createdInvite: expInvite } = await mutateAccessStore({
      action: 'createInvite',
      label: 'Short Window',
      maxUses: 5,
      expiresAt: baseTime + 60_000,
    });
    expect(expInvite).toBeDefined();

    vi.setSystemTime(baseTime + 120_000);
    const expiredRes = await redeemInviteCode(expInvite!.code, 'late@example.com');
    expect(expiredRes.ok).toBe(false);
    expect(expiredRes.status).toBe(410);
    expect(expiredRes.error).toMatch(/expired/i);

    const checkLate = await checkEmailAccess('late@example.com', expInvite!.code);
    expect(checkLate.allowed).toBe(false);
    expect(checkLate.inviteValid).toBe(false);

    // 3. Unknown invite returns 404
    const missingRes = await redeemInviteCode('MNL-NOPE99', 'guest@example.com');
    expect(missingRes.ok).toBe(false);
    expect(missingRes.status).toBe(404);
  });

  it('records usage heartbeats, prunes daily buckets older than 90 days, and computes today/7d/all reports', async () => {
    vi.useFakeTimers();
    const todayTs = Date.UTC(2026, 6, 20, 15, 0, 0); // 2026-07-20
    const dayMs = 86_400_000;

    // 95 days ago (should be pruned once today's heartbeat runs)
    vi.setSystemTime(todayTs - 95 * dayMs);
    await recordUsageHeartbeat({
      email: 'listener@example.com',
      displayName: 'Listener One',
      deltaActiveSec: 60,
      deltaListeningSec: 50,
      tracksDelta: 2,
      platform: 'web',
      newSession: true,
    });

    // 15 days ago (retained within 90d, outside 7d)
    vi.setSystemTime(todayTs - 15 * dayMs);
    await recordUsageHeartbeat({
      email: 'listener@example.com',
      deltaActiveSec: 80,
      deltaListeningSec: 70,
      tracksDelta: 3,
      platform: 'desktop',
    });

    // 3 days ago (inside 7d)
    vi.setSystemTime(todayTs - 3 * dayMs);
    await recordUsageHeartbeat({
      email: 'listener@example.com',
      deltaActiveSec: 40,
      deltaListeningSec: 30,
      tracksDelta: 1,
      platform: 'mobile',
    });

    // Today
    vi.setSystemTime(todayTs);
    const latest = await recordUsageHeartbeat({
      email: 'listener@example.com',
      deltaActiveSec: 25,
      deltaListeningSec: 20,
      tracksDelta: 1,
      platform: 'mobile',
      newSession: true,
    });

    // Verify 90-day pruning removed the -95d bucket while preserving recent buckets
    const oldDateKey = new Date(todayTs - 95 * dayMs).toISOString().slice(0, 10);
    const midDateKey = new Date(todayTs - 15 * dayMs).toISOString().slice(0, 10);
    const recentDateKey = new Date(todayTs - 3 * dayMs).toISOString().slice(0, 10);
    const todayDateKey = new Date(todayTs).toISOString().slice(0, 10);

    expect(latest.daily[oldDateKey]).toBeUndefined();
    expect(latest.daily[midDateKey]).toEqual({ activeSec: 80, listeningSec: 70, tracks: 3 });
    expect(latest.daily[recentDateKey]).toEqual({ activeSec: 40, listeningSec: 30, tracks: 1 });
    expect(latest.daily[todayDateKey]).toEqual({ activeSec: 25, listeningSec: 20, tracks: 1 });

    const remainingKeys = getDatabase()
      .prepare('SELECT date_key FROM usage_daily WHERE email = ? ORDER BY date_key ASC')
      .all<{ date_key: string }>('listener@example.com')
      .map((r) => r.date_key);
    expect(remainingKeys).toEqual([midDateKey, recentDateKey, todayDateKey]);

    // Verify period reports: today / 7d / all
    const reportToday = await getAdminUsageReport('today');
    const rowToday = reportToday.users.find((u) => u.email === 'listener@example.com');
    expect(rowToday).toBeDefined();
    expect(rowToday?.activeSec).toBe(25);
    expect(rowToday?.listeningSec).toBe(20);
    expect(rowToday?.tracksPlayed).toBe(1);
    expect(rowToday?.isOnline).toBe(true);
    expect(reportToday.summary.onlineNow).toBe(1);

    const report7d = await getAdminUsageReport('7d');
    const row7d = report7d.users.find((u) => u.email === 'listener@example.com');
    expect(row7d?.activeSec).toBe(65); // 40 + 25
    expect(row7d?.listeningSec).toBe(50); // 30 + 20
    expect(row7d?.tracksPlayed).toBe(2); // 1 + 1

    const reportAll = await getAdminUsageReport('all');
    const rowAll = reportAll.users.find((u) => u.email === 'listener@example.com');
    expect(rowAll?.activeSec).toBe(205); // 60 + 80 + 40 + 25
    expect(rowAll?.listeningSec).toBe(170); // 50 + 70 + 30 + 20
    expect(rowAll?.tracksPlayed).toBe(7); // 2 + 3 + 1 + 1
    expect(rowAll?.sessionsCount).toBe(2);
    expect(rowAll?.lastPlatform).toBe('mobile');
  });

  it('automatically imports legacy access.json, usage.json, and support.json on first boot and renames to *.migrated.bak', async () => {
    const now = Date.now();
    const todayKey = new Date(now).toISOString().slice(0, 10);

    const legacyAccessPath = path.join(tmpDir, 'access.json');
    const legacyUsagePath = path.join(tmpDir, 'usage.json');
    const legacySupportPath = path.join(tmpDir, 'support.json');

    fs.writeFileSync(
      legacyAccessPath,
      JSON.stringify({
        openAccess: true,
        allowedEmails: ['Alice@Example.com', 'bob@example.com'],
        invites: [
          {
            code: 'MNL-LEG123',
            label: 'Legacy Friend',
            maxUses: 3,
            usedCount: 1,
            createdAt: now - 10_000,
          },
        ],
      }),
      'utf8'
    );

    fs.writeFileSync(
      legacyUsagePath,
      JSON.stringify({
        updatedAt: now,
        users: {
          'alice@example.com': {
            email: 'alice@example.com',
            displayName: 'Alice',
            totalActiveSec: 300,
            totalListeningSec: 240,
            tracksPlayed: 9,
            sessionsCount: 4,
            firstSeenAt: now - 100_000,
            lastSeenAt: now - 1000,
            lastPlatform: 'desktop',
            daily: {
              [todayKey]: { activeSec: 120, listeningSec: 90, tracks: 3 },
            },
          },
        },
      }),
      'utf8'
    );

    fs.writeFileSync(
      legacySupportPath,
      JSON.stringify({
        enabled: true,
        goalAmount: 5000,
        currentAmount: 1250,
        currency: '₴',
        telegramChatUrl: 'https://t.me/echolith_chat',
        supporters: {
          'alice@example.com': {
            tier: 'founder',
            note: 'Early backer',
            grantedAt: now - 50_000,
          },
        },
        updatedAt: now,
      }),
      'utf8'
    );

    // First database access triggers automatic one-time migration
    const accessSnap = await getAccessStoreSnapshot();
    expect(accessSnap.openAccess).toBe(true);
    expect(accessSnap.allowedEmails).toEqual(['alice@example.com', 'bob@example.com']);
    expect(accessSnap.invites).toHaveLength(1);
    expect(accessSnap.invites[0].code).toBe('MNL-LEG123');
    expect(accessSnap.invites[0].usedCount).toBe(1);

    const usageReport = await getAdminUsageReport('today');
    const aliceUsage = usageReport.users.find((u) => u.email === 'alice@example.com');
    expect(aliceUsage?.activeSec).toBe(120);
    expect(aliceUsage?.totalActiveSec).toBe(300);
    expect(aliceUsage?.totalTracksPlayed).toBe(9);
    expect(aliceUsage?.lastPlatform).toBe('desktop');

    const supportSnap = await getSupportConfigSnapshot();
    expect(supportSnap.goalAmount).toBe(5000);
    expect(supportSnap.currentAmount).toBe(1250);
    expect(await getSupporterTierForEmail('alice@example.com')).toBe('founder');

    // Original JSON files are preserved as *.migrated.bak (never deleted)
    expect(fs.existsSync(legacyAccessPath)).toBe(false);
    expect(fs.existsSync(legacyUsagePath)).toBe(false);
    expect(fs.existsSync(legacySupportPath)).toBe(false);
    expect(fs.existsSync(`${legacyAccessPath}.migrated.bak`)).toBe(true);
    expect(fs.existsSync(`${legacyUsagePath}.migrated.bak`)).toBe(true);
    expect(fs.existsSync(`${legacySupportPath}.migrated.bak`)).toBe(true);

    // Reopen database: idempotent, preserves all migrated records
    closeDatabase();
    const accessAfterReopen = await getAccessStoreSnapshot();
    expect(accessAfterReopen.allowedEmails).toEqual(['alice@example.com', 'bob@example.com']);
  });

  it('creates an intact standalone SQLite backup via createConsistentBackup (VACUUM INTO)', async () => {
    await mutateAccessStore({ action: 'setOpenAccess', openAccess: true });
    await mutateAccessStore({ action: 'addEmail', email: 'backup-user@example.com' });
    const { createdInvite } = await mutateAccessStore({
      action: 'createInvite',
      label: 'Backup Invite',
      maxUses: 2,
    });
    await recordUsageHeartbeat({
      email: 'backup-user@example.com',
      displayName: 'Backup Tester',
      deltaActiveSec: 75,
      deltaListeningSec: 60,
      tracksDelta: 2,
      platform: 'web',
      newSession: true,
    });
    await mutateSupportStore({
      action: 'setSupporter',
      email: 'backup-user@example.com',
      tier: 'supporter',
      note: 'Thank you',
    });

    const backupPath = path.join(tmpDir, 'snapshots', 'echolith-backup.db');
    const writtenPath = createConsistentBackup(backupPath);
    expect(writtenPath).toBe(path.resolve(backupPath));
    expect(fs.existsSync(writtenPath)).toBe(true);

    const backupDb = openSqliteConnection(writtenPath, {
      applyPragmas: false,
      runSchemaMigrations: false,
    });
    try {
      const integrity = backupDb.prepare('PRAGMA integrity_check').get<{ integrity_check?: string }>();
      expect(integrity?.integrity_check).toBe('ok');
      expect(getSchemaVersion(backupDb)).toBe(CURRENT_SCHEMA_VERSION);

      const emails = backupDb
        .prepare('SELECT email FROM allowed_emails')
        .all<{ email: string }>()
        .map((r) => r.email);
      expect(emails).toEqual(['backup-user@example.com']);

      const inviteRow = backupDb
        .prepare('SELECT code, label, max_uses FROM access_invites WHERE code = ?')
        .get<{ code: string; label: string; max_uses: number }>(createdInvite!.code);
      expect(inviteRow?.label).toBe('Backup Invite');
      expect(inviteRow?.max_uses).toBe(2);

      const usageRow = backupDb
        .prepare('SELECT total_active_sec, tracks_played FROM usage_users WHERE email = ?')
        .get<{ total_active_sec: number; tracks_played: number }>('backup-user@example.com');
      expect(usageRow?.total_active_sec).toBe(75);
      expect(usageRow?.tracks_played).toBe(2);

      const settingsRow = backupDb
        .prepare('SELECT open_access, support_config_json FROM app_settings WHERE id = 1')
        .get<{ open_access: number; support_config_json: string }>();
      expect(settingsRow?.open_access).toBe(1);
      expect(JSON.parse(settingsRow!.support_config_json).supporters['backup-user@example.com']?.tier).toBe(
        'supporter'
      );
    } finally {
      backupDb.close();
    }
  });
});
