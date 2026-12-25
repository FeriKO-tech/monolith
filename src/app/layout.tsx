import type { Metadata, Viewport } from "next";
import { Unbounded, Inter, JetBrains_Mono } from "next/font/google";
import { THEME_ZERO_FOUC_SCRIPT } from "@/lib/themeEngine";
import {
  OG_IMAGE_PATH,
  SITE_DESCRIPTION,
  SITE_KEYWORDS,
  SITE_NAME,
  SITE_TITLE_DEFAULT,
  SITE_URL,
  buildStructuredDataJsonLd,
  serializeJsonLd,
} from "@/lib/siteMeta";
import "./globals.css";

const unbounded = Unbounded({
  variable: "--font-syne",
  subsets: ["latin", "cyrillic"],
  weight: ["500", "600", "700", "800", "900"],
  display: "swap",
});

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin", "cyrillic"],
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-mono",
  subsets: ["latin", "cyrillic"],
  display: "swap",
});

const structuredDataHtml = serializeJsonLd(buildStructuredDataJsonLd());

const IOS_SPLASH_SCREENS = [
  {
    href: "/icons/splash/apple-splash-750-1334.png",
    media:
      "(device-width: 375px) and (device-height: 667px) and (-webkit-device-pixel-ratio: 2) and (orientation: portrait)",
  },
  {
    href: "/icons/splash/apple-splash-1170-2532.png",
    media:
      "(device-width: 390px) and (device-height: 844px) and (-webkit-device-pixel-ratio: 3) and (orientation: portrait)",
  },
  {
    href: "/icons/splash/apple-splash-1179-2556.png",
    media:
      "(device-width: 393px) and (device-height: 852px) and (-webkit-device-pixel-ratio: 3) and (orientation: portrait)",
  },
  {
    href: "/icons/splash/apple-splash-1284-2778.png",
    media:
      "(device-width: 428px) and (device-height: 926px) and (-webkit-device-pixel-ratio: 3) and (orientation: portrait)",
  },
  {
    href: "/icons/splash/apple-splash-1290-2796.png",
    media:
      "(device-width: 430px) and (device-height: 932px) and (-webkit-device-pixel-ratio: 3) and (orientation: portrait)",
  },
  {
    href: "/icons/splash/apple-splash-1206-2622.png",
    media:
      "(device-width: 402px) and (device-height: 874px) and (-webkit-device-pixel-ratio: 3) and (orientation: portrait)",
  },
  {
    href: "/icons/splash/apple-splash-1320-2868.png",
    media:
      "(device-width: 440px) and (device-height: 956px) and (-webkit-device-pixel-ratio: 3) and (orientation: portrait)",
  },
] as const;

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  applicationName: SITE_NAME,
  title: {
    default: SITE_TITLE_DEFAULT,
    template: "%s | ECHOLITH",
  },
  description: SITE_DESCRIPTION,
  keywords: SITE_KEYWORDS,
  alternates: {
    canonical: "/",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  },
  openGraph: {
    type: "website",
    url: "/",
    siteName: SITE_NAME,
    title: SITE_TITLE_DEFAULT,
    description: SITE_DESCRIPTION,
    locale: "en_US",
    alternateLocale: ["uk_UA", "ru_RU"],
    images: [
      {
        url: OG_IMAGE_PATH,
        width: 1200,
        height: 630,
        alt: "ECHOLITH Music Player & DSP Audio Lab",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE_DEFAULT,
    description: SITE_DESCRIPTION,
    images: [OG_IMAGE_PATH],
  },
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: SITE_NAME,
  },
  icons: {
    icon: [
      { url: "/icons/icon.svg", type: "image/svg+xml" },
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [
      { url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
};

export const viewport: Viewport = {
  themeColor: "#09090d",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning className="bg-[#09090d]">
      <head>
        <meta name="apple-mobile-web-app-capable" content="yes" />
        {IOS_SPLASH_SCREENS.map((splash) => (
          <link
            key={splash.href}
            rel="apple-touch-startup-image"
            media={splash.media}
            href={splash.href}
          />
        ))}
        <link
          rel="preconnect"
          href="https://monolith-node.duckdns.org"
          crossOrigin="anonymous"
        />
        <link
          rel="preconnect"
          href="https://yt3.googleusercontent.com"
          crossOrigin="anonymous"
        />
        <link rel="dns-prefetch" href="https://lh3.googleusercontent.com" />
        <link rel="dns-prefetch" href="https://lrclib.net" />
        <script
          id="monolith-jsonld"
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: structuredDataHtml }}
        />
        <script
          id="monolith-platform-init"
          dangerouslySetInnerHTML={{
            __html:
              "try{var r=document.documentElement;if(!('__ECHOLITH_DESKTOP__'in window)&&('__TAURI_INTERNALS__'in window||'__TAURI__'in window)){r.classList.add('is-tauri');}var raw=localStorage.getItem('monolith_settings');var mono=true;if(raw){var s=JSON.parse(raw);if(s&&s.isMonochromeCover===false)mono=false;}if(mono)r.classList.add('monochrome-covers');}catch(e){try{document.documentElement.classList.add('monochrome-covers');}catch(_){}}",
          }}
        />
        <script
          id="monolith-theme-init"
          dangerouslySetInnerHTML={{ __html: THEME_ZERO_FOUC_SCRIPT }}
        />
      </head>
      <body
        className={`${unbounded.variable} ${inter.variable} ${jetbrainsMono.variable} bg-[var(--bg-base)] text-white antialiased min-h-screen overflow-hidden`}
      >
        {children}
      </body>
    </html>
  );
}
