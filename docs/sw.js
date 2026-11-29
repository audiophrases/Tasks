// Taskflow service worker: lets the installed app open without a connection.
// Network first, so every online visit gets the current version; the cache is only a fallback.
// Only this site's own files are handled. Google and sign-in requests never touch the cache.
const CACHE = 'taskflow-shell-v1';
const SCOPE = new URL(self.registration.scope);
const HOME = new URL('./', SCOPE).href;
const NAVIGATION_TIMEOUT = 4000;

const isHome = url => url.origin === SCOPE.origin && (url.pathname === SCOPE.pathname || url.pathname === SCOPE.pathname + 'index.html');

// Same-origin files the page links to (styles, scripts, icons, manifest), with their ?v= versions.
function shellUrls(html) {
  return [...html.matchAll(/\b(?:href|src)="([^"]+)"/g)]
    .map(match => new URL(match[1].replace(/&amp;/g, '&'), HOME))
    .filter(url => url.origin === SCOPE.origin && url.pathname.startsWith(SCOPE.pathname))
    .map(url => url.href);
}

// Cache the files the current page needs and drop versions it no longer uses.
async function updateShell(cache, html) {
  const keep = new Set(shellUrls(html));
  await Promise.all([...keep].map(async url => {
    if (await cache.match(url)) return;
    try {
      const response = await fetch(url, {cache: 'no-cache'});
      if (response.ok) await cache.put(url, response);
    } catch { /* Fetched again on the next visit. */ }
  }));
  for (const request of await cache.keys()) {
    const url = new URL(request.url);
    if (url.search && !keep.has(url.href)) await cache.delete(request);
  }
}

async function cacheHome(cache, response) {
  await cache.put(HOME, response.clone());
  await updateShell(cache, await response.text());
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const response = await fetch(HOME, {cache: 'no-cache'});
    if (response.ok) await cacheHome(cache, response);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name !== CACHE) await caches.delete(name);
    await self.clients.claim();
  })());
});

const timeout = ms => new Promise(resolve => setTimeout(resolve, ms));

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== SCOPE.origin || !url.pathname.startsWith(SCOPE.pathname)) return;
  const navigation = request.mode === 'navigate';
  const key = navigation && isHome(url) ? HOME : request;

  const network = fetch(request);
  // Save a copy before the page reads the body. This outlives a timed-out navigation below.
  event.waitUntil(network.then(response => {
    if (!response.ok || response.type !== 'basic') return;
    const copy = response.clone();
    return caches.open(CACHE).then(cache => key === HOME ? cacheHome(cache, copy) : cache.put(request, copy));
  }).catch(() => {}));

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // A slow connection falls back to the saved app after a few seconds; the update still lands in the cache.
    const cached = () => cache.match(key, {ignoreSearch: navigation});
    try {
      if (!navigation) return await network;
      const response = await Promise.race([network, timeout(NAVIGATION_TIMEOUT)]);
      if (response) return response;
      return (await cached()) || await network;
    } catch (error) {
      const fallback = (await cached()) || (navigation && await cache.match(HOME));
      if (fallback) return fallback;
      throw error;
    }
  })());
});
