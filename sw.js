// Service worker : permet d'ouvrir l'application hors ligne.
// Ne met en cache QUE nos propres fichiers (jamais les appels à Supabase :
// les données sensibles ne passent pas par ce cache).
const CACHE = 'lesbonscomptes-v5';
const SHELL = ['./', 'index.html', 'app.js', 'ledger.js', 'releve.js', 'zip.js', 'config.js', 'styles.css', 'releve.css', 'theme.js',
  'vendor/supabase.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/logo.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Réseau d'abord (on reçoit toujours la dernière version), cache en secours.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(fetch(req).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req).then((r) => r || caches.match('index.html'))));
});
