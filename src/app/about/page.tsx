import type { Metadata } from 'next';
import Link from 'next/link';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { DiscordIcon } from '@/components/ui/DiscordIcon';
import { DiscordLiveBadge } from '@/components/about/DiscordLiveBadge';
import { TelegramCommunityLink } from '@/components/about/TelegramCommunityLink';
import {
  ECHOLITH_DISCORD_URL,
  OG_IMAGE_PATH,
  SITE_FAQ_ITEMS,
  SITE_NAME,
  SITE_VERSION,
} from '@/lib/siteMeta';

const ABOUT_TITLE = 'About ECHOLITH | Music Player & Audio Lab';
const ABOUT_DESCRIPTION =
  'Overview of ECHOLITH features: 10-band Web Audio EQ, BPM crossfade, 8D spatial panning, 3D WebGL visualizers, shared Jam rooms, offline caching, local FLAC playback, and FAQ.';

export const metadata: Metadata = {
  title: 'About & FAQ',
  description: ABOUT_DESCRIPTION,
  alternates: {
    canonical: '/about',
  },
  openGraph: {
    type: 'website',
    url: '/about',
    siteName: SITE_NAME,
    title: ABOUT_TITLE,
    description: ABOUT_DESCRIPTION,
    locale: 'en_US',
    alternateLocale: ['uk_UA', 'ru_RU'],
    images: [
      {
        url: OG_IMAGE_PATH,
        width: 1200,
        height: 630,
        alt: 'ECHOLITH Music Player & DSP Audio Lab',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: ABOUT_TITLE,
    description: ABOUT_DESCRIPTION,
    images: [OG_IMAGE_PATH],
  },
};

const FEATURE_BLOCKS = [
  {
    tag: '01 // AUDIO ENGINE',
    title: 'DSP FX Studio & Auto-DJ',
    summary:
      'A real-time Web Audio mastering rack processed locally in your browser or desktop app with zero track restarts.',
    bullets: [
      '10-band graphic EQ (32 Hz - 16 kHz) with custom user presets and calibrated headphone Auto-EQ profiles.',
      'Smooth Crossfade (0-8 sec) for gapless transitions between tracks.',
      'Auto-DJ (BPM Beatmatch, SYNC, 0.88-1.14x) that aligns tempo during transitions without warping mismatched tracks.',
      'Auto-Gain loudness normalizer to balance quiet recordings and loud masters.',
      '8D binaural spatial orbit panning, stereo IR reverb, Vocal Cut karaoke filter, and speed/pitch control.',
      '5 offline procedural ambient soundscapes (Rain, Vinyl, Brown noise, Train, Fireplace), A-B loop repeat, WAV clip export, and Sleep Timer.',
    ],
  },
  {
    tag: '02 // STAGE & VISUALS',
    title: '3D Visualizers & Zen Theater',
    summary:
      'Minimalist Neo-Noir playback surfaces powered by live FFT frequency analysis that follow your active theme palette.',
    bullets: [
      '4 audio-reactive visualizers: analog Wave, spectrum Bars, particle Orbit/Mesh, and a rotating 3D WebGL Echolith cube.',
      'Fullscreen Zen Theater stage with high-resolution artwork, monochrome/color toggle, and synced playback controls.',
      'Time-synced LRCLIB lyrics with click-to-seek, per-track timing offset calibration, and instant translation.',
      'Interactive Sonic Radar 2D mood matrix for discovering tracks by energy and atmosphere.',
      'High-contrast Car Mode for distraction-free driving and an always-on-top Mini-Player in the Windows desktop app.',
    ],
  },
  {
    tag: '03 // SOCIAL & INSIGHTS',
    title: 'ECHOLITH Jam & Social Layer',
    summary:
      'Listen synchronously with friends, curate shared playlists, and explore your personal listening pulse year-round.',
    bullets: [
      'ECHOLITH Jam live listening rooms with invite codes/links, shared queue, real-time chat, floating emoji reactions, and vote-to-skip.',
      'One-click automatic "Return to Jam" recovery pill if you accidentally refresh your browser tab.',
      'Collaborative playlists editable in real time, plus playlist import from public links and Text/CSV files.',
      'Friends activity presence and shared Taste Blend mixes.',
      'ECHOLITH Pulse analytics (listening time, daily streak, time-of-day peaks, top tracks/artists) and Share Card Studio (1:1 and 9:16 PNG).',
    ],
  },
  {
    tag: '04 // OFFLINE & DEVICES',
    title: 'Offline Vault & Cross-Platform',
    summary:
      'Designed to stay reliable online or offline and move seamlessly across desktop and mobile devices.',
    bullets: [
      'Offline Cache distinguishing pinned tracks and smart auto-cache, full-playlist caching, and Wi-Fi auto-cache for liked songs.',
      'Local Drop private playback for MP3, WAV, OGG, FLAC, and M4A files with ID3 tags stored locally in IndexedDB.',
      'Cross-device Connect remote control bar and timestamp-accurate Handoff resume banner.',
      'Theme Studio with 9 presets, custom HEX colors, glass blur/opacity, ambient gradients, Adaptive Cover Sync, and shareable ECHOLITH theme codes.',
      'Automatic scrobbling to ListenBrainz (with token validation) and Last.fm, plus full layout-independent keyboard shortcuts.',
    ],
  },
];

const PLATFORMS = [
  {
    name: 'Web & PWA',
    detail: 'Runs in modern Chromium, Firefox, and Safari browsers. Installable offline-ready Progressive Web App.',
  },
  {
    name: 'Windows Desktop',
    detail: 'Native Electron application (.exe) featuring a floating always-on-top Mini-Player and release update alerts.',
  },
  {
    name: 'Android App',
    detail: 'Native Capacitor package (.apk) with touch-friendly gestures, Car Mode, and background offline vault.',
  },
  {
    name: 'iOS Safari',
    detail: 'Installable via Share → Add to Home Screen with safe-area fullscreen layout and offline shell caching.',
  },
];

export default function AboutPage() {
  return (
    <div className="h-[100dvh] w-full overflow-y-auto bg-[#050508] text-white select-text font-sans">
      {/* Subtle monochrome ambient glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0"
        style={{
          background:
            'radial-gradient(ellipse 80% 50% at 50% -10%, rgba(255,255,255,0.11), transparent 70%), radial-gradient(ellipse 55% 40% at 90% 95%, rgba(161,161,170,0.08), transparent 70%)',
        }}
      />

      <div className="relative z-10 max-w-5xl mx-auto px-5 sm:px-8 py-6 sm:py-10 space-y-14">
        {/* Top Navigation */}
        <header className="flex items-center justify-between gap-4 pb-5 border-b border-white/[0.1]">
          <Link
            href="/"
            className="inline-flex items-center gap-2.5 text-white hover:opacity-90 transition-opacity"
          >
            <span className="w-8 h-8 rounded-lg bg-white text-black flex items-center justify-center shadow-[0_0_20px_rgba(255,255,255,0.22)]">
              <BrandLogo className="w-5 h-5" />
            </span>
            <span className="font-display font-black text-sm sm:text-base tracking-[0.16em]">
              ECHOLITH
            </span>
          </Link>

          <nav
            aria-label="About page navigation"
            className="flex items-center gap-4 sm:gap-6 text-xs font-mono text-white/60"
          >
            <a href="#features" className="hidden sm:inline hover:text-white transition-colors">
              Features
            </a>
            <a href="#platforms" className="hidden sm:inline hover:text-white transition-colors">
              Platforms
            </a>
            <a href="#faq" className="hidden sm:inline hover:text-white transition-colors">
              FAQ
            </a>
            <Link
              href="/"
              className="px-3.5 py-2 rounded-xl bg-white text-black font-semibold hover:opacity-90 transition-opacity"
            >
              Open Player
            </Link>
          </nav>
        </header>

        <main className="space-y-16">
          {/* Hero Section */}
          <section className="space-y-6">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/[0.06] border border-white/[0.14] text-[11px] font-mono uppercase tracking-[0.16em] text-white/80">
              <span>AUDIO LAB // V{SITE_VERSION}</span>
              <span aria-hidden="true">•</span>
              <span>EN / UA / RU</span>
            </div>

            <h1 className="font-display font-black text-4xl sm:text-6xl tracking-tight leading-[1.02] text-white max-w-4xl">
              ECHOLITH: Music Player &amp; Audio Lab
            </h1>

            <p className="text-base sm:text-lg text-white/75 leading-relaxed max-w-3xl">
              Dark monochrome player with a live Web Audio DSP rack: 10-band EQ, headphone Auto-EQ
              profiles, Auto-DJ BPM crossfade, loudness normalizer, 8D panning, 3D WebGL
              visualizers, synced Jam rooms, offline caching, and private local file playback.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <Link
                href="/"
                className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-white text-black font-display font-bold text-sm tracking-wide shadow-[0_0_32px_rgba(255,255,255,0.2)] hover:opacity-92 transition-opacity"
              >
                <span>Открыть плеер ECHOLITH</span>
                <span aria-hidden="true">→</span>
              </Link>
              <a
                href={ECHOLITH_DISCORD_URL}
                target="_blank"
                rel="noopener noreferrer"
                data-discord-link="about-hero"
                className="inline-flex items-center gap-2.5 px-5 py-3 rounded-2xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.14] text-sm font-mono text-white/90 transition-colors"
              >
                <DiscordIcon className="w-4 h-4 shrink-0" />
                <span>Discord Community</span>
                <DiscordLiveBadge />
              </a>
              <TelegramCommunityLink variant="hero" />
              <a
                href="#faq"
                className="inline-flex items-center px-5 py-3 rounded-2xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.14] text-sm font-mono text-white/85 transition-colors"
              >
                Read FAQ
              </a>
            </div>
          </section>

          {/* Multilingual Summary Strip (EN / RU / UK for search & AI crawlers) */}
          <section
            aria-label="Multilingual overview"
            className="grid grid-cols-1 md:grid-cols-2 gap-4"
          >
            <article className="p-5 rounded-2xl bg-white/[0.03] border border-white/[0.09] space-y-2">
              <div className="text-[10px] font-mono uppercase tracking-widest text-white/45">
                RU // КРАТКО О ПЛАТФОРМЕ
              </div>
              <p className="text-xs sm:text-sm text-white/75 leading-relaxed">
                ECHOLITH - кроссплатформенный музыкальный плеер и аудиолаборатория для Web, Windows
                и Android. Внутри: 10-полосный DSP-эквалайзер, Auto-EQ под наушники, плавный
                кроссфейд, Auto-DJ (BPM сведение), нормалайзер громкости, 8D-звук, 3D-визуализаторы
                WebGL, синхронная лирика с переводом, совместные Jam-комнаты, офлайн-кэш и
                локальные FLAC/MP3/WAV-файлы.
              </p>
            </article>

            <article className="p-5 rounded-2xl bg-white/[0.03] border border-white/[0.09] space-y-2">
              <div className="text-[10px] font-mono uppercase tracking-widest text-white/45">
                UA // КОРОТКО ПРО ПЛАТФОРМУ
              </div>
              <p className="text-xs sm:text-sm text-white/75 leading-relaxed">
                ECHOLITH - кросплатформний музичний плеєр та аудіолабораторія для Web, Windows і
                Android. Усередині: 10-смуговий DSP-еквалайзер, Auto-EQ для навушників, плавний
                кросфейд, Auto-DJ (BPM зведення), автогучність, 8D-простір, 3D-візуалізатори WebGL,
                синхронна лірика з перекладом, спільні Jam-кімнати, офлайн-кеш та локальні
                FLAC/MP3/WAV-файли.
              </p>
            </article>
          </section>

          {/* Core Features Grid */}
          <section id="features" className="space-y-6 scroll-mt-8">
            <div className="space-y-2">
              <p className="text-[11px] font-mono uppercase tracking-[0.18em] text-white/45">
                CORE CAPABILITIES
              </p>
              <h2 className="font-display font-black text-2xl sm:text-4xl tracking-tight text-white">
                Listening and live sound control in one place
              </h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {FEATURE_BLOCKS.map((block) => (
                <article
                  key={block.title}
                  className="p-6 rounded-2xl bg-[#0b0c12]/90 border border-white/[0.11] space-y-4"
                >
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono uppercase tracking-[0.16em] text-white/45">
                      {block.tag}
                    </div>
                    <h3 className="font-display font-bold text-xl text-white">{block.title}</h3>
                    <p className="text-sm text-white/65 leading-relaxed">{block.summary}</p>
                  </div>
                  <ul className="space-y-2 text-xs sm:text-[13px] text-white/80 leading-relaxed list-disc pl-4 marker:text-white/40">
                    {block.bullets.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          </section>

          {/* Supported Platforms */}
          <section id="platforms" className="space-y-6 scroll-mt-8">
            <div className="space-y-2">
              <p className="text-[11px] font-mono uppercase tracking-[0.18em] text-white/45">
                ECOSYSTEM
              </p>
              <h2 className="font-display font-black text-2xl sm:text-3xl tracking-tight text-white">
                Platforms &amp; Languages
              </h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {PLATFORMS.map((pl) => (
                <article
                  key={pl.name}
                  className="p-5 rounded-2xl bg-white/[0.03] border border-white/[0.1] space-y-2"
                >
                  <h3 className="font-display font-bold text-base text-white">{pl.name}</h3>
                  <p className="text-xs text-white/65 leading-relaxed">{pl.detail}</p>
                </article>
              ))}
            </div>
          </section>

          {/* FAQ Section (matches FAQPage JSON-LD 1:1) */}
          <section id="faq" className="space-y-6 scroll-mt-8">
            <div className="space-y-2">
              <p className="text-[11px] font-mono uppercase tracking-[0.18em] text-white/45">
                FREQUENTLY ASKED QUESTIONS
              </p>
              <h2 className="font-display font-black text-2xl sm:text-3xl tracking-tight text-white">
                Common questions about ECHOLITH
              </h2>
            </div>

            <div className="space-y-3">
              {SITE_FAQ_ITEMS.map((item) => (
                <article
                  key={item.question}
                  className="p-5 sm:p-6 rounded-2xl bg-white/[0.03] border border-white/[0.1] space-y-2"
                >
                  <h3 className="font-display font-bold text-base sm:text-lg text-white">
                    {item.question}
                  </h3>
                  <p className="text-sm text-white/75 leading-relaxed">{item.answer}</p>
                </article>
              ))}
            </div>
          </section>

          {/* Bottom CTA */}
          <section className="p-7 sm:p-10 rounded-3xl bg-white/[0.04] border border-white/[0.14] flex flex-col sm:flex-row sm:items-center justify-between gap-6">
            <div className="space-y-2 max-w-xl">
              <h2 className="font-display font-black text-2xl sm:text-3xl text-white">
                Open the player
              </h2>
              <p className="text-sm text-white/65">
                Works right in your browser with no account required to listen, adjust DSP, or play
                local audio files.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <a
                href={ECHOLITH_DISCORD_URL}
                target="_blank"
                rel="noopener noreferrer"
                data-discord-link="about-cta"
                className="inline-flex items-center justify-center gap-2 px-5 py-3.5 rounded-2xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.16] text-white font-mono text-sm transition-colors"
              >
                <DiscordIcon className="w-4 h-4 shrink-0" />
                <span>Discord</span>
              </a>
              <TelegramCommunityLink variant="cta" />
              <Link
                href="/"
                className="inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-2xl bg-white text-black font-display font-bold text-sm hover:opacity-90 transition-opacity"
              >
                <span>Открыть плеер ECHOLITH</span>
                <span aria-hidden="true">→</span>
              </Link>
            </div>
          </section>
        </main>

        <footer className="pt-6 pb-8 border-t border-white/[0.08] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs font-mono text-white/45">
          <span>ECHOLITH Audio Lab • Neo-Noir Cross-Platform Player</span>
          <div className="flex flex-wrap items-center gap-4">
            <Link href="/" className="hover:text-white transition-colors">
              Player
            </Link>
            <Link href="/privacy" className="hover:text-white transition-colors">
              Privacy
            </Link>
            <a
              href={ECHOLITH_DISCORD_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-white transition-colors"
            >
              Discord
            </a>
            <TelegramCommunityLink variant="footer" />
            <a href="/llms.txt" className="hover:text-white transition-colors">
              llms.txt
            </a>
            <a href="/sitemap.xml" className="hover:text-white transition-colors">
              sitemap.xml
            </a>
          </div>
        </footer>
      </div>
    </div>
  );
}
