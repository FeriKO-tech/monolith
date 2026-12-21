// ECHOLITH — Persistent Support Config & Supporter Status Store (SQLite WAL)
import { getSuperAdminEmails, isValidEmailFormat, normalizeEmail } from './accessStore';
import { getDatabase, getDatabasePath, runInTransaction, type SqliteDatabase } from './db/sqlite';
import {
  DEFAULT_TELEGRAM_CHAT_URL,
  LocalizedSupportText,
  PublicSupportConfig,
  sanitizeTelegramChatUrl,
  SupportConfig,
  SupporterRecord,
  SupporterTier,
} from './supportTypes';

export type {
  LocalizedSupportText,
  PublicSupportConfig,
  SupportConfig,
  SupporterRecord,
  SupporterTier,
};

const LEGACY_RU_DEFAULT_TITLE = 'Сервер и стабильный стриминг без лимитов';
const LEGACY_RU_DEFAULT_DESC =
  'MONOLITH работает без рекламы и платных подписок на музыку. Все средства идут на сервер и развитие площадки.';
const DEFAULT_RU_DESC =
  'ECHOLITH работает без рекламы и платных подписок на музыку. Все средства идут на сервер и развитие площадки.';

const DEFAULT_GOAL_TITLE_I18N: Required<LocalizedSupportText> = {
  ru: LEGACY_RU_DEFAULT_TITLE,
  uk: 'Сервер і стабільний стримінг без лімітів',
  en: 'Server & stable streaming with no limits',
};

const DEFAULT_GOAL_DESC_I18N: Required<LocalizedSupportText> = {
  ru: DEFAULT_RU_DESC,
  uk: 'ECHOLITH працює без реклами та платних підписок на музику. Усі кошти йдуть на сервер і розвиток майданчика.',
  en: 'ECHOLITH runs with zero ads and no music paywalls. All contributions go toward servers and platform development.',
};

export function getSupportStorePath(): string {
  return getDatabasePath();
}

