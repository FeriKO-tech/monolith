import type { Metadata } from 'next';
import Link from 'next/link';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { DiscordIcon } from '@/components/ui/DiscordIcon';
import { TelegramCommunityLink } from '@/components/about/TelegramCommunityLink';
import { ECHOLITH_DISCORD_URL, OG_IMAGE_PATH, SITE_NAME } from '@/lib/siteMeta';

const PRIVACY_TITLE = 'Privacy Policy | ECHOLITH';
const PRIVACY_DESCRIPTION =
  'What ECHOLITH stores locally on your device, what is saved in Firebase when you sign in, what the streaming node logs, and how to delete your data.';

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
      'ECHOLITH works in local-first guest mode with no account required. All core player data stays in your browser or native app storage unless you choose to sign in.',
    bullets: [
      'IndexedDB (monolith-vault): offline cached audio streams, locally imported MP3/WAV/OGG/FLAC files, artwork blobs, and cached track metadata.',
      'localStorage: playlists, liked tracks, followed artists, listening taste profile, 10-band EQ and DSP presets, theme settings, language preference, and a minimal auth session hint flag.',
      'Guest startup does not download Firebase Authentication or Cloud Firestore SDK bundles unless you sign in or open a cloud/social link.',
    ],
  },
  {
    tag: '02 // OPTIONAL FIREBASE CLOUD',
    title: 'Saved only when you voluntarily sign in',
    summary:
      'If you sign in with Google or email/password via Firebase Authentication, ECHOLITH syncs your library and enables real-time social features in Cloud Firestore.',
    bullets: [
      'Private user document (users/{uid}): synced playlists, likes, followed artists, custom DSP presets, theme settings, playback handoff state, and active Connect device presence.',
      'Public profile and friend code (publicProfiles/{uid}, friendCodes/{code}): display name, avatar URL, optional listening activity (can be disabled in settings), and mutual friend requests.',
      'Social sessions (jamRooms/{roomId}, collabPlaylists/{collabId}, sharedPlaylists/{shareId}): room queues, chat messages, emoji reactions, skip votes, and shared playlist snapshots.',
    ],
  },
  {
    tag: '03 // STREAM NODE TELEMETRY',
    title: 'Minimal operational logs on monolith-node',
    summary:
      'Audio proxying and search requests pass through the self-hosted ECHOLITH Stream Node. No advertising trackers or third-party data brokers are used.',
    bullets: [
      'In-memory IP rate-limit counters: short-lived sliding window counters held in RAM to prevent abuse and never persisted to disk.',
      'Sanitized CSP violation reports: Content-Security-Policy-Report-Only aggregates kept in a bounded in-memory map with query strings, hash fragments, and credentials stripped before storage.',
      'Signed-in usage heartbeat: when authenticated, the client sends a lightweight heartbeat recorded in local SQLite (echolith.db) for invite/whitelist verification, supporter tier lookup, and node capacity monitoring.',
    ],
  },
  {
    tag: '04 // DATA DELETION',
    title: 'How to remove local and cloud data',
    summary:
      'You stay in control of both local storage and optional cloud records at all times.',
    bullets: [
      'Delete local data immediately: clear site data/cookies for echolith.web.app in your browser settings (or uninstall the desktop/mobile app) to wipe IndexedDB and localStorage completely.',
      'Stop cloud sync: sign out from the sidebar or mobile menu. You can delete playlists, leave collaborative playlists, or close Jam rooms directly inside the app.',
      'Delete Firebase and Stream Node records: request full deletion of your Firebase account, Firestore documents (users/{uid}, publicProfiles/{uid}, friendCodes/{code}), and node usage record via the official ECHOLITH Discord or Telegram channels below.',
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
              <span className="text-[11px] font-mono uppercase tracking-[0.18em] text-white/45">
                PRIVACY POLICY
              </span>
            </div>
          </Link>

          <nav aria-label="Privacy navigation" className="flex flex-wrap items-center gap-2 sm:gap-3">
            <Link
              href="/about"
              className="px-3.5 py-2 rounded-xl text-xs font-mono text-white/75 hover:text-white bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] transition-colors"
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
            <p className="text-[11px] font-mono uppercase tracking-[0.18em] text-white/50">
              LOCAL-FIRST ARCHITECTURE // HONEST DATA PRACTICES
            </p>
            <h1 className="font-display font-black text-3xl sm:text-5xl tracking-tight text-white">
              Privacy Policy
            </h1>
            <p className="text-sm sm:text-base text-white/70 leading-relaxed max-w-2xl">
              ECHOLITH is designed to work locally without an account, without ad networks, and
              without hidden telemetry. This page describes what stays on your device, what is
              stored if you sign in, and how to delete your data.
            </p>
          </section>

          <div className="space-y-5">
            {POLICY_SECTIONS.map((section) => (
              <article
                key={section.tag}
                className="p-6 sm:p-7 rounded-2xl bg-white/[0.03] border border-white/[0.1] space-y-4"
              >
                <div className="space-y-1.5">
                  <p className="text-[11px] font-mono uppercase tracking-[0.16em] text-white/45">
                    {section.tag}
                  </p>
                  <h2 className="font-display font-bold text-xl sm:text-2xl text-white">
                    {section.title}
                  </h2>
                  <p className="text-sm text-white/70 leading-relaxed">{section.summary}</p>
                </div>
                <ul className="space-y-2.5 text-sm text-white/80 leading-relaxed list-disc pl-5">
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
              <p className="text-xs sm:text-sm text-white/65 leading-relaxed">
                Reach the maintainers through the community channels below to request cloud data
                removal or report a privacy issue.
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

        <footer className="pt-6 pb-8 border-t border-white/[0.08] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs font-mono text-white/45">
          <span>ECHOLITH Audio Lab • Neo-Noir Cross-Platform Player</span>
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
