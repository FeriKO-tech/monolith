'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  Bug,
  Lightbulb,
  X,
  Send,
  Loader2,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
} from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import { resolveApiUrl } from '@/lib/streamNode';
import { APP_VERSION } from '@/lib/platform';
import { ECHOLITH_DISCORD_URL } from '@/lib/siteMeta';
import { resolveActiveTelegramChatUrl } from '@/lib/supportTypes';
import { DiscordIcon } from '@/components/ui/DiscordIcon';
import { TelegramIcon } from '@/components/ui/TelegramIcon';
import { detectClientUsagePlatform } from '@/lib/usageClient';
import { useTranslation } from '@/lib/i18n';

export const FeedbackModal: React.FC = () => {
  const { t, locale } = useTranslation();
  const {
    isFeedbackModalOpen,
    setFeedbackModalOpen,
    authUser,
    currentTrack,
    supportConfig,
  } = useMonolithStore(
    useShallow((s) => ({
      isFeedbackModalOpen: s.isFeedbackModalOpen,
      setFeedbackModalOpen: s.setFeedbackModalOpen,
      authUser: s.authUser,
      currentTrack: s.currentTrack,
      supportConfig: s.supportConfig,
    }))
  );
  const telegramChatUrl = resolveActiveTelegramChatUrl(supportConfig);

  const [category, setCategory] = useState<'bug' | 'idea'>('bug');
  const [message, setMessage] = useState('');
  const [contact, setContact] = useState('');
  const [attachContext, setAttachContext] = useState(true);
  const [isSending, setIsSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sentSuccess, setSentSuccess] = useState(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (isFeedbackModalOpen) {
      setErrorMsg(null);
      setSentSuccess(false);
    } else if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    return () => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, [isFeedbackModalOpen]);

  useEffect(() => {
    if (!isFeedbackModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSending) setFeedbackModalOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isFeedbackModalOpen, isSending, setFeedbackModalOpen]);

  if (!isFeedbackModalOpen) return null;

  const trimmedLen = message.trim().length;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (trimmedLen < 5 || trimmedLen > 1500 || isSending) return;
    setIsSending(true);
    setErrorMsg(null);
    try {
      const payload = {
        category,
        message: message.trim(),
        ...(contact.trim() ? { contact: contact.trim() } : {}),
        ...(attachContext
          ? {
              context: {
                platform: detectClientUsagePlatform(),
                locale,
                userEmail: authUser?.email || undefined,
                currentTrack: currentTrack
                  ? `${currentTrack.artist} - ${currentTrack.title} (${currentTrack.id})`
                  : undefined,
                appVersion: APP_VERSION,
              },
            }
          : {}),
      };

      const res = await fetch(resolveApiUrl('/api/feedback'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || t('feedback.sendError'));
      }
      setSentSuccess(true);
      setMessage('');
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
      }
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = null;
        setFeedbackModalOpen(false);
      }, 1600);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('feedback.sendError'));
    } finally {
      setIsSending(false);
    }
  };

  return (
    <AnimatePresence>
      <div
        className="fixed inset-0 z-[72] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/80"
        onClick={() => !isSending && setFeedbackModalOpen(false)}
      >
        <motion.div
          data-mobile-sheet="true"
          initial={{ scale: 0.96, opacity: 0, y: 20 }}
          animate={{ scale: 1, opacity: 1, y: 0 }}
          exit={{ scale: 0.96, opacity: 0, y: 20 }}
          transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
          onClick={(e) => e.stopPropagation()}
          className="w-full sm:max-w-md max-h-[90dvh] sm:max-h-[88dvh] flex flex-col rounded-t-[24px] sm:rounded-[var(--radius-lg)] glass-panel border-t sm:border border-[var(--border-active)] shadow-[var(--glow-shadow)] overflow-hidden"
        >
          {/* Mobile Sheet Handle */}
          <div className="sm:hidden flex justify-center pt-2.5 pb-0.5 shrink-0" aria-hidden="true">
            <div className="w-10 h-1 rounded-full bg-white/20" />
          </div>

          {/* Header */}
          <div className="p-4 sm:p-5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5">
              {category === 'bug' ? (
                <Bug className="w-4 h-4 text-[var(--accent)]" />
              ) : (
                <Lightbulb className="w-4 h-4 text-[var(--accent)]" />
              )}
              <h2 className="font-display font-black text-base text-white">
                {t('feedback.modalTitle')}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => !isSending && setFeedbackModalOpen(false)}
              className="p-1.5 rounded-[var(--radius-sm)] text-white/45 hover:text-white hover:bg-white/[0.08]"
              aria-label={t('common.close')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form
            onSubmit={handleSubmit}
            className="p-4 sm:p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-5 space-y-4 flex-1 min-h-0 overflow-y-auto overscroll-contain"
          >
            {sentSuccess ? (
              <div className="py-8 text-center space-y-2.5">
                <CheckCircle2 className="w-10 h-10 text-emerald-400 mx-auto" />
                <div className="font-display font-bold text-base text-white">
                  {t('feedback.sentTitle')}
                </div>
                <p className="text-xs font-mono text-white/55">{t('feedback.sentDesc')}</p>
              </div>
            ) : (
              <>
                {errorMsg && (
                  <div className="p-3 rounded-[var(--radius-md)] bg-rose-500/10 border border-rose-500/35 flex items-start gap-2 text-xs font-mono text-rose-200">
                    <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                    <span>{errorMsg}</span>
                  </div>
                )}

                {/* Community Telegram + Discord Quick Invite Card */}
                {telegramChatUrl && (
                  <div
                    data-telegram-feedback-banner="true"
                    className="p-3 rounded-[var(--radius-md)] bg-[var(--accent)]/[0.08] border border-[var(--border-active)] space-y-2.5"
                  >
                    <div className="space-y-0.5">
                      <div className="text-xs font-display font-bold text-white">
                        {t('feedback.telegramBannerTitle')}
                      </div>
                      <p className="text-[11px] font-mono text-white/60 leading-relaxed">
                        {t('feedback.telegramBannerDesc')}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={telegramChatUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-telegram-link="feedback-modal"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-[11px] font-mono font-bold shadow-[var(--glow-shadow)] hover:opacity-95 transition-opacity"
                      >
                        <TelegramIcon className="w-3.5 h-3.5 shrink-0" />
                        <span>{t('support.telegramChatBtn')}</span>
                        <ExternalLink className="w-3 h-3 opacity-75 shrink-0" />
                      </a>
                      <a
                        href={ECHOLITH_DISCORD_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-discord-link="feedback-modal"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 text-[11px] font-mono text-white/85 hover:text-white transition-colors"
                      >
                        <DiscordIcon className="w-3.5 h-3.5 shrink-0" />
                        <span>Discord</span>
                        <ExternalLink className="w-3 h-3 opacity-60 shrink-0" />
                      </a>
                    </div>
                  </div>
                )}

                {/* Category Toggle */}
                <div className="grid grid-cols-2 gap-2 p-1 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)]">
                  <button
                    type="button"
                    onClick={() => setCategory('bug')}
                    className={`flex items-center justify-center gap-1.5 py-2 rounded-[var(--radius-sm)] text-xs font-mono transition-colors ${
                      category === 'bug'
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                        : 'text-white/60 hover:text-white'
                    }`}
                  >
                    <Bug className="w-3.5 h-3.5" />
                    <span>{t('feedback.typeBug')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCategory('idea')}
                    className={`flex items-center justify-center gap-1.5 py-2 rounded-[var(--radius-sm)] text-xs font-mono transition-colors ${
                      category === 'idea'
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                        : 'text-white/60 hover:text-white'
                    }`}
                  >
                    <Lightbulb className="w-3.5 h-3.5" />
                    <span>{t('feedback.typeIdea')}</span>
                  </button>
                </div>

                {/* Message */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[10px] font-mono uppercase tracking-wider text-white/55">
                      {t('feedback.messageLabel')}
                    </label>
                    <span className="text-[10px] font-mono text-white/40">
                      {trimmedLen} / 1500
                    </span>
                  </div>
                  <textarea
                    rows={4}
                    required
                    minLength={5}
                    maxLength={1500}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder={
                      category === 'bug'
                        ? t('feedback.bugPlaceholder')
                        : t('feedback.ideaPlaceholder')
                    }
                    className="w-full px-3.5 py-2.5 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white placeholder-white/30 focus:outline-none resize-none"
                  />
                </div>

                {/* Optional Contact */}
                <div>
                  <label className="block text-[10px] font-mono uppercase tracking-wider text-white/55 mb-1">
                    {t('feedback.contactLabel')}
                  </label>
                  <input
                    type="text"
                    maxLength={120}
                    value={contact}
                    onChange={(e) => setContact(e.target.value)}
                    placeholder={t('feedback.contactPlaceholder')}
                    className="w-full px-3.5 py-2 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/30 focus:outline-none"
                  />
                </div>

                {/* Attach Context Checkbox */}
                <label className="flex items-center gap-2.5 cursor-pointer text-xs text-white/70 select-none">
                  <input
                    type="checkbox"
                    checked={attachContext}
                    onChange={(e) => setAttachContext(e.target.checked)}
                    className="accent-[var(--accent)] w-4 h-4 rounded cursor-pointer"
                  />
                  <span>{t('feedback.attachContextLabel')}</span>
                </label>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
                  <button
                    type="button"
                    onClick={() => setFeedbackModalOpen(false)}
                    disabled={isSending}
                    className="px-4 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white"
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={trimmedLen < 5 || trimmedLen > 1500 || isSending}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)] hover:opacity-95 disabled:opacity-45"
                  >
                    {isSending ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                    <span>{t('feedback.sendBtn')}</span>
                  </button>
                </div>
              </>
            )}
          </form>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};
