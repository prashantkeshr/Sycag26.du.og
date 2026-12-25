import { hub, xfer, settings, spaces, bus } from '../app.js';
import { ls } from '../core/util.js';
import { shareLink, formatCode, parseCode, chatFromText } from '../core/crypto.js';
import { formatBytes } from '../core/util.js';
import { trust } from '../core/trust.js';
import { h, icon, esc, dialog, toast, copyText, fileIcon } from './dom.js';
import { mark } from './marks.js';
import { routeLabel } from './route.js';

export const connectedPeers = () => hub.peerList.filter(p => hub.linkTo(p.id)?.state === 'connected');
export const pathLabel = k => ({ lan: 'Same network', direct: 'Direct', relay: 'Relayed' })[k] || '';

export function qrSvg(text, level = 'M') {
  const qr = qrcode(0, level);
  qr.addData(text); qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
}

// Opening a link or QR made from a chat leads straight into that chat once the other device has been found.
let landing = null;
export const setLanding = id => { landing = id || null; };
export function landInChat(id) {
  if (!id || id === hub.me.id) return;
  const go = () => { location.hash = `#/chat/${id}`; };
  if (hub.peers.has(id)) { go(); return; }
  toast('Connecting. You will land in the chat as soon as the device is found.', { ico: 'message-square', ms: 5000 });
  let off = [], timer = 0;
  const stop = () => { off.forEach(f => f()); clearTimeout(timer); };
  const check = p => { if (p?.id === id) { stop(); go(); } };
  off = [hub.on('peer:add', check), hub.on('peer:update', check)];
  timer = setTimeout(stop, 60000);
}

export async function joinWithCode(code, name = 'My devices') {
  const land = landing; landing = null;
  if (spaces.find(code)) { toast('You are already in this space', { ico: 'info' }); landInChat(land); return; }
  bus.emit('joining', code);                   // the dashboard shows progress at once, before the codes are even derived
  await spaces.add(code, name);
  toast(`Joined ${formatCode(code)}. Looking for devices…`, { ico: 'link' });
  landInChat(land);
}

// ───────────────────────── Pairing card (stage + dialog) ─────────────────────────

