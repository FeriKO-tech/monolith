// ECHOLITH: Canonical Site URL, SEO/GEO Metadata & Structured Data (JSON-LD)

export const DEFAULT_SITE_URL = 'https://echolith.web.app';
export const ECHOLITH_DISCORD_URL = 'https://discord.com/invite/u8tuSxSZC9';
export const ECHOLITH_TELEGRAM_URL = 'https://t.me/echolith_chat';

export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || DEFAULT_SITE_URL)
  .trim()
  .replace(/\/+$/, '');

export const SITE_NAME = 'ECHOLITH';
export const SITE_VERSION = (process.env.NEXT_PUBLIC_APP_VERSION || '3.4.3').replace(/^v/i, '');
export const OG_IMAGE_PATH = '/og-image.png?v=2';

export const SITE_TITLE_DEFAULT = 'ECHOLITH | Music Player & DSP Audio Lab';
export const SITE_DESCRIPTION =
  'Cross-platform music player with a real-time 10-band Web Audio EQ, BPM crossfade, 8D spatial panning, 3D WebGL visualizers, shared Jam rooms, offline caching, and local FLAC/MP3/WAV playback.';

export const SITE_KEYWORDS = [
  'ECHOLITH',
  'ECHOLITH Audio Lab',
  'music player',
  'web music player',
  'DSP equalizer',
  '10-band EQ',
  'Auto-EQ headphones',
  '8D spatial audio',
  'Auto-DJ BPM crossfade',
  'loudness normalizer',
  'WebGL audio visualizer',
  '3D music visualizer',
  'synced lyrics',
  'listen together Jam rooms',
  'offline music player',
  'FLAC browser player',
  'local audio player',
  'cross-platform audio lab',
  'PWA music app',
  'музыкальный плеер',
  'аудиолаборатория DSP',
  'музичний плеєр',
];

export const SITE_FEATURE_LIST = [
  '10-band real-time Web Audio DSP equalizer (32 Hz - 16 kHz) with custom presets and headphone Auto-EQ profiles',
  'Smooth crossfade (0-8 seconds), Auto-DJ BPM beatmatch transitions (SYNC, 0.88-1.14x), and Auto-Gain loudness normalizer',
  '8D binaural spatial panning, stereo IR reverb, Vocal Cut karaoke mode, and speed/pitch control',
  '5 procedural offline ambient soundscapes (Rain, Vinyl, Brown noise, Train, Fireplace)',
  'A-B loop section repeat and processed WAV clip export',
  '4 audio-reactive visualizers: Wave, Spectrum Bars, Particle Orbit/Mesh, and 3D WebGL Echolith',
  'Fullscreen Zen Theater view, synced LRCLIB lyrics with instant translation, and Car Mode layout',
  'Synchronized ECHOLITH Jam rooms with shared queue, live chat, emoji reactions, and vote-to-skip',
  'Offline audio vault with pinned tracks, full-playlist caching, and Wi-Fi auto-cache for likes',
  'Local Drop playback for MP3, WAV, OGG, FLAC, and M4A files stored locally in IndexedDB',
  'Cross-device Connect remote control, Handoff resume, cloud sync, Theme Studio, and ListenBrainz/Last.fm scrobbling',
  'Interface in English, Ukrainian, and Russian across Web PWA, Windows Desktop, Android, and iOS',
];

export interface SiteFaqItem {
  question: string;
  answer: string;
}

