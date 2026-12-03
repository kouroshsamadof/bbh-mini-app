/* Offline shell for the home-screen app. Network first, so every push to main shows up on
   the next open; the cache is only used when the phone is offline. API calls (another
   origin) and anything that isn't a GET are left alone. */
'use strict';
const CACHE = 'azizam-shell-v3';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest',
  'css/app.css', 'css/league.css',
  'js/config.js', 'js/icons.js', 'js/app.js', 'js/league.js', 'js/snapshot.json',
  'assets/fonts/vazirmatn-arabic-wght-normal.woff2', 'assets/fonts/vazirmatn-latin-wght-normal.woff2',
  'assets/app-icons/icon-192.png', 'assets/app-icons/logo-96.png',
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => Promise.all(SHELL.map(url => cache.add(url).catch(() => null)))));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('azizam-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      // Page loads go out as-is (some browsers reject re-wrapped navigation requests);
      // files revalidate so a new push shows on the next open.
      const res = await (req.mode === 'navigate' ? fetch(req) : fetch(req, { cache: 'no-cache' }));
      if (res.ok && res.type === 'basic') {
        await cache.delete(req, { ignoreSearch: true });   // drop the old ?v= copy
        await cache.put(req, res.clone());
      }
      return res;
    } catch (err) {
      const hit = await cache.match(req, { ignoreSearch: true })
        || (req.mode === 'navigate' ? await cache.match('index.html') || await cache.match('./') : null);
      if (hit) return hit;
      throw err;
    }
  })());
});
