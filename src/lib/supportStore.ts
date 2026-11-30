// MONOLITH — Persistent Support Config & Supporter Status Store (/app/data/support.json)
import fs from 'node:fs/promises';
import path from 'node:path';
import { getSuperAdminEmails, isValidEmailFormat, normalizeEmail } from './accessStore';
import {
  PublicSupportConfig,
  SupportConfig,
  SupporterRecord,
  SupporterTier,
} from './supportTypes';

export type { PublicSupportConfig, SupportConfig, SupporterRecord, SupporterTier };

const globalSupportStore = globalThis as typeof globalThis & {
  __monolithSupportQueue?: Promise<unknown>;
};

export function getSupportStorePath(): string {
  const envOverride = process.env.MONOLITH_SUPPORT_PATH?.trim();
  if (envOverride) return envOverride;
  if (process.platform !== 'win32') {
    return '/app/data/support.json';
  }
  return path.join(process.cwd(), 'data', 'support.json');
}

function createDefaultSupportConfig(): SupportConfig {
  return {
    enabled: true,
    goalTitle: 'Сервер и стабильный стриминг без лимитов',
    goalDescription:
      'MONOLITH работает без рекламы и платных подписок на музыку. Все средства идут на сервер и развитие площадки.',
    currentAmount: 0,
    goalAmount: 2000,
    currency: '₴',
    monobankJarUrl: '',
    monobankBaseUrl: '',
    tributeUrl: '',
    kofiUrl: '',
    usdtTrc20: '',
    tonAddress: '',
    contactTelegram: '',
    supporters: {},
    updatedAt: Date.now(),
  };
}

function sanitizeHttpsUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().slice(0, 500);
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Reject invalid URLs
  }
  return '';
}

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, maxLen);
}

function sanitizeTelegramHandle(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const clean = raw
    .trim()
    .replace(/^https?:\/\/t\.me\//i, '')
    .replace(/^@+/, '')
    .replace(/[^a-zA-Z0-9_]/g, '')
    .slice(0, 64);
  return clean ? `@${clean}` : '';
}

function sanitizeNonNegativeAmount(raw: unknown, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.round(n * 100) / 100;
}

function normalizeSupportConfig(raw: unknown): SupportConfig {
  const base = createDefaultSupportConfig();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;

  const supporters: Record<string, SupporterRecord> = {};
  if (obj.supporters && typeof obj.supporters === 'object') {
    for (const [emailKey, rec] of Object.entries(obj.supporters as Record<string, unknown>)) {
      const email = normalizeEmail(emailKey);
      if (!email || !rec || typeof rec !== 'object') continue;
      const r = rec as Record<string, unknown>;
      const tier = r.tier === 'founder' ? 'founder' : r.tier === 'supporter' ? 'supporter' : null;
      if (!tier) continue;
      const note = typeof r.note === 'string' && r.note.trim() ? r.note.trim().slice(0, 160) : undefined;
      const grantedAt =
        typeof r.grantedAt === 'number' && Number.isFinite(r.grantedAt)
          ? r.grantedAt
          : Date.now();
      supporters[email] = {
        tier,
        ...(note ? { note } : {}),
        grantedAt,
      };
    }
  }

  return {
    enabled: obj.enabled === undefined ? true : Boolean(obj.enabled),
    goalTitle:
      typeof obj.goalTitle === 'string' && obj.goalTitle.trim()
        ? sanitizeText(obj.goalTitle, 140)
        : base.goalTitle,
    goalDescription:
      typeof obj.goalDescription === 'string'
        ? sanitizeText(obj.goalDescription, 400)
        : base.goalDescription,
    currentAmount: sanitizeNonNegativeAmount(obj.currentAmount, base.currentAmount),
    goalAmount: sanitizeNonNegativeAmount(obj.goalAmount, base.goalAmount),
    currency: sanitizeText(obj.currency, 8) || base.currency,
    monobankJarUrl: sanitizeHttpsUrl(obj.monobankJarUrl),
    monobankBaseUrl: sanitizeHttpsUrl(obj.monobankBaseUrl),
    tributeUrl: sanitizeHttpsUrl(obj.tributeUrl),
    kofiUrl: sanitizeHttpsUrl(obj.kofiUrl),
    usdtTrc20: sanitizeText(obj.usdtTrc20, 128),
    tonAddress: sanitizeText(obj.tonAddress, 128),
    contactTelegram: sanitizeTelegramHandle(obj.contactTelegram),
    supporters,
    updatedAt:
      typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
        ? obj.updatedAt
        : Date.now(),
  };
}

async function readSupportStoreUnsafe(): Promise<SupportConfig> {
  const filePath = getSupportStorePath();
  try {
    const raw = await fs.readFile(/*turbopackIgnore: true*/ filePath, 'utf8');
    return normalizeSupportConfig(JSON.parse(raw));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'ENOENT') {
      console.warn('[SUPPORT STORE] Failed reading support.json, using defaults:', err);
    }
    return createDefaultSupportConfig();
  }
}

