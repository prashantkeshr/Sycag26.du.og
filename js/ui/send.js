import { hub, xfer, spaces, bus, chat, known } from '../app.js';
import { lastByPeer } from './convo.js';
import { formatBytes, formatRate, formatEta } from '../core/util.js';
import { h, icon, esc, ringSvg, fileIcon, timeAgo } from './dom.js';
import { mark } from './marks.js';
import { LinkStage } from './fields.js';
import { buildPair, connectedPeers, openPeerSheet, pathLabel, pickPeer, sendFiles, showIncoming, openPairDialog } from './dialogs.js';
import { info, activityMap, totals } from './uistate.js';
import { saveReceived, saveZip, zippable } from './save.js';
import { routePill, routeLabel } from './route.js';

let stage, nodesEl, pairEl, panelEl, sparkCanvas, speedEl, xferEl, devEl, handleEl, msgSec, msgEl;
const samples = new Array(60).fill(0);

export function xferRow(rec) {
  const peer = hub.peers.get(rec.peer)?.name || 'device';
  const pct = rec.total ? rec.bytes / rec.total : 0;
  const first = rec.files[0];
  const title = rec.files.length > 1 ? `${rec.files.length} files` : first?.name || 'Transfer';
  const out = rec.dir === 'out';
  let sub = '', ico = out ? 'arrow-up' : 'arrow-down', cls = out ? 'out' : 'in', actions = '';
  switch (rec.status) {
    case 'waiting': sub = out ? `Waiting for ${esc(peer)} to accept` : `${esc(peer)} is waiting for you`; break;
    case 'active': sub = `${Math.round(pct * 100)}% · ${formatRate(rec.speed)} · ${formatEta(rec.eta)} left`; break;
    case 'paused': sub = rec.manualPause ? `${Math.round(pct * 100)}% · Paused${rec.pausedBy === 'them' ? ' by ' + esc(peer) : ''}` : `${Math.round(pct * 100)}% · Paused, reconnecting…`; cls += ' paused'; ico = rec.manualPause ? 'pause' : 'refresh-cw'; break;
    case 'done': sub = `${out ? 'Sent to' : 'Received from'} ${esc(peer)} · ${formatBytes(rec.total)}`; cls += ' done'; ico = 'check'; break;
    case 'declined': sub = `${esc(peer)} declined`; cls += ' fail'; ico = 'x'; break;
    case 'cancelled': sub = 'Cancelled'; cls += ' fail'; ico = 'x'; break;
    case 'failed': sub = esc(rec.error || 'Failed'); cls += ' fail'; ico = 'triangle-alert'; break;
  }
  if (rec.status === 'active') actions = `<button class="iconbtn" data-act="pause" data-x="${rec.x}" aria-label="Pause">${icon('pause', 's')}</button>`;
  if (rec.status === 'paused' && rec.manualPause) actions = `<button class="iconbtn" data-act="resume" data-x="${rec.x}" aria-label="Resume">${icon('play', 's')}</button>`;
  if (['waiting', 'active', 'paused'].includes(rec.status)) actions += `<button class="iconbtn" data-act="cancel" data-x="${rec.x}" aria-label="Cancel">${icon('x', 's')}</button>`;
  if (rec.status === 'done' && !out && rec.files.some(f => f.result?.file && !f.saved)) actions = (zippable(rec) ? `<button class="btn sm ghost" data-act="zip" data-x="${rec.x}" title="Save all files as one ZIP">${icon('archive', 's')}ZIP</button>` : '') + `<button class="btn sm" data-act="save" data-x="${rec.x}">${icon('download', 's')}Save</button>`;
  return `<div class="xfer ${cls}"><div class="ring">${ringSvg(rec.status === 'done' ? 1 : pct)}${icon(ico)}</div>
    <div class="title">${esc(title)}</div><div class="row-actions">${actions}</div><div class="sub">${sub}</div></div>`;
}