export function buildPair() {
  const space = spaces.invite;
  if (!space) return h('div');
  const link = shareLink(space.code);
  const input = h('input.field', { placeholder: 'Enter a code', maxlength: '9', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-label': 'Pairing code' });
  const go = async () => {
    const code = parseCode(input.value);
    if (!code) { toast('Codes have 8 letters and numbers', { ico: 'circle-alert' }); return; }
    input.value = ''; await joinWithCode(code);
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  input.addEventListener('input', () => { const c = input.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase(); input.value = c.length > 4 ? `${c.slice(0, 4)}-${c.slice(4, 8)}` : c; });

  const canShare = typeof navigator.share === 'function';
  const actions = h('div.actions', null,
    h('button.btn.sm', { onclick: () => copyText(link, 'Link copied'), html: `${icon('link', 's')}Copy link` }),
    canShare && h('button.btn.sm', { onclick: () => navigator.share({ title: 'Dhurta Sync', text: 'Connect your device', url: link }).catch(() => {}), html: `${icon('share-2', 's')}Share` }),
    h('button.btn.sm', { onclick: () => openScan(joinWithCode), html: `${icon('scan-line', 's')}Scan` }),
    h('button.btn.sm.show-qr', { onclick: () => dialog({ title: 'Your code', body: h('div.qr-big', null, h('div.qr', { html: qrSvg(link) }), h('div.code', null, formatCode(space.code)), h('p.muted', null, 'Scan this with the other device to join.')) }), html: `${icon('qr-code', 's')}Show QR` }),
    h('button.btn.sm', { onclick: () => import('./qrpair.js').then(m => m.openQrPair()), title: 'Pair on the same Wi-Fi with no internet', html: `${icon('wifi-off', 's')}No internet` }),
  );
  return h('div.pair-body', null,
    h('div.qr', { html: qrSvg(link) }),
    h('div', null,
      h('h2', null, 'Connect a device'),
      h('p.muted', null, 'Open Dhurta Sync on the other device and scan this, or type the code.'),
    ),
    h('div', null,
      h('div.code', { title: 'Copy code', tabindex: '0', onclick: () => copyText(space.code, 'Code copied'), onkeydown: e => { if (e.key === 'Enter') copyText(space.code, 'Code copied'); } }, formatCode(space.code)),
      actions,
    ),
    h('div.join', null, input, h('button.btn.primary', { onclick: go, html: `Join${icon('arrow-up-right', 's')}` })),
  );
}

export function openPairDialog() {
  return dialog({ title: 'Connect a device', body: buildPair(), wide: true });
}

// ───────────────────────── Camera scanner ─────────────────────────

let jsqrLoading = null;
function loadJsQR() {
  if (window.jsQR) return Promise.resolve();
  return jsqrLoading ||= new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = 'vendor/jsqr.js'; s.onload = res; s.onerror = rej; document.head.append(s);
  });
}

function codeFromScan(text) {
  const m = /#\/join\/([A-Za-z0-9-]+)/.exec(text);
  if (m) setLanding(chatFromText(text));
  return parseCode(m ? m[1] : text);
}

export function openScan(onCode) {
  return scanWith(codeFromScan, onCode, { title: 'Scan a code', hint: 'Point the camera at the QR code on the other device.', fallback: 'type the code' });
}

// Camera scanner for any kind of code. `parse` turns the scanned text into a result or null to keep looking.
// A live camera that reads QR codes. Returns { el, stop, status }; `onResult` runs once with the first code `parse` accepts.
export function scanInline(parse, onResult, { hint = 'Point the camera at the QR code.', fallback = 'paste the code', ratio = '1', radius = 18 } = {}) {
  const video = h('video', { playsinline: '', muted: '', autoplay: '', style: `width:100%;aspect-ratio:${ratio};object-fit:cover;border-radius:${radius}px;background:#000` });
  const status = h('p.muted', { style: 'text-align:center' }, 'Starting the camera…');
  const el = h('div.scan-inline', null, video, status);
  let stream, stopped = false, raf = 0;
  const stop = () => { stopped = true; cancelAnimationFrame(raf); stream?.getTracks().forEach(t => t.stop()); };
  (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      if (stopped) { stop(); return; }
      video.srcObject = stream; await video.play();
      status.textContent = hint;
      const native = 'BarcodeDetector' in window ? new BarcodeDetector({ formats: ['qr_code'] }) : null;
      if (!native) await loadJsQR();
      const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
      const tick = async () => {
        if (stopped) return;
        let text = null;
        try {
          if (native) text = (await native.detect(video))[0]?.rawValue;
          else if (video.videoWidth) {
            cv.width = 360; cv.height = Math.round(360 * video.videoHeight / video.videoWidth);
            cx.drawImage(video, 0, 0, cv.width, cv.height);
            text = window.jsQR(cx.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height)?.data;
          }
        } catch { /* frame not ready */ }
        const code = text && await parse(text);
        if (code) { stop(); onResult(code); return; }
        raf = requestAnimationFrame(() => setTimeout(tick, 120));
      };
      tick();
    } catch (e) {
      status.textContent = e?.name === 'NotAllowedError' ? `Camera access was blocked. Allow it in the browser settings, or ${fallback} instead.` : `No camera is available. ${fallback[0].toUpperCase() + fallback.slice(1)} instead.`;
      video.style.display = 'none';
    }
  })();
  return { el, stop, status };
}

export function scanWith(parse, onResult, { title = 'Scan a code', ...opts } = {}) {
  let d;
  const sc = scanInline(parse, code => { d.close(); onResult(code); }, opts);
  d = dialog({ title, body: sc.el, onClose: sc.stop });
  return d;
}

// ───────────────────────── Peer sheet ─────────────────────────

