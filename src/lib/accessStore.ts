// MONOLITH — Persistent Dynamic Access & Invite Store (/app/data/access.json)
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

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

const INVITE_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

const globalAccessStore = globalThis as typeof globalThis & {
  __monolithAccessQueue?: Promise<unknown>;
  __monolithAccessCache?: { data: AccessStoreData; path: string } | null;
};

function cloneAccessStore(data: AccessStoreData): AccessStoreData {
  return {
    openAccess: data.openAccess,
    allowedEmails: [...data.allowedEmails],
    invites: data.invites.map((inv) => ({ ...inv })),
  };
}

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
  const envOverride =
    process.env.MONOLITH_ACCESS_PATH?.trim() || process.env.ACCESS_STORE_PATH?.trim();
  if (envOverride) {
    return envOverride;
  }
  if (process.platform !== 'win32') {
    return '/app/data/access.json';
  }
  return path.join(process.cwd(), 'data', 'access.json');
}

function createEmptyStore(): AccessStoreData {
  return {
    openAccess: false,
    allowedEmails: [],
    invites: [],
  };
}

function normalizeStore(raw: unknown): AccessStoreData {
  if (!raw || typeof raw !== 'object') return createEmptyStore();
  const obj = raw as Record<string, unknown>;

  const openAccess = Boolean(obj.openAccess);
  const emails = Array.isArray(obj.allowedEmails)
    ? Array.from(
        new Set(
          obj.allowedEmails
            .map((e) => (typeof e === 'string' ? normalizeEmail(e) : ''))
            .filter(Boolean)
        )
      )
    : [];

  const invites: AccessInvite[] = Array.isArray(obj.invites)
    ? obj.invites
        .map((inv) => {
          if (!inv || typeof inv !== 'object') return null;
          const r = inv as Record<string, unknown>;
          const code = typeof r.code === 'string' ? r.code.trim().toUpperCase() : '';
          if (!code) return null;
          const rawMax =
            r.maxUses === null || r.maxUses === undefined ? 0 : Number(r.maxUses);
          const maxUses = Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : 0;
          const usedCount = Math.max(0, Math.floor(Number(r.usedCount) || 0));
          const expiresAt =
            typeof r.expiresAt === 'number' && Number.isFinite(r.expiresAt)
              ? r.expiresAt
              : null;
          const createdAt =
            typeof r.createdAt === 'number' && Number.isFinite(r.createdAt)
              ? r.createdAt
              : Date.now();
          const label =
            typeof r.label === 'string' && r.label.trim() ? r.label.trim() : 'Friend Invite';

          const entry: AccessInvite = {
            code,
            label,
            maxUses,
            usedCount,
            ...(expiresAt !== null ? { expiresAt } : {}),
            createdAt,
          };
          return entry;
        })
        .filter((inv): inv is AccessInvite => inv !== null)
    : [];

  return { openAccess, allowedEmails: emails, invites };
}

function runSerialized<T>(fn: () => Promise<T>): Promise<T> {
  const prev = globalAccessStore.__monolithAccessQueue || Promise.resolve();
  const next = prev.then(fn, fn);
  globalAccessStore.__monolithAccessQueue = next.catch(() => {});
  return next;
}

async function readStoreUnlocked(): Promise<AccessStoreData> {
  const targetPath = getAccessStorePath();
  const cached = globalAccessStore.__monolithAccessCache;
  if (cached && cached.path === targetPath) {
    return cloneAccessStore(cached.data);
  }

  try {
    const raw = await fs.readFile(/*turbopackIgnore: true*/ targetPath, 'utf8');
    const normalized = normalizeStore(JSON.parse(raw));
    globalAccessStore.__monolithAccessCache = {
      data: cloneAccessStore(normalized),
      path: targetPath,
    };
    return normalized;
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === 'ENOENT') {
      const initial = createEmptyStore();
      await writeStoreUnlocked(initial);
      return initial;
    }
    globalAccessStore.__monolithAccessCache = null;
    console.error('[ACCESS STORE] Refusing to reset access.json after read/parse error:', err);
    throw err;
  }
}

