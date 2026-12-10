/**
 * QUANTIS - Service Worker (v3)
 * - Never caches /api/*, /auth/*, /callback*, /build-info.json, or HTML navigations.
 * - Compares /build-info.json buildId against cached metadata and purges stale caches on mismatch.
 */

const CACHE_NAME = 'quantis-shell-v3';
const META_CACHE = 'quantis-meta-v3';
const META_KEY = '/__quantis_build_info__';
const STATIC_ASSETS = ['/manifest.webmanifest'];

async function purgeAllCaches() {
  const keys = await caches.keys();
  await Promise.all(keys.map((key) => caches.delete(key)));
}

async function fetchLatestBuildInfo() {
  try {
    const resp = await fetch(`/build-info.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!resp.ok) return null;
    const data = await resp.json();
    return data && typeof data.buildId === 'string' ? data.buildId : null;
  } catch {
    return null;
  }
}

async function readStoredBuildId() {
  try {
    const cache = await caches.open(META_CACHE);
    const match = await cache.match(META_KEY);
    if (!match) return null;
    const data = await match.json();
    return data && typeof data.buildId === 'string' ? data.buildId : null;
  } catch {
    return null;
  }
}

async function writeStoredBuildId(buildId) {
  try {
    const cache = await caches.open(META_CACHE);
    await cache.put(
      META_KEY,
      new Response(JSON.stringify({ buildId }), {
        headers: { 'Content-Type': 'application/json' },
      })
    );
  } catch {
    // Ignore cache write errors
  }
}

async function notifyClientsBuildUpdated(buildId) {
  try {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
      client.postMessage({ type: 'QUANTIS_BUILD_UPDATED', buildId });
    }
  } catch {
    // Ignore postMessage failures
  }
}

async function checkBuildVersionAndSync() {
  const latestBuildId = await fetchLatestBuildInfo();
  if (!latestBuildId) return;
  const storedBuildId = await readStoredBuildId();
  if (storedBuildId && storedBuildId !== latestBuildId) {
    await purgeAllCaches();
    await writeStoredBuildId(latestBuildId);
    await self.skipWaiting();
    await self.clients.claim();
    await notifyClientsBuildUpdated(latestBuildId);
    return;
  }
  if (!storedBuildId) {
    await writeStoredBuildId(latestBuildId);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const latestBuildId = await fetchLatestBuildInfo();
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll(STATIC_ASSETS).catch(() => {});
      if (latestBuildId) {
        await writeStoredBuildId(latestBuildId);
      }
    })()
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== META_CACHE)
          .map((key) => caches.delete(key))
      );
      await checkBuildVersionAndSync();
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Strictly bypass Service Worker caching for API, auth, OAuth, callbacks, sw.js, build-info, and HTML navigations
  const isHtmlNavigation =
    event.request.mode === 'navigate' ||
    Boolean(event.request.headers.get('accept')?.includes('text/html'));

  if (
    event.request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api') ||
    url.pathname.startsWith('/auth') ||
    url.pathname.startsWith('/callback') ||
    url.pathname.includes('/callback') ||
    url.pathname === '/sw.js' ||
    url.pathname === '/build-info.json' ||
    url.searchParams.has('oauth') ||
    url.search.includes('oauth=') ||
    url.searchParams.has('code') ||
    url.searchParams.has('state')
  ) {
    return;
  }

  if (isHtmlNavigation) {
    event.waitUntil(checkBuildVersionAndSync());
    return;
  }

  // Hashed static assets under /assets/* only
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(event.request).then((cachedResponse) => {
        if (cachedResponse) {
          return cachedResponse;
        }
        return fetch(event.request).then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {});
          }
          return res;
        });
      })
    );
  }
});