// Tapping your own device on the dashboard: who you appear as, and quick ways to connect.
export function openSelfSheet() {
  const me = hub.me;
  const name = h('input.field', { value: me.name, maxlength: '32', 'aria-label': 'Device name' });
  const save = () => { if (name.value.trim() !== me.name) { hub.setName(name.value); name.value = me.name; toast('Device name updated', { ico: 'check' }); } };
  name.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
  const n = connectedPeers().length;
  const d = dialog({
    title: 'This device',
    body: [
      h('div', { style: 'display:flex;gap:14px;align-items:center;margin-bottom:14px' },
        h('div', { html: mark(me.id, me.kind, 56) }),
        h('div', { style: 'min-width:0' }, h('h3', null, me.name), h('div.muted', { style: 'font-size:var(--fs-s)' }, [me.os, me.browser].filter(Boolean).join(' · ') || 'This browser'))),
      h('label.lbl', null, 'Name other devices see'), name,
      h('p.muted', { style: 'margin-top:12px' }, n ? `Connected to ${n} ${n === 1 ? 'device' : 'devices'}.` : 'Not connected to any device yet.'),
    ],
    footer: [
      h('button.btn', { onclick: () => { save(); d.close(); }, html: 'Save name' }),
      h('button.btn.primary', { onclick: () => { save(); d.close(); openPairDialog(); }, html: `${icon('plus', 's')}Connect a device` }),
    ],
  });
  return d;
}

export function openPeerSheet(peerId, ui) {
  const p = hub.peers.get(peerId); if (!p) return;
  const link = hub.linkTo(peerId);
  const live = link?.state === 'connected';
  const info = ui.info(peerId);
  const pick = (opts) => { const el = document.getElementById(opts.folder ? 'folderPick' : 'filePick'); el.onchange = () => { if (el.files.length) sendFiles(peerId, [...el.files]); el.value = ''; d.close(); }; el.click(); };
  const row = (ico, title, sub, fn) => h('button.dev-row', { onclick: fn, html: `<span class="mark" style="--sz:40px;border-radius:12px">${icon(ico)}</span><span class="grow-t"><b>${esc(title)}</b><small>${esc(sub)}</small></span>${icon('chevron-right', 's')}` });
  const body = [
    h('div', { style: 'display:flex;gap:14px;align-items:center' },
      h('div', { html: mark(p.id, p.kind, 56) }),
      h('div', { style: 'min-width:0' },
        h('h3', null, p.name),
        h('div.muted', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:var(--fs-s)' },
          h('span.dot' + (live ? '.on' : '.warn')), live ? 'Connected' : 'Connecting…',
          routeLabel(p.id) && h('span.badge', null, routeLabel(p.id)),
          link?.rtt != null && h('span.badge', null, `${link.rtt} ms`)),
      ),
    ),
    h('div.dev-list', null,
      row('file-up', 'Send files', 'Pick one or more files', () => pick({})),
      row('folder-open', 'Send a folder', 'Keeps the folder structure', () => pick({ folder: true })),
      row('type', 'Send text', 'A note, link or snippet', () => { d.close(); openTextDialog(peerId); }),
      live && row('clipboard-paste', 'Send clipboard', 'Send whatever you last copied', async () => {
        d.close();
        let t = ''; try { t = (await navigator.clipboard.readText()).trim(); } catch { /* blocked */ }
        if (!t) { toast('Nothing to send. Copy some text first, or allow clipboard access.', { ico: 'clipboard', ms: 4500 }); return; }
        await xfer.sendText(peerId, t); toast('Clipboard sent', { ico: 'send' });
      }),
      ['ok', 'offline'].includes(trust.check(peerId, link)) && row('shield-check', autoDevices.has(peerId) ? 'Stop accepting files automatically' : 'Accept files automatically', autoDevices.has(peerId) ? 'Files from this device need your approval again' : 'Files from this trusted device are saved without asking', () => { autoDevices.set(peerId, !autoDevices.has(peerId)); toast(autoDevices.has(peerId) ? 'Files from this device will be accepted automatically' : 'You will be asked before accepting files from this device', { ico: 'shield-check', ms: 4000 }); d.close(); }),
      row('message-square', 'Open chat', 'Message this device', () => { d.close(); location.hash = `#/chat/${peerId}`; }),
      live && row('phone', 'Voice call', 'Talk directly, nothing is recorded', () => { d.close(); import('./call.js').then(m => m.startCall(peerId, false)); }),
      live && row('video', 'Video call', 'Camera, microphone and screen sharing', () => { d.close(); import('./call.js').then(m => m.startCall(peerId, true)); }),
    ),
    trustPanel(),
  ];
  function trustPanel() {
    const state = trust.check(peerId, link);
    const reopen = () => { d.close(); openPeerSheet(peerId, ui); };
    const code = link?.verify && h('span.mono', { style: 'color:var(--text);letter-spacing:.06em;font-size:var(--fs-l, 1.1em)' }, link.verify);
    const box = (ico, tone, title, text, codeEl, ...btns) => h('div.trust-box.' + tone, null,
      h('div.trust-head', { html: `${icon(ico)}<b>${esc(title)}</b>` }),
      text && h('p.muted', null, text),
      codeEl && h('div.trust-code', null, codeEl),
      btns.length && h('div.actions', null, ...btns));
    const yes = label => h('button.btn.sm.primary', { html: `${icon('shield-check', 's')}${label}`, onclick: () => { trust.add(peerId, p.name, link.remoteFp); toast(`${p.name} is now a trusted device`, { ico: 'shield-check' }); reopen(); } });
    const forget = h('button.btn.sm.ghost', { onclick: () => { trust.remove(peerId); toast('Trust removed', { ico: 'shield' }); reopen(); } }, 'Remove trust');
    if (state === 'ok') return box('shield-check', 'ok', 'Trusted device', 'This is the same device you verified earlier. Files from it can be accepted automatically if you allow that in Settings.', null, forget);
    if (state === 'offline') return box('shield-check', 'ok', 'Trusted device', 'Its identity is checked each time it connects.', null, forget);
    if (state === 'changed') return box('circle-alert', 'warn', 'Identity changed', 'This device uses a different identity than the one you trusted. That happens after it clears its browser data, but it could also be another device using the same name. Compare the code below on both screens before trusting it again.',
      code, ...(live && link.verify ? [yes('Codes match, trust again')] : []), forget);
    if (!live || !link?.verify) return null;
    if (!p.stable) return box('fingerprint', '', 'Verification code', 'This browser cannot keep a device identity, so it cannot be trusted. You can still compare the code to check this connection.', code);
    return box('fingerprint', '', 'Trust this device?', 'Open Dhurta Sync on the other device and check it shows the same code. If it does, nobody is in the middle of this connection.',
      code, yes('Codes match, trust it'));
  }
  const d = dialog({ title: '', body, });
  d.el.querySelector('header h3').remove();
  return d;
}

