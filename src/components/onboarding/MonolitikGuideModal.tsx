'use client';

import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  X,
  ChevronLeft,
  ChevronRight,
  Search,
  Waves,
  BarChart2,
  Orbit,
  Box,
  Sliders,
  Library,
  Radio,
  Palette,
  Sparkles,
  Check,
  ArrowUpRight,
} from 'lucide-react';
import { useMonolithStore, VisualizerMode } from '@/lib/store';
import { useTranslation } from '@/lib/i18n';

export const MONOLITIK_SEEN_STORAGE_KEY = 'monolith_guide_v1_seen';

type MoodType = 'wave' | 'search' | 'vibe' | 'studio' | 'vault' | 'party';

const MonolitikMascot: React.FC<{ mood: MoodType; bounceKey: number }> = ({
  mood,
  bounceKey,
}) => {
  const isWaving = mood === 'wave' || mood === 'party';
  const eyePulse =
    mood === 'vibe' || mood === 'studio'
      ? [0.65, 1.15, 0.8, 1.05, 0.7]
      : [0.85, 1, 0.9, 1];

  return (
    <motion.div
      key={bounceKey}
      initial={{ scale: 0.92, rotate: -2 }}
      animate={{ scale: [0.95, 1.05, 1], rotate: [0, -2, 1.5, 0] }}
      transition={{ duration: 0.45, ease: 'easeOut' }}
      className="relative w-24 h-24 sm:w-28 sm:h-28 shrink-0 select-none"
    >
      {/* Ambient orbital glow */}
      <motion.div
        animate={{ scale: [1, 1.08, 1], opacity: [0.35, 0.65, 0.35] }}
        transition={{ duration: 2.8, repeat: Infinity, ease: 'easeInOut' }}
        className="absolute inset-1 rounded-full blur-xl pointer-events-none"
        style={{ background: 'var(--accent)' }}
      />

      <motion.svg
        viewBox="0 0 140 140"
        className="relative z-10 w-full h-full drop-shadow-[0_0_16px_rgba(0,0,0,0.65)]"
        animate={{ y: [0, -3.5, 0] }}
        transition={{ duration: 3.2, repeat: Infinity, ease: 'easeInOut' }}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="monoBodyGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#262832" />
            <stop offset="55%" stopColor="#121319" />
            <stop offset="100%" stopColor="#090a0f" />
          </linearGradient>
          <linearGradient id="monoScreenGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#0e1017" />
            <stop offset="100%" stopColor="#05060a" />
          </linearGradient>
        </defs>

        {/* Orbital sonic ring */}
        <circle
          cx="70"
          cy="72"
          r="58"
          fill="none"
          stroke="var(--accent)"
          strokeOpacity="0.28"
          strokeWidth="1.5"
          strokeDasharray="6 5"
        />
        <ellipse
          cx="70"
          cy="74"
          rx="62"
          ry="24"
          transform="rotate(-18 70 74)"
          fill="none"
          stroke="var(--accent)"
          strokeOpacity="0.45"
          strokeWidth="1.4"
        />

        {/* Headphones headband */}
        <path
          d="M 33 60 C 33 24, 107 24, 107 60"
          fill="none"
          stroke="#2d303c"
          strokeWidth="7"
          strokeLinecap="round"
        />
        <path
          d="M 35 58 C 35 28, 105 28, 105 58"
          fill="none"
          stroke="var(--accent)"
          strokeOpacity="0.55"
          strokeWidth="1.5"
          strokeLinecap="round"
        />

        {/* Left & right earcups */}
        <rect x="25" y="52" width="13" height="24" rx="6" fill="#1a1c24" stroke="var(--accent)" strokeWidth="1.6" />
        <rect x="102" y="52" width="13" height="24" rx="6" fill="#1a1c24" stroke="var(--accent)" strokeWidth="1.6" />
        <line x1="29" y1="58" x2="29" y2="70" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" />
        <line x1="111" y1="58" x2="111" y2="70" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" />

        {/* Waving left hand */}
        <motion.g
          style={{ originX: '42px', originY: '88px' }}
          animate={isWaving ? { rotate: [0, -18, 12, -14, 0] } : { rotate: [0, -4, 0] }}
          transition={{ duration: isWaving ? 1.6 : 3, repeat: Infinity, ease: 'easeInOut' }}
        >
          <path
            d="M 39 86 L 24 79"
            stroke="#2a2d38"
            strokeWidth="7"
            strokeLinecap="round"
          />
          <circle cx="21" cy="76" r="6" fill="#1a1c24" stroke="var(--accent)" strokeWidth="1.5" />
          <circle cx="21" cy="76" r="2" fill="var(--accent)" />
        </motion.g>

        {/* Right hand */}
        <path d="M 101 88 L 112 98" stroke="#2a2d38" strokeWidth="6.5" strokeLinecap="round" />
        <circle cx="114" cy="100" r="5" fill="#1a1c24" stroke="var(--accent)" strokeWidth="1.4" />

        {/* Beveled Monolith chassis */}
        <polygon
          points="48,34 92,34 101,44 101,106 92,116 48,116 39,106 39,44"
          fill="url(#monoBodyGrad)"
          stroke="var(--accent)"
          strokeOpacity="0.85"
          strokeWidth="2"
        />

        {/* Inner obsidian glass face */}
        <polygon
          points="51,41 89,41 94,47 94,95 87,102 53,102 46,95 46,47"
          fill="url(#monoScreenGrad)"
          stroke="rgba(255,255,255,0.12)"
          strokeWidth="1"
        />

        {/* Neon chest trim */}
        <path
          d="M 42 86 L 54 98 L 54 113 M 98 86 L 86 98 L 86 113"
          fill="none"
          stroke="var(--accent)"
          strokeOpacity="0.7"
          strokeWidth="1.8"
          strokeLinecap="round"
        />

        {/* Equalizer Left Eye */}
        <motion.g
          animate={{ scaleY: eyePulse }}
          style={{ originY: '69px' }}
          transition={{ duration: 1.4, repeat: Infinity, ease: 'easeInOut' }}
        >
          <rect x="52" y="61" width="3.5" height="8" rx="1.5" fill="var(--accent)" />
          <rect x="57" y="55" width="3.5" height="14" rx="1.5" fill="var(--accent)" />
          <rect x="62" y="59" width="3.5" height="10" rx="1.5" fill="var(--accent)" />
        </motion.g>

        {/* Equalizer Right Eye */}
        <motion.g
          animate={{ scaleY: [...eyePulse].reverse() }}
          style={{ originY: '69px' }}
          transition={{ duration: 1.4, repeat: Infinity, ease: 'easeInOut' }}
        >
          <rect x="74.5" y="59" width="3.5" height="10" rx="1.5" fill="var(--accent)" />
          <rect x="79.5" y="55" width="3.5" height="14" rx="1.5" fill="var(--accent)" />
          <rect x="84.5" y="61" width="3.5" height="8" rx="1.5" fill="var(--accent)" />
        </motion.g>

        {/* Glowing waveform smile */}
        <g fill="var(--accent)">
          <rect x="57" y="79" width="2.2" height="4" rx="1" opacity="0.6" />
          <rect x="61" y="77" width="2.2" height="8" rx="1" opacity="0.85" />
          <rect x="65" y="75" width="2.2" height="12" rx="1" />
          <rect x="69" y="76" width="2.2" height="10" rx="1" />
          <rect x="73" y="75" width="2.2" height="12" rx="1" />
          <rect x="77" y="77" width="2.2" height="8" rx="1" opacity="0.85" />
          <rect x="81" y="79" width="2.2" height="4" rx="1" opacity="0.6" />
        </g>

        {/* Subtle MONOLITH core bar */}
        <rect x="58" y="107" width="24" height="3" rx="1.5" fill="var(--accent)" opacity="0.75" />
      </motion.svg>
    </motion.div>
  );
};

