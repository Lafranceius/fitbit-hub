// Network first for everything; the cache is only a fallback so the app shell opens offline.
// API responses are never cached (health data stays on the server).
const CACHE = 'fitbit-hub-v12';
const SHELL = ['/', '/app.css', '/js/app.js', '/js/charts.js', '/js/run.js', '/js/tracker.js', '/js/voice.js', '/js/live.js', '/js/heart.js', '/js/strength.js', '/js/coach.js', '/js/band.js', '/js/icons.js', '/js/engine.js', '/js/native.js', '/js/alarms.js', '/js/wake.js', '/js/pocket.js', '/js/progress.js', '/js/setup.js', '/manifest.webmanifest', '/icons/icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/oauth/') || url.pathname.startsWith('/cdn-cgi/')) return;
  const isPage = e.request.mode === 'navigate';
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        // Cloudflare Access login redirects are not ours to cache.
        if (res.ok && res.type === 'basic' && !res.redirected) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(isPage ? '/' : e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(isPage ? '/' : e.request).then((r) => r || Response.error())),
  );
});
