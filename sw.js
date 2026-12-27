// Caches the app's own files so it opens instantly, even with no signal.
// Data requests (POSTs to Apps Script) are never touched.
const CACHE = 'goose-shell-v11';
const SHELL = [
  './',
  'index.html',
  'sitter.html',
  'styles.css',
  'config.js',
  'app.js',
  'sitter-check.js',
  'manifest.webmanifest',
  'icons/apple-touch-icon.png',
  'icons/icon-192.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE)
    .then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
    .then(() => self.clients.claim()));
});

// Serve the cached copy right away and refresh it in the background,
// so a published change shows up the next time the app is opened.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;

  const cached = caches.match(request, { ignoreSearch: true });
  const fresh = fetch(request.url, { cache: 'no-cache' }).then(async (response) => {
    if (response.ok) {
      const cache = await caches.open(CACHE);
      await cache.put(request, response.clone());
    }
    return response;
  });

  event.waitUntil(fresh.catch(() => {}));
  event.respondWith(cached.then((hit) => hit || fresh));
});
