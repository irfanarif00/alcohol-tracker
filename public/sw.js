const CACHE_NAME = 'alcohol-tracker-v1';

const APP_SHELL_FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon.svg',
  './apple-touch-icon.png',
  './pwa-192x192.png',
  './pwa-512x512.png',
  './pwa-maskable-512x512.png',
];

const scopedUrl = (path) => new URL(path, self.registration.scope).href;

const extractLocalAssetsFromHtml = (html) => {
  const urls = new Set();
  const scriptRegex = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
  const linkRegex = /<link\b[^>]*>/gi;
  const relRegex = /\brel=["'][^"']*\bstylesheet\b[^"']*["']/i;
  const hrefRegex = /\bhref=["']([^"']+)["']/i;

  let match;
  while ((match = scriptRegex.exec(html)) !== null) {
    try {
      const resolved = new URL(match[1], self.registration.scope);
      if (resolved.origin === self.location.origin) {
        urls.add(resolved.href);
      }
    } catch {
      // Ignore malformed URLs
    }
  }

  while ((match = linkRegex.exec(html)) !== null) {
    const tag = match[0];
    if (!relRegex.test(tag)) continue;
    const hrefMatch = hrefRegex.exec(tag);
    if (!hrefMatch) continue;
    try {
      const resolved = new URL(hrefMatch[1], self.registration.scope);
      if (resolved.origin === self.location.origin) {
        urls.add(resolved.href);
      }
    } catch {
      // Ignore malformed URLs
    }
  }

  return Array.from(urls);
};

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const shellUrls = APP_SHELL_FILES.map(scopedUrl);
      await cache.addAll(shellUrls);

      try {
        const indexResponse = await fetch(scopedUrl('./index.html'), { cache: 'no-cache' });
        if (indexResponse.ok) {
          await cache.put(scopedUrl('./index.html'), indexResponse.clone());
          const html = await indexResponse.text();
          const assetUrls = extractLocalAssetsFromHtml(html);
          await Promise.all(
            assetUrls.map((assetUrl) => cache.add(assetUrl).catch(() => {}))
          );
        }
      } catch {
        // Ignore asset discovery failure during install
      }

      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

const isCacheableAsset = (url) => {
  if (url.origin === self.location.origin) {
    return !url.pathname.endsWith('/sw.js');
  }
  return (
    url.hostname === 'fonts.googleapis.com' ||
    url.hostname === 'fonts.gstatic.com'
  );
};

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // Network-first for page navigations, falling back to cached app shell offline
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const networkResponse = await fetch(request);
          if (networkResponse && networkResponse.ok) {
            cache.put(scopedUrl('./index.html'), networkResponse.clone()).catch(() => {});
          }
          return networkResponse;
        } catch {
          return (
            (await cache.match(request)) ||
            (await cache.match(scopedUrl('./index.html'))) ||
            (await cache.match(scopedUrl('./')))
          );
        }
      })()
    );
    return;
  }

  if (!isCacheableAsset(url)) return;

  // Cache-first with background network update (stale-while-revalidate)
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cachedResponse = await cache.match(request);

      const networkFetch = fetch(request)
        .then((networkResponse) => {
          if (networkResponse && (networkResponse.ok || networkResponse.type === 'opaque')) {
            cache.put(request, networkResponse.clone()).catch(() => {});
          }
          return networkResponse;
        });

      if (cachedResponse) {
        event.waitUntil(networkFetch.catch(() => {}));
        return cachedResponse;
      }

      return networkFetch;
    })()
  );
});
