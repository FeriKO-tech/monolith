'use client';

import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  Compass,
  Activity,
  Library,
  ListMusic,
  HardDriveDownload,
} from 'lucide-react';
import { useMonolithStore, Page } from '@/lib/store';
import { triggerHaptic } from '@/lib/haptics';
import { useTranslation } from '@/lib/i18n';

export const MobileNav: React.FC = () => {
  const { activePage, setActivePage } = useMonolithStore(
    useShallow((s) => ({
      activePage: s.activePage,
      setActivePage: s.setActivePage,
    }))
  );
  const { t } = useTranslation();

  const navItems: {
    id: Page;
    label: string;
    icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  }[] = [
    { id: 'discover', label: t('nav.discover'), icon: Compass },
    { id: 'sonic-radar', label: t('nav.radarShort'), icon: Activity },
    { id: 'library', label: t('nav.library'), icon: Library },
    { id: 'playlists', label: t('nav.playlists'), icon: ListMusic },
    { id: 'local-drop', label: t('nav.localShort'), icon: HardDriveDownload },
  ];

  return (
    <nav
      aria-label="Mobile Navigation"
      style={{ transform: 'translateZ(0)', willChange: 'transform' }}
      className="md:hidden fixed bottom-0 inset-x-0 z-40 glass-panel border-0 border-t border-[var(--border-subtle)] hover:border-[var(--border-subtle)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] select-none"
    >
      <div className="flex items-center justify-around h-14 px-1">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activePage === item.id;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                if (activePage !== item.id) {
                  triggerHaptic('light');
                }
                setActivePage(item.id);
              }}
              className={`flex flex-col items-center justify-center flex-1 h-full gap-1 transition-colors relative ${
                isActive ? 'text-[var(--accent)]' : 'text-white/40 hover:text-white/75'
              }`}
            >
              {isActive && (
                <span
                  className="absolute top-0 w-8 h-0.5 bg-[var(--accent)] rounded-full"
                  style={{ boxShadow: '0 0 8px var(--accent)' }}
                />
              )}
              <Icon className="w-4 h-4" strokeWidth={isActive ? 2 : 1.5} />
              <span className="text-[10px] font-mono tracking-tight">
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};

export default MobileNav;
