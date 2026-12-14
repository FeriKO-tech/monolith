'use client';

import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import { X, Server, RefreshCw, CheckCircle2, AlertCircle, RotateCcw } from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import {
  setCustomNodeUrl,
  clearCustomNodeUrl,
  recheckStreamNodeHealth,
  maybeRecheckStreamNodeOnResume,
  isLocalOrigin,
} from '@/lib/streamNode';
import { useTranslation } from '@/lib/i18n';
import { MonolitikHelpButton } from '@/components/onboarding/MonolitikHelpButton';

export const StreamNodeModal: React.FC = () => {
  const { t } = useTranslation();
  const {
    isNodeModalOpen,
    setNodeModalOpen,
    streamNodeStatus,
    streamNodeUrl,
    firestoreNodeUrl,
    customNodeUrl,
  } = useMonolithStore(
    useShallow((s) => ({
      isNodeModalOpen: s.isNodeModalOpen,
      setNodeModalOpen: s.setNodeModalOpen,
      streamNodeStatus: s.streamNodeStatus,
      streamNodeUrl: s.streamNodeUrl,
      firestoreNodeUrl: s.firestoreNodeUrl,
      customNodeUrl: s.customNodeUrl,
    }))
  );

  const [inputUrl, setInputUrl] = useState(customNodeUrl || '');
  const [isTesting, setIsTesting] = useState(false);

  const localMode =
    streamNodeStatus === 'local' || (typeof window !== 'undefined' && isLocalOrigin());
  const isChecking = isTesting || streamNodeStatus === 'checking';

  useEffect(() => {
    if (isNodeModalOpen) {
      setInputUrl(customNodeUrl || '');
    }
  }, [isNodeModalOpen, customNodeUrl]);

  useEffect(() => {
    if (!isNodeModalOpen) return;
    const s = useMonolithStore.getState();
    if (
      s.streamNodeStatus === 'offline' &&
      !isLocalOrigin() &&
      (typeof navigator === 'undefined' || navigator.onLine)
    ) {
      void maybeRecheckStreamNodeOnResume('focus');
    }
  }, [isNodeModalOpen]);

  const handleSaveAndTest = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsTesting(true);
    try {
      await setCustomNodeUrl(inputUrl);
    } finally {
      setIsTesting(false);
    }
  };

  const handleClearOverride = async () => {
    setIsTesting(true);
    try {
      setInputUrl('');
      await clearCustomNodeUrl();
    } finally {
      setIsTesting(false);
    }
  };

  const handleRecheck = async () => {
    setIsTesting(true);
    try {
      await recheckStreamNodeHealth({ force: true });
    } finally {
      setIsTesting(false);
    }
  };

  return (
    <AnimatePresence>
      {isNodeModalOpen && (
        <div
          className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/80 select-none"
          onClick={() => setNodeModalOpen(false)}
        >
          <motion.div
            data-mobile-sheet="true"
            initial={{ scale: 0.96, opacity: 0, y: 20 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.96, opacity: 0, y: 20 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain p-5 sm:p-6 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-6 rounded-t-[24px] sm:rounded-2xl bg-[#090909] border-t sm:border border-white/[0.14] shadow-2xl space-y-5"
          >
            {/* Mobile Sheet Handle */}
            <div className="sm:hidden flex justify-center -mt-2 pb-0.5" aria-hidden="true">
              <div className="w-10 h-1 rounded-full bg-white/20" />
            </div>

            {/* Header */}
            <div className="flex items-center justify-between border-b border-white/[0.08] pb-3.5">
              <div className="flex items-center gap-2.5">
                <div className="w-7 h-7 rounded-sm bg-white text-black font-black text-xs flex items-center justify-center">
                  <Server className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="font-display font-bold text-base text-white tracking-tight">
                    {t('streamNode.title')}
                  </h3>
                  <p className="text-[10px] font-mono text-white/40 uppercase tracking-wider">
                    {t('streamNode.subtitle')}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <MonolitikHelpButton topicId="stream-node" />
                <button
                  type="button"
                  onClick={() => setNodeModalOpen(false)}
                  className="p-1.5 rounded-lg text-white/50 hover:text-white hover:bg-white/[0.06] transition-colors"
                  aria-label={t('streamNode.closeAria')}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Status Summary */}
            <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-mono uppercase tracking-wider text-white/50">
                  {t('streamNode.currentStatus')}
                </span>
                <div className="flex items-center gap-1.5 font-mono text-xs font-bold">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      streamNodeStatus === 'local' || streamNodeStatus === 'online'
                        ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
                        : isChecking
                        ? 'bg-amber-300 animate-pulse'
                        : 'bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.85)]'
                    }`}
                  />
                  <span className="uppercase text-white">
                    {streamNodeStatus === 'local'
                      ? t('streamNode.statusLocal')
                      : streamNodeStatus === 'online'
                      ? t('streamNode.statusOnline')
                      : isChecking
                      ? t('streamNode.statusChecking')
                      : t('streamNode.statusOffline')}
                  </span>
                </div>
              </div>

              {localMode ? (
                <p className="text-[11px] font-mono text-white/50">
                  {t('streamNode.localModeDesc')}
                </p>
              ) : streamNodeStatus === 'online' ? (
                <div className="text-[11px] font-mono text-white/70 space-y-1">
                  <div className="flex items-center gap-1.5 text-white">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span>{t('streamNode.connectedDesc')}</span>
                  </div>
                  <div className="text-white/40 truncate">URL: {streamNodeUrl}</div>
                </div>
              ) : isChecking ? (
                <div className="text-[11px] font-mono text-white/65 space-y-1">
                  <div className="flex items-center gap-1.5 text-amber-200">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                    <span>{t('streamNode.statusChecking')}</span>
                  </div>
                  {streamNodeUrl && (
                    <div className="text-white/40 truncate">URL: {streamNodeUrl}</div>
                  )}
                </div>
              ) : (
                <div className="text-[11px] font-mono text-white/60 space-y-1">
                  <div className="flex items-center gap-1.5 text-white/80">
                    <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    <span>{t('streamNode.offlineModeTitle')}</span>
                  </div>
                  <p className="text-[10px] text-white/40">
                    {t('streamNode.offlineModeDesc')}
                  </p>
                </div>
              )}
            </div>

            {!localMode && (
              <>
                <div className="text-[11px] font-mono space-y-1">
                  <span className="text-white/40 uppercase text-[10px]">
                    {t('streamNode.cloudTunnelLabel')}
                  </span>
                  <div className="p-2 rounded-lg bg-black/60 border border-white/[0.08] text-white/70 truncate">
                    {firestoreNodeUrl || t('streamNode.noTunnelPublished')}
                  </div>
                </div>

                <form onSubmit={handleSaveAndTest} className="space-y-3">
                  <div>
                    <label className="block text-[10px] font-mono uppercase tracking-wider text-white/50 mb-1.5">
                      {t('streamNode.manualOverrideLabel')}
                    </label>
                    <input
                      type="url"
                      value={inputUrl}
                      onChange={(e) => setInputUrl(e.target.value)}
                      placeholder="https://xxxx.trycloudflare.com"
                      className="w-full px-3.5 py-2 rounded-xl bg-white/[0.04] border border-white/[0.12] text-xs font-mono text-white placeholder-white/25 focus:outline-none focus:border-white transition-colors"
                    />
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      disabled={isChecking}
                      className="flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-white text-black font-semibold text-xs hover:bg-white/90 active:scale-[0.98] transition-all disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin' : ''}`} />
                      <span>{t('streamNode.saveAndCheck')}</span>
                    </button>

                    {customNodeUrl && (
                      <button
                        type="button"
                        onClick={handleClearOverride}
                        disabled={isChecking}
                        className="p-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.1] text-white/60 hover:text-white transition-colors"
                        title={t('streamNode.resetAutoTooltip')}
                      >
                        <RotateCcw className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </form>
              </>
            )}

            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                onClick={handleRecheck}
                disabled={isChecking}
                className="flex items-center gap-1.5 text-[11px] font-mono text-white/60 hover:text-white transition-colors disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${isChecking ? 'animate-spin' : ''}`} />
                <span>{t('streamNode.pingHealth')}</span>
              </button>

              <button
                type="button"
                onClick={() => setNodeModalOpen(false)}
                className="px-4 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs font-mono text-white transition-colors"
              >
                {t('streamNode.doneBtn')}
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};

export default StreamNodeModal;
