'use client';

import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Keyboard, X } from 'lucide-react';
import { useMonolithStore } from '@/lib/store';

const SHORTCUT_GROUPS: {
  title: string;
  items: { keys: string[]; desc: string }[];
}[] = [
  {
    title: 'Playback & Transport',
    items: [
      { keys: ['Space'], desc: 'Play / Pause active track' },
      { keys: ['←', '→'], desc: 'Seek backward / forward 5s' },
      { keys: ['Shift', '← / →'], desc: 'Previous / Next track in queue' },
      { keys: ['↑', '↓'], desc: 'Adjust master volume ±5%' },
      { keys: ['M'], desc: 'Mute / Unmute audio output' },
    ],
  },
  {
    title: 'Actions & Interface',
    items: [
      { keys: ['L'], desc: 'Like / Unlike current track' },
      { keys: ['Q'], desc: 'Open / Close Play Queue drawer' },
      { keys: ['T'], desc: 'Toggle Theater / Zen Stage' },
      { keys: ['⌘ / Ctrl', 'K'], desc: 'Open Quick Command Palette' },
      { keys: ['?'], desc: 'Toggle this Keyboard Shortcuts help' },
      { keys: ['Esc'], desc: 'Close active overlay or modal' },
    ],
  },
];

export const KeyboardShortcutsModal: React.FC = () => {
  const { isShortcutsModalOpen, setShortcutsModalOpen } = useMonolithStore();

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
            className="w-full max-w-lg rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-[var(--glow-shadow)] p-5 sm:p-6 space-y-5"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
              <div className="flex items-center gap-2">
                <Keyboard className="w-4 h-4 text-[var(--accent)]" />
                <h2 className="font-display font-bold text-base text-white">
                  Keyboard Shortcuts
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShortcutsModalOpen(false)}
                className="p-1.5 rounded-[var(--radius-sm)] text-white/50 hover:text-white hover:bg-white/[0.06]"
                aria-label="Close shortcuts help"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-5">
              {SHORTCUT_GROUPS.map((group) => (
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
