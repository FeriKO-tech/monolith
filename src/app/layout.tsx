import type { Metadata, Viewport } from "next";
import { Syne, Inter, JetBrains_Mono } from "next/font/google";
import { THEME_ZERO_FOUC_SCRIPT } from "@/lib/themeEngine";
import "./globals.css";

const syne = Syne({
  variable: "--font-syne",
  subsets: ["latin"],
});

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin", "cyrillic"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-mono",
  subsets: ["latin", "cyrillic"],
});

export const metadata: Metadata = {
  title: "MONOLITH",
  description: "Neo-Noir Monochrome Audio System & Smart Streaming",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "MONOLITH",
  },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: "/icons/icon-192.png",
  },
};

export const viewport: Viewport = {
  themeColor: "#09090d",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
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
        <link
          rel="preconnect"
          href="https://monolith-node.duckdns.org"
          crossOrigin="anonymous"
        />
        <link rel="preconnect" href="https://i.ytimg.com" crossOrigin="anonymous" />
        <link rel="dns-prefetch" href="https://lrclib.net" />
        <script
          id="monolith-theme-init"
          dangerouslySetInnerHTML={{ __html: THEME_ZERO_FOUC_SCRIPT }}
        />
      </head>
      <body
        className={`${syne.variable} ${inter.variable} ${jetbrainsMono.variable} bg-[var(--bg-base)] text-white antialiased min-h-screen overflow-hidden`}
      >
        {children}
      </body>
    </html>
  );
}
