// Keeps the app shell on the phone so it opens instantly and offline.
const CACHE = 'nowness-2026.12.17.13';
const SHELL = ['./', 'index.html', 'styles.css', 'js/main.js', 'js/db.js', 'js/session.js', 'js/sky.js', 'js/templates.js', 'js/vibes.js', 'js/maker.js', 'js/camera.js', 'js/claude.js', 'js/backup/ui.js', 'js/backup/pack.js', 'js/backup/read.js', 'js/backup/restore.js', 'js/backup/format.js', 'js/backup/zip.js', 'js/vendor/anthropic-sdk.js', 'js/version.js',
  'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png'];

self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});
// Network first for our own files (so updates arrive), cache as the fallback.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.endsWith('/version.json')) return; // always ask the network
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    const copy = r.clone();
    caches.open(CACHE).then(c => c.put(e.request, copy));
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
