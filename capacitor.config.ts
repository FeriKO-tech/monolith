import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.monolith.audio',
  appName: 'ECHOLITH',
  webDir: 'out',
  server: {
    url: 'https://echolith.web.app',
    cleartext: false,
    allowNavigation: [
      'echolith.web.app',
      'echolith.firebaseapp.com',
      'monolith-audio.web.app',
      'monolith-node.duckdns.org',
      '*.google.com',
      'accounts.google.com',
      '*.googleusercontent.com',
      '*.firebaseapp.com',
      '*.youtube-nocookie.com',
      '*.youtube.com',
    ],
  },
  android: {
    backgroundColor: '#09090d',
    allowMixedContent: false,
    // Strip WebView '; wv' marker so Google OAuth redirect flow works without 403 disallowed_useragent
    overrideUserAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  },
  ios: {
    backgroundColor: '#09090d',
    allowsLinkPreview: false,
    contentInset: 'automatic',
  },
  plugins: {
    SplashScreen: {
      launchAutoHide: false,
      launchFadeOutDuration: 220,
      backgroundColor: '#09090d',
      showSpinner: false,
    },
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#09090d',
      overlaysWebView: false,
    },
  },
};

export default config;
