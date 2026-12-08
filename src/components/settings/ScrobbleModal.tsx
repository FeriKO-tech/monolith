'use client';

import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  X,
  Radio,
  ExternalLink,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ChevronDown,
  ChevronUp,
  Clock,
} from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import {
  loadLastScrobble,
  loadScrobbleConfig,
  saveScrobbleConfig,
  subscribeLastScrobble,
  validateListenBrainzToken,
  LastScrobbleRecord,
  ScrobbleConfig,
} from '@/lib/scrobbler';
import { useTranslation } from '@/lib/i18n';
import { MonolitikHelpButton } from '@/components/onboarding/MonolitikHelpButton';

export const ScrobbleModal: React.FC = () => {
  const { t } = useTranslation();
  const isOpen = useMonolithStore((s) => s.isScrobbleModalOpen);
  const setOpen = useMonolithStore((s) => s.setScrobbleModalOpen);

  const [config, setConfig] = useState<ScrobbleConfig>(() => loadScrobbleConfig());
  const [lastScrobble, setLastScrobble] = useState<LastScrobbleRecord | null>(() =>
    loadLastScrobble()
  );
  const [showAdvancedLastFm, setShowAdvancedLastFm] = useState(false);
  const [isValidating, setIsValidating] = useState(false);
  const [tokenStatus, setTokenStatus] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [savedToast, setSavedToast] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setConfig(loadScrobbleConfig());
      setLastScrobble(loadLastScrobble());
      setTokenStatus(null);
      setSavedToast(false);
    }
  }, [isOpen]);

  useEffect(() => {
    return subscribeLastScrobble((rec) => setLastScrobble(rec));
  }, []);

  if (!isOpen) return null;

  const updateAndPersist = (patch: Partial<ScrobbleConfig>) => {
    const next = { ...config, ...patch };
    setConfig(next);
    saveScrobbleConfig(next);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    saveScrobbleConfig(config);
    setSavedToast(true);
    setTimeout(() => setSavedToast(false), 2000);
  };

  const handleValidateToken = async () => {
    if (!config.listenBrainzToken.trim() || isValidating) return;
    setIsValidating(true);
    setTokenStatus(null);
    try {
      const res = await validateListenBrainzToken(config.listenBrainzToken);
      if (res.valid) {
        setTokenStatus({
          type: 'success',
          text: res.userName
            ? t('scrobble.tokenValidUser', { user: res.userName })
            : t('scrobble.tokenValid'),
        });
      } else {
        setTokenStatus({
          type: 'error',
          text: res.error || t('scrobble.tokenInvalid'),
        });
      }
    } finally {
      setIsValidating(false);
    }
  };

  return (
    <AnimatePresence>
      <div
        className="fixed inset-0 z-[72] flex items-center justify-center p-4 bg-black/80"
        onClick={() => setOpen(false)}
      >
        <motion.div
          initial={{ scale: 0.95, opacity: 0, y: 8 }}
          animate={{ scale: 1, opacity: 1, y: 0 }}
          exit={{ scale: 0.95, opacity: 0, y: 8 }}
          transition={{ duration: 0.18 }}
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-md max-h-[88vh] flex flex-col rounded-[var(--radius-lg)] glass-panel border border-[var(--border-active)] shadow-[var(--glow-shadow)] overflow-hidden"
        >
          {/* Header */}
          <div className="p-5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <Radio className="w-4 h-4 text-[var(--accent)] shrink-0" />
              <div className="min-w-0">
                <h2 className="font-display font-black text-base text-white truncate">
                  {t('scrobble.modalTitle')}
                </h2>
                <p className="text-[10px] font-mono text-white/45 truncate">
                  {t('scrobble.modalSubtitle')}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <MonolitikHelpButton topicId="scrobble" />
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-1.5 rounded-[var(--radius-sm)] text-white/45 hover:text-white hover:bg-white/[0.08]"
                aria-label={t('common.close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Content */}
          <form onSubmit={handleSave} className="p-5 space-y-4 overflow-y-auto flex-1">
            {/* ListenBrainz Section */}
            <div className="p-3.5 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-bold text-white">ListenBrainz</div>
                  <a
                    href="https://listenbrainz.org/settings/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[10px] font-mono text-[var(--accent)] hover:underline mt-0.5"
                  >
                    <span>listenbrainz.org/settings/</span>
                    <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                </div>
                <label className="relative inline-flex items-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.listenBrainzEnabled}
                    onChange={(e) =>
                      updateAndPersist({ listenBrainzEnabled: e.target.checked })
                    }
                    className="sr-only peer"
                  />
                  <div className="w-9 h-5 rounded-full bg-white/15 peer-checked:bg-[var(--accent)] transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:rounded-full after:bg-white peer-checked:after:bg-[var(--accent-foreground)] after:transition-transform peer-checked:after:translate-x-4" />
                </label>
              </div>

              <div className="space-y-1.5">
                <label className="block text-[10px] font-mono uppercase tracking-wider text-white/50">
                  {t('scrobble.lbTokenLabel')}
                </label>
                <div className="flex gap-1.5">
                  <input
                    type="password"
                    value={config.listenBrainzToken}
                    onChange={(e) => {
                      setTokenStatus(null);
                      updateAndPersist({ listenBrainzToken: e.target.value });
                    }}
                    placeholder={t('scrobble.lbTokenPlaceholder')}
                    className="flex-1 min-w-0 px-3 py-1.5 rounded-[var(--radius-sm)] bg-black/55 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/25 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleValidateToken}
                    disabled={isValidating || !config.listenBrainzToken.trim()}
                    className="px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--surface-2)] hover:bg-white/[0.12] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-[11px] font-mono text-white disabled:opacity-40 shrink-0 transition-colors"
                  >
                    {isValidating ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      t('scrobble.testTokenBtn')
                    )}
                  </button>
                </div>
                {tokenStatus && (
                  <div
                    className={`flex items-center gap-1.5 text-[11px] font-mono ${
                      tokenStatus.type === 'success' ? 'text-emerald-300' : 'text-rose-300'
                    }`}
                  >
                    {tokenStatus.type === 'success' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>{tokenStatus.text}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Last.fm Section (Collapsible Advanced) */}
            <div className="p-3.5 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowAdvancedLastFm((v) => !v)}
                  className="flex items-center gap-1.5 text-left min-w-0"
                >
                  <span className="text-xs font-bold text-white">Last.fm</span>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.06] text-white/55 border border-[var(--border-subtle)]">
                    {t('scrobble.advancedBadge')}
                  </span>
                  {showAdvancedLastFm ? (
                    <ChevronUp className="w-3.5 h-3.5 text-white/45" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-white/45" />
                  )}
                </button>
                <label className="relative inline-flex items-center cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={config.lastFmEnabled}
                    onChange={(e) => {
                      const nextEnabled = e.target.checked;
                      updateAndPersist({ lastFmEnabled: nextEnabled });
                      if (nextEnabled) setShowAdvancedLastFm(true);
                    }}
                    className="sr-only peer"
                  />
                  <div className="w-9 h-5 rounded-full bg-white/15 peer-checked:bg-[var(--accent)] transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:rounded-full after:bg-white peer-checked:after:bg-[var(--accent-foreground)] after:transition-transform peer-checked:after:translate-x-4" />
                </label>
              </div>

              {showAdvancedLastFm && (
                <div className="space-y-2.5 pt-1">
                  <div>
                    <label className="block text-[10px] font-mono uppercase tracking-wider text-white/50 mb-1">
                      {t('scrobble.lastFmApiKeyLabel')}
                    </label>
                    <input
                      type="text"
                      value={config.lastFmApiKey}
                      onChange={(e) => updateAndPersist({ lastFmApiKey: e.target.value })}
                      placeholder={t('scrobble.lastFmApiKeyPlaceholder')}
                      className="w-full px-3 py-1.5 rounded-[var(--radius-sm)] bg-black/55 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/25 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono uppercase tracking-wider text-white/50 mb-1">
                      {t('scrobble.lastFmApiSecretLabel')}
                    </label>
                    <input
                      type="password"
                      value={config.lastFmApiSecret}
                      onChange={(e) => updateAndPersist({ lastFmApiSecret: e.target.value })}
                      placeholder={t('scrobble.lastFmApiSecretPlaceholder')}
                      className="w-full px-3 py-1.5 rounded-[var(--radius-sm)] bg-black/55 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/25 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono uppercase tracking-wider text-white/50 mb-1">
                      {t('scrobble.lastFmSessionKeyLabel')}
                    </label>
                    <input
                      type="password"
                      value={config.lastFmSessionKey}
                      onChange={(e) => updateAndPersist({ lastFmSessionKey: e.target.value })}
                      placeholder={t('scrobble.lastFmSessionKeyPlaceholder')}
                      className="w-full px-3 py-1.5 rounded-[var(--radius-sm)] bg-black/55 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono text-white placeholder-white/25 focus:outline-none"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Last Scrobble Status */}
            <div className="p-3 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] flex items-start gap-2.5 text-xs">
              <Clock className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1">
                <div className="text-[10px] font-mono uppercase tracking-wider text-white/45">
                  {t('scrobble.lastScrobbleLabel')}
                </div>
                {lastScrobble ? (
                  <div className="mt-0.5 space-y-0.5">
                    <div className="text-white font-medium truncate">
                      {lastScrobble.artist} — {lastScrobble.title}
                    </div>
                    <div className="text-[10px] font-mono text-white/45">
                      {new Date(lastScrobble.at).toLocaleString()} •{' '}
                      {lastScrobble.providers.join(', ')}
                    </div>
                  </div>
                ) : (
                  <div className="text-white/45 text-[11px] mt-0.5">
                    {t('scrobble.noScrobblesYet')}
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-[var(--border-subtle)]">
              <span className="text-[11px] font-mono text-emerald-300">
                {savedToast ? t('scrobble.savedToast') : ''}
              </span>
              <button
                type="submit"
                className="px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)] hover:opacity-95"
              >
                {t('common.save')}
              </button>
            </div>
          </form>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};
