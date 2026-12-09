// ECHOLITH — Canonical Site URL, SEO/GEO Metadata & Structured Data (JSON-LD)

export const DEFAULT_SITE_URL = 'https://echolith.web.app';

export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || DEFAULT_SITE_URL)
  .trim()
  .replace(/\/+$/, '');

export const SITE_NAME = 'ECHOLITH';
export const SITE_VERSION = '2.3.4';
export const OG_IMAGE_PATH = '/og-image.png';

export const SITE_TITLE_DEFAULT =
  'ECHOLITH — Cross-Platform Music Player & DSP Audio Lab';
export const SITE_DESCRIPTION =
  'Neo-Noir cross-platform music player and real-time audio laboratory featuring a 10-band DSP EQ, Auto-DJ BPM crossfade, 8D spatial audio, 3D WebGL visualizers, synchronized Jam rooms, offline caching, and lossless local file playback.';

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
  '10-band real-time Web Audio DSP equalizer (32 Hz – 16 kHz) with custom presets and headphone Auto-EQ profiles',
  'Seamless crossfade (0–8 seconds), Auto-DJ BPM beatmatch transitions (SYNC, 0.88–1.14x), and Auto-Gain loudness normalizer',
  '8D binaural spatial audio panning, stereo IR reverb, Vocal Cut karaoke mode, and speed/pitch control',
  '5 procedural offline ambient soundscapes (Rain, Vinyl, Brown noise, Train, Fireplace)',
  'A–B loop section repeat and processed WAV audio clip export',
  '4 audio-reactive visualizers: Wave, Spectrum Bars, Particle Orbit/Mesh, and 3D WebGL Echolith',
  'Fullscreen Zen Theater stage, synced LRCLIB lyrics with instant translation, and Car Mode dashboard',
  'Synchronized ECHOLITH Jam rooms with shared queue, live chat, emoji reactions, and vote-to-skip',
  'Offline audio vault with pinned tracks, full-playlist caching, and Wi-Fi auto-cache for likes',
  'Local Drop browser playback for MP3, WAV, OGG, FLAC, and M4A stored locally in IndexedDB',
  'Cross-device Connect remote control, Handoff resume, cloud sync, Theme Studio, and ListenBrainz/Last.fm scrobbling',
  'Trilingual interface in English, Ukrainian, and Russian across Web PWA, Windows Desktop, and Android',
];

export interface SiteFaqItem {
  question: string;
  answer: string;
}

export const SITE_FAQ_ITEMS: SiteFaqItem[] = [
  {
    question: 'What is ECHOLITH?',
    answer:
      'ECHOLITH is a cross-platform music player and real-time audio laboratory built with a Neo-Noir interface. It combines online music discovery, lossless local file playback, a 10-band Web Audio DSP studio, 4 audio-reactive visualizers, synced lyrics, collaborative Jam listening rooms, and offline caching across Web, Windows, and Android.',
  },
  {
    question: 'What DSP audio effects and 8D features are included?',
    answer:
      'DSP FX Studio runs locally in real time without restarting playback. It includes a 10-band equalizer (32 Hz – 16 kHz), headphone Auto-EQ presets, 8D binaural spatial orbit panning, stereo reverb, Vocal Cut (karaoke), playback speed with optional pitch lock, 5 offline ambient soundscapes (rain, vinyl, brown noise, train, fireplace), A–B looping with WAV clip export, and a sleep timer.',
  },
  {
    question: 'How do Crossfade, Auto-DJ BPM matching, and Auto-Gain work?',
    answer:
      'Seamless Crossfade (0–8 seconds) blends the end of the active track into the start of the next with no silence gap. Auto-DJ (SYNC, 0.88–1.14x) detects the BPM of both tracks and smoothly aligns the tempo during the transition while avoiding distortion when tempos differ too widely. Auto-Gain acts as a broadcast loudness normalizer so quiet and loud tracks stay at a balanced volume.',
  },
  {
    question: 'Which visualizers and player modes does ECHOLITH offer?',
    answer:
      'ECHOLITH includes 4 live FFT-driven visualizers that adapt to your active theme accent color: analog Wave, spectrum Bars, particle Orbit/Mesh, and a rotating 3D WebGL Echolith cube. You can listen in the compact Dock Player, expand into fullscreen Zen Theater with synced lyrics, switch to high-contrast Car Mode, or use the floating always-on-top Mini-Player in the Windows desktop app.',
  },
  {
    question: 'How do ECHOLITH Jam rooms and social features work?',
    answer:
      'Signed-in users can create a synchronized Jam room and invite friends by room code or link. Participants listen in sync, add tracks to a shared queue, send live chat messages and emoji reactions, vote to skip tracks, and auto-rejoin active sessions after a refresh. ECHOLITH also includes Friends with Taste Blend, collaborative playlists, Pulse listening statistics, and Share Card Studio for 1:1 and 9:16 PNG cards.',
  },
  {
    question: 'Does ECHOLITH support offline listening and local audio files?',
    answer:
      'Yes. You can pin individual tracks or entire playlists to the offline cache, enable Wi-Fi auto-caching for liked tracks, and continue playing cached music without internet access. With Local Drop, drag and drop MP3, WAV, OGG, FLAC, or M4A files directly into the browser — they are parsed locally for ID3 tags and album art, stored privately in IndexedDB, and support the full DSP rack.',
  },
  {
    question: 'Which platforms and languages are supported?',
    answer:
      'ECHOLITH runs in any modern web browser as an installable PWA (including iOS Safari Home Screen support), as a native Windows desktop application built with Tauri (featuring a floating mini-player), and as an Android app built with Capacitor. The interface and built-in Echolitik guide are available in English (EN), Ukrainian (UA), and Russian (RU).',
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
        operatingSystem: 'Web, Windows, Android',
        browserRequirements: 'Requires modern browser with Web Audio API and WebGL support',
        softwareVersion: SITE_VERSION,
        inLanguage: ['en', 'uk', 'ru'],
        isAccessibleForFree: true,
        image: ogImageUrl,
        screenshot: ogImageUrl,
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