async function writeSupportStoreAtomic(data: SupportConfig): Promise<void> {
  const filePath = getSupportStorePath();
  const dir = path.dirname(filePath);
  await fs.mkdir(/*turbopackIgnore: true*/ dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(/*turbopackIgnore: true*/ tmpPath, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(/*turbopackIgnore: true*/ tmpPath, /*turbopackIgnore: true*/ filePath);
}

function enqueueSupportOp<T>(op: () => Promise<T>): Promise<T> {
  const prev = globalSupportStore.__monolithSupportQueue || Promise.resolve();
  const next = prev.then(op, op);
  globalSupportStore.__monolithSupportQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export async function getSupportConfigSnapshot(): Promise<SupportConfig> {
  return enqueueSupportOp(() => readSupportStoreUnsafe());
}

export function resolveSupporterTierFromConfig(
  config: SupportConfig,
  rawEmail?: string | null
): SupporterTier {
  const email = normalizeEmail(rawEmail);
  if (!email) return 'none';
  if (getSuperAdminEmails().includes(email)) {
    return 'founder';
  }
  const rec = config.supporters[email];
  return rec ? rec.tier : 'none';
}

export async function getSupporterTierForEmail(rawEmail?: string | null): Promise<SupporterTier> {
  const email = normalizeEmail(rawEmail);
  if (!email) return 'none';
  if (getSuperAdminEmails().includes(email)) {
    return 'founder';
  }
  const config = await getSupportConfigSnapshot();
  return resolveSupporterTierFromConfig(config, email);
}

export function toPublicSupportConfig(
  config: SupportConfig,
  rawEmail?: string | null
): PublicSupportConfig {
  const pub: PublicSupportConfig = {
    enabled: config.enabled,
    goalTitle: config.goalTitle,
    goalDescription: config.goalDescription,
    currentAmount: config.currentAmount,
    goalAmount: config.goalAmount,
    currency: config.currency,
    monobankJarUrl: config.monobankJarUrl,
    monobankBaseUrl: config.monobankBaseUrl,
    tributeUrl: config.tributeUrl,
    kofiUrl: config.kofiUrl,
    usdtTrc20: config.usdtTrc20,
    tonAddress: config.tonAddress,
    contactTelegram: config.contactTelegram,
    supportersCount: Object.keys(config.supporters).length,
    updatedAt: config.updatedAt,
  };
  if (rawEmail && rawEmail.trim()) {
    pub.myTier = resolveSupporterTierFromConfig(config, rawEmail);
  }
  return pub;
}

export type SupportMutation =
  | {
      action: 'updateConfig';
      patch: Partial<Omit<SupportConfig, 'supporters' | 'updatedAt'>>;
    }
  | {
      action: 'setSupporter';
      email: string;
      tier: SupporterTier;
      note?: string;
    };

export async function mutateSupportStore(mutation: SupportMutation): Promise<SupportConfig> {
  return enqueueSupportOp(async () => {
    const store = await readSupportStoreUnsafe();

    if (mutation.action === 'updateConfig') {
      const p = mutation.patch || {};
      const checkUrlField = (val: unknown, fieldName: string): string | undefined => {
        if (val === undefined) return undefined;
        if (typeof val !== 'string') return '';
        const trimmed = val.trim();
        if (!trimmed) return '';
        const sanitized = sanitizeHttpsUrl(trimmed);
        if (!sanitized) {
          throw new Error(`Invalid URL for ${fieldName}: must start with https://`);
        }
        return sanitized;
      };

      const nextJar = checkUrlField(p.monobankJarUrl, 'monobankJarUrl');
      const nextBase = checkUrlField(p.monobankBaseUrl, 'monobankBaseUrl');
      const nextTribute = checkUrlField(p.tributeUrl, 'tributeUrl');
      const nextKofi = checkUrlField(p.kofiUrl, 'kofiUrl');

      if (p.currentAmount !== undefined) {
        const num = Number(p.currentAmount);
        if (!Number.isFinite(num) || num < 0) {
          throw new Error('currentAmount must be a non-negative number');
        }
        store.currentAmount = Math.round(num * 100) / 100;
      }
      if (p.goalAmount !== undefined) {
        const num = Number(p.goalAmount);
        if (!Number.isFinite(num) || num < 0) {
          throw new Error('goalAmount must be a non-negative number');
        }
        store.goalAmount = Math.round(num * 100) / 100;
      }

      if (p.enabled !== undefined) store.enabled = Boolean(p.enabled);
      if (p.goalTitle !== undefined) store.goalTitle = sanitizeText(p.goalTitle, 140);
      if (p.goalDescription !== undefined) store.goalDescription = sanitizeText(p.goalDescription, 400);
      if (p.currency !== undefined) store.currency = sanitizeText(p.currency, 8) || '₴';
      if (nextJar !== undefined) store.monobankJarUrl = nextJar;
      if (nextBase !== undefined) store.monobankBaseUrl = nextBase;
      if (nextTribute !== undefined) store.tributeUrl = nextTribute;
      if (nextKofi !== undefined) store.kofiUrl = nextKofi;
      if (p.usdtTrc20 !== undefined) store.usdtTrc20 = sanitizeText(p.usdtTrc20, 128);
      if (p.tonAddress !== undefined) store.tonAddress = sanitizeText(p.tonAddress, 128);
      if (p.contactTelegram !== undefined) {
        store.contactTelegram = sanitizeTelegramHandle(p.contactTelegram);
      }

      store.updatedAt = Date.now();
      await writeSupportStoreAtomic(store);
      return store;
    }

    if (mutation.action === 'setSupporter') {
      const email = normalizeEmail(mutation.email);
      if (!email || !isValidEmailFormat(email)) {
        throw new Error('Please enter a valid email address.');
      }

      if (mutation.tier === 'none') {
        delete store.supporters[email];
      } else if (mutation.tier === 'supporter' || mutation.tier === 'founder') {
        const note =
          typeof mutation.note === 'string' && mutation.note.trim()
            ? mutation.note.trim().slice(0, 160)
            : store.supporters[email]?.note;
        store.supporters[email] = {
          tier: mutation.tier,
          ...(note ? { note } : {}),
          grantedAt: store.supporters[email]?.grantedAt || Date.now(),
        };
      } else {
        throw new Error('Invalid supporter tier.');
      }

      store.updatedAt = Date.now();
      await writeSupportStoreAtomic(store);
      return store;
    }

    throw new Error('Unsupported support action');
  });
}
