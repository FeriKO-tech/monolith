'use client';

import React from 'react';
import { useMonolithStore } from '@/lib/store';
import { useTranslation } from '@/lib/i18n';

interface MonolitikHelpButtonProps {
  topicId: string;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}

/**
 * Compact contextual "?" button that opens Monolitik Guide directly on the given catalog article.
 * Intentionally lightweight and decoupled from monolitikCatalog so the catalog stays lazy-loaded.
 */
export const MonolitikHelpButton: React.FC<MonolitikHelpButtonProps> = ({
  topicId,
  size = 'sm',
  className = '',
}) => {
  const { t } = useTranslation();
  const openGuideTopic = useMonolithStore((s) => s.openGuideTopic);
  const label = t('guide.helpTooltip');
  const dims =
    size === 'md'
      ? 'w-8 h-8 text-[12px]'
      : size === 'xs'
      ? 'w-6 h-6 text-[10px]'
      : 'w-7 h-7 text-[11px]';

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        openGuideTopic(topicId);
      }}
      title={label}
      aria-label={label}
      data-guide-topic={topicId}
      className={`inline-flex items-center justify-center rounded-[var(--radius-sm)] bg-white/[0.04] hover:bg-[var(--accent)]/15 border border-white/[0.1] hover:border-[var(--border-active)] text-white/55 hover:text-[var(--accent)] font-mono font-bold transition-colors shrink-0 ${dims} ${className}`}
    >
      <span aria-hidden="true">?</span>
    </button>
  );
};

export default MonolitikHelpButton;
