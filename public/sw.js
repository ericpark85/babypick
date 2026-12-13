// BabyPick service worker: app shell offline, network-first for pages, never caches the API.
const V = 'bp-v12';
const SHELL = ['/app/', '/app/app.css', '/assets/base.css', '/icon.svg', '/manifest.webmanifest',
  '/app/js/theme.js', '/app/js/main.js', '/app/js/core.js', '/app/js/today.js', '/app/js/chat.js', '/app/js/calendar.js', '/app/js/local.js', '/app/js/market.js', '/app/js/health.js', '/app/js/more.js', '/app/js/info.js', '/app/js/journal.js', '/app/bebe.svg'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(V).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/') || u.pathname.startsWith('/sso/') || u.pathname.startsWith('/admin')) return;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok && (SHELL.includes(u.pathname) || u.pathname.startsWith('/app/'))) { const cp = r.clone(); caches.open(V).then((c) => c.put(e.request, cp)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((m) => m || (e.request.mode === 'navigate' ? caches.match('/app/') : Response.error()))));
});
