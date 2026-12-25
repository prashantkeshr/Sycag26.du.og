import { hub, xfer, chat, clip, settings, spaces, bus, apply, bootSpaces, known, pwa } from './app.js';
import { ls } from './core/util.js';
import { LinkStrip, refreshPalette } from './ui/fields.js';
import { installSprite, icon, esc, h, toast, copyText } from './ui/dom.js';
import { mark } from './ui/marks.js';
import { initSend } from './ui/send.js';
import { openPairDialog, showIncoming, joinWithCode, autoDevices, setLanding } from './ui/dialogs.js';
import { fileLabel } from './ui/convo.js';
import { activityMap } from './ui/uistate.js';
import { saveReceived, saveZip, zippable } from './ui/save.js';
import { sounds } from './ui/sound.js';
import { notify } from './ui/notify.js';
import { formatCode, codeFromLocation, chatFromText } from './core/crypto.js';
import { trust } from './core/trust.js';
import { store } from './store.js';
import { sweepStaleDownloads } from './core/sinks.js';

installSprite();
apply();
matchMedia('(prefers-color-scheme: light)').addEventListener('change', apply);

const ROUTES = [
  { id: 'send', label: 'Send', icon: 'send' },
  { id: 'chat', label: 'Chat', icon: 'message-square' },
  { id: 'devices', label: 'Devices', icon: 'laptop' },
  { id: 'history', label: 'History', icon: 'history' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
];
const views = {};
let current = 'send';
const unread = { chat: 0 };

async function mountView(id) {
  if (views[id]) return views[id];
  const el = document.getElementById(`v-${id}`);
  if (id === 'send') views[id] = initSend();
  else {
    try { views[id] = (await import(`./ui/${id}.js`)).mount(el); }
    catch (e) { console.error(e); el.innerHTML = `<div class="empty" style="margin:auto"><b>This section is not ready yet</b></div>`; views[id] = {}; }
  }
  return views[id];
}

function renderNav() {
  const item = (r, cls) => {
    const badge = r.id === 'chat' && unread.chat ? `<span class="count">${unread.chat > 9 ? '9+' : unread.chat}</span>` : '';
    return `<a class="${cls}" href="#/${r.id}" ${r.id === current ? 'aria-current="page"' : ''} title="${r.label}" aria-label="${r.label}">${icon(r.icon, cls === 'tab' ? '' : 'l')}${cls === 'tab' ? `<span>${r.label}</span>` : ''}${badge}</a>`;
  };
  document.getElementById('railNav').innerHTML = ROUTES.slice(0, 4).map(r => item(r, 'rail-btn')).join('');
  document.getElementById('railFoot').innerHTML = item(ROUTES[4], 'rail-btn');
  document.getElementById('tabbar').innerHTML = ROUTES.map(r => item(r, 'tab')).join('');
}

async function route() {
  const hash = location.hash || '#/send';
  const join = /^#\/join\/([A-Za-z0-9-]+)/.exec(hash);
  if (join) { handleJoin(); return; }
  const id = ROUTES.find(r => hash.startsWith(`#/${r.id}`))?.id || 'send';
  current = id;
  for (const r of ROUTES) document.getElementById(`v-${r.id}`).hidden = r.id !== id;
  renderNav();
  const v = await mountView(id);
  v.show?.(hash.split('/')[2]);
}

async function handleJoin() {
  const code = codeFromLocation(), target = chatFromText(location.hash);
  history.replaceState(null, '', location.pathname + location.search + '#/send');
  route();                                              // the dashboard comes up now; joining happens behind it
  if (!code) { toast('That link has an invalid code', { ico: 'circle-alert' }); return; }
  bus.emit('joining', code);
  await ready;                                          // identity and saved spaces first, so the link is not lost on a slow phone
  setLanding(target);
  await joinWithCode(code);
}

// ── Top bar ──
function renderTop() {
  const connected = hub.peerList.filter(p => hub.linkTo(p.id)?.state === 'connected').length;
  const sp = spaces.invite;
  const brokers = [...hub.rooms.values()].reduce((m, r) => Math.max(m, r.sig.connected), 0);
  const state = !brokers ? 'Reaching network…' : connected ? `${connected} linked` : 'Waiting for a device';
  const chip = document.getElementById('roomChip');
  chip.innerHTML = `<span class="dot ${connected ? 'on' : brokers ? 'warn' : ''}"></span><span class="code">${sp ? formatCode(sp.code) : '—'}</span><span class="state">${state}</span>`;
  const me = document.getElementById('topActions');
  me.innerHTML = '';
  me.append(
    h('button.iconbtn', { 'aria-label': 'Toggle light and dark', onclick: toggleTheme, html: icon(document.documentElement.dataset.theme === 'daylight' ? 'moon' : 'sun') }),
    h('a.me-chip', { href: '#/settings', 'aria-label': 'Your device', html: `${mark(hub.me.id, hub.me.kind, 32)}<span>${esc(hub.me.name)}</span>` }),
  );
}
function toggleTheme() {
  const light = document.documentElement.dataset.theme === 'daylight';
  settings.set('theme', light ? 'midnight' : 'daylight');
  renderTop();
}
document.getElementById('roomChip').addEventListener('click', openPairDialog);

// ── Transfers: incoming prompts, history, notifications ──
const strip = new LinkStrip(document.getElementById('strip'));
function paintStrip() {
  strip.set(hub.peerList.map(p => ({ id: p.id, state: hub.linkTo(p.id)?.state || 'connecting' })), activityMap());
}

function attention(title, body, hash) {
  if (document.hidden) { notify(title, { body, tag: 'dhurta', data: { hash: hash || '' }, vibrate: [120, 60, 120] }); document.title = `• ${title}`; }
}
// A device that stays "connecting" usually means the network blocks direct connections. Say so, and offer the connection check.
const tryingSince = new Map(), hinted = new Map();
setInterval(() => {
  const now = Date.now();
  for (const p of hub.peerList) {
    if (hub.linkTo(p.id)?.state === 'connected') { tryingSince.delete(p.id); continue; }
    if (!tryingSince.has(p.id)) { tryingSince.set(p.id, now); continue; }
    if (now - tryingSince.get(p.id) < 15000 || now - (hinted.get(p.id) || 0) < 120000 || document.hidden) continue;
    if (!location.hash || /^#\/send/.test(location.hash)) continue;       // on the dashboard the Activity panel already says this, so keep the top clean
    hinted.set(p.id, now);
    const android = /Android/i.test(navigator.userAgent);
    toast(android ? `Still connecting to ${nameOfPeer(p.id)}. On Android this is usually the Nearby devices permission.` : `Still connecting to ${nameOfPeer(p.id)}. The network may be blocking a direct connection.`,
      { ico: 'wifi-off', ms: 20000, action: android ? { label: 'Allow it', fn: () => import('./ui/netcheck.js').then(m => m.openNearbyGuide()) } : { label: 'Check connection', fn: () => import('./ui/netcheck.js').then(m => m.openConnectionCheck()) } });
  }
  for (const id of [...tryingSince.keys()]) if (!hub.peers.has(id)) { tryingSince.delete(id); hinted.delete(id); }
}, 3000);

addEventListener('focus', () => { document.title = 'Dhurta Sync'; });
// What the user chose on a system notification (see sw.js notificationclick).
navigator.serviceWorker?.addEventListener('message', async e => {
  if (e.data?.t !== 'notification') return;
  const { action, data } = e.data;
  const { calls } = await import('./app.js');
  if (action === 'answer') calls.accept();
  else if (action === 'decline') calls.decline();
  else if (action === 'end') calls.end('hangup');
  else if (data?.hash) location.hash = data.hash;
});
bus.on('attention', t => attention(t));

const viewingChat = id => chat.viewing(id);
const nameOfPeer = id => hub.peers.get(id)?.name || known.map[id]?.name || 'A device';
const openChat = id => { location.hash = `#/chat/${id}`; };

xfer.on('incoming', rec => {
  const mode = settings.get('autoAccept');
  const paired = trust.isTrusted(rec.peer, hub.linkTo(rec.peer));
  const inChat = viewingChat(rec.peer);
  if (!inChat) { chat.unread.set(rec.peer, (chat.unread.get(rec.peer) || 0) + 1); chat.emit('unread'); }
  attention('Incoming files', `${nameOfPeer(rec.peer)} wants to send ${rec.files.length} file(s)`);
  if (mode === 'always' || (mode === 'paired' && paired) || (paired && autoDevices.has(rec.peer))) {
    xfer.accept(rec.x);
    if (!inChat) toast(`${nameOfPeer(rec.peer)} is sending ${fileLabel(rec.files)}`, { ico: 'arrow-down', action: { label: 'Open', fn: () => openChat(rec.peer) } });
    return;
  }
  sounds.incoming();
  if (!inChat) showIncoming(rec);            // inside the chat the Download button is already there
});

// A message from anywhere (text, clipboard, a text sent as a transfer) alerts you and links to the chat.
chat.on('message', m => {
  if (m.dir !== 'in' || m.kind === 'call' || viewingChat(m.peer)) return;
  if (chat.isMuted(m.peer)) return;
  sounds.message();
  attention(`Message from ${nameOfPeer(m.peer)}`, m.text.slice(0, 80), `#/chat/${m.peer}`);
  toast(`${nameOfPeer(m.peer)}: ${m.text.slice(0, 70)}`, { ico: 'message-square', ms: 6000, action: { label: 'Open', fn: () => openChat(m.peer) } });
});
// A device we trust now presents a different identity: someone else may be using its name.
hub.on('link:verified', id => {
  if (trust.check(id, hub.linkTo(id)) !== 'changed') return;
  const name = trust.entry(id)?.name || 'A trusted device';
  toast(`${name} has a new identity. Check it before sending anything.`, { ico: 'circle-alert', ms: 9000, action: { label: 'Review', fn: () => import('./ui/dialogs.js').then(m => m.openPeerSheet(id, { info: () => ({}) })) } });
});
xfer.on('done', rec => {
  sounds.done();
  if (rec.dir === 'in' && settings.get('autoSave')) (settings.get('zipMulti') && zippable(rec) ? saveZip(rec) : saveReceived(rec));
  else if (rec.dir === 'in') toast(`Received ${rec.files.length > 1 ? rec.files.length + ' files' : rec.files[0].name}`, { ico: 'download' });
});
xfer.on('update', rec => {
  paintStrip();
  if (rec.status === 'active' && !rec.path && !rec._pathAsked) {       // note which route this transfer takes
    rec._pathAsked = true;
    hub.linkTo(rec.peer)?.connectionKind?.().then(k => { rec.path = k; });
  }
  if (!['done', 'failed', 'cancelled', 'declined'].includes(rec.status) || rec._stored) return;
  rec._stored = true;
  const secs = rec.startedAt && rec.endedAt ? (rec.endedAt - rec.startedAt) / 1000 : 0;
  store.put('history', {
    avg: rec.status === 'done' && secs > 0.5 ? rec.total / secs : null, peak: rec.peak || null, path: rec.path || null, secs: Math.round(secs),
    id: rec.x, at: rec.endedAt || Date.now(), dir: rec.dir, peer: rec.peer, peerName: hub.peers.get(rec.peer)?.name || 'Device',
    status: rec.status, error: rec.error, total: rec.total,
    files: rec.files.map(f => ({ name: f.name, size: f.size, type: f.type })),
  });
  if (rec.status === 'failed') sounds.error();
});

// A space that has connected to someone is kept so the devices find each other again.
hub.on('link:state', (id, s) => {
  if (s !== 'connected') return;
  const first = [...(hub.peers.get(id)?.rooms || [])].some(code => { const s = spaces.find(code); return s && !s.paired; });
  for (const code of hub.peers.get(id)?.rooms || []) spaces.markPaired(code);
  toast(first ? `${hub.peers.get(id)?.name || 'Device'} connected and remembered. It will reconnect on its own next time.` : `${hub.peers.get(id)?.name || 'Device'} connected`, { ico: 'link', ms: first ? 6000 : undefined });
});
for (const e of ['peer:add', 'peer:update', 'peer:remove', 'link:state', 'room:status']) hub.on(e, () => { renderTop(); paintStrip(); });
bus.on('spaces', renderTop);
chat.on('unread', () => { unread.chat = chat.totalUnread; renderNav(); });
settings.on('change', () => { refreshPalette(); renderTop(); });

// Keep the screen awake while bytes are moving.
let wake = null;
setInterval(async () => {
  const busy = xfer.active().some(r => r.status === 'active');
  try {
    if (busy && !wake && navigator.wakeLock) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); }
    else if (!busy && wake) { await wake.release(); wake = null; }
  } catch { /* wake lock denied */ }
}, 2000);

