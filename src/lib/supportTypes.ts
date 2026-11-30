// MONOLITH — Shared Support & Supporter Perks Types (Client + Server Safe)

export type SupporterTier = 'none' | 'supporter' | 'founder';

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
  supportersCount: number;
  updatedAt: number;
  myTier?: SupporterTier;
}

export function normalizeSupporterTier(raw: unknown): SupporterTier {
  if (raw === 'founder' || raw === 'supporter') return raw;
  return 'none';
}
