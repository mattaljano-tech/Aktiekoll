/* Aktiekollen service worker: appens skal fungerar offline, kursdata hämtas alltid färskt */
const CACHE = 'aktiekollen-v20';
const SHELL = ['./', 'index.html', 'app.js', 'analys.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];
const API = /^\/(search|chart|market|news|sync|test|run)\b/;
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || API.test(u.pathname)) return; // data går direkt till nätet
  e.respondWith(fetch(e.request).then(r => { const cp = r.clone(); caches.open(CACHE).then(c => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request)));
});

/* Pushnotiser från Workern */
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { title: 'Aktiekollen', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Aktiekollen', {
    body: d.body || '',
    icon: 'icons/icon-192.png',
    badge: 'icons/badge-96.png',
    tag: (d.tag || 'aktiekollen') + '-' + Date.now(),
    data: { url: d.url || './' },
    requireInteraction: (d.prio || 3) >= 5,
    vibrate: (d.prio || 3) >= 4 ? [200, 100, 200] : undefined,
    silent: (d.prio || 3) <= 2
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data && e.notification.data.url || './', self.location.origin).href;
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) if (c.url.startsWith(self.location.origin) && 'focus' in c) { c.navigate(url).catch(() => { }); return c.focus(); }
    return clients.openWindow(url);
  }));
});