export const MonolitikGuideModal: React.FC = () => {
  const { t } = useTranslation();
  const {
    isGuideModalOpen,
    setGuideModalOpen,
    visualizerMode,
    setVisualizerMode,
    setCommandPaletteOpen,
    setRightPanel,
    setActivePage,
    setThemeStudioOpen,
  } = useMonolithStore(
    useShallow((s) => ({
      isGuideModalOpen: s.isGuideModalOpen,
      setGuideModalOpen: s.setGuideModalOpen,
      visualizerMode: s.visualizerMode,
      setVisualizerMode: s.setVisualizerMode,
      setCommandPaletteOpen: s.setCommandPaletteOpen,
      setRightPanel: s.setRightPanel,
      setActivePage: s.setActivePage,
      setThemeStudioOpen: s.setThemeStudioOpen,
    }))
  );

  const [stepIndex, setStepIndex] = useState(0);
  const [bounceKey, setBounceKey] = useState(0);
  const [quipIndex, setQuipIndex] = useState<number | null>(null);

  const markSeenAndClose = () => {
    try {
      localStorage.setItem(MONOLITIK_SEEN_STORAGE_KEY, '1');
    } catch {}
    setGuideModalOpen(false);
  };

  const quips = [
    t('guide.quips.q1'),
    t('guide.quips.q2'),
    t('guide.quips.q3'),
    t('guide.quips.q4'),
  ];

  const visualizerModes: {
    id: VisualizerMode;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'wave', label: t('theater.waveMode'), icon: Waves },
    { id: 'bars', label: t('theater.barsMode'), icon: BarChart2 },
    { id: 'particles', label: t('theater.meshMode'), icon: Orbit },
    { id: 'monolith3d', label: t('theater.mode3d'), icon: Box },
  ];

  const steps: {
    id: string;
    mood: MoodType;
    icon: React.ComponentType<{ className?: string }>;
    title: string;
    desc: string;
    tip: string;
    showVisualizerDemo?: boolean;
    actionLabel?: string;
    onAction?: () => void;
  }[] = [
    {
      id: 'welcome',
      mood: 'wave',
      icon: Sparkles,
      title: t('guide.steps.welcomeTitle'),
      desc: t('guide.steps.welcomeDesc'),
      tip: t('guide.steps.welcomeTip'),
    },
    {
      id: 'discover',
      mood: 'search',
      icon: Search,
      title: t('guide.steps.discoverTitle'),
      desc: t('guide.steps.discoverDesc'),
      tip: t('guide.steps.discoverTip'),
      actionLabel: t('guide.steps.discoverAction'),
      onAction: () => {
        markSeenAndClose();
        setCommandPaletteOpen(true);
      },
    },
    {
      id: 'player',
      mood: 'vibe',
      icon: Waves,
      title: t('guide.steps.playerTitle'),
      desc: t('guide.steps.playerDesc'),
      tip: t('guide.steps.playerTip'),
      showVisualizerDemo: true,
    },
    {
      id: 'dsp',
      mood: 'studio',
      icon: Sliders,
      title: t('guide.steps.dspTitle'),
      desc: t('guide.steps.dspDesc'),
      tip: t('guide.steps.dspTip'),
      actionLabel: t('guide.steps.dspAction'),
      onAction: () => {
        markSeenAndClose();
        setRightPanel('dsp');
      },
    },
    {
      id: 'library',
      mood: 'vault',
      icon: Library,
      title: t('guide.steps.libraryTitle'),
      desc: t('guide.steps.libraryDesc'),
      tip: t('guide.steps.libraryTip'),
      actionLabel: t('guide.steps.libraryAction'),
      onAction: () => {
        markSeenAndClose();
        setActivePage('library');
      },
    },
    {
      id: 'social',
      mood: 'party',
      icon: Radio,
      title: t('guide.steps.socialTitle'),
      desc: t('guide.steps.socialDesc'),
      tip: t('guide.steps.socialTip'),
      actionLabel: t('guide.steps.socialAction'),
      onAction: () => {
        markSeenAndClose();
        setThemeStudioOpen(true);
      },
    },
  ];

  const totalSteps = steps.length;
  const activeStep = steps[Math.min(stepIndex, totalSteps - 1)];
  const StepIcon = activeStep.icon;
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === totalSteps - 1;

  useEffect(() => {
    if (!isGuideModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        markSeenAndClose();
      } else if (e.key === 'ArrowRight') {
        setStepIndex((i) => Math.min(totalSteps - 1, i + 1));
        setBounceKey((k) => k + 1);
        setQuipIndex(null);
      } else if (e.key === 'ArrowLeft') {
        setStepIndex((i) => Math.max(0, i - 1));
        setBounceKey((k) => k + 1);
        setQuipIndex(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isGuideModalOpen, totalSteps]);

  const goStep = (nextIdx: number) => {
    setStepIndex(Math.max(0, Math.min(totalSteps - 1, nextIdx)));
    setBounceKey((k) => k + 1);
    setQuipIndex(null);
  };

  const handleMascotTap = () => {
    setBounceKey((k) => k + 1);
    setQuipIndex((prev) => (prev === null ? 0 : (prev + 1) % quips.length));
  };

  return (
    <AnimatePresence>
      {isGuideModalOpen && (
      <div
        key="monolitik-guide-modal"
        className="fixed inset-0 z-[120] flex items-end sm:items-center justify-center p-2.5 sm:p-4"
      >
        {/* Backdrop */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={markSeenAndClose}
          className="fixed inset-0 bg-black/75 backdrop-blur-md"
        />

        {/* Guide Card */}
        <motion.div
          initial={{ opacity: 0, y: 28, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 20, scale: 0.96 }}
          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          role="dialog"
          aria-modal="true"
          aria-label={t('guide.navLabel')}
          className="relative z-10 w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-[22px] bg-[#0b0c12]/[0.96] border border-[var(--border-active)] shadow-[0_24px_80px_rgba(0,0,0,0.75)] p-4 sm:p-6 text-white"
        >
          {/* Subtle top accent glow bar */}
          <div
            className="absolute inset-x-10 top-0 h-[2px] rounded-full opacity-80"
            style={{ background: 'linear-gradient(90deg, transparent, var(--accent), transparent)' }}
          />

          {/* Header row */}
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase tracking-widest border"
                style={{
                  backgroundColor: 'rgba(var(--accent-rgb, 255, 255, 255), 0.16)',
                  borderColor: 'var(--border-active)',
                  color: 'var(--accent)',
                }}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
                {t('guide.mascotName')}
              </span>
              <span className="text-[11px] font-mono text-white/45 truncate">
                {t('guide.stepOf', { current: stepIndex + 1, total: totalSteps })}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={markSeenAndClose}
                className="px-2 py-1 rounded-md text-[11px] font-mono text-white/45 hover:text-white/85 hover:bg-white/[0.06] transition-colors"
              >
                {t('guide.skip')}
              </button>
              <button
                type="button"
                onClick={markSeenAndClose}
                aria-label={t('common.close')}
                className="p-1.5 rounded-lg text-white/50 hover:text-white hover:bg-white/[0.08] transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Mascot + Speech Bubble */}
          <div className="flex flex-col sm:flex-row items-center sm:items-start gap-3 sm:gap-4 mb-4">
            <button
              type="button"
              onClick={handleMascotTap}
              title={t('guide.tapHint')}
              className="group relative flex flex-col items-center focus:outline-none shrink-0"
            >
              <MonolitikMascot mood={activeStep.mood} bounceKey={bounceKey} />
              <span className="mt-0.5 text-[10px] font-mono text-white/35 group-hover:text-[var(--accent)] transition-colors">
                {t('guide.tapHint')}
              </span>
            </button>

            <div className="flex-1 min-w-0 w-full">
              <AnimatePresence mode="wait">
                <motion.div
                  key={activeStep.id}
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                  transition={{ duration: 0.18 }}
                  className="rounded-2xl bg-white/[0.04] border border-white/[0.09] p-3.5 sm:p-4"
                >
                  <div className="flex items-center gap-2 mb-1.5">
                    <span className="w-6 h-6 rounded-lg bg-[var(--accent)]/15 border border-[var(--border-active)] flex items-center justify-center text-[var(--accent)] shrink-0">
                      <StepIcon className="w-3.5 h-3.5" />
                    </span>
                    <h2 className="font-display font-bold text-base sm:text-lg leading-snug text-white">
                      {activeStep.title}
                    </h2>
                  </div>

                  <p className="text-xs sm:text-[13px] leading-relaxed text-white/80">
                    {activeStep.desc}
                  </p>

                  {/* Live 4-mode Visualizer Demo inside Step 3 */}
                  {activeStep.showVisualizerDemo && (
                    <div className="mt-3 pt-3 border-t border-white/[0.08]">
                      <div className="text-[10px] font-mono uppercase tracking-wider text-white/50 mb-2">
                        {t('guide.tryVisualizerHint')}
                      </div>
                      <div className="inline-flex items-center p-1 rounded-full bg-black/55 border border-[var(--border-active)] gap-1">
                        {visualizerModes.map((mode) => {
                          const Icon = mode.icon;
                          const isSelected =
                            visualizerMode === mode.id ||
                            (mode.id === 'particles' && visualizerMode === 'mesh');
                          return (
                            <button
                              key={mode.id}
                              type="button"
                              onClick={() => {
                                setVisualizerMode(mode.id);
                                setBounceKey((k) => k + 1);
                              }}
                              title={mode.label}
                              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-[11px] font-mono transition-all ${
                                isSelected
                                  ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                                  : 'text-white/55 hover:text-white'
                              }`}
                            >
                              <Icon className="w-3.5 h-3.5 shrink-0" />
                              <span className="hidden min-[420px]:inline">{mode.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Tip box */}
                  <div className="mt-3 flex items-start gap-2 rounded-xl bg-black/40 border border-white/[0.06] px-3 py-2 text-[11px] text-white/65">
                    <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                    <span>{activeStep.tip}</span>
                  </div>

                  {/* Interactive deep-link button */}
                  {activeStep.actionLabel && activeStep.onAction && (
                    <button
                      type="button"
                      onClick={activeStep.onAction}
                      className="mt-3 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-[var(--accent)]/20 border border-white/[0.12] hover:border-[var(--border-active)] text-[11px] font-mono text-white/90 transition-colors"
                    >
                      <span>{activeStep.actionLabel}</span>
                      <ArrowUpRight className="w-3.5 h-3.5 text-[var(--accent)]" />
                    </button>
                  )}
                </motion.div>
              </AnimatePresence>

              {/* Easter-egg speech quip when tapping Monolitik */}
              <AnimatePresence>
                {quipIndex !== null && (
                  <motion.div
                    initial={{ opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    className="mt-2 px-3 py-1.5 rounded-xl bg-[var(--accent)]/12 border border-[var(--border-active)] text-[11px] font-mono text-[var(--accent)]"
                  >
                    {quips[quipIndex]}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>

          {/* Progress Dots + Navigation Footer */}
          <div className="flex items-center justify-between gap-2 pt-3 border-t border-white/[0.08]">
            <button
              type="button"
              disabled={isFirst}
              onClick={() => goStep(stepIndex - 1)}
              className={`inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-mono border transition-colors ${
                isFirst
                  ? 'opacity-30 cursor-not-allowed border-white/[0.06] text-white/40'
                  : 'border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.1] text-white/85'
              }`}
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>{t('guide.prev')}</span>
            </button>

            <div className="flex items-center gap-1.5">
              {steps.map((s, idx) => {
                const active = idx === stepIndex;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => goStep(idx)}
                    aria-label={s.title}
                    className={`h-2 rounded-full transition-all ${
                      active
                        ? 'w-6 bg-[var(--accent)] shadow-[var(--glow-shadow)]'
                        : 'w-2 bg-white/20 hover:bg-white/45'
                    }`}
                  />
                );
              })}
            </div>

            {isLast ? (
              <button
                type="button"
                onClick={markSeenAndClose}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs shadow-[var(--glow-shadow)] hover:opacity-95 transition-opacity"
              >
                <Check className="w-3.5 h-3.5" />
                <span>{t('guide.finish')}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => goStep(stepIndex + 1)}
                className="inline-flex items-center gap-1 px-4 py-2 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs shadow-[var(--glow-shadow)] hover:opacity-95 transition-opacity"
              >
                <span>{t('guide.next')}</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </motion.div>
      </div>
      )}
    </AnimatePresence>
  );
};

export default MonolitikGuideModal;