addEventListener('hashchange', route);
// The dashboard appears straight away. Making the device certificate and deriving the space keys is slow on a phone,
// so it runs behind the screen instead of in front of it.
var ready = (async () => { await hub.initIdentity(); await bootSpaces(); })();
(async () => {
  renderTop(); paintStrip();
  route();
  sweepStaleDownloads().catch(() => {});
  await ready;
  renderTop();
  if (!codeFromLocation()) setTimeout(() => import('./ui/tour.js').then(m => m.maybeTour(Object.keys(known.map).length > 0 || spaces.list.some(s => s.paired))), 1500);       // first visit only
})();

import('./ui/call.js').then(m => m.initCalls());

// Clipboard sync notices.
clip.on('received', ({ peer, text, applied }) => {
  const who = hub.peers.get(peer)?.name || 'another device';
  if (applied) toast(`Clipboard updated from ${who}`, { ico: 'clipboard-check' });
  else toast(`${who} copied some text`, { ico: 'clipboard', ms: 8000, action: { label: 'Copy', fn: () => copyText(text) } });
});
let warnedClip = false;
clip.on('blocked', () => { if (!warnedClip) { warnedClip = true; toast('Allow clipboard access in your browser to keep your clipboard in sync.', { ico: 'clipboard', ms: 6000 }); } });

