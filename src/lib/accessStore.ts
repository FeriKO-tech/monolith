// ECHOLITH — Persistent Dynamic Access & Invite Store (SQLite WAL)
import crypto from 'node:crypto';
import { getDatabase, getDatabasePath, runInTransaction, type SqliteDatabase } from './db/sqlite';

export interface AccessInvite {
  code: string;
  label: string;
  maxUses: number; // 0 = Unlimited
  usedCount: number;
  expiresAt?: number | null;
  createdAt: number;
}

export interface AccessStoreData {
  openAccess: boolean;
  allowedEmails: string[];
  invites: AccessInvite[];
}

interface InviteRow extends Record<string, unknown> {
  code: string;
  label: string;
  max_uses: number;
  used_count: number;
  expires_at: number | null;
  created_at: number;
}

const INVITE_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function normalizeEmail(raw: string | null | undefined): string {
  return (raw || '').trim().toLowerCase();
}

export function isValidEmailFormat(raw: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.trim());
}

export function getSuperAdminEmails(): string[] {
  const envKey = ['NEXT_PUBLIC', 'ALLOWED_EMAILS'].join('_');
  const raw = (
    process.env[envKey] ||
    process.env['NEXT_PUBLIC_ALLOWED_EMAILS'] ||
    process.env.NEXT_PUBLIC_ALLOWED_EMAILS ||
    ''
  ).trim();
  if (!raw) return [];
  return Array.from(
    new Set(
      raw
        .split(',')
        .map((e) => normalizeEmail(e))
        .filter(Boolean)
    )
  );
}

export function getAccessStorePath(): string {
  return getDatabasePath();
}

function mapInviteRow(row: InviteRow): AccessInvite {
  const expiresAt =
    typeof row.expires_at === 'number' && Number.isFinite(row.expires_at)
      ? row.expires_at
      : null;
  return {
    code: String(row.code),
    label: String(row.label),
    maxUses: Math.max(0, Math.floor(Number(row.max_uses) || 0)),
    usedCount: Math.max(0, Math.floor(Number(row.used_count) || 0)),
    ...(expiresAt !== null ? { expiresAt } : {}),
    createdAt: Number(row.created_at) || 0,
  };
}

function readAccessSnapshotSync(db: SqliteDatabase): AccessStoreData {
  const settingsRow = db
    .prepare('SELECT open_access FROM app_settings WHERE id = 1')
    .get<{ open_access?: number }>();

  const emailRows = db
    .prepare('SELECT email FROM allowed_emails ORDER BY rowid ASC')
    .all<{ email: string }>();

  const inviteRows = db
    .prepare(
      `SELECT code, label, max_uses, used_count, expires_at, created_at
       FROM access_invites
       ORDER BY created_at DESC, rowid DESC`
    )
    .all<InviteRow>();

  return {
    openAccess: Boolean(settingsRow?.open_access),
    allowedEmails: emailRows.map((r) => String(r.email)),
    invites: inviteRows.map(mapInviteRow),
  };
}

export async function getAccessStoreSnapshot(): Promise<AccessStoreData> {
  const db = getDatabase();
  return runInTransaction(db, () => readAccessSnapshotSync(db), 'DEFERRED');
}

export function isInviteUsable(
  invite: AccessInvite,
  now = Date.now()
): {
  usable: boolean;
  reason?: string;
} {
  if (invite.expiresAt && now > invite.expiresAt) {
    return { usable: false, reason: 'Invite link has expired.' };
  }
  if (invite.maxUses > 0 && invite.usedCount >= invite.maxUses) {
    return { usable: false, reason: 'Invite link has reached its maximum uses.' };
  }
  return { usable: true };
}

export async function checkEmailAccess(
  rawEmail: string | null | undefined,
  rawInviteCode?: string | null
): Promise<{
  allowed: boolean;
  openAccess: boolean;
  superAdmin: boolean;
  inviteValid?: boolean;
  inviteReason?: string;
}> {
  const db = getDatabase();
  const email = normalizeEmail(rawEmail);
  const code = (rawInviteCode || '').trim().toUpperCase();
  const superAdmins = getSuperAdminEmails();
  const superAdmin = Boolean(email && superAdmins.includes(email));

  return runInTransaction(
    db,
    () => {
      const settingsRow = db
        .prepare('SELECT open_access FROM app_settings WHERE id = 1')
        .get<{ open_access?: number }>();
      const openAccess = Boolean(settingsRow?.open_access);

      let whitelisted = false;
      if (email) {
        const hit = db
          .prepare('SELECT 1 AS found FROM allowed_emails WHERE email = ?')
          .get<{ found?: number }>(email);
        whitelisted = Boolean(hit?.found);
      }

      const allowed = Boolean(openAccess || superAdmin || whitelisted);

      let inviteValid: boolean | undefined;
      let inviteReason: string | undefined;
      if (code) {
        const row = db
          .prepare(
            `SELECT code, label, max_uses, used_count, expires_at, created_at
             FROM access_invites
             WHERE code = ?`
          )
          .get<InviteRow>(code);
        if (!row) {
          inviteValid = false;
          inviteReason = 'Invalid invite code.';
        } else {
          const status = isInviteUsable(mapInviteRow(row));
          inviteValid = status.usable;
          inviteReason = status.reason;
        }
      }

      return {
        allowed,
        openAccess,
        superAdmin,
        ...(inviteValid !== undefined ? { inviteValid } : {}),
        ...(inviteReason ? { inviteReason } : {}),
      };
    },
    'DEFERRED'
  );
}

