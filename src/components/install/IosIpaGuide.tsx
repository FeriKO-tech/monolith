'use client';

import React, { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowUp,
  Cable,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  HelpCircle,
  Info,
  Laptop,
  Package,
  RefreshCw,
  Settings,
  ShieldCheck,
  Smartphone,
  Sparkles,
  UserCheck,
  Wifi,
  Wrench,
} from 'lucide-react';
import {
  ALTSTORE_ADD_URL,
  ALTSTORE_SOURCE_URL,
  RELEASES_LATEST_URL,
  SIDESTORE_ADD_URL,
  ReleaseDownloadLinks,
  copyTextToClipboard,
} from '@/lib/installReleases';
import { useTranslation } from '@/lib/i18n';
import { BrandLogo } from '@/components/ui/BrandLogo';

type IpaMethodId = 'sidestore' | 'sideloadly' | 'trollstore';

interface IosIpaGuideProps {
  isOpen: boolean;
  onToggle: () => void;
  releaseLinks: ReleaseDownloadLinks;
  versionLabel: string;
  onScrollToPwa: () => void;
}

const SIDESTORE_GUIDE_URL = 'https://sidestore.io';
const SIDELOADLY_URL = 'https://sideloadly.io';

function BreadcrumbTrail({
  items,
  highlightLast = false,
}: {
  items: string[];
  highlightLast?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1 text-[11px] sm:text-xs font-mono leading-snug">
      {items.map((segment, index) => {
        const isLast = index === items.length - 1;
        return (
          <React.Fragment key={`${segment}-${index}`}>
            {index > 0 && (
              <ChevronRight className="w-3 h-3 text-white/30 shrink-0" aria-hidden="true" />
            )}
            <span
              className={
                isLast && highlightLast
                  ? 'px-2 py-0.5 rounded-md bg-[#0a84ff]/20 border border-[#0a84ff]/45 text-[#7cc4ff] font-semibold'
                  : 'px-1.5 py-0.5 rounded-md bg-white/[0.05] text-white/85'
              }
            >
              {segment}
            </span>
          </React.Fragment>
        );
      })}
    </div>
  );
}

