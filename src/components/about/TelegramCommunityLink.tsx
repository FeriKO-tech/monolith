'use client';

import React, { useEffect, useState } from 'react';
import { TelegramIcon } from '@/components/ui/TelegramIcon';
import { ECHOLITH_TELEGRAM_URL } from '@/lib/siteMeta';
import { resolveActiveTelegramChatUrl, type PublicSupportConfig } from '@/lib/supportTypes';
import {
  awaitStreamNodeResolution,
  initStreamNodeRouter,
  isLocalOrigin,
  resolveApiUrl,
} from '@/lib/streamNode';

interface TelegramCommunityLinkProps {
  variant: 'hero' | 'cta' | 'footer';
}

let cachedResolvedUrl: string | null = null;
let inflightConfigPromise: Promise<string> | null = null;

async function fetchLiveTelegramUrl(): Promise<string> {
  if (cachedResolvedUrl !== null) return cachedResolvedUrl;
  if (inflightConfigPromise) return inflightConfigPromise;

  inflightConfigPromise = (async () => {
    try {
      initStreamNodeRouter();
      const node = await awaitStreamNodeResolution(3000);
      if (!isLocalOrigin() && !node.activeUrl) {
        return ECHOLITH_TELEGRAM_URL;
      }
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 4000);
      try {
        const res = await fetch(resolveApiUrl('/api/support/config'), {
          method: 'GET',
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!res.ok) return ECHOLITH_TELEGRAM_URL;
        const data = (await res.json()) as PublicSupportConfig;
        const resolved = resolveActiveTelegramChatUrl(data);
        cachedResolvedUrl = resolved;
        return resolved;
      } finally {
        window.clearTimeout(timer);
      }
    } catch {
      return ECHOLITH_TELEGRAM_URL;
    } finally {
      inflightConfigPromise = null;
    }
  })();

  return inflightConfigPromise;
}

export const TelegramCommunityLink: React.FC<TelegramCommunityLinkProps> = ({ variant }) => {
  const [href, setHref] = useState<string>(ECHOLITH_TELEGRAM_URL);

  useEffect(() => {
    let active = true;
    void fetchLiveTelegramUrl().then((url) => {
      if (active) setHref(url);
    });
    return () => {
      active = false;
    };
  }, []);

  if (!href) return null;

  if (variant === 'footer') {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        data-telegram-link="about-footer"
        className="hover:text-white transition-colors"
      >
        Telegram
      </a>
    );
  }

  if (variant === 'cta') {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        data-telegram-link="about-cta"
        className="inline-flex items-center justify-center gap-2 px-5 py-3.5 rounded-2xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.16] text-white font-mono text-sm transition-colors"
      >
        <TelegramIcon className="w-4 h-4 shrink-0" />
        <span>Telegram</span>
      </a>
    );
  }

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      data-telegram-link="about-hero"
      className="inline-flex items-center gap-2.5 px-5 py-3 rounded-2xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.14] text-sm font-mono text-white/90 transition-colors"
    >
      <TelegramIcon className="w-4 h-4 shrink-0" />
      <span>Telegram Chat</span>
    </a>
  );
};

export default TelegramCommunityLink;
