'use client';

import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  Heart,
  Crown,
  X,
  ExternalLink,
  Copy,
  Check,
  Sparkles,
  Palette,
  ImageDown,
  Users,
  Wallet,
  Send,
  RefreshCw,
} from 'lucide-react';
import { useMonolithStore, hasSupporterPerks } from '@/lib/store';
import { SupporterBadge } from './SupporterBadge';
import { DiscordIcon } from '@/components/ui/DiscordIcon';
import { TelegramIcon } from '@/components/ui/TelegramIcon';
import { resolveActiveTelegramChatUrl } from '@/lib/supportTypes';
import { ECHOLITH_DISCORD_URL } from '@/lib/siteMeta';
import { useTranslation } from '@/lib/i18n';

function parseTelegramContactLink(raw?: string | null): { label: string; href: string } | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const urlMatch = trimmed.match(/^https?:\/\/(?:t\.me|telegram\.me)\/([a-zA-Z0-9_]{3,64})\/?$/i);
  if (urlMatch) {
    return {
      label: `@${urlMatch[1]}`,
      href: `https://t.me/${urlMatch[1]}`,
    };
  }

  const handle = trimmed.replace(/^@+/, '');
  if (!/^[a-zA-Z0-9_]{3,64}$/.test(handle)) return null;
  return {
    label: `@${handle}`,
    href: `https://t.me/${handle}`,
  };
}

function shortenAddress(addr: string): string {
  const clean = addr.trim();
  if (clean.length <= 18) return clean;
  return `${clean.slice(0, 8)}...${clean.slice(-8)}`;
}

const LEGACY_RU_DEFAULT_TITLE = 'Сервер и стабильный стриминг без лимитов';
const DEFAULT_RU_GOAL_DESCS = new Set([
  'MONOLITH работает без рекламы и платных подписок на музыку. Все средства идут на сервер и развитие площадки.',
  'ECHOLITH работает без рекламы и платных подписок на музыку. Все средства идут на сервер и развитие площадки.',
]);