export function openTextDialog(peerId) {
  const ta = h('textarea.field', { placeholder: 'Type or paste something to send…', rows: '5' });
  navigator.clipboard?.readText?.().then(t => { if (t && !ta.value) ta.placeholder = 'Paste to send what you copied…'; }).catch(() => {});
  const send = h('button.btn.primary', { html: `${icon('send', 's')}Send`, onclick: async () => {
    const t = ta.value.trim(); if (!t) return;
    await xfer.sendText(peerId, t); toast('Sent', { ico: 'send' }); d.close();
  } });
  const d = dialog({ title: `Send text to ${hub.peers.get(peerId)?.name || 'device'}`, body: ta, footer: [h('button.btn.ghost', { onclick: () => d.close() }, 'Cancel'), send] });
  return d;
}

export function showReceivedText({ peer, text }) {
  const p = hub.peers.get(peer);
  const isUrl = /^https?:\/\/\S+$/i.test(text.trim());
  const d = dialog({
    title: `Text from ${p?.name || 'a device'}`,
    body: h('div', { class: 'recv-text' }, text),
    footer: [
      isUrl && h('a.btn', { href: text.trim(), target: '_blank', rel: 'noopener noreferrer', html: `${icon('external-link', 's')}Open` }),
      h('button.btn.primary', { html: `${icon('copy', 's')}Copy`, onclick: () => { copyText(text); d.close(); } }),
    ],
  });
}

