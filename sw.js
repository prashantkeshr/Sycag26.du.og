/* Dhurta Sync service worker.
   Pages and scripts are fetched network-first so a new release is picked up immediately;
   the cache is only the offline fallback. Signalling and WebRTC traffic never pass through here. */
const CACHE = 'dhurta-v12';
const SHELL = [
  './',
  './index.html',
  './manifest.json',
  './assets/logo.png',
  './assets/icon-192.png',
  './css/app.css',
  './css/base.css',
  './css/tokens.css',
  './js/app.js',
  './js/main.js',
  './js/store.js',
  './js/core/chat.js',
  './js/core/crypto.js',
  './js/core/hub.js',
  './js/core/opfs-worker.js',
  './js/core/peer.js',
  './js/core/signaling.js',
  './js/core/sinks.js',
  './js/core/transfer.js',
  './js/core/util.js',
  './js/ui/chat.js',
  './js/ui/devices.js',
  './js/ui/dialogs.js',
  './js/ui/dom.js',
  './js/ui/fields.js',
  './js/ui/history.js',
  './js/ui/icons-data.js',
  './js/ui/marks.js',
  './js/ui/save.js',
  './js/ui/send.js',
  './js/ui/settings.js',
  './js/ui/sound.js',
  './js/ui/uistate.js',
  './vendor/mqtt.min.js',
  './vendor/qrcode.js'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(SHELL.map(u => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;           // fonts and brokers go straight to the network
  if (url.pathname.endsWith('version.json')) return;
  e.respondWith(
    fetch(req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then(r => r || (req.mode === 'navigate' ? caches.match('./index.html') : Response.error())))
  );
});
