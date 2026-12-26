import type { Metadata } from 'next';
import { InstallPageClient } from '@/components/install/InstallPageClient';
import { OG_IMAGE_PATH, SITE_NAME } from '@/lib/siteMeta';

const INSTALL_TITLE = 'Install ECHOLITH | iPhone, Android, Windows & Web';
const INSTALL_DESCRIPTION =
  'Install ECHOLITH free with zero ads on iPhone / iPad (5-second Safari PWA or SideStore / AltStore source), Android (.apk), Windows (.exe), or open instantly in your browser.';

export const metadata: Metadata = {
  title: 'Install ECHOLITH',
  description: INSTALL_DESCRIPTION,
  alternates: {
    canonical: '/install/',
  },
  openGraph: {
    type: 'website',
    url: '/install/',
    siteName: SITE_NAME,
    title: INSTALL_TITLE,
    description: INSTALL_DESCRIPTION,
    locale: 'en_US',
    alternateLocale: ['uk_UA', 'ru_RU'],
    images: [
      {
        url: OG_IMAGE_PATH,
        width: 1200,
        height: 630,
        alt: 'Install ECHOLITH on iPhone, Android, Windows, and Web',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: INSTALL_TITLE,
    description: INSTALL_DESCRIPTION,
    images: [OG_IMAGE_PATH],
  },
};

export default function InstallPage() {
  return <InstallPageClient />;
}