// ───────────────────────── Incoming transfer ─────────────────────────

export function showIncoming(rec) {
  const p = hub.peers.get(rec.peer);
  const checks = new Map();
  const list = h('div.dev-list', null, ...rec.files.map(f => {
    const cb = h('input', { type: 'checkbox', checked: '', 'aria-label': `Receive ${f.name}`, style: 'accent-color:var(--accent);width:18px;height:18px' });
    checks.set(f.i, cb);
    return h('label.dev-row', { style: 'cursor:pointer' },
      h('span', { class: 'mark', style: '--sz:36px;border-radius:10px', html: icon(fileIcon(f), 's') }),
      h('span.grow-t', null, h('b', null, f.rel || f.name), h('small', null, formatBytes(f.size))),
      rec.files.length > 1 && cb);
  }));
  const accept = h('button.btn.recv', { html: `${icon('download', 's')}Accept`, onclick: () => {
    const want = rec.files.filter(f => checks.get(f.i)?.checked || rec.files.length === 1).map(f => f.i);
    if (!want.length) return;
    decided = true; xfer.accept(rec.x, { files: want }); d.close();
  } });
  let decided = false;
  const d = dialog({
    title: 'Incoming files',
    body: [
      h('div', { style: 'display:flex;gap:12px;align-items:center' }, h('div', { html: mark(rec.peer, p?.kind, 44) }),
        h('div', null, h('b', null, p?.name || 'A device'), h('div.muted', { style: 'font-size:var(--fs-s)' }, `wants to send ${rec.files.length} ${rec.files.length === 1 ? 'file' : 'files'} · ${formatBytes(rec.total)}`))),
      list,
    ],
    footer: [h('button.btn.ghost', { onclick: () => d.close() }, 'Decline'), accept],
    onClose: () => { if (!decided && xfer.get(rec.x)?.status === 'waiting') xfer.decline(rec.x); },
  });
  return d;
}

// ───────────────────────── Sending ─────────────────────────

// '*' stands for every connected device ("Send to all").
export const expandPeer = id => (id === '*' ? connectedPeers().map(p => p.id) : [id]);

// Devices you chose to accept files from without asking. Only offered for trusted devices.
export const autoDevices = {
  has: id => !!(ls.get('autoDevices') || {})[id],
  set(id, on) { const m = { ...(ls.get('autoDevices') || {}) }; if (on) m[id] = 1; else delete m[id]; ls.set('autoDevices', m); },
};

export async function sendFiles(peerId, files) {
  const ids = expandPeer(peerId);
  try {
    for (const id of ids) await xfer.sendFiles(id, files);
    toast(ids.length > 1 ? `Waiting for ${ids.length} devices to accept` : `Waiting for ${hub.peers.get(ids[0])?.name || 'device'} to accept`, { ico: 'send' });
  } catch (e) { toast(e.message, { ico: 'circle-alert' }); }
}

export function pickPeer(files, label) {
  return new Promise(resolve => {
    const peers = connectedPeers();
    if (!peers.length) { toast('Connect a device first', { ico: 'unplug' }); return resolve(null); }
    if (peers.length === 1) return resolve(peers[0].id);
    const d = dialog({
      title: label || `Send ${files.length} ${files.length === 1 ? 'file' : 'files'} to…`,
      body: h('div.dev-list', null,
        h('button.dev-row', { onclick: () => { resolve('*'); chosen = true; d.close(); }, html: `<span class="mark" style="--sz:40px;border-radius:12px">${icon('users')}</span><span class="grow-t"><b>All connected devices</b><small>${peers.length} devices</small></span>` }),
        ...peers.map(p => h('button.dev-row', { onclick: () => { resolve(p.id); chosen = true; d.close(); }, html: `${mark(p.id, p.kind, 40)}<span class="grow-t"><b>${esc(p.name)}</b><small>${esc(p.os || '')}</small></span>` }))),
      onClose: () => { if (!chosen) resolve(null); },
    });
    let chosen = false;
  });
}