function renderPanel() {
  const t = totals();
  speedEl.innerHTML = `<b>${formatBytes(t.rate).replace(' ', '</b><span>')}/s</span>`;
  if (handleEl) handleEl.querySelector('.hs').innerHTML = t.active ? `<b>${formatRate(t.rate)}</b> <span class="muted">· ${t.active} active</span>` : `<b>${formatRate(t.rate)}</b> <span class="muted">· No transfers running</span>`;
  const items = [...xfer.items.values()].sort((a, b) => {
    const live = r => (['active', 'waiting', 'paused'].includes(r.status) ? 1 : 0);
    return live(b) - live(a) || b.createdAt - a.createdAt;
  }).slice(0, 8);
  xferEl.innerHTML = items.length ? items.map(xferRow).join('') :
    `<div class="empty">${icon('arrow-up-right')}<span><b>Nothing in flight</b><br>Drop files on a device to send them.</span></div>`;
  const peers = hub.peerList;
  devEl.innerHTML = peers.length ? peers.map(p => {
    const live = hub.linkTo(p.id)?.state === 'connected', i = info(p.id);
    return `<button class="dev-row" data-peer="${p.id}">${mark(p.id, p.kind, 38)}<span class="grow-t"><b>${esc(p.name)}</b><small>${live ? ['Connected', routeLabel(p.id)].filter(Boolean).join(' · ') : 'Connecting…'}</small></span><span class="dot ${live ? 'on' : 'warn'}"></span></button>`;
  }).join('') : `<div class="empty">${icon('satellite-dish')}<span><b>No devices yet</b><br>Scan the code or enter it on another device.</span></div>`;
}

// Recent conversations on the dashboard. Each row is a real link into that chat.
let msgBusy = false;
async function renderMessages() {
  if (msgBusy || !msgEl) return;
  msgBusy = true;
  try {
    const last = await lastByPeer();
    const rows = [...last.entries()].map(([id, e]) => ({ id, e, un: chat.unread.get(id) || 0, p: hub.peers.get(id) || known.map[id] })).filter(r => r.p)
      .sort((a, b) => (b.un > 0) - (a.un > 0) || b.e.at - a.e.at).slice(0, 4);
    msgSec.hidden = !rows.length;
    msgEl.innerHTML = rows.map(r => {
      const live = hub.linkTo(r.id)?.state === 'connected';
      const prev = (r.e.dir === 'out' ? 'You: ' : '') + r.e.text;
      return `<a class="msg-row${r.un ? ' unread' : ''}" href="#/chat/${r.id}">${mark(r.id, r.p.kind, 38)}<span class="grow-t"><b>${esc(r.p.name)}</b><small>${esc(prev)}</small></span><span class="conv-meta"><small>${timeAgo(r.e.at)}</small>${r.un ? `<span class="count">${r.un > 9 ? '9+' : r.un}</span>` : `<span class="dot ${live ? 'on' : ''}"></span>`}</span></a>`;
    }).join('');
  } finally { msgBusy = false; }
}

