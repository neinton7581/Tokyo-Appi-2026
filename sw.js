const VERSION = 'v202612110028';
const SHELL = ['./', 'index.html', 'app.js', 'config.js', 'trip.enc.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'fb/firebase-app.js', 'fb/firebase-auth.js', 'fb/firebase-firestore.js', 'fb/firebase-ai.js'];
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL))); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('message', e => { if (e.data === 'skip') self.skipWaiting(); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (u.origin === location.origin) {
    // 頁面本身：用快取的版本（忽略 #k=...），離線也能開
    const req = e.request.mode === 'navigate' ? 'index.html' : e.request;
    e.respondWith(caches.match(req, { ignoreSearch: true }).then(r => r || fetch(e.request)));
  }
});
