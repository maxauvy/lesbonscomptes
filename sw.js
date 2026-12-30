// Service worker : permet d'ouvrir l'application hors ligne.
// Ne met en cache QUE nos propres fichiers (jamais les appels à Supabase :
// les données sensibles ne passent pas par ce cache).
// Le numéro de version : à augmenter, ici et dans app.js (VERSION), dès qu'un fichier de l'application change.
const CACHE = 'lesbonscomptes-v25';
const SHELL = ['./', 'index.html', 'app.js', 'ledger.js', 'agenda.js', 'releve.js', 'zip.js', 'config.js', 'styles.css', 'releve.css', 'theme.js',
  'vendor/supabase.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/logo.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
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
  // L'application lit ce fichier pour connaître la version en ligne : jamais depuis le cache.
  if (url.pathname.endsWith('/sw.js')) return;
  // no-cache : GitHub Pages laisse les fichiers 10 minutes en cache ; on demande toujours s'ils ont changé.
  e.respondWith(fetch(req, { cache: 'no-cache' }).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req).then((r) => r || caches.match('index.html'))));
});

// -- Notifications. Le message est déjà déchiffré par le navigateur : { title, body, to }.
// iOS coupe l'abonnement d'une application qui reçoit un message sans rien afficher :
// on montre donc toujours quelque chose, même si le contenu est illisible.
self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data?.json() || {}; } catch { /* message illisible */ }
  e.waitUntil(self.registration.showNotification(String(m.title || 'À voir'), {
    body: String(m.body || 'Quelque chose attend votre réponse.'), icon: 'icons/icon-192.png', lang: 'fr', data: { to: String(m.to || 'accueil') },
  }));
});
// Toucher la notification : l'application déjà ouverte passe devant et change d'écran, sinon elle s'ouvre.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const to = e.notification.data?.to || 'accueil';
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).find((c) => c.url.startsWith(self.registration.scope));
    if (open) {
      open.postMessage({ goto: to });
      try { await open.focus(); return; } catch { /* fenêtre qu'on ne peut pas remettre devant : on en ouvre une */ }
    }
    await self.clients.openWindow(`./#voir=${encodeURIComponent(to)}`);
  })());
});
