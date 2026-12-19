// Makes the app work offline. It asks the network first, so a changed words.csv
// shows up on the next visit, and falls back to the saved copy when offline or slow.

// All projects of one GitHub account share an origin, so only touch caches with this prefix.
const PREFIX = 'wortschatz-';
const CACHE = PREFIX + 'v2';
const FILES = [
  './', 'index.html', 'app.css', 'app.js', 'core.js', 'words.csv', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const { request } = e;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  e.respondWith(answer(request, e));
});

async function answer(request, event) {
  const cache = await caches.open(CACHE);
  const saved = await cache.match(request, { ignoreSearch: true });
  const fresh = fetch(request.url, { cache: 'no-cache' }).then(async r => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    await cache.put(request.url, r.clone());
    return r;
  });
  if (!saved) return fresh;
  event.waitUntil(fresh.catch(() => {}));
  const slow = new Promise(done => setTimeout(done, 3000, saved));
  return Promise.race([fresh, slow]).catch(() => saved);
}
