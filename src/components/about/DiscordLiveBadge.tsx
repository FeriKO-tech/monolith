'use client';

import React, { useEffect, useState } from 'react';
import { loadSettingsFromStorage } from '@/lib/storage';
import { detectBrowserLocale, t, type Locale } from '@/lib/i18n/core';
import { useClientValue } from '@/hooks/useClientEnv';

const DISCORD_WIDGET_URL =
  'https://discord.com/api/guilds/1580349992344879268/widget.json';
const FETCH_TIMEOUT_MS = 4000;

function readSavedOrBrowserLocale(): Locale {
  try {
    const saved = loadSettingsFromStorage();
    return saved.locale || detectBrowserLocale();
  } catch {
    return 'en';
  }
}

export const DiscordLiveBadge: React.FC = () => {
  const [onlineCount, setOnlineCount] = useState<number | null>(null);
  const locale = useClientValue<Locale>(readSavedOrBrowserLocale, 'en');

  useEffect(() => {
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let active = true;

    fetch(DISCORD_WIDGET_URL, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { presence_count?: unknown } | null) => {
        if (!active || !data) return;
        const count = typeof data.presence_count === 'number' ? data.presence_count : 0;
        if (Number.isFinite(count) && count > 0) {
          setOnlineCount(Math.floor(count));
        }
      })
      .catch(() => {
        // Silent degradation when Discord widget is unreachable or disabled
      })
      .finally(() => {
        window.clearTimeout(timeoutId);
      });

    return () => {
      active = false;
      window.clearTimeout(timeoutId);
      controller.abort();
    };
  }, []);

  if (onlineCount === null) return null;

  return (
    <span
      data-discord-live-badge="true"
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/12 border border-emerald-400/30 text-xs font-mono text-emerald-200 whitespace-nowrap"
    >
      <span
        aria-hidden="true"
        className="w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]"
      />
      <span>{t(locale, 'support.discordOnlineCount', { count: onlineCount })}</span>
    </span>
  );
};

export default DiscordLiveBadge;
