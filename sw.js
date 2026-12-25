/* Dhurta Sync service worker.
   Pages and scripts are fetched network-first so a new release is picked up immediately;
   the cache is only the offline fallback. Signalling and WebRTC traffic never pass through here. */
const CACHE = 'dhurta-v45';
const SHELL = [
  './',
  './index.html',
  './manifest.json',
  './assets/logo.png',
  './assets/icon-192.png',
  './assets/icon-144.png',
  './assets/icon-512.png',
  './assets/icon-maskable-192.png',
  './assets/favicon.svg',
  './assets/favicon.ico',
  './assets/apple-touch-icon.png',
  './css/app.css',
  './css/base.css',
  './css/tokens.css',
  './js/app.js',
  './js/main.js',
  './js/store.js',
  './js/core/calls.js',
  './js/core/chat.js',
  './js/core/cert.js',
  './js/core/clipboard.js',
  './js/core/crypto.js',
  './js/core/hub.js',
  './js/core/linkpreview.js',
  './js/core/opfs-worker.js',
  './js/core/qrpair.js',
  './js/core/peer.js',
  './js/core/share.js',
  './js/core/trust.js',
  './js/core/signaling.js',
  './js/core/sinks.js',
  './js/core/transfer.js',
  './js/core/util.js',
  './js/core/zip.js',
  './js/ui/call.js',
  './js/ui/chat.js',
  './js/ui/convo.js',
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
  './js/ui/share.js',
  './js/ui/qrpair.js',
  './js/ui/sound.js',
  './js/ui/notify.js',
  './js/ui/netcheck.js',
  './js/ui/route.js',
  './js/ui/tour.js',
  './js/ui/chat-theme.js',
  './js/ui/emoji.js',
  './js/ui/voice.js',
  './fonts/sora.woff2',
  './fonts/hanken-grotesk.woff2',
  './fonts/jetbrains-mono.woff2',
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

// Receives an OS share (manifest share_target), parks it in a cache for the page, and sends
// the browser into the app. Mirrors js/core/share.js.
async function takeShareRequest(req) {
  try {
    const form = await req.formData();
    await caches.delete('dhurta-share');
    const c = await caches.open('dhurta-share');
    const files = form.getAll('files').filter(f => f && f.name !== undefined);
    const meta = { title: String(form.get('title') || ''), text: String(form.get('text') || ''), url: String(form.get('url') || ''), files: [] };
    for (let i = 0; i < files.length; i++) {
      meta.files.push({ name: files[i].name, type: files[i].type, mtime: files[i].lastModified || 0 });
      await c.put('/__share/file/' + i, new Response(files[i], { headers: { 'content-type': files[i].type || 'application/octet-stream' } }));
    }
    await c.put('/__share/meta', new Response(JSON.stringify(meta), { headers: { 'content-type': 'application/json' } }));
  } catch (err) { /* open the app anyway */ }
  return Response.redirect(new URL('./?share=1', self.registration.scope).href, 303);
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method === 'POST' && new URL(req.url).pathname.endsWith('/share-target')) { e.respondWith(takeShareRequest(req)); return; }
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

// A tap on a notification (or one of its buttons) brings the app forward and tells it what was chosen.
self.addEventListener('notificationclick', e => {
  const n = e.notification, action = e.action || 'open', data = n.data || {};
  n.close();
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = all.find(c => c.url.startsWith(self.registration.scope)) || all[0];
    if (open) { await open.focus?.(); open.postMessage({ t: 'notification', action, data }); return; }
    await self.clients.openWindow(new URL('./' + (data.hash || ''), self.registration.scope).href);
  })());
});
