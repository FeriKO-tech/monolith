// MONOLITH — Progressive Web App Service Worker (Production App Shell, Offline Launch & Cover SWR)
const CACHE_NAME = 'monolith-shell-v8';
const COVER_CACHE_NAME = 'monolith-covers-v8';
const MAX_COVER_ENTRIES = 180;
const NAV_TIMEOUT_MS = 3500;

const CORE_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(async (cache) => {
        await Promise.allSettled(
          CORE_ASSETS.map(async (asset) => {
            try {
              const res = await fetch(asset, { cache: 'no-cache' });
              if (res && res.ok) {
                await cache.put(asset, res);
              }
            } catch {}
          })
        );
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  const keepCaches = new Set([CACHE_NAME, COVER_CACHE_NAME]);
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('monolith-') && !keepCaches.has(k))
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

function shouldBypassCache(req, url) {
  if (req.method !== 'GET') return true;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return true;

  // Never intercept byte-range media requests
  if (req.headers.has('range')) return true;

  const href = url.href;
  const pathname = url.pathname;

  // Strictly exclude all API routes (local or external streamNodeUrl), Firebase Auth/Firestore, LRCLIB, and raw audio streams
  if (
    pathname.startsWith('/api/') ||
    pathname.startsWith('/api/music/stream') ||
    pathname.includes('/api/') ||
    href.includes('/api/music/stream') ||
    href.includes('/api/') ||
    href.includes('firestore.googleapis.com') ||
    href.includes('identitytoolkit.googleapis.com') ||
    href.includes('securetoken.googleapis.com') ||
    href.includes('firebase.googleapis.com') ||
    href.includes('googleapis.com') ||
    href.includes('firebaseio.com') ||
    href.includes('lrclib.net') ||
    href.includes('audius.co') ||
    url.hostname.endsWith('googlevideo.com') ||
    href.includes('googlevideo.com') ||
    href.includes('trycloudflare.com') ||
    href.includes('/stream')
  ) {
    return true;
  }

  return false;
}

function fetchWithTimeout(req, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(req, { signal: controller.signal }).finally(() => clearTimeout(timer));
}

async function trimCoverCache(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length <= MAX_COVER_ENTRIES) return;
    const excess = keys.length - MAX_COVER_ENTRIES;
    await Promise.allSettled(keys.slice(0, excess).map((k) => cache.delete(k)));
  } catch {}
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  // Strictly bypass Firebase Hosting reserved paths (/__/auth/handler, /__/auth/iframe)
  if (url.pathname.startsWith('/__/')) return;

  if (shouldBypassCache(req, url)) return;

  const isFontOrigin =
    url.origin === 'https://fonts.googleapis.com' ||
    url.origin === 'https://fonts.gstatic.com';

  const isCoverOrigin =
    url.hostname === 'i.ytimg.com' ||
    url.hostname === 'lh3.googleusercontent.com';

  // 0. External Track Cover Artwork: Stale-While-Revalidate (bounded to 180 entries)
  if (isCoverOrigin) {
    event.respondWith(
      caches.open(COVER_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        const networkPromise = fetch(req)
          .then(async (res) => {
            if (res && (res.status === 200 || res.type === 'opaque')) {
              await cache.put(req, res.clone()).catch(() => {});
              await trimCoverCache(cache);
            }
            return res;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(networkPromise);
          return cached;
        }
        return (await networkPromise) || Response.error();
      })
    );
    return;
  }

  // Ignore any other third-party host (e.g. custom streamNodeUrl / VPS domain) except Google Fonts
  if (url.origin !== self.location.origin && !isFontOrigin) {
    return;
  }

  // 1. HTML Navigation: Network-First with 3500ms Timeout & Offline App Shell Fallback
  if (req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html')) {
    event.respondWith(
      fetchWithTimeout(req, NAV_TIMEOUT_MS)
        .then((res) => {
          if (res && res.status === 200) {
            const copyForRoot = res.clone();
            const copyForReq = res.clone();
            caches
              .open(CACHE_NAME)
              .then((cache) => {
                cache.put(req, copyForReq).catch(() => {});
                if (url.pathname === '/' || url.pathname === '/index.html') {
                  cache.put('/', copyForRoot).catch(() => {});
                }
              })
              .catch(() => {});
          }
          return res;
        })
        .catch(async () => {
          const exact = await caches.match(req, { ignoreSearch: true });
          if (exact) return exact;
          const indexHtml = await caches.match('/index.html');
          if (indexHtml) return indexHtml;
          const rootShell = await caches.match('/');
          return rootShell || Response.error();
        })
    );
    return;
  }

  // 2. Next.js Immutable Chunks & Fonts: Cache-First
  if (url.pathname.startsWith('/_next/static/') || isFontOrigin) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        try {
          const res = await fetch(req);
          if (res && res.status === 200) {
            cache.put(req, res.clone()).catch(() => {});
          }
          return res;
        } catch {
          return Response.error();
        }
      })
    );
    return;
  }

  // 3. Manifest, Icons & Root Shell Static Assets: Stale-While-Revalidate
  if (
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/manifest.json' ||
    url.pathname === '/favicon.ico' ||
    url.pathname.endsWith('.svg')
  ) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        const networkPromise = fetch(req)
          .then((res) => {
            if (res && res.status === 200) {
              cache.put(req, res.clone()).catch(() => {});
            }
            return res;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(networkPromise);
          return cached;
        }
        return (await networkPromise) || Response.error();
      })
    );
  }
});
