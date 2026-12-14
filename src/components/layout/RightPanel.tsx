'use client';

import React, { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import { X, ListMusic, AlignLeft, Sliders } from 'lucide-react';
import { useMonolithStore, RightPanel as RightPanelType } from '@/lib/store';
import { QueuePanel } from '@/components/queue/QueuePanel';
import { useTranslation } from '@/lib/i18n';

const PanelTabSkeleton: React.FC = () => (
  <div className="p-4 space-y-3 animate-pulse">
    <div className="h-4 w-28 rounded-[var(--radius-sm)] bg-white/[0.06]" />
    <div className="h-20 w-full rounded-[var(--radius-sm)] bg-white/[0.04]" />
    <div className="h-14 w-full rounded-[var(--radius-sm)] bg-white/[0.04]" />
    <div className="h-14 w-5/6 rounded-[var(--radius-sm)] bg-white/[0.03]" />
  </div>
);

const LiveLyrics = dynamic(
  () => import('@/components/lyrics/LiveLyrics').then((m) => m.LiveLyrics),
  { ssr: false, loading: () => <PanelTabSkeleton /> }
);

const DSPPanel = dynamic(
  () => import('@/components/dsp/DSPPanel').then((m) => m.DSPPanel),
  { ssr: false, loading: () => <PanelTabSkeleton /> }
);

export const RightPanel: React.FC = () => {
  const { rightPanel, setRightPanel } = useMonolithStore(
    useShallow((s) => ({
      rightPanel: s.rightPanel,
      setRightPanel: s.setRightPanel,
    }))
  );
  const { t } = useTranslation();
  const [isDesktop, setIsDesktop] = useState(true);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 768px)');
    const handleChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    setIsDesktop(mq.matches);
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, []);

  const tabs: { id: Exclude<RightPanelType, null>; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'queue', label: t('queue.tabQueue'), icon: ListMusic },
    { id: 'lyrics', label: t('queue.tabLyrics'), icon: AlignLeft },
    { id: 'dsp', label: t('queue.tabDsp'), icon: Sliders },
  ];

  const renderPanelContent = () => {
    if (rightPanel === 'queue') return <QueuePanel />;
    if (rightPanel === 'lyrics') return <LiveLyrics />;
    if (rightPanel === 'dsp') return <DSPPanel />;
    return null;
  };

  return (
    <AnimatePresence>
      {rightPanel &&
        (!isDesktop ? (
          <React.Fragment key="rightpanel-mobile-group">
            {/* Mobile Backdrop (< md) */}
            <motion.div
              key="rightpanel-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              onClick={() => setRightPanel(null)}
              className="fixed inset-0 z-[55] bg-black/75"
            />

            {/* Mobile Bottom Drawer (< md) */}
            <motion.aside
              key="rightpanel-mobile"
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ type: 'spring', damping: 28, stiffness: 300 }}
              className="fixed inset-x-0 bottom-0 z-[60] h-[82dvh] rounded-t-[var(--radius-lg)] glass-panel border-0 border-t border-[var(--border-active)] hover:border-[var(--border-active)] flex flex-col select-none overflow-hidden shadow-2xl pb-[env(safe-area-inset-bottom)]"
            >
              {/* Mobile Drag Handle */}
              <div className="flex justify-center pt-2.5 pb-1 shrink-0">
                <div className="w-10 h-1 rounded-full bg-white/20" />
              </div>

              <div className="flex items-center justify-between h-12 px-4 border-b border-[var(--border-subtle)] shrink-0">
                <div className="flex items-center gap-1">
                  {tabs.map((tab) => {
                    const Icon = tab.icon;
                    const active = rightPanel === tab.id;
                    return (
                      <button
                        key={tab.id}
                        onClick={() => setRightPanel(tab.id)}
                        className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs font-mono transition-colors ${
                          active
                            ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                            : 'text-white/50 hover:text-white/80 hover:bg-white/[0.04]'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                        <span>{tab.label}</span>
                      </button>
                    );
                  })}
                </div>

                <button
                  onClick={() => setRightPanel(null)}
                  className="p-1.5 rounded-[var(--radius-sm)] text-white/50 hover:text-white hover:bg-white/[0.08] transition-colors"
                  aria-label={t('queue.closeDrawer')}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex-1 overflow-hidden">{renderPanelContent()}</div>
            </motion.aside>
          </React.Fragment>
        ) : (
          /* Desktop Side Drawer (>= md): GPU transform-only slide (0 layout reflow of main stage) */
          <motion.aside
            key="rightpanel-desktop"
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className="flex fixed right-0 top-[var(--titlebar-h,0px)] bottom-0 z-40 w-[340px] h-[calc(100vh-var(--titlebar-h,0px))] glass-panel border-0 border-l border-[var(--border-subtle)] hover:border-[var(--border-subtle)] flex-col select-none shrink-0 overflow-hidden will-change-transform shadow-[-16px_0_40px_rgba(0,0,0,0.45)]"
          >
            <div className="flex items-center justify-between h-18 px-4 border-b border-[var(--border-subtle)] shrink-0">
              <div className="flex items-center gap-1">
                {tabs.map((tab) => {
                  const Icon = tab.icon;
                  const active = rightPanel === tab.id;
                  return (
                    <button
                      key={tab.id}
                      onClick={() => setRightPanel(tab.id)}
                      className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs font-mono transition-colors ${
                        active
                          ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                          : 'text-white/50 hover:text-white/80 hover:bg-white/[0.04]'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              <button
                onClick={() => setRightPanel(null)}
                className="p-1.5 rounded-[var(--radius-sm)] text-white/50 hover:text-white hover:bg-white/[0.08] transition-colors"
                title={t('queue.closeDrawer')}
                aria-label={t('queue.closeDrawer')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-hidden">{renderPanelContent()}</div>
          </motion.aside>
        ))}
    </AnimatePresence>
  );
};

export default RightPanel;
