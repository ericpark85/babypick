// BabyPick service worker: app shell offline, network-first for pages, never caches the API.
const V = 'bp-v41';
const SHELL = ['/app/', '/app/app.css', '/assets/base.css', '/icon.svg', '/icon-192.png', '/apple-touch-icon.png', '/assets/install.js', '/manifest.webmanifest',
  '/app/js/theme.js', '/app/js/main.js', '/app/js/core.js', '/app/js/today.js', '/app/js/chat.js', '/app/js/calendar.js', '/app/js/local.js', '/app/js/market.js', '/app/js/health.js', '/app/js/more.js', '/app/js/info.js', '/app/js/journal.js', '/app/js/sitter.js', '/app/js/voice.js', '/app/js/babyvoice.js', '/app/js/studio.js', '/app/js/credits.js', '/app/js/reminders.js', '/app/js/notice.js', '/app/js/checklist.js', '/app/js/install.js', '/app/bebe.svg'];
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

// 24시간 알림 (AI 베이비시터): the server sends an empty push to wake us; we ask it what to show.
self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    let n = { title: '베이비픽', body: '새 알림이 있어요.', link: '/app/#notifications', tag: 'bp' };
    try {
      const sub = await self.registration.pushManager.getSubscription();
      const j = sub && sub.toJSON();
      if (j) {
        const r = await fetch('/api/push/pending', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: j.endpoint, auth: j.keys && j.keys.auth }) });
        if (r.ok) n = Object.assign(n, await r.json());
      }
    } catch (err) { /* show the generic one */ }
    await self.registration.showNotification(n.title, { body: n.body, tag: n.tag || 'bp', renotify: true, icon: '/icon-192.png', badge: '/icon-192.png', data: { link: n.link || '/app/' } });
  })());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const link = new URL((e.notification.data && e.notification.data.link) || '/app/', self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins.find((c) => c.url.startsWith(self.location.origin + '/app/'));
    if (w) { await w.focus(); return w.navigate(link).catch(() => {}); }
    return self.clients.openWindow(link);
  })());
});
