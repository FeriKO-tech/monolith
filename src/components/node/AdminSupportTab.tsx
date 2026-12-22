'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Heart,
  Crown,
  Save,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Plus,
  Trash2,
  RefreshCw,
} from 'lucide-react';
import { resolveApiUrl } from '@/lib/streamNode';
import { useMonolithStore } from '@/lib/store';
import type { LocalizedSupportText, SupportConfig, SupporterTier } from '@/lib/supportTypes';
import { SupporterBadge } from '@/components/support/SupporterBadge';
import { useTranslation } from '@/lib/i18n';

interface AdminSupportTabProps {
  token: string;
}

type SupportEditLocale = 'ru' | 'uk' | 'en';
const EDIT_LOCALE_TABS: { id: SupportEditLocale; label: string }[] = [
  { id: 'ru', label: 'RU' },
  { id: 'uk', label: 'UA' },
  { id: 'en', label: 'EN' },
];

export const AdminSupportTab: React.FC<AdminSupportTabProps> = ({ token }) => {
  const { t, locale } = useTranslation();
  const [config, setConfig] = useState<SupportConfig | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isBusySupporter, setIsBusySupporter] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [editLocale, setEditLocale] = useState<SupportEditLocale>(
    locale === 'uk' ? 'uk' : locale === 'en' ? 'en' : 'ru'
  );

  // Form fields
  const [goalTitleI18n, setGoalTitleI18n] = useState<Required<LocalizedSupportText>>({
    ru: '',
    uk: '',
    en: '',
  });
  const [goalDescriptionI18n, setGoalDescriptionI18n] = useState<Required<LocalizedSupportText>>({
    ru: '',
    uk: '',
    en: '',
  });
  const [currentAmount, setCurrentAmount] = useState('0');
  const [goalAmount, setGoalAmount] = useState('2000');
  const [currency, setCurrency] = useState('₴');
  const [contactTelegram, setContactTelegram] = useState('');
  const [telegramChatUrl, setTelegramChatUrl] = useState('');
  const [monobankJarUrl, setMonobankJarUrl] = useState('');
  const [monobankBaseUrl, setMonobankBaseUrl] = useState('');
  const [tributeUrl, setTributeUrl] = useState('');
  const [kofiUrl, setKofiUrl] = useState('');
  const [usdtTrc20, setUsdtTrc20] = useState('');
  const [tonAddress, setTonAddress] = useState('');

  // Add supporter form
  const [newEmail, setNewEmail] = useState('');
  const [newTier, setNewTier] = useState<'supporter' | 'founder'>('supporter');
  const [newNote, setNewNote] = useState('');

  const hydrateForm = useCallback((cfg: SupportConfig) => {
    setConfig(cfg);
    setGoalTitleI18n({
      ru: cfg.goalTitleI18n?.ru ?? cfg.goalTitle ?? '',
      uk: cfg.goalTitleI18n?.uk ?? '',
      en: cfg.goalTitleI18n?.en ?? '',
    });
    setGoalDescriptionI18n({
      ru: cfg.goalDescriptionI18n?.ru ?? cfg.goalDescription ?? '',
      uk: cfg.goalDescriptionI18n?.uk ?? '',
      en: cfg.goalDescriptionI18n?.en ?? '',
    });
    setCurrentAmount(String(cfg.currentAmount ?? 0));
    setGoalAmount(String(cfg.goalAmount ?? 0));
    setCurrency(cfg.currency || '₴');
    setContactTelegram(cfg.contactTelegram || '');
    setTelegramChatUrl(cfg.telegramChatUrl || '');
    setMonobankJarUrl(cfg.monobankJarUrl || '');
    setMonobankBaseUrl(cfg.monobankBaseUrl || '');
    setTributeUrl(cfg.tributeUrl || '');
    setKofiUrl(cfg.kofiUrl || '');
    setUsdtTrc20(cfg.usdtTrc20 || '');
    setTonAddress(cfg.tonAddress || '');
  }, []);

  const adminLoadErrorText = t('support.adminLoadError');
  const [reloadNonce, setReloadNonce] = useState(0);
  const fetchConfig = useCallback(() => {
    setNotice(null);
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const cleanToken = token.trim();
    if (!cleanToken) return;
    let cancelled = false;

    async function loadSupportConfig() {
      try {
        const res = await fetch(resolveApiUrl('/api/admin/support'), {
          method: 'GET',
          headers: { Authorization: `Bearer ${cleanToken}` },
          cache: 'no-store',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.config) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        if (!cancelled) {
          hydrateForm(data.config as SupportConfig);
        }
      } catch (err) {
        if (!cancelled) {
          setNotice({
            type: 'error',
            text: err instanceof Error ? err.message : adminLoadErrorText,
          });
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    void loadSupportConfig();
    return () => {
      cancelled = true;
    };
  }, [token, reloadNonce, hydrateForm, adminLoadErrorText]);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanToken = token.trim();
    if (!cleanToken) return;
    setIsSaving(true);
    setNotice(null);
    try {
      const res = await fetch(resolveApiUrl('/api/admin/support'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cleanToken}`,
        },
        body: JSON.stringify({
          action: 'updateConfig',
          patch: {
            enabled: true,
            goalTitle: goalTitleI18n.ru || goalTitleI18n.en || goalTitleI18n.uk,
            goalDescription:
              goalDescriptionI18n.ru || goalDescriptionI18n.en || goalDescriptionI18n.uk,
            goalTitleI18n,
            goalDescriptionI18n,
            currentAmount: Number(currentAmount) || 0,
            goalAmount: Number(goalAmount) || 0,
            currency,
            contactTelegram,
            telegramChatUrl,
            monobankJarUrl,
            monobankBaseUrl,
            tributeUrl,
            kofiUrl,
            usdtTrc20,
            tonAddress,
          },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.config) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      hydrateForm(data.config as SupportConfig);
      setNotice({ type: 'success', text: t('support.adminSavedToast') });
      void useMonolithStore.getState().loadSupportConfig();
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : t('support.adminSaveError'),
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleMutateSupporter = async (email: string, tier: SupporterTier, note?: string) => {
    const cleanToken = token.trim();
    if (!cleanToken || !email.trim()) return;
    setIsBusySupporter(true);
    setNotice(null);
    try {
      const res = await fetch(resolveApiUrl('/api/admin/support'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cleanToken}`,
        },
        body: JSON.stringify({
          action: 'setSupporter',
          email: email.trim(),
          tier,
          ...(note !== undefined ? { note } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.config) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      hydrateForm(data.config as SupportConfig);
      setNotice({ type: 'success', text: t('support.adminSupporterUpdatedToast') });
      void useMonolithStore.getState().loadSupportConfig();
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : t('support.adminSaveError'),
      });
    } finally {
      setIsBusySupporter(false);
    }
  };

  const handleAddSupporterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEmail.trim()) return;
    await handleMutateSupporter(newEmail, newTier, newNote);
    setNewEmail('');
    setNewNote('');
  };

  const supporterEntries = Object.entries(config?.supporters || {}).sort(
    (a, b) => (b[1].grantedAt || 0) - (a[1].grantedAt || 0)
  );

  if (isLoading && !config) {
    return (
      <div className="py-12 flex items-center justify-center gap-2 text-xs font-mono text-white/70">
        <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
        <span>{t('nodeAdmin.refreshBtn')}</span>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {notice && (
        <div
          className={`flex items-start gap-2 p-2.5 rounded-[var(--radius-md)] text-xs font-mono border ${
            notice.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
              : 'bg-red-500/10 border-red-500/30 text-red-200'
          }`}
        >
          {notice.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {/* 1. Goal Progress & Payment Links Form */}
      <form
        onSubmit={handleSaveConfig}
        className="p-4 rounded-[var(--radius-md)] bg-black/40 border border-[var(--border-subtle)] space-y-3.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-display font-bold text-white">
            <Heart className="w-4 h-4 text-[var(--accent)]" />
            <span>{t('support.adminGoalSection')}</span>
          </div>
          <button
            type="button"
            onClick={() => void fetchConfig()}
            disabled={isLoading}
            className="p-1 rounded text-white/65 hover:text-white"
            title={t('nodeAdmin.refreshBtn')}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {/* RU | UA | EN Language Switcher for Goal Title & Description */}
          <div className="sm:col-span-2 flex items-center justify-between gap-2 pt-0.5">
            <label className="text-xs font-mono uppercase text-white/70">
              {t('support.adminGoalTitleLabel')}
            </label>
            <div className="flex items-center p-0.5 rounded-[var(--radius-sm)] bg-black/55 border border-[var(--border-subtle)] gap-0.5">
              {EDIT_LOCALE_TABS.map((tab) => {
                const active = editLocale === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setEditLocale(tab.id)}
                    className={`px-2 py-0.5 rounded text-xs font-mono font-bold transition-colors ${
                      active
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)]'
                        : 'text-white/70 hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="sm:col-span-2 -mt-1.5">
            <input
              type="text"
              value={goalTitleI18n[editLocale]}
              onChange={(e) =>
                setGoalTitleI18n((prev) => ({ ...prev, [editLocale]: e.target.value }))
              }
              className="w-full px-3 py-2 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white focus:outline-none"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-mono uppercase text-white/70 mb-1">
              {t('support.adminGoalDescLabel')} ({editLocale === 'uk' ? 'UA' : editLocale.toUpperCase()})
            </label>
            <textarea
              rows={2}
              value={goalDescriptionI18n[editLocale]}
              onChange={(e) =>
                setGoalDescriptionI18n((prev) => ({ ...prev, [editLocale]: e.target.value }))
              }
              className="w-full px-3 py-2 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white focus:outline-none resize-none"
            />
          </div>

          <div>
            <label className="block text-xs font-mono uppercase text-white/70 mb-1">
              {t('support.adminCurrentAmountLabel')}
            </label>
            <input
              type="number"
              min={0}
              step="any"
              value={currentAmount}
              onChange={(e) => setCurrentAmount(e.target.value)}
              className="w-full px-3 py-2 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="col-span-2">
              <label className="block text-xs font-mono uppercase text-white/70 mb-1">
                {t('support.adminGoalAmountLabel')}
              </label>
              <input
                type="number"
                min={0}
                step="any"
                value={goalAmount}
                onChange={(e) => setGoalAmount(e.target.value)}
                className="w-full px-3 py-2 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-mono uppercase text-white/70 mb-1">
                {t('support.adminCurrencyLabel')}
              </label>
              <input
                type="text"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="w-full px-3 py-2 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-mono uppercase text-white/70 mb-1">
              {t('support.adminContactTelegramLabel')}
            </label>
            <input
              type="text"
              value={contactTelegram}
              onChange={(e) => setContactTelegram(e.target.value)}
              placeholder="@username"
              className="w-full px-3 py-2 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/65 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-mono uppercase text-white/70 mb-1">
              {t('support.adminTelegramChatUrlLabel')}
            </label>
            <input
              type="text"
              value={telegramChatUrl}
              onChange={(e) => setTelegramChatUrl(e.target.value)}
              placeholder="https://t.me/echolith_chat"
              className="w-full px-3 py-2 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/65 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-mono uppercase text-white/70 mb-1">
              {t('support.methodMonobankJar')} (https://)
            </label>
            <input
              type="text"
              value={monobankJarUrl}
              onChange={(e) => setMonobankJarUrl(e.target.value)}
              placeholder="https://send.monobank.ua/jar/..."
              className="w-full px-3 py-2 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/65 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-mono uppercase text-white/70 mb-1">
              {t('support.methodMonobankBase')} (https://)
            </label>
            <input
              type="text"
              value={monobankBaseUrl}
              onChange={(e) => setMonobankBaseUrl(e.target.value)}
              placeholder="https://base.monobank.ua/..."
              className="w-full px-3 py-2 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/65 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-mono uppercase text-white/70 mb-1">
              {t('support.methodTribute')} (https://)
            </label>
            <input
              type="text"
              value={tributeUrl}
              onChange={(e) => setTributeUrl(e.target.value)}
              placeholder="https://t.me/tribute/..."
              className="w-full px-3 py-2 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/65 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-mono uppercase text-white/70 mb-1">
              {t('support.methodKofi')} (https://)
            </label>
            <input
              type="text"
              value={kofiUrl}
              onChange={(e) => setKofiUrl(e.target.value)}
              placeholder="https://ko-fi.com/..."
              className="w-full px-3 py-2 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/65 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-mono uppercase text-white/70 mb-1">
              USDT (TRC-20)
            </label>
            <input
              type="text"
              value={usdtTrc20}
              onChange={(e) => setUsdtTrc20(e.target.value)}
              placeholder="T..."
              className="w-full px-3 py-2 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/65 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-mono uppercase text-white/70 mb-1">
              TON
            </label>
            <input
              type="text"
              value={tonAddress}
              onChange={(e) => setTonAddress(e.target.value)}
              placeholder="UQ..."
              className="w-full px-3 py-2 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/65 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex justify-end pt-1">
          <button
            type="submit"
            disabled={isSaving}
            className="flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] hover:opacity-95 disabled:opacity-50"
          >
            {isSaving ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Save className="w-3.5 h-3.5" />
            )}
            <span>{t('support.adminSaveBtn')}</span>
          </button>
        </div>
      </form>

      {/* 2. Supporters Management */}
      <div className="p-4 rounded-[var(--radius-md)] bg-black/40 border border-[var(--border-subtle)] space-y-3.5">
        <div className="flex items-center gap-2 text-xs font-display font-bold text-white">
          <Crown className="w-4 h-4 text-amber-400" />
          <span>
            {t('support.adminSupportersSection', { count: supporterEntries.length })}
          </span>
        </div>

        <form onSubmit={handleAddSupporterSubmit} className="grid grid-cols-1 sm:grid-cols-12 gap-2">
          <input
            type="email"
            required
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            placeholder={t('support.adminEmailPlaceholder')}
            className="sm:col-span-5 px-3 py-2 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/65 focus:outline-none"
          />
          <select
            value={newTier}
            onChange={(e) => setNewTier(e.target.value as 'supporter' | 'founder')}
            className="sm:col-span-3 px-2.5 py-2 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] text-xs font-mono text-white focus:outline-none"
          >
            <option value="supporter" className="bg-[#111] text-white">
              {t('support.tierSupporter')}
            </option>
            <option value="founder" className="bg-[#111] text-white">
              {t('support.tierFounder')}
            </option>
          </select>
          <input
            type="text"
            value={newNote}
            onChange={(e) => setNewNote(e.target.value)}
            placeholder={t('support.adminNotePlaceholder')}
            className="sm:col-span-2 px-3 py-2 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/65 focus:outline-none"
          />
          <button
            type="submit"
            disabled={isBusySupporter || !newEmail.trim()}
            className="sm:col-span-2 flex items-center justify-center gap-1 px-3 py-2 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t('common.add')}</span>
          </button>
        </form>

        {supporterEntries.length === 0 ? (
          <p className="text-xs font-mono text-white/65">{t('support.adminNoSupportersHint')}</p>
        ) : (
          <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
            {supporterEntries.map(([email, rec]) => {
              const nextTier: 'supporter' | 'founder' =
                rec.tier === 'founder' ? 'supporter' : 'founder';
              return (
                <div
                  key={email}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-[var(--radius-sm)] bg-white/[0.03] border border-[var(--border-subtle)] text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span className="font-mono text-white truncate">{email}</span>
                    <SupporterBadge tier={rec.tier} compact />
                    {rec.note && (
                      <span className="text-xs font-mono text-white/65 truncate">
                        • {rec.note}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={isBusySupporter}
                      onClick={() => void handleMutateSupporter(email, nextTier, rec.note)}
                      className="px-2 py-1 rounded bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] text-xs font-mono text-white/80"
                    >
                      {nextTier === 'founder'
                        ? t('support.adminPromoteFounder')
                        : t('support.adminSetSupporter')}
                    </button>
                    <button
                      type="button"
                      disabled={isBusySupporter}
                      onClick={() => void handleMutateSupporter(email, 'none')}
                      className="p-1.5 rounded text-white/65 hover:text-rose-300 hover:bg-rose-500/15"
                      title={t('support.adminRevokeTooltip')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