export const SupportModal: React.FC = () => {
  const { t, locale } = useTranslation();
  const {
    isSupportModalOpen,
    setSupportModalOpen,
    supportConfig,
    supporterTier,
    authUser,
    loadSupportConfig,
  } = useMonolithStore(
    useShallow((s) => ({
      isSupportModalOpen: s.isSupportModalOpen,
      setSupportModalOpen: s.setSupportModalOpen,
      supportConfig: s.supportConfig,
      supporterTier: s.supporterTier,
      authUser: s.authUser,
      loadSupportConfig: s.loadSupportConfig,
    }))
  );

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  useEffect(() => {
    if (!isSupportModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSupportModalOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isSupportModalOpen, setSupportModalOpen]);

  if (!isSupportModalOpen) return null;

  const isSupporter = hasSupporterPerks(supporterTier);
  const cfg = supportConfig;

  const resolvedGoalTitle = (() => {
    const localized = cfg?.goalTitleI18n?.[locale]?.trim();
    if (localized) return localized;
    const raw = cfg?.goalTitle?.trim() || '';
    if (!raw || raw === LEGACY_RU_DEFAULT_TITLE) {
      return t('support.defaultGoalTitle');
    }
    return cfg?.goalTitleI18n?.en?.trim() || raw || t('support.defaultGoalTitle');
  })();

  const resolvedGoalDescription = (() => {
    const localized = cfg?.goalDescriptionI18n?.[locale]?.trim();
    if (localized) return localized;
    const raw = cfg?.goalDescription?.trim() || '';
    if (!raw || DEFAULT_RU_GOAL_DESCS.has(raw)) {
      return t('support.defaultGoalDescription');
    }
    return cfg?.goalDescriptionI18n?.en?.trim() || raw || t('support.defaultGoalDescription');
  })();

  const currentAmount = cfg?.currentAmount ?? 0;
  const goalAmount = cfg?.goalAmount ?? 0;
  const currency = cfg?.currency || '₴';
  const pct =
    goalAmount > 0 ? Math.min(100, Math.max(0, Math.round((currentAmount / goalAmount) * 100))) : 0;

  const paymentLinks = [
    cfg?.monobankJarUrl
      ? {
          id: 'mono-jar',
          label: t('support.methodMonobankJar'),
          desc: t('support.methodMonobankJarDesc'),
          url: cfg.monobankJarUrl,
        }
      : null,
    cfg?.monobankBaseUrl
      ? {
          id: 'mono-base',
          label: t('support.methodMonobankBase'),
          desc: t('support.methodMonobankBaseDesc'),
          url: cfg.monobankBaseUrl,
        }
      : null,
    cfg?.tributeUrl
      ? {
          id: 'tribute',
          label: t('support.methodTribute'),
          desc: t('support.methodTributeDesc'),
          url: cfg.tributeUrl,
        }
      : null,
    cfg?.kofiUrl
      ? {
          id: 'kofi',
          label: t('support.methodKofi'),
          desc: t('support.methodKofiDesc'),
          url: cfg.kofiUrl,
        }
      : null,
  ].filter((item): item is NonNullable<typeof item> => Boolean(item));

  const cryptoWallets = [
    cfg?.usdtTrc20
      ? { id: 'usdt', label: 'USDT (TRC-20)', address: cfg.usdtTrc20 }
      : null,
    cfg?.tonAddress
      ? { id: 'ton', label: 'TON', address: cfg.tonAddress }
      : null,
  ].filter((item): item is NonNullable<typeof item> => Boolean(item));

  const hasAnyMethod = paymentLinks.length > 0 || cryptoWallets.length > 0;

  const handleCopyWallet = async (key: string, address: string) => {
    try {
      await navigator.clipboard.writeText(address);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
    } catch {}
  };

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await loadSupportConfig();
    } finally {
      setIsRefreshing(false);
    }
  };

  const telegramChatUrl = resolveActiveTelegramChatUrl(cfg);
  const contactTelegramLink = parseTelegramContactLink(cfg?.contactTelegram);
  const telegramMarker = '__ECHOLITH_TG_HANDLE__';
  const activationHintParts =
    cfg?.contactTelegram && contactTelegramLink
      ? t('support.activationHintWithTelegram', {
          telegram: telegramMarker,
          email: authUser?.email || 'email',
        }).split(telegramMarker)
      : null;

  return (
    <AnimatePresence>
      <div
        className="fixed inset-0 z-[72] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/80"
        onClick={() => setSupportModalOpen(false)}
      >
        <motion.div
          data-mobile-sheet="true"
          initial={{ scale: 0.96, opacity: 0, y: 20 }}
          animate={{ scale: 1, opacity: 1, y: 0 }}
          exit={{ scale: 0.96, opacity: 0, y: 20 }}
          transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
          onClick={(e) => e.stopPropagation()}
          className="w-full sm:max-w-xl rounded-t-[24px] sm:rounded-[var(--radius-lg)] glass-panel border-t sm:border border-[var(--border-active)] shadow-[var(--glow-shadow)] overflow-hidden flex flex-col max-h-[90dvh] sm:max-h-[88dvh]"
        >
          {/* Mobile Sheet Handle */}
          <div className="sm:hidden flex justify-center pt-2.5 pb-0.5 shrink-0" aria-hidden="true">
            <div className="w-10 h-1 rounded-full bg-white/20" />
          </div>

          {/* Header */}
          <div className="p-4 sm:p-5 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3 shrink-0">
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-[0.2em] text-[var(--accent)] font-bold">
                {isSupporter ? (
                  <Crown className="w-3.5 h-3.5 text-amber-400" />
                ) : (
                  <Heart className="w-3.5 h-3.5 fill-current" />
                )}
                <span>{t('support.modalEyebrow')}</span>
              </div>
              <h2 className="font-display font-black text-xl text-white">
                {t('support.modalTitle')}
              </h2>
              <p className="text-xs text-white/60 leading-relaxed">
                {resolvedGoalDescription}
              </p>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={handleRefresh}
                disabled={isRefreshing}
                className="p-1.5 rounded-[var(--radius-sm)] text-white/45 hover:text-white hover:bg-white/[0.08] transition-colors"
                title={t('nodeAdmin.refreshBtn')}
              >
                <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => setSupportModalOpen(false)}
                className="p-1.5 rounded-[var(--radius-sm)] text-white/45 hover:text-white hover:bg-white/[0.08] transition-colors"
                aria-label={t('common.close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Body */}
          <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-5 space-y-5">
            {/* Thank-you banner for active Supporters / Founders */}
            {isSupporter && (
              <div className="p-4 rounded-[var(--radius-md)] bg-amber-500/10 border border-amber-400/35 flex items-center justify-between gap-3">
                <div className="space-y-0.5 min-w-0">
                  <div className="text-xs font-display font-bold text-white flex items-center gap-2 flex-wrap">
                    <span>{t('support.thankYouTitle')}</span>
                    <SupporterBadge tier={supporterTier} />
                  </div>
                  <p className="text-[11px] font-mono text-amber-100/75">
                    {t('support.thankYouDesc')}
                  </p>
                </div>
              </div>
            )}

            {/* Server Goal Progress Bar */}
            {goalAmount > 0 && (
              <div className="p-4 rounded-[var(--radius-md)] bg-black/35 border border-[var(--border-subtle)] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-display font-bold text-white truncate">
                    {resolvedGoalTitle}
                  </span>
                  <span className="text-xs font-mono font-bold text-[var(--accent)] shrink-0">
                    {pct}%
                  </span>
                </div>

                <div className="h-2.5 w-full rounded-full bg-white/[0.08] overflow-hidden border border-white/[0.06]">
                  <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: `${pct}%` }}
                    transition={{ duration: 0.6, ease: 'easeOut' }}
                    className="h-full rounded-full bg-[var(--accent)] shadow-[var(--glow-shadow)]"
                  />
                </div>

                <div className="flex items-center justify-between text-[11px] font-mono text-white/55">
                  <span>
                    {currentAmount.toLocaleString()} / {goalAmount.toLocaleString()} {currency}
                  </span>
                  {cfg && cfg.supportersCount > 0 && (
                    <span>
                      {t('support.supportersCountLabel', { count: cfg.supportersCount })}
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* Payment Methods */}
            <div className="space-y-3">
              <div className="text-[10px] font-mono uppercase tracking-widest text-white/45">
                {t('support.methodsHeading')}
              </div>

              {!hasAnyMethod ? (
                <div className="p-5 rounded-[var(--radius-md)] bg-black/30 border border-[var(--border-subtle)] text-center space-y-1">
                  <p className="text-xs font-semibold text-white/75">
                    {t('support.methodsComingSoonTitle')}
                  </p>
                  <p className="text-[11px] font-mono text-white/45">
                    {t('support.methodsComingSoonDesc')}
                  </p>
                </div>
              ) : (
                <>
                  {paymentLinks.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {paymentLinks.map((method) => (
                        <a
                          key={method.id}
                          href={method.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="group flex items-center justify-between gap-2.5 p-3.5 rounded-[var(--radius-md)] bg-white/[0.04] hover:bg-white/[0.09] border border-[var(--border-subtle)] hover:border-[var(--border-active)] transition-all"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-display font-bold text-white truncate">
                              {method.label}
                            </div>
                            <div className="text-[10px] font-mono text-white/45 truncate mt-0.5">
                              {method.desc}
                            </div>
                          </div>
                          <ExternalLink className="w-4 h-4 text-[var(--accent)] shrink-0 group-hover:translate-x-0.5 transition-transform" />
                        </a>
                      ))}
                    </div>
                  )}

                  {cryptoWallets.length > 0 && (
                    <div className="space-y-2 pt-1">
                      <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-widest text-white/45">
                        <Wallet className="w-3 h-3 text-[var(--accent)]" />
                        <span>{t('support.cryptoHeading')}</span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {cryptoWallets.map((w) => {
                          const isCopied = copiedKey === w.id;
                          return (
                            <button
                              key={w.id}
                              type="button"
                              onClick={() => handleCopyWallet(w.id, w.address)}
                              className="flex items-center justify-between gap-2 p-3 rounded-[var(--radius-md)] bg-black/40 hover:bg-white/[0.06] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-left transition-all"
                            >
                              <div className="min-w-0">
                                <div className="text-[10px] font-mono uppercase text-[var(--accent)] font-bold">
                                  {w.label}
                                </div>
                                <div className="text-xs font-mono text-white/80 truncate mt-0.5">
                                  {shortenAddress(w.address)}
                                </div>
                              </div>
                              <span className="flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] bg-white/[0.06] text-[10px] font-mono text-white/75 shrink-0">
                                {isCopied ? (
                                  <>
                                    <Check className="w-3 h-3 text-emerald-400" />
                                    <span className="text-emerald-300">{t('common.copied')}</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3 h-3 text-[var(--accent)]" />
                                    <span>{t('support.copyBtn')}</span>
                                  </>
                                )}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Cosmetic Perks List */}
            <div className="p-4 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] space-y-3">
              <div className="flex items-center gap-2 text-xs font-display font-bold text-white">
                <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>{t('support.perksTitle')}</span>
              </div>
              <ul className="space-y-2 text-xs text-white/70">
                <li className="flex items-center gap-2.5">
                  <Users className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                  <span>{t('support.perkBadges')}</span>
                </li>
                <li className="flex items-center gap-2.5">
                  <Palette className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                  <span>{t('support.perkThemes')}</span>
                </li>
                <li className="flex items-center gap-2.5">
                  <ImageDown className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                  <span>{t('support.perkShareCards')}</span>
                </li>
              </ul>

              <div className="pt-2.5 border-t border-[var(--border-subtle)] text-[11px] font-mono text-white/50 leading-relaxed flex items-start gap-2">
                <Send className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                <span>
                  {activationHintParts && contactTelegramLink ? (
                    activationHintParts.map((part, idx) => (
                      <React.Fragment key={idx}>
                        {part}
                        {idx < activationHintParts.length - 1 && (
                          <a
                            href={contactTelegramLink.href}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-telegram-contact-link="support-modal"
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 mx-0.5 rounded bg-[var(--accent)]/15 border border-[var(--accent)]/35 text-[var(--accent)] font-semibold hover:bg-[var(--accent)] hover:text-[var(--accent-foreground)] transition-colors"
                          >
                            <span>{contactTelegramLink.label}</span>
                          </a>
                        )}
                      </React.Fragment>
                    ))
                  ) : cfg?.contactTelegram ? (
                    t('support.activationHintWithTelegram', {
                      telegram: cfg.contactTelegram,
                      email: authUser?.email || 'email',
                    })
                  ) : (
                    t('support.activationHintNoTelegram')
                  )}
                </span>
              </div>
            </div>

            {/* Official Community Cards (Discord + Telegram Chat) */}
            <div
              className={
                telegramChatUrl
                  ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5'
                  : 'grid grid-cols-1 gap-2.5'
              }
            >
              <a
                href={ECHOLITH_DISCORD_URL}
                target="_blank"
                rel="noopener noreferrer"
                data-discord-link="support-modal"
                className={`group flex justify-between gap-3 p-3.5 sm:p-4 rounded-[var(--radius-md)] bg-white/[0.03] hover:bg-white/[0.07] border border-[var(--border-subtle)] hover:border-[var(--border-active)] transition-all ${
                  telegramChatUrl
                    ? 'items-center sm:flex-col sm:items-stretch'
                    : 'items-center'
                }`}
              >
                <div className="flex items-start gap-3 min-w-0">
                  <span className="w-9 h-9 rounded-[var(--radius-sm)] bg-white/[0.06] border border-white/[0.1] flex items-center justify-center text-[var(--accent)] shrink-0">
                    <DiscordIcon className="w-4 h-4" />
                  </span>
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs font-display font-bold text-white truncate">
                      {t('support.discordCardTitle')}
                    </div>
                    <p className="text-[11px] text-white/60 leading-snug">
                      {t('support.discordCardDesc')}
                    </p>
                  </div>
                </div>
                <span
                  className={`inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.06] group-hover:bg-[var(--accent)] text-white/85 group-hover:text-[var(--accent-foreground)] font-mono text-[10px] font-bold uppercase tracking-wider shrink-0 transition-colors ${
                    telegramChatUrl ? 'sm:w-full' : ''
                  }`}
                >
                  <span>{t('support.discordJoinBtn')}</span>
                  <ExternalLink className="w-3 h-3" />
                </span>
              </a>

              {telegramChatUrl && (
                <a
                  href={telegramChatUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-telegram-link="support-modal"
                  className="group flex items-center sm:flex-col sm:items-stretch justify-between gap-3 p-3.5 sm:p-4 rounded-[var(--radius-md)] bg-white/[0.03] hover:bg-white/[0.07] border border-[var(--border-subtle)] hover:border-[var(--border-active)] transition-all"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <span className="w-9 h-9 rounded-[var(--radius-sm)] bg-white/[0.06] border border-white/[0.1] flex items-center justify-center text-[var(--accent)] shrink-0">
                      <TelegramIcon className="w-4 h-4" />
                    </span>
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-xs font-display font-bold text-white truncate">
                        {t('support.telegramCardTitle')}
                      </div>
                      <p className="text-[11px] text-white/60 leading-snug">
                        {t('support.telegramCardDesc')}
                      </p>
                    </div>
                  </div>
                  <span className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.06] group-hover:bg-[var(--accent)] text-white/85 group-hover:text-[var(--accent-foreground)] font-mono text-[10px] font-bold uppercase tracking-wider shrink-0 sm:w-full transition-colors">
                    <span>{t('support.telegramJoinBtn')}</span>
                    <ExternalLink className="w-3 h-3" />
                  </span>
                </a>
              )}
            </div>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};