function IosSettingsVisualBlock() {
  const { t } = useTranslation();

  return (
    <div className="rounded-2xl bg-[#09090e] border border-white/[0.08] p-3.5 space-y-2.5">
      <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-[0.14em] text-white/45">
        <Settings className="w-3.5 h-3.5 text-white/55 shrink-0" />
        <span>{t('install.ipaGuideSettingsTitle')}</span>
      </div>

      {/* Row 1: Trust Developer Certificate */}
      <div className="flex items-start gap-2.5 p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.06]">
        <span className="w-7 h-7 rounded-lg bg-[#2c2c34] border border-white/[0.1] text-white/85 flex items-center justify-center shrink-0 mt-0.5">
          <ShieldCheck className="w-4 h-4 text-[#0a84ff]" />
        </span>
        <div className="min-w-0 flex-1 pt-0.5">
          <BreadcrumbTrail
            highlightLast
            items={[
              t('install.ipaGuideSettingsApp'),
              t('install.ipaGuideSettingsGeneral'),
              t('install.ipaGuideSettingsVpn'),
              t('install.ipaGuideSettingsYourAppleId'),
              t('install.ipaGuideSettingsTrust'),
            ]}
          />
        </div>
      </div>

      {/* Row 2: Developer Mode Toggle */}
      <div className="flex items-start gap-2.5 p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.06]">
        <span className="w-7 h-7 rounded-lg bg-[#2c2c34] border border-white/[0.1] text-white/85 flex items-center justify-center shrink-0 mt-0.5">
          <Wrench className="w-3.5 h-3.5 text-[#c4b5fd]" />
        </span>
        <div className="min-w-0 flex-1 space-y-1.5 pt-0.5">
          <BreadcrumbTrail
            items={[
              t('install.ipaGuideSettingsApp'),
              t('install.ipaGuideSettingsPrivacy'),
              t('install.ipaGuideSettingsDevMode'),
            ]}
          />
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/35 text-[11px] font-mono font-semibold text-emerald-300">
              <span
                aria-hidden="true"
                className="relative inline-flex items-center w-6 h-3.5 rounded-full bg-emerald-500 p-0.5"
              >
                <span className="ml-auto w-2.5 h-2.5 rounded-full bg-white shadow-sm" />
              </span>
              <span>{t('install.ipaGuideSettingsOn')}</span>
            </span>
            <span className="text-[11px] font-mono text-white/45">
              ({t('install.ipaGuideSettingsRebootNote')})
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function StepRow({
  number,
  title,
  children,
}: {
  number: number;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-3.5 p-4 rounded-2xl bg-black/40 border border-white/[0.08]">
      <span className="w-7 h-7 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] font-mono text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
        {number}
      </span>
      <div className="min-w-0 flex-1 space-y-2.5">
        <h4 className="font-display font-bold text-sm sm:text-base text-white leading-snug">
          {title}
        </h4>
        {children}
      </div>
    </div>
  );
}

export const IosIpaGuide: React.FC<IosIpaGuideProps> = ({
  isOpen,
  onToggle,
  releaseLinks,
  versionLabel,
  onScrollToPwa,
}) => {
  const { t } = useTranslation();
  const [method, setMethod] = useState<IpaMethodId>('sidestore');
  const [sourceCopied, setSourceCopied] = useState(false);
  const [openFaqIndex, setOpenFaqIndex] = useState<number | null>(null);

  const hasDirectIos = releaseLinks.iosUrl !== RELEASES_LATEST_URL;

  const handleCopySource = async () => {
    const ok = await copyTextToClipboard(ALTSTORE_SOURCE_URL);
    if (ok) {
      setSourceCopied(true);
      window.setTimeout(() => setSourceCopied(false), 2000);
    }
  };

  const methodTabs: {
    id: IpaMethodId;
    name: string;
    badge: string;
    time: string;
    recommended?: boolean;
  }[] = [
    {
      id: 'sidestore',
      name: 'SideStore',
      badge: t('install.ipaGuideTabSideStoreBadge'),
      time: t('install.ipaGuideTabSideStoreTime'),
      recommended: true,
    },
    {
      id: 'sideloadly',
      name: 'Sideloadly',
      badge: t('install.ipaGuideTabSideloadlyBadge'),
      time: t('install.ipaGuideTabSideloadlyTime'),
    },
    {
      id: 'trollstore',
      name: 'TrollStore',
      badge: t('install.ipaGuideTabTrollStoreBadge'),
      time: t('install.ipaGuideTabTrollStoreTime'),
    },
  ];

  const faqItems = [
    {
      question: t('install.ipaGuideFaq1Q'),
      answer: t('install.ipaGuideFaq1A'),
      showPwaAction: false,
    },
    {
      question: t('install.ipaGuideFaq2Q'),
      answer: t('install.ipaGuideFaq2A'),
      showPwaAction: false,
    },
    {
      question: t('install.ipaGuideFaq3Q'),
      answer: t('install.ipaGuideFaq3A'),
      showPwaAction: true,
    },
  ];

  return (
    <section
      id="ios-ipa-guide"
      className="scroll-mt-6 rounded-3xl bg-[#0c0c12] border border-white/[0.08] overflow-hidden shadow-[0_14px_40px_rgba(0,0,0,0.55)] transition-colors hover:border-white/[0.14]"
    >
      {/* Prominent Toggle Card */}
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls="ios-ipa-guide-body"
        onClick={onToggle}
        className="w-full flex items-center justify-between gap-4 px-5 sm:px-7 py-5 text-left hover:bg-white/[0.025] transition-colors"
      >
        <div className="flex items-start gap-3.5 min-w-0">
          <span className="w-10 h-10 rounded-2xl bg-white/[0.06] border border-white/[0.12] text-[var(--accent)] flex items-center justify-center shrink-0 mt-0.5">
            <Package className="w-5 h-5" />
          </span>
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display font-bold text-base sm:text-lg text-white leading-tight">
                {t('install.ipaGuideToggleTitle')}
              </h3>
              <span className="px-2.5 py-0.5 rounded-full bg-[#8B5CF6]/15 border border-[#8B5CF6]/35 font-mono text-[10px] font-semibold text-[#c4b5fd]">
                {t('install.ipaGuideMethodsPill')}
              </span>
            </div>
            <p className="text-xs sm:text-sm text-white/55 leading-relaxed">
              {t('install.ipaGuideToggleSubtitle')}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="hidden sm:inline text-xs font-mono text-white/55">
            {isOpen ? t('install.ipaGuideHideBtn') : t('install.ipaGuideShowBtn')}
          </span>
          <span className="w-8 h-8 rounded-xl bg-white/[0.05] border border-white/[0.1] flex items-center justify-center text-white/75">
            <ChevronDown
              className={`w-4 h-4 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
            />
          </span>
        </div>
      </button>

      {/* Expandable Interactive Guide */}
      <AnimatePresence initial={false}>
        {isOpen && (
          <motion.div
            id="ios-ipa-guide-body"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
            className="overflow-hidden"
          >
            <div className="px-5 sm:px-7 pb-6 sm:pb-7 pt-4 border-t border-white/[0.08] space-y-6">
              {/* 3 Method Selector Cards */}
              <div
                role="tablist"
                aria-label={t('install.ipaGuideMethodsPill')}
                className="grid grid-cols-1 sm:grid-cols-3 gap-2.5"
              >
                {methodTabs.map((tab) => {
                  const active = method === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setMethod(tab.id)}
                      className={`text-left p-3.5 rounded-2xl border transition-all space-y-2 ${
                        active
                          ? 'bg-white/[0.08] border-[var(--accent)]/60 shadow-[0_0_24px_rgba(139,92,246,0.16)]'
                          : 'bg-black/35 border-white/[0.08] hover:border-white/[0.18] hover:bg-white/[0.04]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-display font-bold text-sm text-white">
                          {tab.name}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full font-mono text-[10px] font-semibold ${
                            tab.recommended
                              ? 'bg-[#8B5CF6]/25 border border-[#8B5CF6]/50 text-[#d8b4fe]'
                              : 'bg-white/[0.06] border border-white/[0.1] text-white/75'
                          }`}
                        >
                          {tab.badge}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono text-white/50">{tab.time}</div>
                    </button>
                  );
                })}
              </div>

              {/* TAB 1: SideStore */}
              {method === 'sidestore' && (
                <div className="space-y-4">
                  <div className="flex items-start gap-2.5 p-3.5 rounded-2xl bg-[#8B5CF6]/10 border border-[#8B5CF6]/30 text-xs sm:text-sm text-white/90 leading-relaxed">
                    <Wifi className="w-4 h-4 text-[#c4b5fd] shrink-0 mt-0.5" />
                    <p>{t('install.ipaGuideTabSideStoreSummary')}</p>
                  </div>

                  {/* Requirements Chips */}
                  <div className="space-y-2">
                    <div className="text-[10px] font-mono uppercase tracking-[0.14em] text-white/45">
                      {t('install.ipaGuideRequirementsLabel')}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-white/80">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08]">
                        <Smartphone className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>{t('install.ipaGuideReqIos')}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08]">
                        <Laptop className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>{t('install.ipaGuideReqPcOnce')}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08]">
                        <Cable className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>{t('install.ipaGuideReqCable')}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08]">
                        <UserCheck className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>{t('install.ipaGuideReqAnyAppleId')}</span>
                      </span>
                    </div>
                  </div>

                  {/* 5 Steps */}
                  <div className="space-y-3">
                    <StepRow number={1} title={t('install.ipaGuideSsStep1Title')}>
                      <p className="text-xs sm:text-sm text-white/70 leading-relaxed">
                        {t('install.ipaGuideSsStep1Desc')}
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={SIDESTORE_GUIDE_URL}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.14] text-xs font-semibold text-white transition-colors"
                        >
                          <span>{t('install.ipaGuideSsOpenSiteBtn')}</span>
                          <ExternalLink className="w-3.5 h-3.5 text-white/70 shrink-0" />
                        </a>
                      </div>
                      <div className="flex items-start gap-2 px-3 py-2 rounded-xl bg-white/[0.03] border border-white/[0.07] text-[11px] font-mono text-white/60 leading-relaxed">
                        <Info className="w-3.5 h-3.5 text-[#c4b5fd] shrink-0 mt-0.5" />
                        <span>{t('install.ipaGuideSsWinNote')}</span>
                      </div>
                    </StepRow>

                    <StepRow number={2} title={t('install.ipaGuideSsStep2Title')}>
                      <p className="text-xs sm:text-sm text-white/70 leading-relaxed">
                        {t('install.ipaGuideSsStep2Desc')}
                      </p>
                      <IosSettingsVisualBlock />
                    </StepRow>

                    <StepRow number={3} title={t('install.ipaGuideSsStep3Title')}>
                      <p className="text-xs sm:text-sm text-white/70 leading-relaxed">
                        {t('install.ipaGuideSsStep3Desc')}
                      </p>
                      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                        <a
                          href={SIDESTORE_ADD_URL}
                          className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#8B5CF6] hover:bg-[#7c3aed] text-white font-semibold text-xs sm:text-sm transition-colors shadow-[0_0_24px_rgba(139,92,246,0.28)]"
                        >
                          <Sparkles className="w-4 h-4 shrink-0" />
                          <span>{t('install.iosAddSideStoreBtn')}</span>
                        </a>

                        <button
                          type="button"
                          onClick={() => void handleCopySource()}
                          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.12] text-xs font-mono text-white transition-colors"
                        >
                          {sourceCopied ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                              <span>{t('install.iosPromptCopiedBtn')}</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5 text-white/65 shrink-0" />
                              <span>{t('install.iosCopySourceUrlBtn')}</span>
                            </>
                          )}
                        </button>

                        <a
                          href={ALTSTORE_ADD_URL}
                          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.09] text-xs font-mono text-white/75 hover:text-white transition-colors"
                        >
                          <span>{t('install.iosAddAltStoreBtn')}</span>
                          <ExternalLink className="w-3 h-3 opacity-70 shrink-0" />
                        </a>
                      </div>
                      <p className="text-[11px] font-mono text-white/55 leading-relaxed">
                        {t('install.ipaGuideSsStep3ManualHint')}
                      </p>
                      <div
                        data-allow-select="true"
                        className="px-3 py-2 rounded-xl bg-[#07070c] border border-white/[0.08] font-mono text-[11px] text-white/50 break-all"
                      >
                        {ALTSTORE_SOURCE_URL}
                      </div>
                    </StepRow>

                    <StepRow number={4} title={t('install.ipaGuideSsStep4Title')}>
                      <p className="text-xs sm:text-sm text-white/70 leading-relaxed">
                        {t('install.ipaGuideSsStep4Desc')}
                      </p>
                      {/* Mini SideStore Browse Card Visual */}
                      <div className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-[#09090e] border border-white/[0.08] max-w-sm">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="w-9 h-9 rounded-xl bg-white text-black flex items-center justify-center shrink-0">
                            <BrandLogo className="w-5 h-5" />
                          </span>
                          <div className="min-w-0">
                            <div className="font-display font-bold text-xs text-white truncate">
                              ECHOLITH
                            </div>
                            <div className="text-[10px] font-mono text-white/45 truncate">
                              {t('install.ipaGuideSsBrowsePreviewTag')} · {versionLabel}
                            </div>
                          </div>
                        </div>
                        <span className="px-3 py-1 rounded-full bg-[#0a84ff] text-white font-mono text-[10px] font-bold tracking-wide shrink-0">
                          FREE / GET
                        </span>
                      </div>
                    </StepRow>

                    <StepRow number={5} title={t('install.ipaGuideSsStep5Title')}>
                      <div className="flex items-start gap-2 text-xs sm:text-sm text-white/70 leading-relaxed">
                        <RefreshCw className="w-4 h-4 text-[#c4b5fd] shrink-0 mt-0.5" />
                        <p>{t('install.ipaGuideSsStep5Desc')}</p>
                      </div>
                    </StepRow>
                  </div>
                </div>
              )}

              {/* TAB 2: Sideloadly */}
              {method === 'sideloadly' && (
                <div className="space-y-4">
                  <div className="flex items-start gap-2.5 p-3.5 rounded-2xl bg-white/[0.04] border border-white/[0.1] text-xs sm:text-sm text-white/90 leading-relaxed">
                    <Laptop className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
                    <p>{t('install.ipaGuideTabSideloadlySummary')}</p>
                  </div>

                  {/* Requirements Chips */}
                  <div className="space-y-2">
                    <div className="text-[10px] font-mono uppercase tracking-[0.14em] text-white/45">
                      {t('install.ipaGuideRequirementsLabel')}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-white/80">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08]">
                        <Smartphone className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>{t('install.ipaGuideReqIos')}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08]">
                        <Laptop className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>{t('install.ipaGuideReqPc')}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08]">
                        <Cable className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>{t('install.ipaGuideReqCable')}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08]">
                        <UserCheck className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>{t('install.ipaGuideReqAppleId')}</span>
                      </span>
                    </div>
                  </div>

                  {/* 4 Steps */}
                  <div className="space-y-3">
                    <StepRow number={1} title={t('install.ipaGuideSlStep1Title')}>
                      <p className="text-xs sm:text-sm text-white/70 leading-relaxed">
                        {t('install.ipaGuideSlStep1Desc')}
                      </p>
                      <div className="flex flex-wrap items-center gap-2.5">
                        <a
                          href={releaseLinks.iosUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs sm:text-sm hover:opacity-90 transition-opacity"
                        >
                          {hasDirectIos ? (
                            <Download className="w-4 h-4 shrink-0" />
                          ) : (
                            <ExternalLink className="w-4 h-4 shrink-0" />
                          )}
                          <span>{t('install.ipaGuideSlDownloadIpaBtn')}</span>
                          <span className="px-1.5 py-0.5 rounded-md bg-black/15 font-mono text-[10px]">
                            {versionLabel}
                          </span>
                        </a>

                        <a
                          href={SIDELOADLY_URL}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.14] text-xs sm:text-sm font-semibold text-white transition-colors"
                        >
                          <span>{t('install.ipaGuideSlDownloadToolBtn')}</span>
                          <ExternalLink className="w-3.5 h-3.5 text-white/70 shrink-0" />
                        </a>
                      </div>
                    </StepRow>

                    <StepRow number={2} title={t('install.ipaGuideSlStep2Title')}>
                      <p className="text-xs sm:text-sm text-white/70 leading-relaxed">
                        {t('install.ipaGuideSlStep2Desc')}
                      </p>
                    </StepRow>

                    <StepRow number={3} title={t('install.ipaGuideSlStep3Title')}>
                      <p className="text-xs sm:text-sm text-white/70 leading-relaxed">
                        {t('install.ipaGuideSlStep3Desc')}
                      </p>
                    </StepRow>

                    <StepRow number={4} title={t('install.ipaGuideSlStep4Title')}>
                      <p className="text-xs sm:text-sm text-white/70 leading-relaxed">
                        {t('install.ipaGuideSlStep4Desc')}
                      </p>
                      <IosSettingsVisualBlock />
                    </StepRow>
                  </div>

                  {/* Wi-Fi Auto Re-Sign Note */}
                  <div className="flex items-start gap-2.5 p-3.5 rounded-2xl bg-white/[0.03] border border-white/[0.08] text-xs font-mono text-white/65 leading-relaxed">
                    <Wifi className="w-4 h-4 text-[#c4b5fd] shrink-0 mt-0.5" />
                    <span>{t('install.ipaGuideSlWifiNote')}</span>
                  </div>
                </div>
              )}

              {/* TAB 3: TrollStore */}
              {method === 'trollstore' && (
                <div className="space-y-4">
                  <div className="flex items-start gap-2.5 p-3.5 rounded-2xl bg-white/[0.04] border border-white/[0.1] text-xs sm:text-sm text-white/90 leading-relaxed">
                    <ShieldCheck className="w-4 h-4 text-[#c4b5fd] shrink-0 mt-0.5" />
                    <p>{t('install.ipaGuideTabTrollStoreSummary')}</p>
                  </div>

                  {/* 3 Steps */}
                  <div className="space-y-3">
                    <StepRow number={1} title={t('install.ipaGuideTsStep1Title')}>
                      <div className="rounded-xl bg-[#09090e] border border-white/[0.08] p-2.5">
                        <BreadcrumbTrail
                          highlightLast
                          items={[
                            t('install.ipaGuideSettingsApp'),
                            t('install.ipaGuideSettingsGeneral'),
                            t('install.ipaGuideSettingsAbout'),
                            t('install.ipaGuideSettingsIosVersion'),
                          ]}
                        />
                      </div>
                      <p className="text-xs sm:text-sm text-white/70 leading-relaxed">
                        {t('install.ipaGuideTsStep1Desc')}
                      </p>
                      <button
                        type="button"
                        onClick={() => setMethod('sidestore')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.12] text-xs font-mono text-white/85 hover:text-white transition-colors"
                      >
                        <Sparkles className="w-3.5 h-3.5 text-[#c4b5fd]" />
                        <span>{t('install.ipaGuideTsSwitchSideStoreBtn')}</span>
                      </button>
                    </StepRow>

                    <StepRow number={2} title={t('install.ipaGuideTsStep2Title')}>
                      <p className="text-xs sm:text-sm text-white/70 leading-relaxed">
                        {t('install.ipaGuideTsStep2Desc')}
                      </p>
                      <a
                        href={releaseLinks.iosUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs sm:text-sm hover:opacity-90 transition-opacity"
                      >
                        {hasDirectIos ? (
                          <Download className="w-4 h-4 shrink-0" />
                        ) : (
                          <ExternalLink className="w-4 h-4 shrink-0" />
                        )}
                        <span>{t('install.ipaGuideSlDownloadIpaBtn')}</span>
                        <span className="px-1.5 py-0.5 rounded-md bg-black/15 font-mono text-[10px]">
                          {versionLabel}
                        </span>
                      </a>
                    </StepRow>

                    <StepRow number={3} title={t('install.ipaGuideTsStep3Title')}>
                      <p className="text-xs sm:text-sm text-white/70 leading-relaxed">
                        {t('install.ipaGuideTsStep3Desc')}
                      </p>
                    </StepRow>
                  </div>
                </div>
              )}

              {/* Compact 3-Question FAQ Accordion */}
              <div className="pt-4 border-t border-white/[0.08] space-y-3">
                <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-[0.14em] text-white/50">
                  <HelpCircle className="w-3.5 h-3.5 text-[#c4b5fd]" />
                  <span>{t('install.ipaGuideFaqHeading')}</span>
                </div>

                <div className="space-y-2">
                  {faqItems.map((item, idx) => {
                    const expanded = openFaqIndex === idx;
                    return (
                      <div
                        key={item.question}
                        className="rounded-2xl bg-black/35 border border-white/[0.08] overflow-hidden"
                      >
                        <button
                          type="button"
                          aria-expanded={expanded}
                          onClick={() => setOpenFaqIndex(expanded ? null : idx)}
                          className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left text-xs sm:text-sm font-semibold text-white/90 hover:text-white hover:bg-white/[0.03] transition-colors"
                        >
                          <span>{item.question}</span>
                          <ChevronDown
                            className={`w-4 h-4 text-white/50 shrink-0 transition-transform duration-200 ${
                              expanded ? 'rotate-180' : ''
                            }`}
                          />
                        </button>

                        {expanded && (
                          <div className="px-4 pb-3.5 pt-0.5 space-y-3 text-xs sm:text-sm text-white/70 leading-relaxed border-t border-white/[0.06]">
                            <p className="pt-2.5">{item.answer}</p>
                            {item.showPwaAction && (
                              <button
                                type="button"
                                onClick={onScrollToPwa}
                                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white text-black font-semibold text-xs hover:opacity-90 transition-opacity"
                              >
                                <ArrowUp className="w-3.5 h-3.5 shrink-0" />
                                <span>{t('install.ipaGuideFaq3ScrollBtn')}</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
};

export default IosIpaGuide;