function drawSpark() {
  const c = sparkCanvas, dpr = Math.min(devicePixelRatio || 1, 2);
  const w = c.clientWidth, hgt = c.clientHeight; if (!w) return;
  if (c.width !== w * dpr) { c.width = w * dpr; c.height = hgt * dpr; }
  const ctx = c.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, hgt);
  const cs = getComputedStyle(document.documentElement), col = cs.getPropertyValue('--accent').trim();
  const max = Math.max(1e6, ...samples);
  ctx.beginPath();
  samples.forEach((v, i) => { const x = (i / (samples.length - 1)) * w, y = hgt - 3 - (v / max) * (hgt - 8); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
  ctx.strokeStyle = col; ctx.lineWidth = 1.8; ctx.lineJoin = 'round'; ctx.stroke();
  ctx.lineTo(w, hgt); ctx.lineTo(0, hgt); ctx.closePath();
  const g = ctx.createLinearGradient(0, 0, 0, hgt); g.addColorStop(0, col + '44'); g.addColorStop(1, col + '00');
  ctx.fillStyle = g; ctx.fill();
}

function renderNodes() {
  const peers = hub.peerList;
  const seen = new Set();
  for (const p of peers) {
    seen.add(p.id);
    const live = hub.linkTo(p.id)?.state === 'connected', i = info(p.id);
    let el = nodesEl.querySelector(`[data-id="${p.id}"]`);
    if (!el) {
      el = h('button.node', { dataset: { id: p.id }, onclick: () => openPeerSheet(p.id, { info }), 'aria-label': `Open ${p.name}` });
      el.addEventListener('dragenter', e => { e.preventDefault(); el.classList.add('drop'); });
      el.addEventListener('dragover', e => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
      el.addEventListener('dragleave', () => el.classList.remove('drop'));
      el.addEventListener('drop', async e => { e.preventDefault(); e.stopPropagation(); el.classList.remove('drop'); hideVeil(); const files = await filesFromDrop(e.dataTransfer); if (files.length) sendFiles(p.id, files); });
      nodesEl.append(el); stage.bindNode(p.id, el);
    }
    el.className = `node${live ? '' : ' pending'}${activityMap().has(p.id) ? ' busy' : ''}`;
    el.innerHTML = `${mark(p.id, p.kind, 64)}<span class="name">${esc(p.name)}</span><span class="meta">${live ? (routePill(p.id) || '<span class="dot on"></span>Connected') : 'Connecting…'}</span>`;
  }
  for (const el of [...nodesEl.querySelectorAll('.node[data-id]')]) if (!seen.has(el.dataset.id)) { stage.unbindNode(el.dataset.id); el.remove(); }
  // On a phone the card would sit on top of any device that is still connecting, so it folds away as soon as one appears.
  const narrow = matchMedia('(max-width: 860px)').matches;
  const compact = narrow ? peers.length > 0 : connectedPeers().length > 0;
  stage.cover = narrow ? (!compact || progOn) : peers.length === 0;     // the progress card sits over the lower stage too, so the scene lifts above it
  stage.lift = narrow && progOn && peers.length ? 0.4 : undefined;       // with a device on stage, lift only as far as clears the card
  stage.setPeers(peers.map(p => ({ id: p.id, state: hub.linkTo(p.id)?.state || 'connecting' })));
  stage.setActivity(activityMap());
  pairEl.dataset.compact = String(compact && !progOn);
}

function renderPair() {
  if (pairEl.dataset.mode === 'progress') return;          // the progress card is showing; it hands back to this when it is done
  pairEl.replaceChildren(buildPair());
}

// ── Connection progress ──
// From the moment a code is entered or a device appears until it is connected, the card shows where things stand,
// instead of leaving the old "Connect a device" card on screen while nothing seems to happen.
const pendingSince = new Map(), dismissed = new Set();
let joinedAt = 0, flashUntil = 0, flashId = null, progOn = false;
const android = /Android/i.test(navigator.userAgent);

function progressState() {
  const now = Date.now(), peers = hub.peerList;
  for (const p of peers) {
    if (hub.linkTo(p.id)?.state === 'connected') {
      if (pendingSince.has(p.id) && !dismissed.has(p.id)) { flashUntil = now + 3000; flashId = p.id; }   // it was being connected a moment ago: show the success
      pendingSince.delete(p.id);
    } else if (!pendingSince.has(p.id)) pendingSince.set(p.id, now);
  }
  for (const id of [...pendingSince.keys()]) if (!hub.peers.has(id)) { pendingSince.delete(id); dismissed.delete(id); }
  const pending = peers.filter(p => pendingSince.has(p.id) && !dismissed.has(p.id) && now - pendingSince.get(p.id) < 90000);
  const joining = !dismissed.has('join') && joinedAt > 0 && now - joinedAt < 90000 && !peers.length;
  const flash = now < flashUntil && hub.peers.has(flashId);
  return { on: pending.length > 0 || joining || flash, pending, joining, flash, since: pending.length ? pendingSince.get(pending[0].id) : joinedAt, now };
}

function buildProgress(st) {
  const flashing = st.flash && !st.pending.length;
  const p = flashing ? hub.peers.get(flashId) : st.pending[0];
  const connected = !!p && hub.linkTo(p.id)?.state === 'connected';
  const sec = Math.max(0, Math.round((st.now - (st.since || st.now)) / 1000));
  const sv = hub.serverStatus, viaCode = !!p && p.rooms.size > 0 && [...p.rooms].every(c => c === 'qr');
  const s1 = viaCode ? ['done', 'Paired with a code'] : sv.connected > 0 ? ['done', 'Joined the space'] : ['now', 'Reaching the message servers…'];
  const s2 = p ? ['done', `Found ${p.name}`] : s1[0] === 'done' ? ['now', 'Looking for the other device…'] : ['todo', 'Looking for the other device'];
  const s3 = connected ? ['done', 'Connected'] : p ? ['now', `Connecting to ${p.name}…`] : ['todo', 'Connecting'];
  const title = connected ? `Connected to ${p.name}` : p ? `Connecting to ${p.name}` : 'Looking for devices';
  const stuck = !connected && p && sec >= 15, lost = !p && sec >= 20, offline = !navigator.onLine && !p;
  const sig = [s1, s2, s3, title, stuck, lost, offline, connected && routeLabel(p.id)].flat().join('|');
  const step = ([k, label]) => h('li.' + k, null, h('i', { html: k === 'done' ? icon('check', 's') : '' }), label);
  const help = stuck ? h('div.prog-help', null,
    h('p', null, android ? 'Still connecting. On Android, Chrome needs the Nearby devices permission to reach other devices on the same Wi-Fi.' : 'Still connecting. The network may be blocking a direct connection.'),
    h('div.actions', null,
      android ? h('button.btn.sm.primary', { onclick: () => import('./netcheck.js').then(m => m.openNearbyGuide()), html: `${icon('smartphone', 's')}Allow Nearby devices` }) : null,
      h('button.btn.sm' + (android ? '' : '.primary'), { onclick: () => hub.peerList.forEach(x => { if (hub.linkTo(x.id)?.state !== 'connected') hub.retryNow(x.id); }), html: `${icon('refresh-cw', 's')}Try again` }),
      h('button.btn.sm', { onclick: () => import('./netcheck.js').then(m => m.openConnectionCheck()), html: `${icon('wifi', 's')}Check connection` })))
    : (lost || offline) ? h('div.prog-help', null,
      h('p', null, offline ? 'You are offline. Use No internet to pair over the same Wi-Fi.' : 'No device has answered yet. Make sure the other device has Dhurta Sync open and is online.'),
      h('div.actions', null,
        offline ? h('button.btn.sm.primary', { onclick: () => import('./qrpair.js').then(m => m.openQrPair()), html: `${icon('wifi-off', 's')}No internet` }) : null,
        h('button.btn.sm', { onclick: () => { dismissed.add('join'); joinedAt = 0; syncPair(); renderNodes(); }, html: `${icon('qr-code', 's')}Show my code` })))
    : null;
  const route = connected ? (routePill(p.id) || '<span class="muted">Checking the route…</span>') : p ? '<span class="muted">Trying your local network first, then the internet.</span>' : '';
  const el = h('div.prog', { dataset: { sig } },
    h('div.prog-head', null, h('b', null, title), h('span.prog-time', null, connected ? '' : `${sec} s`),
      !connected ? h('button.iconbtn', { 'aria-label': 'Hide progress', onclick: () => { for (const x of st.pending) dismissed.add(x.id); dismissed.add('join'); syncPair(); renderNodes(); }, html: icon('x', 's') }) : null),
    h('ol.prog-steps', null, step(s1), step(s2), step(s3)),
    route ? h('div.prog-route', { html: route }) : null,
    help);
  return el;
}

// Shows the progress card while a connection is being made and the normal pairing card the rest of the time.
function syncPair() {
  const st = progressState();
  progOn = st.on;
  if (st.on) {
    const next = buildProgress(st), cur = pairEl.firstElementChild;
    if (pairEl.dataset.mode === 'progress' && cur?.dataset.sig === next.dataset.sig) cur.querySelector('.prog-time').textContent = next.querySelector('.prog-time').textContent;
    else pairEl.replaceChildren(next);
    pairEl.dataset.mode = 'progress';
  } else if (pairEl.dataset.mode === 'progress') {
    pairEl.dataset.mode = 'pair';
    renderPair();
  }
}

// ── Drag & drop (files and whole folders) ──
async function readEntry(entry, path, out) {
  if (entry.isFile) {
    const file = await new Promise((res, rej) => entry.file(res, rej));
    if (path) file._rel = path + file.name;
    out.push(file);
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const e of batch) await readEntry(e, `${path}${entry.name}/`, out);
    }
  }
}
export async function filesFromDrop(dt) {
  const out = [];
  const entries = [...(dt.items || [])].map(i => i.webkitGetAsEntry?.()).filter(Boolean);
  if (entries.length) for (const e of entries) await readEntry(e, '', out);
  else out.push(...dt.files);
  return out;
}

