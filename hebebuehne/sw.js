// Hebebühne – App-Hülle offline verfügbar, Kalenderdaten immer live.
const CACHE = 'hebebuehne-v4';
const SHELL = [
  './', 'index.html', 'style.css?v=4', 'app.js?v=4', 'manifest.webmanifest',
  'img/icon-192.png', 'img/admin.png', '../halle/icon-192.png?v=3', 'img/patrick.jpg', 'img/jannik.jpg', 'img/justin.jpg', 'img/max.jpg',
  '/fonts/fonts.css',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('hebebuehne-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Netzwerk zuerst, bei Funkloch aus dem Cache. Supabase-Anfragen werden nicht angefasst.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request).then(r => r || caches.match('index.html')))
  );
});
