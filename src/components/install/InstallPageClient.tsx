'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  Check,
  ChevronDown,
  Compass,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Monitor,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import {
  IosBrowserKind,
  detectIosBrowser,
  isIosDevice,
} from '@/lib/platform';
import {
  ALTSTORE_ADD_URL,
  ALTSTORE_SOURCE_URL,
  FALLBACK_DOWNLOAD_LINKS,
  RELEASES_LATEST_URL,
  SIDESTORE_ADD_URL,
  ReleaseDownloadLinks,
  copyTextToClipboard,
  fetchLatestReleaseLinks,
  getCachedReleaseLinks,
} from '@/lib/installReleases';
import {
  LOCALE_BUTTON_LABELS,
  Locale,
  SUPPORTED_LOCALES,
  applyLocaleToDocument,
  detectBrowserLocale,
  normalizeLocale,
  useTranslation,
} from '@/lib/i18n';
import { useMonolithStore } from '@/lib/store';
import { BrandLogo } from '@/components/ui/BrandLogo';

type PlatformTab = 'ios' | 'android' | 'windows' | 'web';

const INSTALL_CANONICAL_URL = 'https://echolith.web.app/install';

function readStoredLocale(): Locale | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem('monolith_settings');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { locale?: unknown } | null;
    if (typeof parsed?.locale === 'string' && parsed.locale.trim()) {
      return normalizeLocale(parsed.locale);
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

function detectVisitorPlatform(): PlatformTab {
  if (typeof window === 'undefined') return 'ios';
  const param = new URLSearchParams(window.location.search).get('platform')?.toLowerCase();
  if (param === 'ios' || param === 'android' || param === 'windows' || param === 'web') {
    return param;
  }
  if (isIosDevice()) return 'ios';
  const ua = window.navigator?.userAgent || '';
  if (/Android/i.test(ua)) return 'android';
  if (/Windows/i.test(ua)) return 'windows';
  return 'web';
}

function IosShareGlyph({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M12 3v12" />
      <path d="M8 7l4-4 4 4" />
      <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
    </svg>
  );
}

function IosAddHomeGlyph({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <rect x="3.5" y="3.5" width="17" height="17" rx="4" />
      <path d="M12 8v8" />
      <path d="M8 12h8" />
    </svg>
  );
}

export const InstallPageClient: React.FC = () => {
  const { locale, setLocale, t } = useTranslation();
  const [activeTab, setActiveTab] = useState<PlatformTab>('ios');
  const [detectedPlatform, setDetectedPlatform] = useState<PlatformTab | null>(null);
  const [iosDeviceDetected, setIosDeviceDetected] = useState(false);
  const [iosBrowser, setIosBrowser] = useState<IosBrowserKind>('safari');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [installUrlCopied, setInstallUrlCopied] = useState(false);
  const [sourceUrlCopied, setSourceUrlCopied] = useState(false);
  const [releaseLinks, setReleaseLinks] = useState<ReleaseDownloadLinks>(
    () => getCachedReleaseLinks() || FALLBACK_DOWNLOAD_LINKS
  );

  // Hydrate saved/browser locale after mount to prevent SSR/client hydration mismatches
  useEffect(() => {
    const preferred = readStoredLocale() || detectBrowserLocale();
    const store = useMonolithStore.getState();
    if (preferred && store.locale !== preferred) {
      store.setLocale(preferred);
    } else {
      applyLocaleToDocument(store.locale);
    }

    const platform = detectVisitorPlatform();
    setDetectedPlatform(platform);
    setActiveTab(platform);

    const onIos = isIosDevice();
    setIosDeviceDetected(onIos);
    if (onIos) {
      setIosBrowser(detectIosBrowser());
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchLatestReleaseLinks().then((resolved) => {
      if (!cancelled && resolved) {
        setReleaseLinks(resolved);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleCopyInstallUrl = async () => {
    const ok = await copyTextToClipboard(INSTALL_CANONICAL_URL);
    if (ok) {
      setInstallUrlCopied(true);
      window.setTimeout(() => setInstallUrlCopied(false), 2000);
    }
  };

  const handleCopySourceUrl = async () => {
    const ok = await copyTextToClipboard(ALTSTORE_SOURCE_URL);
    if (ok) {
      setSourceUrlCopied(true);
      window.setTimeout(() => setSourceUrlCopied(false), 2000);
    }
  };

  const showInAppSafariWarning = iosDeviceDetected && iosBrowser !== 'safari';
  const versionLabel = releaseLinks.tag || t('install.versionLatestFallback');
  const hasDirectWindows = releaseLinks.windowsUrl !== RELEASES_LATEST_URL;
  const hasDirectAndroid = releaseLinks.androidUrl !== RELEASES_LATEST_URL;
  const hasDirectIos = releaseLinks.iosUrl !== RELEASES_LATEST_URL;

  const tabs: {
    id: PlatformTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'ios', label: t('install.tabIos'), icon: Smartphone },
    { id: 'android', label: t('install.tabAndroid'), icon: Smartphone },
    { id: 'windows', label: t('install.tabWindows'), icon: Monitor },
    { id: 'web', label: t('install.tabWeb'), icon: Globe },
  ];

  return (
    <div className="h-[100dvh] w-full overflow-y-auto bg-[#09090d] text-white font-sans">
      {/* Subtle Neo-Noir obsidian + violet ambient glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0"
        style={{
          background:
            'radial-gradient(ellipse 75% 45% at 50% -10%, rgba(139,92,246,0.18), transparent 70%), radial-gradient(ellipse 50% 35% at 90% 95%, rgba(255,255,255,0.06), transparent 70%)',
        }}
      />

      <div className="relative z-10 max-w-4xl mx-auto px-4 sm:px-8 py-5 sm:py-9 pb-[calc(2.5rem+env(safe-area-inset-bottom))] space-y-8 sm:space-y-10">
        {/* Top Bar */}
        <header className="flex items-center justify-between gap-3 pb-4 border-b border-white/[0.1]">
          <Link
            href="/"
            className="inline-flex items-center gap-2.5 text-white hover:opacity-90 transition-opacity shrink-0"
          >
            <span className="w-8 h-8 rounded-lg bg-white text-black flex items-center justify-center shadow-[0_0_20px_rgba(255,255,255,0.22)]">
              <BrandLogo className="w-5 h-5" />
            </span>
            <span className="font-display font-black text-sm sm:text-base tracking-[0.16em]">
              ECHOLITH
            </span>
          </Link>

          <div className="flex items-center gap-2 sm:gap-3">
            {/* Language Switcher EN | UA | RU */}
            <div
              role="group"
              aria-label="Language"
              className="inline-flex items-center rounded-xl bg-white/[0.04] border border-white/[0.1] p-0.5"
            >
              {SUPPORTED_LOCALES.map((loc) => {
                const active = locale === loc;
                return (
                  <button
                    key={loc}
                    type="button"
                    onClick={() => setLocale(loc)}
                    className={`px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-mono font-semibold transition-colors ${
                      active
                        ? 'bg-white text-black'
                        : 'text-white/60 hover:text-white'
                    }`}
                  >
                    {LOCALE_BUTTON_LABELS[loc]}
                  </button>
                );
              })}
            </div>

            <Link
              href="/"
              className="inline-flex items-center gap-1.5 px-3 sm:px-4 py-1.5 sm:py-2 rounded-xl bg-white text-black font-semibold text-xs hover:opacity-90 transition-opacity shrink-0"
            >
              <span>{t('install.pageOpenPlayerBtn')}</span>
              <ArrowRight className="w-3.5 h-3.5 shrink-0" />
            </Link>
          </div>
        </header>

        {/* Hero Heading */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/[0.05] border border-white/[0.12] text-[10px] sm:text-[11px] font-mono uppercase tracking-[0.14em] text-white/80">
              {t('install.pageBadge')}
            </span>
            {releaseLinks.tag && (
              <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-[#8B5CF6]/15 border border-[#8B5CF6]/40 text-[11px] font-mono font-semibold text-[#c4b5fd]">
                {releaseLinks.tag}
              </span>
            )}
          </div>

          <h1 className="font-display font-black text-3xl sm:text-5xl tracking-tight leading-[1.05] text-white">
            {t('install.pageTitle')}
          </h1>

          <p className="text-sm sm:text-base text-white/65 leading-relaxed max-w-2xl">
            {t('install.pageSubtitle')}
          </p>
        </section>

        {/* Platform Switcher Tabs */}
        <div
          role="tablist"
          aria-label="Platforms"
          className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-1.5 rounded-2xl bg-white/[0.03] border border-white/[0.09]"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            const isDetected = detectedPlatform === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={`relative flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl text-xs sm:text-sm font-medium transition-all ${
                  active
                    ? 'bg-white text-black font-bold shadow-[0_0_24px_rgba(255,255,255,0.16)]'
                    : 'text-white/70 hover:text-white hover:bg-white/[0.05]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{tab.label}</span>
                {isDetected && (
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      active ? 'bg-[#8B5CF6]' : 'bg-[#a78bfa]'
                    }`}
                    title={t('install.pageDetectedBadge')}
                  />
                )}
              </button>
            );
          })}
        </div>

        {/* Active Platform Content */}
        <main className="space-y-5">
          {activeTab === 'ios' && (
            <div className="space-y-4">
              {/* Primary Recommended Safari PWA Card */}
              <section className="rounded-3xl bg-[#0e0f17]/95 border border-white/[0.13] shadow-[0_18px_50px_rgba(0,0,0,0.65)] p-5 sm:p-7 space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1.5">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#8B5CF6]/20 border border-[#8B5CF6]/45 text-[10px] font-mono uppercase tracking-[0.14em] font-semibold text-[#c4b5fd]">
                      <Sparkles className="w-3 h-3" />
                      <span>{t('install.iosRecommendedBadge')}</span>
                    </span>
                    <h2 className="font-display font-black text-xl sm:text-2xl text-white">
                      {t('install.iosFastInstallTitle')}
                    </h2>
                    <p className="text-xs sm:text-sm text-white/65 leading-relaxed">
                      {t('install.iosFastInstallSubtitle')}
                    </p>
                  </div>
                </div>

                {/* In-App Browser / Non-Safari Alert */}
                {showInAppSafariWarning && (
                  <div className="rounded-2xl bg-[#8B5CF6]/15 border border-[#8B5CF6]/45 p-4 space-y-3">
                    <div className="flex items-start gap-2.5">
                      <Compass className="w-5 h-5 text-[#c4b5fd] shrink-0 mt-0.5" />
                      <div className="space-y-1">
                        <h3 className="font-display font-bold text-sm sm:text-base text-white">
                          {t('install.iosInAppAlertTitle')}
                        </h3>
                        <p className="text-xs sm:text-sm text-white/80 leading-relaxed">
                          {t('install.iosInAppAlertDesc')}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleCopyInstallUrl()}
                      className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-white text-black font-bold text-xs sm:text-sm hover:opacity-90 active:scale-[0.98] transition-all"
                    >
                      {installUrlCopied ? (
                        <>
                          <Check className="w-4 h-4 text-emerald-700 shrink-0" />
                          <span>{t('install.iosPromptCopiedBtn')}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-4 h-4 shrink-0" />
                          <span>{t('install.iosInAppCopyInstallUrlBtn')}</span>
                        </>
                      )}
                    </button>
                  </div>
                )}

                {/* Visual 2-Step Safari Guide */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="flex items-start gap-3 p-4 rounded-2xl bg-black/45 border border-white/[0.09]">
                    <span className="w-6 h-6 rounded-full bg-[#8B5CF6] text-white font-mono text-xs font-bold flex items-center justify-center shrink-0">
                      1
                    </span>
                    <div className="space-y-1.5 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-[#8B5CF6]/15 border border-[#8B5CF6]/35 text-[#c4b5fd] flex items-center justify-center">
                        <IosShareGlyph className="w-5 h-5" />
                      </div>
                      <p className="text-xs sm:text-sm text-white/90 leading-snug">
                        {t('install.iosPromptSafariStep1Prefix')}
                        <strong className="font-semibold text-white">
                          {t('install.iosPromptSafariStep1Bold')}
                        </strong>
                        {t('install.iosPromptSafariStep1Suffix')}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-start gap-3 p-4 rounded-2xl bg-black/45 border border-white/[0.09]">
                    <span className="w-6 h-6 rounded-full bg-white text-black font-mono text-xs font-bold flex items-center justify-center shrink-0">
                      2
                    </span>
                    <div className="space-y-1.5 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-white/[0.07] border border-white/[0.15] text-white flex items-center justify-center">
                        <IosAddHomeGlyph className="w-5 h-5" />
                      </div>
                      <p className="text-xs sm:text-sm text-white/90 leading-snug">
                        {t('install.iosPromptSafariStep2Prefix')}
                        <strong className="font-semibold text-white">
                          {t('install.iosPromptSafariStep2Bold')}
                        </strong>
                        {t('install.iosPromptSafariStep2Suffix')}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Benefits Strip */}
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-white/70">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08]">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#c4b5fd]" />
                    <span>{t('install.iosBenefitNoAppStore')}</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08]">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#c4b5fd]" />
                    <span>{t('install.iosBenefitFullscreen')}</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08]">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#c4b5fd]" />
                    <span>{t('install.iosBenefitNoExpiry')}</span>
                  </span>
                </div>

                {/* Open Player CTA */}
                <div className="pt-1 flex flex-wrap items-center gap-3">
                  <Link
                    href="/"
                    className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-2xl bg-white text-black font-display font-bold text-sm hover:opacity-90 active:scale-[0.98] transition-all shadow-[0_0_28px_rgba(255,255,255,0.18)]"
                  >
                    <span>{t('install.pageOpenPlayerBtn')}</span>
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </Link>

                  {!showInAppSafariWarning && (
                    <button
                      type="button"
                      onClick={() => void handleCopyInstallUrl()}
                      className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-2xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.12] text-xs font-mono text-white/85 transition-colors"
                    >
                      {installUrlCopied ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                          <span>{t('install.iosPromptCopiedBtn')}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5 text-white/60 shrink-0" />
                          <span>{t('install.iosPromptCopyLinkBtn')}</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </section>

              {/* Collapsible Advanced SideStore / AltStore / TrollStore Section */}
              <section className="rounded-3xl bg-white/[0.03] border border-white/[0.1] overflow-hidden">
                <button
                  type="button"
                  aria-expanded={advancedOpen}
                  onClick={() => setAdvancedOpen((prev) => !prev)}
                  className="w-full flex items-center justify-between gap-3 px-5 sm:px-7 py-4 sm:py-5 text-left hover:bg-white/[0.03] transition-colors"
                >
                  <div className="space-y-0.5 min-w-0">
                    <h3 className="font-display font-bold text-sm sm:text-base text-white">
                      {t('install.iosAdvancedToggleTitle')}
                    </h3>
                    <p className="text-xs font-mono text-white/50">
                      {t('install.iosAdvancedToggleSubtitle')}
                    </p>
                  </div>
                  <ChevronDown
                    className={`w-5 h-5 text-white/60 shrink-0 transition-transform duration-200 ${
                      advancedOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {advancedOpen && (
                  <div className="px-5 sm:px-7 pb-6 pt-2 border-t border-white/[0.08] space-y-4">
                    <p className="text-xs sm:text-sm text-white/70 leading-relaxed">
                      {t('install.iosAdvancedDesc')}
                    </p>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <a
                        href={SIDESTORE_ADD_URL}
                        className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-2xl bg-[#8B5CF6] hover:bg-[#7c3aed] text-white font-semibold text-xs sm:text-sm transition-colors shadow-[0_0_24px_rgba(139,92,246,0.3)]"
                      >
                        <Sparkles className="w-4 h-4 shrink-0" />
                        <span>{t('install.iosAddSideStoreBtn')}</span>
                      </a>

                      <a
                        href={ALTSTORE_ADD_URL}
                        className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-2xl bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.15] text-white font-semibold text-xs sm:text-sm transition-colors"
                      >
                        <ExternalLink className="w-4 h-4 shrink-0" />
                        <span>{t('install.iosAddAltStoreBtn')}</span>
                      </a>
                    </div>

                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => void handleCopySourceUrl()}
                        className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-black/50 hover:bg-white/[0.07] border border-white/[0.12] text-xs font-mono text-white/85 transition-colors"
                      >
                        {sourceUrlCopied ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            <span>{t('install.iosSourceUrlCopied')}</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5 text-white/60 shrink-0" />
                            <span>{t('install.iosCopySourceUrlBtn')}</span>
                          </>
                        )}
                      </button>

                      <a
                        href={releaseLinks.iosUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.12] text-xs font-mono text-white transition-colors shrink-0"
                      >
                        {hasDirectIos ? (
                          <Download className="w-3.5 h-3.5 text-[#c4b5fd] shrink-0" />
                        ) : (
                          <ExternalLink className="w-3.5 h-3.5 text-[#c4b5fd] shrink-0" />
                        )}
                        <span>{t('install.iosDownloadIpaBtn')}</span>
                        <span className="text-white/50">({versionLabel})</span>
                      </a>
                    </div>

                    <div
                      data-allow-select="true"
                      className="px-3 py-2 rounded-xl bg-black/60 border border-white/[0.08] font-mono text-[11px] text-white/55 break-all"
                    >
                      {ALTSTORE_SOURCE_URL}
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}

          {activeTab === 'android' && (
            <section className="rounded-3xl bg-[#0e0f17]/95 border border-white/[0.13] shadow-[0_18px_50px_rgba(0,0,0,0.65)] p-5 sm:p-7 space-y-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1.5">
                  <div className="inline-flex items-center gap-2">
                    <h2 className="font-display font-black text-2xl sm:text-3xl text-white">
                      {t('install.androidPageTitle')}
                    </h2>
                    <span className="px-2.5 py-0.5 rounded-full bg-[#8B5CF6]/15 border border-[#8B5CF6]/40 font-mono text-xs text-[#c4b5fd]">
                      {versionLabel}
                    </span>
                  </div>
                  <p className="text-xs sm:text-sm text-white/65 leading-relaxed">
                    {t('install.androidPageSubtitle')}
                  </p>
                </div>
              </div>

              <a
                href={releaseLinks.androidUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2.5 px-7 py-3.5 rounded-2xl bg-white text-black font-display font-bold text-sm sm:text-base hover:opacity-90 active:scale-[0.98] transition-all shadow-[0_0_32px_rgba(255,255,255,0.2)]"
              >
                <Download className="w-4 h-4 shrink-0" />
                <span>{t('install.androidDownloadBtn')}</span>
                {!hasDirectAndroid && <ExternalLink className="w-4 h-4 opacity-70 shrink-0" />}
              </a>

              <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs sm:text-sm text-white/80">
                {[
                  t('install.androidFeatBgAudio'),
                  t('install.androidFeatEdgeMode'),
                  t('install.androidFeatAutoUpdate'),
                  t('install.androidFeatDspOffline'),
                ].map((feat) => (
                  <li
                    key={feat}
                    className="flex items-start gap-2.5 p-3 rounded-xl bg-black/40 border border-white/[0.08]"
                  >
                    <Check className="w-4 h-4 text-[#c4b5fd] shrink-0 mt-0.5" />
                    <span>{feat}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {activeTab === 'windows' && (
            <section className="rounded-3xl bg-[#0e0f17]/95 border border-white/[0.13] shadow-[0_18px_50px_rgba(0,0,0,0.65)] p-5 sm:p-7 space-y-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1.5">
                  <div className="inline-flex items-center gap-2">
                    <h2 className="font-display font-black text-2xl sm:text-3xl text-white">
                      {t('install.windowsPageTitle')}
                    </h2>
                    <span className="px-2.5 py-0.5 rounded-full bg-[#8B5CF6]/15 border border-[#8B5CF6]/40 font-mono text-xs text-[#c4b5fd]">
                      {versionLabel}
                    </span>
                  </div>
                  <p className="text-xs sm:text-sm text-white/65 leading-relaxed">
                    {t('install.windowsPageSubtitle')}
                  </p>
                </div>
              </div>

              <a
                href={releaseLinks.windowsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2.5 px-7 py-3.5 rounded-2xl bg-white text-black font-display font-bold text-sm sm:text-base hover:opacity-90 active:scale-[0.98] transition-all shadow-[0_0_32px_rgba(255,255,255,0.2)]"
              >
                <Download className="w-4 h-4 shrink-0" />
                <span>{t('install.windowsDownloadBtn')}</span>
                {!hasDirectWindows && <ExternalLink className="w-4 h-4 opacity-70 shrink-0" />}
              </a>

              <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs sm:text-sm text-white/80">
                {[
                  t('install.windowsFeatNativeWindow'),
                  t('install.windowsFeat144Hz'),
                  t('install.windowsFeatMiniPlayer'),
                  t('install.windowsFeatDiscordRpc'),
                  t('install.windowsFeatAutoUpdate'),
                ].map((feat) => (
                  <li
                    key={feat}
                    className="flex items-start gap-2.5 p-3 rounded-xl bg-black/40 border border-white/[0.08]"
                  >
                    <Check className="w-4 h-4 text-[#c4b5fd] shrink-0 mt-0.5" />
                    <span>{feat}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {activeTab === 'web' && (
            <section className="rounded-3xl bg-[#0e0f17]/95 border border-white/[0.13] shadow-[0_18px_50px_rgba(0,0,0,0.65)] p-5 sm:p-7 space-y-6">
              <div className="space-y-1.5">
                <h2 className="font-display font-black text-2xl sm:text-3xl text-white">
                  {t('install.webPageTitle')}
                </h2>
                <p className="text-xs sm:text-sm text-white/65 leading-relaxed">
                  {t('install.webPageSubtitle')}
                </p>
              </div>

              <Link
                href="/"
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2.5 px-7 py-3.5 rounded-2xl bg-white text-black font-display font-bold text-sm sm:text-base hover:opacity-90 active:scale-[0.98] transition-all shadow-[0_0_32px_rgba(255,255,255,0.2)]"
              >
                <span>{t('install.webOpenBtn')}</span>
                <ArrowRight className="w-4 h-4 shrink-0" />
              </Link>

              <ul className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs sm:text-sm text-white/80">
                {[
                  t('install.webFeatInstant'),
                  t('install.webFeatPwa'),
                  t('install.webFeatSync'),
                ].map((feat) => (
                  <li
                    key={feat}
                    className="flex items-start gap-2.5 p-3 rounded-xl bg-black/40 border border-white/[0.08]"
                  >
                    <Check className="w-4 h-4 text-[#c4b5fd] shrink-0 mt-0.5" />
                    <span>{feat}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </main>

        {/* Footer */}
        <footer className="pt-5 border-t border-white/[0.08] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs font-mono text-white/45">
          <span>ECHOLITH Audio Lab</span>
          <div className="flex flex-wrap items-center gap-4">
            <Link href="/" className="hover:text-white transition-colors">
              {t('install.pageOpenPlayerBtn')}
            </Link>
            <Link href="/about" className="hover:text-white transition-colors">
              About &amp; FAQ
            </Link>
            <a
              href={RELEASES_LATEST_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-white transition-colors"
            >
              {t('install.allReleasesLink')}
            </a>
          </div>
        </footer>
      </div>
    </div>
  );
};

export default InstallPageClient;
