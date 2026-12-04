'use client';

import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import { Keyboard, X } from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import { useTranslation } from '@/lib/i18n';

export const KeyboardShortcutsModal: React.FC = () => {
  const { isShortcutsModalOpen, setShortcutsModalOpen } = useMonolithStore(
    useShallow((s) => ({
      isShortcutsModalOpen: s.isShortcutsModalOpen,
      setShortcutsModalOpen: s.setShortcutsModalOpen,
    }))
  );
  const { t } = useTranslation();

  const shortcutGroups: {
    title: string;
    items: { keys: string[]; desc: string }[];
  }[] = [
    {
      title: t('shortcuts.groupPlayback'),
      items: [
        { keys: ['Space'], desc: t('shortcuts.spaceDesc') },
        { keys: ['←', '→'], desc: t('shortcuts.seekDesc') },
        { keys: ['Shift', '← / →'], desc: t('shortcuts.prevNextDesc') },
        { keys: ['↑', '↓'], desc: t('shortcuts.volumeDesc') },
        { keys: ['M'], desc: t('shortcuts.muteDesc') },
      ],
    },
    {
      title: t('shortcuts.groupInterface'),
      items: [
        { keys: ['L'], desc: t('shortcuts.likeDesc') },
        { keys: ['Q'], desc: t('shortcuts.queueDesc') },
        { keys: ['T'], desc: t('shortcuts.theaterDesc') },
        { keys: ['⌘ / Ctrl', 'K'], desc: t('shortcuts.commandDesc') },
        { keys: ['?'], desc: t('shortcuts.helpDesc') },
        { keys: ['Esc'], desc: t('shortcuts.escDesc') },
      ],
    },
  ];

  return (
    <AnimatePresence>
      {isShortcutsModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md select-none"
          onClick={() => setShortcutsModalOpen(false)}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 10 }}
            transition={{ duration: 0.18 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[88dvh] flex flex-col overflow-hidden rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-[var(--glow-shadow)]"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 sm:px-6 pt-5 sm:pt-6 pb-3 shrink-0">
              <div className="flex items-center gap-2">
                <Keyboard className="w-4 h-4 text-[var(--accent)]" />
                <h2 className="font-display font-bold text-base text-white">
                  {t('shortcuts.title')}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShortcutsModalOpen(false)}
                className="p-1.5 rounded-[var(--radius-sm)] text-white/50 hover:text-white hover:bg-white/[0.06]"
                aria-label={t('shortcuts.closeAria')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-6 py-4 sm:py-5 space-y-5">
              {shortcutGroups.map((group) => (
                <div key={group.title} className="space-y-2.5">
                  <div className="text-[10px] font-mono uppercase tracking-widest text-[var(--accent)]">
                    {group.title}
                  </div>
                  <div className="space-y-1.5">
                    {group.items.map((item) => (
                      <div
                        key={item.desc}
                        className="flex items-center justify-between px-3 py-2 rounded-[var(--radius-sm)] bg-[var(--surface-2)] border border-[var(--border-subtle)]"
                      >
                        <span className="text-xs text-white/85">{item.desc}</span>
                        <div className="flex items-center gap-1 shrink-0 ml-3">
                          {item.keys.map((k, idx) => (
                            <React.Fragment key={`${k}-${idx}`}>
                              {idx > 0 && <span className="text-[10px] text-white/30">+</span>}
                              <kbd className="px-2 py-0.5 rounded bg-black/60 border border-[var(--border-active)] font-mono text-[10px] text-white font-semibold">
                                {k}
                              </kbd>
                            </React.Fragment>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};

export default KeyboardShortcutsModal;
