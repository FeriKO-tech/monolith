'use client';

import React from 'react';
import { Crown, Heart } from 'lucide-react';
import type { SupporterTier } from '@/lib/supportTypes';
import { useTranslation } from '@/lib/i18n';

interface SupporterBadgeProps {
  tier?: SupporterTier | null;
  compact?: boolean;
  className?: string;
}

export const SupporterBadge: React.FC<SupporterBadgeProps> = ({
  tier,
  compact = false,
  className = '',
}) => {
  const { t } = useTranslation();
  if (!tier || tier === 'none') return null;

  const isFounder = tier === 'founder';

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full font-mono uppercase tracking-wider font-bold shrink-0 border ${
        compact ? 'px-1.5 py-0.5 text-[9px]' : 'px-2 py-0.5 text-[10px]'
      } ${
        isFounder
          ? 'bg-amber-500/18 text-amber-300 border-amber-400/45 shadow-[0_0_10px_rgba(245,158,11,0.28)]'
          : 'bg-[var(--accent)]/16 text-[var(--accent)] border-[var(--border-active)]'
      } ${className}`}
      title={isFounder ? t('support.tierFounder') : t('support.tierSupporter')}
    >
      {isFounder ? (
        <Crown className={compact ? 'w-2.5 h-2.5' : 'w-3 h-3'} />
      ) : (
        <Heart className={`${compact ? 'w-2.5 h-2.5' : 'w-3 h-3'} fill-current`} />
      )}
      <span>{isFounder ? t('support.badgeFounder') : t('support.badgeSupporter')}</span>
    </span>
  );
};
