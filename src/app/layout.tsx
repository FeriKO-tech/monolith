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
  subsets: ["latin"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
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
    icon: "/icons/icon-192.png",
    apple: "/icons/icon-192.png",
  },
};

export const viewport: Viewport = {
  themeColor: "#000000",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="manifest" href="/manifest.json" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="theme-color" content="#000000" />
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
