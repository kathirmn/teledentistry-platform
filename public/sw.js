/* Minimal shell cache. NEVER touches /api, /socket.io, media, or non-GET requests. */
const CACHE = 'td-shell-v1';
const SHELL = ['/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-maskable.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function isCacheable(url, request) {
  if (request.method !== 'GET') return false;
  if (url.origin !== self.location.origin) return false;
  const p = url.pathname;
  if (p.startsWith('/api/') || p.startsWith('/socket.io') || p.startsWith('/room/')) return false;
  if (request.headers.has('range')) return false;
  if (/\.(mp4|webm|mkv|m3u8|ts|mp3|wav|ogg)$/i.test(p)) return false;
  return p.startsWith('/_next/static/') || p.startsWith('/icons/') || p === '/manifest.webmanifest';
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (!isCacheable(url, event.request)) return; // default network handling
  event.respondWith(
    caches.match(event.request).then((hit) => {
      if (hit) return hit;
      return fetch(event.request).then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(event.request, copy));
        }
        return res;
      });
    }),
  );
});