// A join link opened while the installed app is already running arrives here instead of reloading the page
// (manifest launch_handler focus-existing). Without this the code in the link would be silently dropped.
if ('launchQueue' in window) {
  launchQueue.setConsumer(async params => {
    for (const url of params.targetURLs || []) {
      try {
        const u = new URL(url);
        const m = /#\/join\/([A-Za-z0-9-]+(?:\/chat\/[A-Za-z0-9_-]+)?)/.exec(u.hash);
        if (m) { location.hash = `#/join/${m[1]}`; return; }
        if (u.searchParams.has('share')) { location.href = url; return; }
      } catch { /* not a URL we understand */ }
    }
  });
}

// Opened from the system share sheet (see manifest share_target and sw.js).
if (new URLSearchParams(location.search).has('share')) {
  const u = new URL(location.href); u.searchParams.delete('share');
  history.replaceState(null, '', u.pathname + u.search + u.hash);
  import('./ui/share.js').then(m => m.handleShareLaunch());
}

// Offline shell and share target. Skipped on localhost unless ?sw is in the URL, so development edits are not masked by a cache.
if ('serviceWorker' in navigator && (!['localhost', '127.0.0.1'].includes(location.hostname) || location.search.includes('sw'))) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').then(reg => {
    addEventListener('focus', () => reg.update().catch(() => {}));                // look for a new version whenever the app comes back to the front
  }).catch(() => {});
  // A new version has taken over from the old one: say so, because the screen the person is looking at is still the old code.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;
    toast('A new version of Dhurta Sync is ready.', { ico: 'refresh-cw', ms: 60000, action: { label: 'Reload', fn: () => location.reload() } });
  });
}

// After the first connection, offer to install the app once, if the browser allows it.
hub.on('link:state', (id, s) => {
  if (s !== 'connected' || ls.get('installNudged') || pwa.installed || !pwa.deferred) return;
  ls.set('installNudged', 1);
  setTimeout(() => toast('Install Dhurta Sync for one-tap access and calls in the background.', { ico: 'download', ms: 12000, action: { label: 'Install', fn: () => pwa.deferred?.prompt() } }), 4000);
});
