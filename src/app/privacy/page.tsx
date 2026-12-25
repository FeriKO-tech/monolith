import type { Metadata } from 'next';
import Link from 'next/link';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { DiscordIcon } from '@/components/ui/DiscordIcon';
import { TelegramCommunityLink } from '@/components/about/TelegramCommunityLink';
import { ECHOLITH_DISCORD_URL, OG_IMAGE_PATH, SITE_NAME } from '@/lib/siteMeta';

const PRIVACY_TITLE = 'Privacy Policy | ECHOLITH';
const PRIVACY_DESCRIPTION =
  'What ECHOLITH stores locally on your device, what is saved in Firebase and SQLite when you sign in, where optional features send data, retention windows, and how to delete your account.';

export const metadata: Metadata = {
  title: 'Privacy Policy',
  description: PRIVACY_DESCRIPTION,
  alternates: {
    canonical: '/privacy',
  },
  openGraph: {
    type: 'website',
    url: '/privacy',
    siteName: SITE_NAME,
    title: PRIVACY_TITLE,
    description: PRIVACY_DESCRIPTION,
    locale: 'en_US',
    images: [
      {
        url: OG_IMAGE_PATH,
        width: 1200,
        height: 630,
        alt: 'ECHOLITH Privacy Policy',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: PRIVACY_TITLE,
    description: PRIVACY_DESCRIPTION,
    images: [OG_IMAGE_PATH],
  },
};

const POLICY_SECTIONS = [
  {
    tag: '01 // LOCAL-ONLY DATA',
    title: 'Stored strictly on your device by default',
    summary:
      'ECHOLITH works in local-first guest mode with no account required. Core library and playback preferences remain on your device until you clear site data or uninstall the app.',
    bullets: [
      'IndexedDB (monolith-vault): offline cached audio streams, locally imported MP3/WAV/OGG/FLAC files, artwork blobs, and cached track metadata.',
      'localStorage (monolith_* keys): playlists, liked tracks, followed artists, listening taste profile, 10-band EQ and DSP presets, theme settings, language preference, and a minimal auth session hint flag.',
      'Guest startup loads 0 KB of Firebase Authentication or Cloud Firestore SDK bundles unless you sign in or open a cloud/social link.',
      'Retention: local device data stays on your device indefinitely until you clear browser storage, use in-app removal controls, or uninstall the native app.',
    ],
  },
  {
    tag: '02 // SIGNED-IN CLOUD & NODE RECORDS',
    title: 'What is stored when you voluntarily sign in',
    summary:
      'If you sign in with Google or Email/Password, ECHOLITH stores account and usage records in Firebase Cloud Firestore and the self-hosted Stream Node SQLite database (echolith.db).',
    bullets: [
      'Account profile fields: email address, display name, and avatar photo URL (if provided by Google or your account profile).',
      'Firebase Cloud Firestore: private user snapshot (users/{uid}, users/{uid}/devices/*) with synced playlists, likes, followed artists, DSP presets, themes, and playback handoff; public listener profile and friend code (publicProfiles/{uid}, friendCodes/{code}, friendRequests/*); plus social rooms and shared playlists (jamRooms/*, collabPlaylists/*, sharedPlaylists/*).',
      'Stream Node SQLite (usage_users and usage_daily): active session time, listening time, tracks played per day, session counts, platform type, and invite/whitelist status (allowed_emails).',
      'Retention: daily listening breakdown rows in usage_daily are automatically pruned on a rolling 90-day window. Aggregate usage_users totals and Firebase cloud documents remain active until you delete your account.',
    ],
  },
  {
    tag: '03 // OPTIONAL THIRD-PARTY & INFRASTRUCTURE TRANSFERS',
    title: 'Where data goes when optional features are used',
    summary:
      'ECHOLITH has no ad networks or data brokers. Data leaves your device only for core streaming or specific optional features you invoke.',
    bullets: [
      'Firebase (Google Cloud): stores Authentication sessions and Cloud Firestore documents only when you sign in or open shared/social links.',
      'Encrypted database backups to Telegram: daily and manual SQLite WAL snapshots (echolith.db, containing signed-in email, display name, avatar URL, and usage counters) are gzip-compressed and encrypted with AES-256-GCM before upload to the operator backup channel in Telegram.',
      'Voice Search & Song Recognition: when browser Web Speech API or local on-device Whisper is unavailable and you use server fallback, short audio recordings (capped at <= 2 MB) are sent to Cloudflare Workers AI (@cf/openai/whisper-large-v3-turbo) or Groq (whisper-large-v3-turbo) for transcription. Music recognition uses local shazamio (or optional AudD fallback) and discards temporary audio immediately after processing.',
      'Scrobbling (opt-in): only if you explicitly connect Last.fm or ListenBrainz in Scrobbling settings, track artist, title, album, and play timestamps are sent to those services.',
      'Operational node security: in-memory IP rate-limit counters stay in RAM only. Sanitized Content-Security-Policy-Report-Only aggregates are persisted in SQLite (bounded to 200 unique directive+URL rules) with query strings, hash fragments, and credentials stripped.',
    ],
  },
  {
    tag: '04 // SELF-SERVICE ACCOUNT & DATA DELETION',
    title: 'How to delete your account and all associated data',
    summary:
      'You can permanently delete your account directly inside the app or wipe local storage at any time.',
    bullets: [
      'In-app Delete Account & Data: while signed in, open the profile menu (Sidebar on desktop or Settings sheet on mobile), open Account & Data, and complete the two-step confirmation. This deletes your Firebase Firestore documents (users/{uid}, device presence, publicProfiles/{uid}, friendCodes/{code}, friendRequests), removes your rows from Stream Node SQLite (usage_users, usage_daily, allowed_emails) via authenticated /api/account/delete, and deletes your Firebase Authentication user.',
      'Recent sign-in safeguard: Firebase Auth requires a recent login before deleting an account. If your session is older than a few minutes, ECHOLITH prompts you to re-authenticate first before removing any data.',
      'Delete local device data: clear site data/cookies for echolith.web.app in your browser settings (or uninstall the Windows/Android/iOS app) to wipe IndexedDB and localStorage completely.',
      'Manual assistance: if you cannot sign in or need help removing an old backup or record, contact the maintainers via Discord or Telegram below.',
    ],
  },
];

export default function PrivacyPage() {
  return (
    <div className="min-h-[100dvh] bg-[#06060a] text-white font-sans selection:bg-white selection:text-black">
      <div className="max-w-4xl mx-auto px-5 sm:px-8 py-8 sm:py-12 space-y-12">
        <header className="flex flex-wrap items-center justify-between gap-4 pb-6 border-b border-white/[0.08]">
          <Link href="/" className="flex items-center gap-3 group">
            <div className="w-8 h-8 rounded-lg bg-white text-black flex items-center justify-center shadow-[0_0_20px_rgba(255,255,255,0.18)]">
              <BrandLogo className="w-5 h-5" />
            </div>
            <div>
              <span className="font-display font-black text-lg tracking-wider text-white block leading-none">
                ECHOLITH
              </span>
              <span className="text-[11px] font-mono uppercase tracking-[0.18em] text-white/70">
                PRIVACY POLICY
              </span>
            </div>
          </Link>

          <nav aria-label="Privacy navigation" className="flex flex-wrap items-center gap-2 sm:gap-3">
            <Link
              href="/about"
              className="px-3.5 py-2 rounded-xl text-xs font-mono text-white/80 hover:text-white bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] transition-colors"
            >
              About &amp; FAQ
            </Link>
            <Link
              href="/"
              className="px-4 py-2 rounded-xl text-xs font-display font-bold bg-white text-black hover:opacity-90 transition-opacity"
            >
              Open Player
            </Link>
          </nav>
        </header>

        <main className="space-y-10">
          <section className="space-y-4">
            <p className="text-[11px] font-mono uppercase tracking-[0.18em] text-white/70">
              LOCAL-FIRST ARCHITECTURE // FACTUAL DATA PRACTICES
            </p>
            <h1 className="font-display font-black text-3xl sm:text-5xl tracking-tight text-white">
              Privacy Policy
            </h1>
            <p className="text-sm sm:text-base text-white/75 leading-relaxed max-w-2xl">
              ECHOLITH works locally without an account, without advertising trackers, and without
              hidden analytics. Below is an exact breakdown of what is stored locally, what is
              saved when you sign in, where optional features send data, retention windows, and how
              to delete everything.
            </p>
          </section>

          <div className="space-y-5">
            {POLICY_SECTIONS.map((section) => (
              <article
                key={section.tag}
                className="p-6 sm:p-7 rounded-2xl bg-white/[0.03] border border-white/[0.1] space-y-4"
              >
                <div className="space-y-1.5">
                  <p className="text-[11px] font-mono uppercase tracking-[0.16em] text-white/70">
                    {section.tag}
                  </p>
                  <h2 className="font-display font-bold text-xl sm:text-2xl text-white">
                    {section.title}
                  </h2>
                  <p className="text-sm text-white/75 leading-relaxed">{section.summary}</p>
                </div>
                <ul className="space-y-2.5 text-sm text-white/85 leading-relaxed list-disc pl-5">
                  {section.bullets.map((bullet) => (
                    <li key={bullet}>{bullet}</li>
                  ))}
                </ul>
              </article>
            ))}
          </div>

          <section className="p-6 sm:p-7 rounded-2xl bg-white/[0.04] border border-white/[0.14] flex flex-col sm:flex-row sm:items-center justify-between gap-5">
            <div className="space-y-1.5 max-w-xl">
              <h2 className="font-display font-bold text-lg sm:text-xl text-white">
                Data deletion or security questions
              </h2>
              <p className="text-xs sm:text-sm text-white/75 leading-relaxed">
                Reach the maintainers through the community channels below to request manual cloud
                record assistance or report a privacy issue.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <a
                href={ECHOLITH_DISCORD_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.16] text-white font-mono text-xs transition-colors"
              >
                <DiscordIcon className="w-4 h-4 shrink-0" />
                <span>Discord</span>
              </a>
              <TelegramCommunityLink variant="cta" />
            </div>
          </section>
        </main>

        <footer className="pt-6 pb-8 border-t border-white/[0.08] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs font-mono text-white/70">
          <span>ECHOLITH • Neo-Noir Cross-Platform Player</span>
          <div className="flex flex-wrap items-center gap-4">
            <Link href="/" className="hover:text-white transition-colors">
              Player
            </Link>
            <Link href="/about" className="hover:text-white transition-colors">
              About &amp; FAQ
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
          </div>
        </footer>
      </div>
    </div>
  );
}
