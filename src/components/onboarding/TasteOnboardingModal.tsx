'use client';

import React, { useState, useMemo, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import { Sparkles, Search, Check, Loader2, X, Music, ArrowRight } from 'lucide-react';
import { useMonolithStore, buildForYouPayloadFromStore } from '@/lib/store';
import { recordLike } from '@/lib/tasteEngine';
import { resolveApiUrl } from '@/lib/streamNode';
import { CoverArt } from '@/components/ui/CoverArt';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { useTranslation } from '@/lib/i18n';

interface OnboardingArtistChoice {
  id?: string;
  name: string;
  thumbnail?: string;
}

const CURATED_ARTISTS: OnboardingArtistChoice[] = [
  { name: 'The Weeknd' },
  { name: 'Daft Punk' },
  { name: 'Billie Eilish' },
  { name: 'Kendrick Lamar' },
  { name: 'Radiohead' },
  { name: 'Linkin Park' },
  { name: 'Lana Del Rey' },
  { name: 'Kordhell' },
  { name: 'Fred again..' },
  { name: 'Tame Impala' },
  { name: 'Travis Scott' },
  { name: 'Arctic Monkeys' },
  { name: 'Dua Lipa' },
  { name: 'Hans Zimmer' },
  { name: 'Deftones' },
];

export const TasteOnboardingModal: React.FC = () => {
  const { t } = useTranslation();
  const {
    authUser,
    tasteOnboardingDone,
    setTasteOnboardingDone,
    toggleFollowArtist,
    followedArtists,
    setForYouFeed,
    setActivePage,
    setTasteMigrationOpen,
  } = useMonolithStore(
    useShallow((s) => ({
      authUser: s.authUser,
      tasteOnboardingDone: s.tasteOnboardingDone,
      setTasteOnboardingDone: s.setTasteOnboardingDone,
      toggleFollowArtist: s.toggleFollowArtist,
      followedArtists: s.followedArtists,
      setForYouFeed: s.setForYouFeed,
      setActivePage: s.setActivePage,
      setTasteMigrationOpen: s.setTasteMigrationOpen,
    }))
  );

  const [selected, setSelected] = useState<OnboardingArtistChoice[]>([]);
  const [query, setQuery] = useState('');
  const [searchHits, setSearchHits] = useState<OnboardingArtistChoice[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [isBuilding, setIsBuilding] = useState(false);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const displayedArtists = useMemo(() => {
    const map = new Map<string, OnboardingArtistChoice>();
    for (const s of selected) {
      map.set(s.name.toLowerCase(), s);
    }
    for (const h of searchHits) {
      const k = h.name.toLowerCase();
      if (!map.has(k)) map.set(k, h);
    }
    if (!query.trim()) {
      for (const c of CURATED_ARTISTS) {
        const k = c.name.toLowerCase();
        if (!map.has(k)) map.set(k, c);
      }
    }
    return Array.from(map.values()).slice(0, 18);
  }, [selected, searchHits, query]);

  if (!authUser || tasteOnboardingDone) return null;

  const isSelected = (name: string) =>
    selected.some((a) => a.name.toLowerCase() === name.toLowerCase());

  const handleToggleSelect = (artist: OnboardingArtistChoice) => {
    const key = artist.name.toLowerCase();
    if (selected.some((a) => a.name.toLowerCase() === key)) {
      setSelected((prev) => prev.filter((a) => a.name.toLowerCase() !== key));
      return;
    }
    if (selected.length >= 8) return;
    setSelected((prev) => [...prev, artist]);
  };

  const handleQueryChange = (val: string) => {
    setQuery(val);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    const trimmed = val.trim();
    if (trimmed.length < 2) {
      setSearchHits([]);
      setIsSearching(false);
      return;
    }
    setIsSearching(true);
    searchTimerRef.current = setTimeout(async () => {
      try {
        const res = await fetch(
          resolveApiUrl(
            `/api/music/search?q=${encodeURIComponent(trimmed)}&provider=youtube&filter=artists&limit=8`
          )
        );
        if (res.ok) {
          const data: unknown = await res.json();
          const rawArtists =
            typeof data === 'object' &&
            data !== null &&
            Array.isArray((data as { artists?: unknown }).artists)
              ? (data as { artists: unknown[] }).artists
              : [];
          const artists: OnboardingArtistChoice[] = [];
          for (const item of rawArtists) {
            if (!item || typeof item !== 'object') continue;
            const rec = item as { id?: unknown; name?: unknown; avatarUrl?: unknown; thumbnail?: unknown };
            if (!rec.name) continue;
            artists.push({
              id: typeof rec.id === 'string' ? rec.id : undefined,
              name: String(rec.name),
              thumbnail:
                typeof rec.avatarUrl === 'string'
                  ? rec.avatarUrl
                  : typeof rec.thumbnail === 'string'
                  ? rec.thumbnail
                  : undefined,
            });
          }
          if (artists.length > 0) {
            setSearchHits(artists);
          } else {
            setSearchHits([{ name: trimmed }]);
          }
        }
      } catch {
        setSearchHits([{ name: trimmed }]);
      } finally {
        setIsSearching(false);
      }
    }, 320);
  };

  const handleTuneMyWave = async () => {
    if (selected.length < 3 || isBuilding) return;
    setIsBuilding(true);
    try {
      // 1. Add selected artists to followedArtists
      const existingNames = new Set(followedArtists.map((a) => a.name.toLowerCase()));
      for (const artist of selected) {
        if (!existingNames.has(artist.name.toLowerCase())) {
          toggleFollowArtist(artist);
        }
      }

      // 2. Fetch 1 top track seed per artist via /api/music/search
      await Promise.allSettled(
        selected.slice(0, 6).map(async (artist) => {
          const res = await fetch(
            resolveApiUrl(
              `/api/music/search?q=${encodeURIComponent(
                `${artist.name} official audio`
              )}&provider=youtube&limit=2`
            )
          );
          if (!res.ok) return;
          const data = await res.json();
          const topTrack = Array.isArray(data?.tracks) ? data.tracks[0] : null;
          if (topTrack?.id) {
            recordLike({
              id: topTrack.id,
              title: topTrack.title || artist.name,
              artist: topTrack.artist || artist.name,
              genre: topTrack.genre || 'Electronic',
              source: 'youtube',
            });
          }
        })
      );

      // 3. Mark onboarding done & immediately build personalized FOR YOU feed
      setTasteOnboardingDone(true);
      const payload = buildForYouPayloadFromStore();
      const feedRes = await fetch(resolveApiUrl('/api/music/for-you'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, limit: 20, refresh: true }),
      });
      if (feedRes.ok) {
        const feedData = await feedRes.json();
        if (Array.isArray(feedData?.tracks) && feedData.tracks.length > 0) {
          setForYouFeed({
            tracks: feedData.tracks,
            basedOn: Array.isArray(feedData.basedOn) ? feedData.basedOn : [],
            coldStart: Boolean(feedData.coldStart),
          });
        }
      }
      setActivePage('discover');
    } catch {
      setTasteOnboardingDone(true);
    } finally {
      setIsBuilding(false);
    }
  };

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
        <motion.div
          initial={{ scale: 0.94, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={{ scale: 0.94, opacity: 0 }}
          className="w-full max-w-2xl rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-[var(--glow-shadow)] overflow-hidden flex flex-col max-h-[88dvh]"
        >
          {/* Header */}
          <div className="p-5 sm:p-6 border-b border-[var(--border-subtle)] flex items-start justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-[0.2em] text-[var(--accent)] font-bold">
                <BrandLogo className="w-3.5 h-3.5 shrink-0" />
                <span>{t('onboarding.badge')}</span>
              </div>
              <h2 className="font-display font-black text-xl sm:text-2xl text-white">
                {t('onboarding.title')}
              </h2>
              <p className="text-xs font-mono text-white/70">
                {t('onboarding.subtitle')}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setTasteOnboardingDone(true)}
              className="p-1.5 rounded-[var(--radius-sm)] text-white/65 hover:text-white hover:bg-white/[0.08] transition-colors"
              aria-label={t('onboarding.skipBtn')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Search Bar & Fast Taste Migration Link */}
          <div className="px-5 sm:px-6 pt-4 pb-2 space-y-2.5">
            <button
              type="button"
              onClick={() => {
                setTasteOnboardingDone(true);
                setTasteMigrationOpen(true);
              }}
              className="w-full flex items-center justify-between gap-2 px-3.5 py-2 rounded-[var(--radius-md)] bg-[var(--accent)]/12 hover:bg-[var(--accent)]/20 border border-[var(--border-active)] text-xs font-mono text-white transition-colors"
            >
              <span className="flex items-center gap-2 truncate">
                <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span className="truncate">{t('onboarding.transferFromPlatformBtn')}</span>
              </span>
              <ArrowRight className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            </button>
            <div className="relative">
              <Search className="w-4 h-4 text-white/65 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => handleQueryChange(e.target.value)}
                placeholder={t('onboarding.searchPlaceholder')}
                className="w-full pl-10 pr-10 py-2.5 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-sm text-white placeholder-white/65 focus:outline-none"
              />
              {isSearching && (
                <Loader2 className="w-4 h-4 text-[var(--accent)] animate-spin absolute right-3.5 top-1/2 -translate-y-1/2" />
              )}
            </div>
          </div>

          {/* Artist Grid */}
          <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-3">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              {displayedArtists.map((artist) => {
                const active = isSelected(artist.name);
                return (
                  <button
                    key={artist.name.toLowerCase()}
                    type="button"
                    onClick={() => handleToggleSelect(artist)}
                    className={`flex items-center gap-2.5 p-2.5 rounded-[var(--radius-md)] border text-left transition-all ${
                      active
                        ? 'bg-[var(--accent)]/20 border-[var(--accent)] text-white shadow-[var(--glow-shadow)]'
                        : 'bg-white/[0.03] border-[var(--border-subtle)] text-white/75 hover:bg-white/[0.08] hover:text-white'
                    }`}
                  >
                    <div className="relative shrink-0">
                      <CoverArt
                        seed={artist.name.length * 53}
                        coverUrl={artist.thumbnail}
                        size={38}
                        className="rounded-full"
                        alt={artist.name}
                      />
                      {active && (
                        <span className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center">
                          <Check className="w-2.5 h-2.5 stroke-[3]" />
                        </span>
                      )}
                    </div>
                    <span className="text-xs font-semibold truncate flex-1">{artist.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Footer */}
          <div className="p-5 sm:p-6 border-t border-[var(--border-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-black/25">
            <div className="flex items-center gap-2 text-xs font-mono text-white/60">
              <Music className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>{t('onboarding.selectedCounter', { count: selected.length })}</span>
            </div>

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setTasteOnboardingDone(true)}
                disabled={isBuilding}
                className="px-4 py-2 rounded-[var(--radius-md)] text-xs font-mono text-white/60 hover:text-white transition-colors"
              >
                {t('onboarding.skipBtn')}
              </button>
              <button
                type="button"
                onClick={handleTuneMyWave}
                disabled={selected.length < 3 || isBuilding}
                className="flex items-center gap-2 px-5 py-2.5 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)] hover:opacity-95 disabled:opacity-40 transition-all"
              >
                {isBuilding ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>{t('onboarding.tuningBtn')}</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{t('onboarding.tuneWaveBtn')}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};
