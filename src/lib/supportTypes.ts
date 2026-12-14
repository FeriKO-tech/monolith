// MONOLITH — Shared Support & Supporter Perks Types (Client + Server Safe)

export type SupporterTier = 'none' | 'supporter' | 'founder';

export const DEFAULT_TELEGRAM_CHAT_URL = 'https://t.me/echolith_chat';

export interface LocalizedSupportText {
  en?: string;
  ru?: string;
  uk?: string;
}

export interface SupporterRecord {
  tier: 'supporter' | 'founder';
  note?: string;
  grantedAt: number;
}

export interface SupportConfig {
  enabled: boolean;
  goalTitle: string;
  goalDescription: string;
  goalTitleI18n?: LocalizedSupportText;
  goalDescriptionI18n?: LocalizedSupportText;
  currentAmount: number;
  goalAmount: number;
  currency: string;
  monobankJarUrl: string;
  monobankBaseUrl: string;
  tributeUrl: string;
  kofiUrl: string;
  usdtTrc20: string;
  tonAddress: string;
  contactTelegram: string;
  telegramChatUrl: string;
  supporters: Record<string, SupporterRecord>;
  updatedAt: number;
}

export interface PublicSupportConfig {
  enabled: boolean;
  goalTitle: string;
  goalDescription: string;
  goalTitleI18n?: LocalizedSupportText;
  goalDescriptionI18n?: LocalizedSupportText;
  currentAmount: number;
  goalAmount: number;
  currency: string;
  monobankJarUrl: string;
  monobankBaseUrl: string;
  tributeUrl: string;
  kofiUrl: string;
  usdtTrc20: string;
  tonAddress: string;
  contactTelegram: string;
  telegramChatUrl: string;
  supportersCount: number;
  updatedAt: number;
  myTier?: SupporterTier;
}

export function normalizeSupporterTier(raw: unknown): SupporterTier {
  if (raw === 'founder' || raw === 'supporter') return raw;
  return 'none';
}

/**
 * Validates and normalizes an optional Telegram community chat URL.
 * - Accepts empty/whitespace string -> returns '' (explicitly disabled).
 * - Accepts safe https://t.me/<slug> URLs -> returns normalized https://t.me/... string.
 * - Rejects javascript:, data:, http:, non-t.me hosts, credentials, or bare https://t.me/ -> returns null.
 */
export function sanitizeTelegramChatUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length > 300) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.hostname.toLowerCase() !== 't.me') return null;
    if (parsed.username || parsed.password) return null;
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if (!cleanPath || cleanPath === '/') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Resolves the active Telegram chat URL from runtime supportConfig with fallback to the default chat URL
 * before config hydrates (while respecting explicit empty string '' cleared by an admin).
 */
export function resolveActiveTelegramChatUrl(
  supportConfig?: Pick<PublicSupportConfig, 'telegramChatUrl'> | null
): string {
  if (supportConfig && typeof supportConfig.telegramChatUrl === 'string') {
    if (!supportConfig.telegramChatUrl.trim()) return '';
    return sanitizeTelegramChatUrl(supportConfig.telegramChatUrl) || '';
  }
  return DEFAULT_TELEGRAM_CHAT_URL;
}
