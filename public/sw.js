// ECHOLITH: Progressive Web App & Mobile WebView Service Worker
// Production App Shell, Guaranteed First-Visit Chunk Caching, Offline Launch & Cover SWR
const CACHE_NAME = 'monolith-shell-v18';
const COVER_CACHE_NAME = 'monolith-covers-v10';
const MAX_COVER_ENTRIES = 180;
const NAV_TIMEOUT_MS = 4500;
const CACHED_NAV_TIMEOUT_MS = 1400;

const CORE_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
];

const STATIC_EXT_RE = /\.(?:js|mjs|css|png|jpe?g|webp|svg|woff2?|ttf|ico|json)$/i;

const OFFLINE_FALLBACK_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
<meta name="theme-color" content="#09090d" />
<title>ECHOLITH - Offline</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:#09090d;color:#f4f4f6;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
  .card{width:100%;max-width:360px;padding:24px;border-radius:16px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.12);text-align:center}
  h1{margin:0 0 8px;font-size:18px;letter-spacing:.14em}
  p{margin:0 0 18px;font-size:13px;line-height:1.5;color:rgba(255,255,255,.65)}
  button{width:100%;padding:12px 16px;border:0;border-radius:10px;background:#ffffff;color:#09090d;font-weight:700;font-size:13px;cursor:pointer}
</style>
</head>
<body>
  <div class="card">
    <h1>ECHOLITH</h1>
    <p>No internet connection. Open once online so offline shell assets finish syncing, then retry.</p>
    <button type="button" onclick="location.reload()">Retry</button>
  </div>
</body>
</html>`;

/**
 * Extract same-origin Next.js static assets (<script src> / <link href>) from cached HTML
 * so even the very first online visit populates all JS/CSS/font chunks for offline launch.
 */
async function warmShellAssetsFromHtml(cache, htmlText) {
  if (!htmlText || typeof htmlText !== 'string') return;
  const assetUrls = new Set();
  const attrRe = /["'](\/_next\/static\/[^"'\\#?]+(?:\?[^"'\\#]*)?|\/icons\/[^"'\\#?]+|\/manifest\.json)["']/gi;
  let match;
  while ((match = attrRe.exec(htmlText)) !== null) {
    if (match[1] && STATIC_EXT_RE.test(match[1].split('?')[0])) {
      assetUrls.add(match[1]);
      if (assetUrls.size >= 80) break;
    }
  }
  if (assetUrls.size === 0) return;

  await Promise.allSettled(
    Array.from(assetUrls).map(async (assetPath) => {
      try {
        const existing = await cache.match(assetPath);
        if (existing) return;
        const res = await fetch(assetPath, { credentials: 'same-origin' });
        if (res && res.ok) {
          await cache.put(assetPath, res);
        }
      } catch {}
    })
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(async (cache) => {
        let rootHtmlText = '';
        await Promise.allSettled(
          CORE_ASSETS.map(async (asset) => {
            try {
              const res = await fetch(asset, { cache: 'no-cache' });
              if (res && res.ok) {
                if ((asset === '/' || asset === '/index.html') && !rootHtmlText) {
                  try {
                    rootHtmlText = await res.clone().text();
                  } catch {}
                }
                await cache.put(asset, res);
              }
            } catch {}
          })
        );
        if (rootHtmlText) {
          await warmShellAssetsFromHtml(cache, rootHtmlText);
        }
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

  // Never intercept byte-range media requests or update-check probes
  if (req.headers.has('range')) return true;
  if (url.searchParams.has('_uc')) return true;

  const href = url.href;
  const pathname = url.pathname;

  // Strictly exclude all API routes (local or external streamNodeUrl), Firebase Auth/Firestore, LRCLIB, and raw audio streams
  if (
    pathname === '/robots.txt' ||
    pathname === '/sitemap.xml' ||
    pathname === '/llms.txt' ||
    pathname.startsWith('/api/') ||
    pathname.startsWith('/api/music/stream') ||
    pathname.startsWith('/api/music/sc-hls') ||
    pathname.includes('/api/') ||
    href.includes('/api/music/stream') ||
    href.includes('/api/music/sc-hls') ||
    href.includes('/api/') ||
    href.includes('firestore.googleapis.com') ||
    href.includes('identitytoolkit.googleapis.com') ||
    href.includes('securetoken.googleapis.com') ||
    href.includes('firebase.googleapis.com') ||
    (href.includes('googleapis.com') && url.hostname !== 'fonts.googleapis.com') ||
    href.includes('firebaseio.com') ||
    href.includes('lrclib.net') ||
    href.includes('audius.co') ||
    url.hostname.endsWith('googlevideo.com') ||
    url.hostname === 'monolith-node.duckdns.org' ||
    url.hostname.endsWith('.duckdns.org') ||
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

function isStaticShellAsset(url) {
  const pathname = url.pathname;
  if (pathname.startsWith('/_next/static/')) return true;
  if (pathname.startsWith('/icons/')) return true;
  if (pathname === '/manifest.json' || pathname === '/favicon.ico') return true;
  return STATIC_EXT_RE.test(pathname);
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

  const isStandaloneStaticRoute = (pathname) =>
    /^\/(?:about|privacy|install)(?:\/(?:index\.html)?)?$/i.test(pathname);

  const isRedirectResponse = (res) =>
    Boolean(res && (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)));

  // 1. HTML Navigation: Fast network race (1.4s when cached shell exists, 4.5s on cold visit)
  // with guaranteed instant cached shell fallback + background cache refresh so iOS PWA never hangs on flaky LTE.
  // Normalize cache key strictly to url.pathname so deep links (/?jam=..., /?track=..., /?invite=...) never pollute cache or overwrite '/'
  if (req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html')) {
    const navCacheKey = url.pathname || '/';
    const standaloneRoute = isStandaloneStaticRoute(navCacheKey);
    const canonicalRouteKey = navCacheKey.endsWith('/') ? navCacheKey : `${navCacheKey}/`;
    let networkReq = req;
    try {
      networkReq = new Request(req, {
        cache: 'no-cache',
        redirect: req.mode === 'navigate' ? 'manual' : 'follow',
      });
    } catch {
      networkReq = req;
    }

    const persistFreshNavResponse = (res) => {
      if (!res || res.status !== 200 || res.redirected) return;
      const copyForPath = res.clone();
      const copyForIndex = navCacheKey === '/' ? res.clone() : null;
      const copyForHtmlScan = res.clone();
      event.waitUntil(
        caches
          .open(CACHE_NAME)
          .then(async (cache) => {
            const puts = [cache.put(navCacheKey, copyForPath)];
            if (copyForIndex) {
              puts.push(cache.put('/index.html', copyForIndex));
            }
            await Promise.allSettled(puts);
            try {
              const htmlText = await copyForHtmlScan.text();
              await warmShellAssetsFromHtml(cache, htmlText);
            } catch {}
          })
          .catch(() => {})
      );
    };

    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        // Dedicated static pages (/about/, /privacy/, /install/) must never silently fall back to the root player '/'
        const cachedShell = standaloneRoute
          ? await cache.match(navCacheKey)
          : (await cache.match(navCacheKey)) ||
            (await cache.match('/')) ||
            (await cache.match('/index.html')) ||
            (await caches.match('/')) ||
            (await caches.match('/index.html'));

        if (cachedShell) {
          // Race network briefly (1.4s) so fresh deploys load fast on Wi-Fi, while slow LTE opens immediately from cache
          const networkPromise = fetch(networkReq)
            .then((res) => {
              if (isRedirectResponse(res)) {
                return res;
              }
              if (res && res.status === 200) {
                persistFreshNavResponse(res);
                return res;
              }
              return null;
            })
            .catch(() => null);

          let timerId = null;
          const timeoutPromise = new Promise((resolve) => {
            timerId = setTimeout(() => resolve(null), CACHED_NAV_TIMEOUT_MS);
          });

          const winner = await Promise.race([networkPromise, timeoutPromise]);
          if (timerId !== null) clearTimeout(timerId);
          if (winner) {
            return winner;
          }
          // Let the slower network refresh finish in background to keep shell fresh for next open
          event.waitUntil(networkPromise.catch(() => {}));
          return cachedShell;
        }

        try {
          const res = await fetchWithTimeout(networkReq, NAV_TIMEOUT_MS);
          if (isRedirectResponse(res)) {
            return res;
          }
          persistFreshNavResponse(res);
          return res;
        } catch {
          if (standaloneRoute) {
            const offlineRoute = await cache.match(canonicalRouteKey);
            if (offlineRoute) {
              return offlineRoute;
            }
          }
          return new Response(OFFLINE_FALLBACK_HTML, {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }
      })()
    );
    return;
  }

  // 2. Same-Origin Static Shell Assets & Fonts: Cache-First with background fill
  if (isFontOrigin || (url.origin === self.location.origin && isStaticShellAsset(url))) {
    const isImmutableChunk = url.pathname.startsWith('/_next/static/');
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) {
          // Background refresh for mutable shell assets (manifest, icons, unhashed static files)
          if (!isImmutableChunk && !isFontOrigin) {
            event.waitUntil(
              fetch(req)
                .then((res) => {
                  if (res && (res.status === 200 || res.type === 'opaque')) {
                    return cache.put(req, res.clone());
                  }
                })
                .catch(() => {})
            );
          }
          return cached;
        }

        try {
          const res = await fetch(req);
          if (res && (res.status === 200 || res.type === 'opaque')) {
            event.waitUntil(cache.put(req, res.clone()).catch(() => {}));
          }
          return res;
        } catch {
          const loose = await cache.match(req, { ignoreSearch: true });
          return loose || Response.error();
        }
      })
    );
  }
});