export const SITE_FAQ_ITEMS: SiteFaqItem[] = [
  {
    question: 'What is ECHOLITH?',
    answer:
      'ECHOLITH is a cross-platform music player and Web Audio DSP rack with a dark monochrome UI. It includes online search and streaming, local lossless file playback, a 10-band equalizer, 4 audio-reactive visualizers, synced lyrics, shared Jam rooms, and offline caching across Web, Windows, Android, and iOS.',
  },
  {
    question: 'What DSP audio effects and 8D features are included?',
    answer:
      'DSP FX Studio runs locally in real time without restarting playback. It includes a 10-band equalizer (32 Hz - 16 kHz), headphone Auto-EQ presets, 8D spatial orbit panning, stereo reverb, Vocal Cut (karaoke), playback speed with optional pitch lock, 5 offline ambient soundscapes (rain, vinyl, brown noise, train, fireplace), A-B looping with WAV clip export, and a sleep timer.',
  },
  {
    question: 'How do Crossfade, Auto-DJ BPM matching, and Auto-Gain work?',
    answer:
      'Crossfade (0-8 seconds) blends the end of the active track into the start of the next with no silence gap. Auto-DJ (SYNC, 0.88-1.14x) estimates the BPM of both tracks and matches tempo during the transition, skipping time-stretch if the tempos are too far apart. Auto-Gain evens out volume differences between quiet and loud tracks.',
  },
  {
    question: 'Which visualizers and player modes does ECHOLITH offer?',
    answer:
      'ECHOLITH has 4 FFT-driven visualizers that follow your active accent color: analog Wave, spectrum Bars, particle Orbit/Mesh, and a rotating 3D WebGL cube. You can use the compact Dock Player, fullscreen Zen Theater with synced lyrics, high-contrast Car Mode, or the always-on-top Mini-Player on Windows.',
  },
  {
    question: 'How do ECHOLITH Jam rooms and social features work?',
    answer:
      'Signed-in users can start a synced Jam room and invite friends by code or link. Everyone listens together, queues tracks, chats, sends emoji reactions, votes to skip, and can rejoin right away after a page refresh. There are also Friends with Taste Blend, shared playlists, Pulse listening stats, and Share Card Studio for 1:1 and 9:16 PNG export.',
  },
  {
    question: 'Does ECHOLITH support offline listening and local audio files?',
    answer:
      'Yes. You can pin single tracks or full playlists to the offline cache, turn on Wi-Fi auto-cache for liked tracks, and listen without internet access. Local Drop lets you drop MP3, WAV, OGG, FLAC, or M4A files straight into the browser. Tags and covers are read locally, files stay in IndexedDB, and all DSP effects work on them.',
  },
  {
    question: 'Which platforms and languages are supported?',
    answer:
      'ECHOLITH works in modern browsers as an installable PWA (including iOS Safari Home Screen), as a native Windows app built with Electron (with a floating mini-player), and on Android/iOS via Capacitor. The UI and built-in Echolitik guide support English (EN), Ukrainian (UA), and Russian (RU).',
  },
];

export function buildStructuredDataJsonLd() {
  const ogImageUrl = `${SITE_URL}${OG_IMAGE_PATH}`;

  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': ['WebApplication', 'SoftwareApplication'],
        '@id': `${SITE_URL}/#app`,
        name: SITE_NAME,
        alternateName: 'ECHOLITH Audio Lab',
        url: SITE_URL,
        description: SITE_DESCRIPTION,
        applicationCategory: 'MultimediaApplication',
        applicationSubCategory: 'Music Player & Audio DSP Studio',
        operatingSystem: 'Web, Windows, Android, iOS',
        browserRequirements: 'Requires modern browser with Web Audio API and WebGL support',
        softwareVersion: SITE_VERSION,
        inLanguage: ['en', 'uk', 'ru'],
        isAccessibleForFree: true,
        image: ogImageUrl,
        screenshot: ogImageUrl,
        sameAs: [
          ECHOLITH_DISCORD_URL,
          'https://github.com/FeriKO-tech/echolith-releases',
        ],
        featureList: SITE_FEATURE_LIST,
        offers: {
          '@type': 'Offer',
          price: '0',
          priceCurrency: 'USD',
        },
      },
      {
        '@type': 'FAQPage',
        '@id': `${SITE_URL}/#faq`,
        mainEntity: SITE_FAQ_ITEMS.map((item) => ({
          '@type': 'Question',
          name: item.question,
          acceptedAnswer: {
            '@type': 'Answer',
            text: item.answer,
          },
        })),
      },
    ],
  };
}

export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}