async function writeStoreUnlocked(data: AccessStoreData): Promise<void> {
  const targetPath = getAccessStorePath();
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
    globalAccessStore.__monolithAccessCache = {
      data: cloneAccessStore(data),
      path: targetPath,
    };
  } catch (err) {
    globalAccessStore.__monolithAccessCache = null;
    await fs.unlink(/*turbopackIgnore: true*/ tmpPath).catch(() => {});
    throw err;
  }
}

export async function getAccessStoreSnapshot(): Promise<AccessStoreData> {
  const targetPath = getAccessStorePath();
  const cached = globalAccessStore.__monolithAccessCache;
  if (cached && cached.path === targetPath) {
    return cloneAccessStore(cached.data);
  }
  return runSerialized(() => readStoreUnlocked());
}

export function isInviteUsable(invite: AccessInvite, now = Date.now()): {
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
  const store = await getAccessStoreSnapshot();
  const email = normalizeEmail(rawEmail);
  const superAdmins = getSuperAdminEmails();
  const superAdmin = Boolean(email && superAdmins.includes(email));
  const whitelisted = Boolean(email && store.allowedEmails.includes(email));
  const allowed = Boolean(store.openAccess || superAdmin || whitelisted);

  let inviteValid: boolean | undefined;
  let inviteReason: string | undefined;
  const code = (rawInviteCode || '').trim().toUpperCase();
  if (code) {
    const match = store.invites.find((i) => i.code.toUpperCase() === code);
    if (!match) {
      inviteValid = false;
      inviteReason = 'Invalid invite code.';
    } else {
      const status = isInviteUsable(match);
      inviteValid = status.usable;
      inviteReason = status.reason;
    }
  }

  return {
    allowed,
    openAccess: store.openAccess,
    superAdmin,
    ...(inviteValid !== undefined ? { inviteValid } : {}),
    ...(inviteReason ? { inviteReason } : {}),
  };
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

  return runSerialized(async () => {
    const store = await readStoreUnlocked();
    const inviteIndex = store.invites.findIndex((i) => i.code.toUpperCase() === code);
    if (inviteIndex === -1) {
      return { ok: false, status: 404, error: 'Invite link is invalid or was revoked.' };
    }

    const invite = store.invites[inviteIndex];
    const check = isInviteUsable(invite);
    if (!check.usable) {
      return { ok: false, status: 410, error: check.reason || 'Invite is no longer valid.' };
    }

    const alreadyAllowed =
      store.allowedEmails.includes(email) || getSuperAdminEmails().includes(email);

    if (!store.allowedEmails.includes(email)) {
      store.allowedEmails.push(email);
    }
    store.invites[inviteIndex] = {
      ...invite,
      usedCount: invite.usedCount + 1,
    };

    await writeStoreUnlocked(store);
    return {
      ok: true,
      status: 200,
      email,
      alreadyAllowed,
    };
  });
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
  return runSerialized(async () => {
    const store = await readStoreUnlocked();
    let createdInvite: AccessInvite | undefined;

    switch (mutation.action) {
      case 'addEmail': {
        const email = normalizeEmail(mutation.email);
        if (!email || !isValidEmailFormat(email)) {
          throw new Error('Enter a valid email address.');
        }
        if (!store.allowedEmails.includes(email)) {
          store.allowedEmails.push(email);
        }
        break;
      }

      case 'removeEmail': {
        const email = normalizeEmail(mutation.email);
        store.allowedEmails = store.allowedEmails.filter((e) => e !== email);
        break;
      }

      case 'setOpenAccess': {
        store.openAccess = Boolean(mutation.openAccess);
        break;
      }

      case 'createInvite': {
        const existingCodes = new Set(store.invites.map((i) => i.code.toUpperCase()));
        let code = generateInviteCode();
        while (existingCodes.has(code)) {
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
          mutation.expiresAt > Date.now()
            ? mutation.expiresAt
            : null;

        createdInvite = {
          code,
          label: mutation.label?.trim() || 'Friend Invite',
          maxUses,
          usedCount: 0,
          ...(expiresAt !== null ? { expiresAt } : {}),
          createdAt: Date.now(),
        };
        store.invites.unshift(createdInvite);
        break;
      }

      case 'deleteInvite': {
        const code = mutation.code.trim().toUpperCase();
        store.invites = store.invites.filter((i) => i.code.toUpperCase() !== code);
        break;
      }
    }

    await writeStoreUnlocked(store);
    return { store, createdInvite };
  });
}