let veilTimer;
const hideVeil = () => { document.getElementById('dropveil').hidden = true; };

function wireDrop() {
  const veil = document.getElementById('dropveil');
  addEventListener('dragenter', e => { if (e.dataTransfer?.types?.includes('Files')) { veil.hidden = false; clearTimeout(veilTimer); } });
  addEventListener('dragover', e => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); clearTimeout(veilTimer); veilTimer = setTimeout(hideVeil, 120); } });
  addEventListener('drop', async e => {
    e.preventDefault(); hideVeil();
    const files = await filesFromDrop(e.dataTransfer);
    if (!files.length) return;
    const id = await pickPeer(files); if (id) sendFiles(id, files);
  });
  addEventListener('paste', async e => {
    if (/input|textarea/i.test(e.target.tagName)) return;
    const files = [...(e.clipboardData?.files || [])];
    if (!files.length) return;
    const id = await pickPeer(files); if (id) sendFiles(id, files);
  });
}

export function initSend() {
  stage = new LinkStage(document.getElementById('stage'), document.getElementById('nodes'));
  nodesEl = document.getElementById('nodes'); pairEl = document.getElementById('pair'); panelEl = document.getElementById('panel');
  const me = h('button.node.me', { type: 'button', 'aria-label': 'Connect a device', title: 'Connect a device', onclick: openPairDialog });
  const paintMe = () => { me.innerHTML = `${mark(hub.me.id, hub.me.kind, 78)}<span class="name">You</span><span class="meta">${esc(hub.me.name)}</span>`; };
  paintMe(); nodesEl.append(me); stage.setMeNode(me); bus.on('me', paintMe); hub.on('me', paintMe);

  handleEl = h('button.handle', { 'aria-label': 'Toggle activity', onclick: () => panelEl.classList.toggle('open'), html: `<span style="display:flex;align-items:center;justify-content:space-between;height:100%"><span class="hs"></span>${icon('chevron-down', 's')}</span>` });
  speedEl = h('div.speed'); sparkCanvas = h('canvas.spark');
  xferEl = h('div'); devEl = h('div.dev-list');
  msgEl = h('div.msg-list'); msgSec = h('section.msg-card', { hidden: '' }, h('h3', null, 'Messages', h('a.btn.ghost.sm', { href: '#/chat' }, 'All chats')), msgEl);
  panelEl.append(handleEl,
    msgSec,
    h('section', null, h('h3', null, 'Throughput'), speedEl, sparkCanvas),
    h('section.grow', null, h('div.scroll', null,
      h('h3', null, 'Transfers', h('button.btn.ghost.sm', { onclick: () => { xfer.clearFinished(); renderPanel(); }, html: 'Clear' })), xferEl,
      h('h3', { style: 'margin-top:20px' }, 'Devices', h('button.btn.ghost.sm', { onclick: openPairDialog, html: `${icon('plus', 's')}Add` })), devEl)),
  );
  panelEl.addEventListener('click', e => {
    const b = e.target.closest('[data-act],[data-peer]'); if (!b) return;
    if (b.dataset.peer) return openPeerSheet(b.dataset.peer, { info });
    const rec = xfer.get(b.dataset.x); if (!rec) return;
    if (b.dataset.act === 'cancel') xfer.cancel(rec.x);
    if (b.dataset.act === 'pause') xfer.pause(rec.x);
    if (b.dataset.act === 'resume') xfer.resume(rec.x);
    if (b.dataset.act === 'save') { saveReceived(rec); renderPanel(); }
    if (b.dataset.act === 'zip') saveZip(rec).then(renderPanel);
  });

  const refresh = () => { syncPair(); renderNodes(); renderPanel(); };
  for (const e of ['peer:add', 'peer:update', 'peer:remove', 'link:state']) hub.on(e, refresh);
  hub.on('link:state', (id, s) => {
    if (s !== 'connected') return;
    hub.linkTo(id)?.connectionKind().then(k => { info(id).path = k; refresh(); });
  });
  bus.on('joining', () => { joinedAt = Date.now(); dismissed.delete('join'); refresh(); });
  setInterval(() => {
    if (!progOn && pairEl.dataset.mode !== 'progress') return;
    const before = progOn; syncPair();
    if (before !== progOn) renderNodes();             // the card stepped aside: let the stage settle
  }, 1000);
  let lastPanel = 0;
  xfer.on('update', r => { const n = performance.now(); if (n - lastPanel > 200 || r?.status !== 'active') { lastPanel = n; renderPanel(); stage.setActivity(activityMap()); } });
  xfer.on('done', () => { renderPanel(); renderNodes(); });
  let msgT = 0; const soon = () => { clearTimeout(msgT); msgT = setTimeout(renderMessages, 250); };
  chat.on('message', soon); chat.on('unread', soon); chat.on('cleared', soon);
  xfer.on('update', r => { if (r.status !== 'active') soon(); });
  for (const e of ['peer:add', 'peer:update', 'link:state']) hub.on(e, soon);
  renderMessages();
  xfer.on('incoming', rec => { if (document.hidden) bus.emit('attention', 'Incoming files'); });
  bus.on('spaces', renderPair);
  setInterval(() => { samples.push(totals().rate); samples.shift(); drawSpark(); }, 1000);

  renderPair(); refresh(); wireDrop();
  return { stage, refresh };
}

export { showIncoming };