function createDefaultSupportConfig(): SupportConfig {
  return {
    enabled: true,
    goalTitle: DEFAULT_GOAL_TITLE_I18N.ru,
    goalDescription: DEFAULT_GOAL_DESC_I18N.ru,
    goalTitleI18n: { ...DEFAULT_GOAL_TITLE_I18N },
    goalDescriptionI18n: { ...DEFAULT_GOAL_DESC_I18N },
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
    telegramChatUrl: DEFAULT_TELEGRAM_CHAT_URL,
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

function sanitizeLocalizedText(raw: unknown, maxLen: number): LocalizedSupportText | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const out: LocalizedSupportText = {};
  if (typeof obj.en === 'string') out.en = sanitizeText(obj.en, maxLen);
  if (typeof obj.ru === 'string') out.ru = sanitizeText(obj.ru, maxLen);
  if (typeof obj.uk === 'string') out.uk = sanitizeText(obj.uk, maxLen);
  return Object.keys(out).length > 0 ? out : undefined;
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
      const note =
        typeof r.note === 'string' && r.note.trim() ? r.note.trim().slice(0, 160) : undefined;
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

  const rawGoalTitle =
    typeof obj.goalTitle === 'string' && obj.goalTitle.trim()
      ? sanitizeText(obj.goalTitle, 140)
      : base.goalTitle;
  const rawGoalDesc =
    typeof obj.goalDescription === 'string'
      ? sanitizeText(obj.goalDescription, 400)
      : base.goalDescription;

  const parsedTitleI18n = sanitizeLocalizedText(obj.goalTitleI18n, 140);
  const parsedDescI18n = sanitizeLocalizedText(obj.goalDescriptionI18n, 400);

  const isLegacyDefaultTitle =
    !rawGoalTitle || rawGoalTitle.trim() === LEGACY_RU_DEFAULT_TITLE;
  const isLegacyDefaultDesc =
    !rawGoalDesc ||
    rawGoalDesc.trim() === LEGACY_RU_DEFAULT_DESC ||
    rawGoalDesc.trim() === DEFAULT_RU_DESC;

  const goalTitleI18n: LocalizedSupportText = parsedTitleI18n
    ? {
        en: parsedTitleI18n.en ?? '',
        ru: parsedTitleI18n.ru ?? '',
        uk: parsedTitleI18n.uk ?? '',
      }
    : isLegacyDefaultTitle
    ? { ...DEFAULT_GOAL_TITLE_I18N }
    : { ru: rawGoalTitle, uk: '', en: '' };

  const goalDescriptionI18n: LocalizedSupportText = parsedDescI18n
    ? {
        en: parsedDescI18n.en ?? '',
        ru: parsedDescI18n.ru ?? '',
        uk: parsedDescI18n.uk ?? '',
      }
    : isLegacyDefaultDesc
    ? { ...DEFAULT_GOAL_DESC_I18N }
    : { ru: rawGoalDesc, uk: '', en: '' };

  return {
    enabled: obj.enabled === undefined ? true : Boolean(obj.enabled),
    goalTitle: rawGoalTitle,
    goalDescription: rawGoalDesc,
    goalTitleI18n,
    goalDescriptionI18n,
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
    telegramChatUrl:
      obj.telegramChatUrl === undefined
        ? base.telegramChatUrl
        : sanitizeTelegramChatUrl(obj.telegramChatUrl) ?? '',
    supporters,
    updatedAt:
      typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
        ? obj.updatedAt
        : Date.now(),
  };
}

function readSupportConfigSync(db: SqliteDatabase): SupportConfig {
  const row = db
    .prepare('SELECT support_config_json FROM app_settings WHERE id = 1')
    .get<{ support_config_json?: string | null }>();

  const rawJson = row?.support_config_json;
  if (!rawJson || typeof rawJson !== 'string') {
    return createDefaultSupportConfig();
  }

  try {
    return normalizeSupportConfig(JSON.parse(rawJson));
  } catch (err) {
    console.error('[SUPPORT STORE] Failed to parse support_config_json from SQLite:', err);
    throw err;
  }
}

export async function getSupportConfigSnapshot(): Promise<SupportConfig> {
  const db = getDatabase();
  return runInTransaction(db, () => readSupportConfigSync(db), 'DEFERRED');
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
    ...(config.goalTitleI18n ? { goalTitleI18n: config.goalTitleI18n } : {}),
    ...(config.goalDescriptionI18n ? { goalDescriptionI18n: config.goalDescriptionI18n } : {}),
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
    telegramChatUrl: config.telegramChatUrl,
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
  const db = getDatabase();

  return runInTransaction(
    db,
    () => {
      const store = readSupportConfigSync(db);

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
        let nextTelegramChatUrl: string | undefined;
        if (p.telegramChatUrl !== undefined) {
          const validated = sanitizeTelegramChatUrl(p.telegramChatUrl);
          if (validated === null) {
            throw new Error(
              'Invalid URL for telegramChatUrl: must be empty or a valid https://t.me/... link'
            );
          }
          nextTelegramChatUrl = validated;
        }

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
        if (p.goalTitleI18n !== undefined) {
          const nextTitleI18n = sanitizeLocalizedText(p.goalTitleI18n, 140) || {
            en: '',
            ru: '',
            uk: '',
          };
          store.goalTitleI18n = nextTitleI18n;
          store.goalTitle =
            nextTitleI18n.ru || nextTitleI18n.en || nextTitleI18n.uk || store.goalTitle;
        } else if (p.goalTitle !== undefined) {
          store.goalTitle = sanitizeText(p.goalTitle, 140);
        }
        if (p.goalDescriptionI18n !== undefined) {
          const nextDescI18n = sanitizeLocalizedText(p.goalDescriptionI18n, 400) || {
            en: '',
            ru: '',
            uk: '',
          };
          store.goalDescriptionI18n = nextDescI18n;
          store.goalDescription =
            nextDescI18n.ru || nextDescI18n.en || nextDescI18n.uk || store.goalDescription;
        } else if (p.goalDescription !== undefined) {
          store.goalDescription = sanitizeText(p.goalDescription, 400);
        }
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
        if (nextTelegramChatUrl !== undefined) {
          store.telegramChatUrl = nextTelegramChatUrl;
        }

        store.updatedAt = Date.now();
        db.prepare(
          'UPDATE app_settings SET support_config_json = ?, updated_at = ? WHERE id = 1'
        ).run(JSON.stringify(store), store.updatedAt);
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
        db.prepare(
          'UPDATE app_settings SET support_config_json = ?, updated_at = ? WHERE id = 1'
        ).run(JSON.stringify(store), store.updatedAt);
        return store;
      }

      throw new Error('Unsupported support action');
    },
    'IMMEDIATE'
  );
}
