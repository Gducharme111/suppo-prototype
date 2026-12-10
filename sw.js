// Suppo service worker: works offline with the last data seen, always tries fresh data first.
const CACHE = 'suppo-v1';
const SHELL = ['./', 'index.html', 'manifest.webmanifest', 'favicon.svg', 'favicon-512.png', 'data/stores.json', 'data/brands.json'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {})); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== CACHE).map(x => caches.delete(x))))); self.clients.claim(); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const photo = u.origin === location.origin && u.pathname.includes('/assets/stores/');          // store photos: named by content, never change
  const fresh = !photo && (u.origin === location.origin || u.hostname === 'raw.githubusercontent.com'); // app + data: network first
  const lib = photo || /unpkg\.com|fonts\.(googleapis|gstatic)\.com/.test(u.hostname);           // libraries, fonts, photos: cache first
  if (!fresh && !lib) return;                                                                     // map tiles, store sites: browser default
  e.respondWith(fresh
    ? fetch(e.request).then(r => { if (r.ok) caches.open(CACHE).then(c => c.put(e.request, r.clone())); return r; }).catch(() => caches.match(e.request))
    : caches.match(e.request).then(m => m || fetch(e.request).then(r => { if (r.ok) caches.open(CACHE).then(c => c.put(e.request, r.clone())); return r; })));
});
