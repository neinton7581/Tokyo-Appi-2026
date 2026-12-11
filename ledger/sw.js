// VERSION 由 build 填入：完整版是 full:vXXXX，只記帳版（ledger/）是 ledger:vXXXX，兩版的快取各自分開
const VERSION = 'ledger:v202612110246';
const KIND = VERSION.split(':')[0];
const SHELL = ['./', 'index.html', 'app.js', 'config.js', 'trip.enc.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'fb/firebase-app.js', 'fb/firebase-auth.js', 'fb/firebase-firestore.js', 'fb/firebase-ai.js'];
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL))); });
// 只清掉「自己這一版」的舊快取（以及最早沒有分版本前綴的快取），不動另一個版本的
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION && (k.startsWith(KIND + ':') || !k.includes(':'))).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('message', e => { if (e.data === 'skip') self.skipWaiting(); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (u.origin !== location.origin) return;
  // 完整版的 SW 範圍包含 ledger/，但那是只記帳版自己的地盤，不要接管
  if (KIND !== 'ledger' && u.pathname.startsWith(new URL('ledger/', self.registration.scope).pathname)) return;
  // 頁面本身：用快取的版本（忽略 #k=...），離線也能開
  const req = e.request.mode === 'navigate' ? 'index.html' : e.request;
  e.respondWith(caches.open(VERSION).then(c => c.match(req, { ignoreSearch: true })).then(r => r || fetch(e.request)));
});