export async function redeemInviteCode(
  rawCode: string,
  rawEmail: string
): Promise<{
  ok: boolean;
  status: number;
  error?: string;
  email?: string;
  alreadyAllowed?: boolean;
}> {
  const code = (rawCode || '').trim().toUpperCase();
  const email = normalizeEmail(rawEmail);

  if (!code) {
    return { ok: false, status: 400, error: 'Missing invite code.' };
  }
  if (!email || !isValidEmailFormat(email)) {
    return { ok: false, status: 400, error: 'Valid email address is required.' };
  }

  const db = getDatabase();
  return runInTransaction(
    db,
    () => {
      const row = db
        .prepare(
          `SELECT code, label, max_uses, used_count, expires_at, created_at
           FROM access_invites
           WHERE code = ?`
        )
        .get<InviteRow>(code);

      if (!row) {
        return { ok: false, status: 404, error: 'Invite link is invalid or was revoked.' };
      }

      const now = Date.now();
      const invite = mapInviteRow(row);
      const check = isInviteUsable(invite, now);
      if (!check.usable) {
        return { ok: false, status: 410, error: check.reason || 'Invite is no longer valid.' };
      }

      const updateRes = db
        .prepare(
          `UPDATE access_invites
           SET used_count = used_count + 1
           WHERE code = ?
             AND (max_uses = 0 OR used_count < max_uses)
             AND (expires_at IS NULL OR expires_at >= ?)`
        )
        .run(code, now);

      if (Number(updateRes.changes) === 0) {
        return {
          ok: false,
          status: 410,
          error: 'Invite link has reached its maximum uses.',
        };
      }

      const existingEmail = db
        .prepare('SELECT 1 AS found FROM allowed_emails WHERE email = ?')
        .get<{ found?: number }>(email);

      const alreadyAllowed =
        Boolean(existingEmail?.found) || getSuperAdminEmails().includes(email);

      db.prepare('INSERT OR IGNORE INTO allowed_emails (email, created_at) VALUES (?, ?)').run(
        email,
        now
      );

      return {
        ok: true,
        status: 200,
        email,
        alreadyAllowed,
      };
    },
    'IMMEDIATE'
  );
}

function generateInviteCode(): string {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += INVITE_CHARS[crypto.randomInt(0, INVITE_CHARS.length)];
  }
  return `MNL-${code}`;
}

export async function mutateAccessStore(
  mutation:
    | { action: 'addEmail'; email: string }
    | { action: 'removeEmail'; email: string }
    | { action: 'setOpenAccess'; openAccess: boolean }
    | { action: 'createInvite'; label?: string; maxUses?: number | null; expiresAt?: number | null }
    | { action: 'deleteInvite'; code: string }
): Promise<{ store: AccessStoreData; createdInvite?: AccessInvite }> {
  const db = getDatabase();

  return runInTransaction(
    db,
    () => {
      let createdInvite: AccessInvite | undefined;
      const now = Date.now();

      switch (mutation.action) {
        case 'addEmail': {
          const email = normalizeEmail(mutation.email);
          if (!email || !isValidEmailFormat(email)) {
            throw new Error('Enter a valid email address.');
          }
          db.prepare('INSERT OR IGNORE INTO allowed_emails (email, created_at) VALUES (?, ?)').run(
            email,
            now
          );
          break;
        }

        case 'removeEmail': {
          const email = normalizeEmail(mutation.email);
          db.prepare('DELETE FROM allowed_emails WHERE email = ?').run(email);
          break;
        }

        case 'setOpenAccess': {
          db.prepare('UPDATE app_settings SET open_access = ?, updated_at = ? WHERE id = 1').run(
            mutation.openAccess ? 1 : 0,
            now
          );
          break;
        }

        case 'createInvite': {
          const checkExists = db.prepare('SELECT 1 AS found FROM access_invites WHERE code = ?');
          let code = generateInviteCode();
          while (checkExists.get<{ found?: number }>(code)?.found) {
            code = generateInviteCode();
          }

          const rawMax =
            mutation.maxUses === null || mutation.maxUses === undefined
              ? 1
              : Number(mutation.maxUses);
          const maxUses = Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : 0;
          const expiresAt =
            typeof mutation.expiresAt === 'number' &&
            Number.isFinite(mutation.expiresAt) &&
            mutation.expiresAt > now
              ? mutation.expiresAt
              : null;

          const label = mutation.label?.trim() || 'Friend Invite';
          db.prepare(
            `INSERT INTO access_invites
               (code, label, max_uses, used_count, expires_at, created_at)
             VALUES (?, ?, ?, 0, ?, ?)`
          ).run(code, label, maxUses, expiresAt, now);

          createdInvite = {
            code,
            label,
            maxUses,
            usedCount: 0,
            ...(expiresAt !== null ? { expiresAt } : {}),
            createdAt: now,
          };
          break;
        }

        case 'deleteInvite': {
          const code = mutation.code.trim().toUpperCase();
          db.prepare('DELETE FROM access_invites WHERE code = ?').run(code);
          break;
        }
      }

      const store = readAccessSnapshotSync(db);
      return { store, createdInvite };
    },
    'IMMEDIATE'
  );
}
