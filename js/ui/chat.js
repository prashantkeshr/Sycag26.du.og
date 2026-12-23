import { hub, chat, xfer, known, bus } from '../app.js';
import { store } from '../store.js';
import { h, icon, esc, toast, dialog, fileIcon, copyText } from './dom.js';
import { formatBytes } from '../core/util.js';
import { saveReceived, saveZip, zippable } from './save.js';
import { lastByPeer, kindOf, fileLabel, rateText, etaText } from './convo.js';
import { mark } from './marks.js';
import { AmbientField, LinkStrip } from './fields.js';
import { sendFiles } from './dialogs.js';
import { timeAgo } from './dom.js';
import { sounds } from './sound.js';

const linkify = t => esc(t).replace(/(https?:\/\/[^\s<]+)/g, u => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);
const isLive = id => hub.linkTo(id)?.state === 'connected';
const clock = at => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const dayStart = t => new Date(t).setHours(0, 0, 0, 0);
const dayKey = at => new Date(at).toDateString();
const dayDiff = at => Math.round((dayStart(Date.now()) - dayStart(at)) / 864e5);
const dayLabel = at => {
  const n = dayDiff(at), d = new Date(at);
  if (n <= 0) return 'Today';
  if (n === 1) return 'Yesterday';
  if (n < 7) return d.toLocaleDateString([], { weekday: 'long' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
};
const listTime = at => { const n = dayDiff(at); return n <= 0 ? clock(at) : n === 1 ? 'Yesterday' : n < 7 ? new Date(at).toLocaleDateString([], { weekday: 'short' }) : new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' }); };

export function mount(root) {
  let current = null;
  const last = new Map();             // peerId -> last message
  const names = new Map();            // peerId -> name remembered from earlier transfers
  let curDay = '', selecting = false;
  const selected = new Set();
  const peerOf = id => hub.peers.get(id) || known.map[id] || (id ? { id, name: names.get(id) || 'Earlier device', kind: 'laptop' } : null);
  const el = {};
  root.innerHTML = '';
  root.classList.add('chat');
  el.list = h('div.chat-list-items');
  el.head = h('header.thread-head');
  el.msgs = h('div.messages', { role: 'log', 'aria-live': 'polite', 'aria-label': 'Conversation' });
  el.input = h('textarea.composer-input', { rows: '1', placeholder: 'Message', 'aria-label': 'Message' });
  el.send = h('button.btn.primary.icon', { type: 'submit', 'aria-label': 'Send message', html: icon('arrow-up') });
  el.attach = h('button.iconbtn', { type: 'button', 'aria-label': 'Send a file', html: icon('paperclip') });
  el.notice = h('div.thread-notice');
  el.bg = h('canvas.ambient', { 'aria-hidden': 'true' });
  el.stripCv = h('canvas.thread-strip', { 'aria-hidden': 'true' });
  el.replyBar = h('div.reply-bar', { hidden: '' });
  el.search = h('div.thread-search', { hidden: '' });
  el.form = h('form.composer', null, el.attach, el.input, el.send);
  el.empty = h('div.thread-empty', { html: `${icon('message-square', 'l')}<b>Pick a device to message</b><span>Chats are stored on this device only.</span>` });
  el.thread = h('section.chat-thread', null, el.bg, el.head, el.search, el.stripCv, el.msgs, el.notice, el.replyBar, el.form, el.empty);
  const back = () => { location.hash = '#/chat'; };
  root.append(
    h('aside.chat-list', null, h('div.chat-list-head', null, h('h2', null, 'Messages')), el.list),
    el.thread,
  );
  const ambient = new AmbientField(el.bg);
  const strip = new LinkStrip(el.stripCv);

  async function primeLast() {
    last.clear();
    for (const [peer, e] of await lastByPeer()) last.set(peer, e);
    for (const r of await store.all('history')) if (r.peerName) names.set(r.peer, r.peerName);
    renderList();
  }

  function rows() {
    const map = new Map();
    for (const k of Object.values(known.map)) map.set(k.id, { ...k, live: isLive(k.id) });
    for (const p of hub.peerList) map.set(p.id, { ...p, live: isLive(p.id) });
    for (const id of last.keys()) if (!map.has(id)) map.set(id, { ...peerOf(id), live: false });     // chats with a device that was forgotten
    return [...map.values()].sort((a, b) => ((last.get(b.id)?.at || 0) - (last.get(a.id)?.at || 0)) || (b.live - a.live));
  }

  function renderList() {
    const r = rows();
    el.list.innerHTML = r.length ? '' : `<div class="empty">${icon('users')}<span><b>No devices yet</b><br>Connect a device to start a conversation.</span></div>`;
    for (const p of r) {
      const lm = last.get(p.id), un = chat.unread.get(p.id) || 0;
      el.list.append(h('button.conv' + (p.id === current ? '.active' : ''), { onclick: () => { location.hash = `#/chat/${p.id}`; }, html:
        `${mark(p.id, p.kind, 44)}<span class="grow-t"><b>${esc(p.name)}</b><small>${esc(lm ? (lm.dir === 'out' ? 'You: ' : '') + lm.text : p.live ? 'Connected' : 'Offline')}</small></span><span class="conv-meta">${lm ? `<small class="when${un ? ' new' : ''}">${listTime(lm.at)}</small>` : ''}${un ? `<span class="count">${un}</span>` : ''}<span class="dot ${p.live ? 'on' : ''}"></span></span>` }));
    }
  }

  const previewHtml = lp => lp ? `<a class="lp" href="${esc(lp.url)}" target="_blank" rel="noopener noreferrer">${lp.img ? `<img src="${lp.img}" alt="" loading="lazy">` : ''}<span class="lp-b"><b>${esc(lp.title || lp.host)}</b>${lp.desc ? `<small>${esc(lp.desc)}</small>` : ''}<em>${esc(lp.site || lp.host)}</em></span></a>` : '';
  const moreBtn = `<button class="msg-more" type="button" data-act="menu" aria-label="Message options">${icon('chevron-down', 's')}</button>`;

  function ensureDay(at) {
    const k = dayKey(at);
    if (k === curDay) return;
    curDay = k;
    el.msgs.append(h('div.msg.day', { html: `<span>${dayLabel(at)}</span>` }));
  }

  function bubble(m, prev) {
    if (m.kind === 'call') {
      return h('div.msg.sys' + (m.missed ? '.missed' : ''), { dataset: { id: m.id }, html: `${moreBtn}<span class="sys-pill">${icon(m.missed ? 'phone-off' : m.video ? 'video' : 'phone', 's')}<b>${esc(m.text)}</b><small>${clock(m.at)}</small></span>` });
    }
    const group = prev && prev.dir === m.dir && m.at - prev.at < 180000;
    const copy = m.via === 'text' ? `<button class="bubble-copy" data-act="copy" data-id="${m.id}" aria-label="Copy text">${icon('copy', 's')}Copy</button>` : '';
    const tick = m.dir === 'out' ? (m.failed ? '<i class="bad" title="Not delivered">!</i>' : m.queued ? `<i class="wait" title="Will send when they are back online">${icon('clock', 's')}</i>` : m.delivered ? `<i class="dlv" title="Delivered">${icon('check-check', 's')}</i>` : icon('check', 's')) : '';
    const quote = m.reply ? `<button type="button" class="quote" data-act="jump" data-id="${esc(m.reply.id)}"><b>${m.reply.who === 'you' ? 'You' : esc(peerOf(m.peer)?.name || 'Them')}</b><span>${esc(m.reply.text)}</span></button>` : '';
    return h('div.msg.' + m.dir + (group ? '.grouped' : ''), { dataset: { id: m.id }, html: `${moreBtn}<div class="bubble">${quote}${previewHtml(m.lp)}<span class="txt">${linkify(m.text)}</span><span class="tm">${m.failed ? 'Not delivered ' : m.queued ? 'Will send when online ' : ''}${clock(m.at)}${tick}</span></div>${copy}` });
  }

  // ── File and media bubbles ──
  const urls = new WeakMap();
  const urlFor = file => { let u = urls.get(file); if (!u) { u = URL.createObjectURL(file); urls.set(file, u); } return u; };
  const keyOf = r => r.x || r.id;
  const srcOf = (r, f) => (r.x ? (r.dir === 'in' ? f.result?.file : xfer.sourceFile(r.x, f.i)) : null) || null;

  function sigOf(r) {
    return [r.status, r.manualPause ? 'm' + r.pausedBy : '', (r.files || []).map(f => (srcOf(r, f) ? 1 : 0) + (f.saved ? 's' : '')).join('')].join('|');
  }

  function mediaHtml(r) {
    const files = r.files || [];
    const parts = files.slice(0, 4).map(f => {
      const src = srcOf(r, f), k = kindOf(f), name = esc(f.rel || f.name);
      if (src && k === 'image') return `<button class="xf-img" data-act="view" data-i="${f.i}" aria-label="Open ${name}"><img src="${urlFor(src)}" alt="${name}"></button>`;
      if (src && k === 'video') return `<video class="xf-vid" controls preload="metadata" src="${urlFor(src)}"></video>`;
      if (src && k === 'audio') return `<div class="xf-aud"><div class="xf-file"><span class="ico">${icon('music')}</span><span class="grow-t"><b>${name}</b><small>${formatBytes(f.size)}</small></span></div><audio controls preload="metadata" src="${urlFor(src)}"></audio></div>`;
      return `<div class="xf-file"><span class="ico">${icon(fileIcon(f))}</span><span class="grow-t"><b>${name}</b><small>${formatBytes(f.size)}</small></span></div>`;
    });
    if (files.length > 4) parts.push(`<div class="xf-more">+${files.length - 4} more</div>`);
    return parts.join('');
  }

  function footHtml(r) {
    const pct = r.total ? Math.min(100, Math.round((r.bytes / r.total) * 100)) : 0;
    const btn = (act, label, cls = '') => `<button class="btn sm ${cls}" data-act="${act}">${label}</button>`;
    const cancel = btn('cancel', 'Cancel', 'ghost');
    switch (r.status) {
      case 'waiting':
        return r.dir === 'out'
          ? `<span class="xf-st">Waiting for them to accept…</span>${cancel}`
          : `<span class="xf-st">${formatBytes(r.total)}</span><span class="xf-btns">${btn('decline', 'Decline', 'ghost')}${btn('accept', `${icon('download', 's')}Download`, 'recv')}</span>`;
      case 'active':
        return `<div class="xf-bar" role="progressbar" aria-label="Transfer progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div><div class="xf-row"><span class="xf-st">${pct}% · ${formatBytes(r.bytes)} of ${formatBytes(r.total)}${r.speed > 1 ? ' · ' + rateText(r.speed) : ''}${r.eta != null ? ' · ' + etaText(r.eta) : ''}</span><span class="xf-btns">${btn('pause', `${icon('pause', 's')}Pause`, 'ghost')}${cancel}</span></div>`;
      case 'paused':
        return `<div class="xf-bar paused" role="progressbar" aria-label="Transfer paused" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div><div class="xf-row"><span class="xf-st">${r.manualPause ? `Paused${r.pausedBy === 'them' ? ' by them' : ''} at ${pct}%` : `Paused at ${pct}% · waiting for the connection`}</span><span class="xf-btns">${r.manualPause ? btn('resume', `${icon('play', 's')}Resume`, 'recv') : ''}${cancel}</span></div>`;
      case 'done': {
        if (r.dir === 'out') return `<span class="xf-st ok">${icon('check', 's')}Sent · ${formatBytes(r.total)}</span>`;
        const have = (r.files || []).filter(f => f.result?.file);
        if (!have.length) return `<span class="xf-st">Received · ${formatBytes(r.total)}. Not kept after the app was closed.</span>`;
        const unsaved = have.filter(f => !f.saved);
        if (!unsaved.length) return `<span class="xf-st ok">${icon('check', 's')}Saved to your downloads</span>`;
        return `<span class="xf-st ok">${icon('check', 's')}Received · ${formatBytes(r.total)}</span><span class="xf-btns">${zippable(r) ? btn('zip', `${icon('archive', 's')}ZIP`, 'ghost') : ''}${btn('save', `${icon('download', 's')}Save`)}</span>`;
      }
      case 'declined': return `<span class="xf-st">${r.dir === 'out' ? 'They declined' : 'You declined'}</span>`;
      case 'cancelled': return `<span class="xf-st">Cancelled</span>`;
      default: return `<span class="xf-st bad">${icon('circle-alert', 's')}${esc(r.error || 'Transfer failed')}</span>`;
    }
  }

  function xferNode(r, prev) {
    const at = r.createdAt || r.at;
    const group = prev && prev.dir === r.dir && at - prev.at < 180000;
    const node = h('div.msg.xf.' + r.dir + (group ? '.grouped' : ''), { dataset: { x: keyOf(r) } });
    paintX(node, r, true);
    return node;
  }

  function paintX(node, r, force) {
    const sig = sigOf(r);
    if (!force && node.dataset.sig === sig) {
      if (r.status === 'active' || r.status === 'paused') {       // only the bar and numbers move while it runs
        const foot = node.querySelector('.xf-foot'), tmp = h('div', { html: footHtml(r) });
        const bar = foot?.querySelector('.xf-bar i'), nbar = tmp.querySelector('.xf-bar i');
        if (bar && nbar) { bar.style.width = nbar.style.width; bar.parentNode.setAttribute('aria-valuenow', tmp.querySelector('.xf-bar').getAttribute('aria-valuenow')); foot.querySelector('.xf-st').textContent = tmp.querySelector('.xf-st').textContent; return; }
      } else return;
    }
    node.dataset.sig = sig;
    const at = r.createdAt || r.at;
    node.innerHTML = `${moreBtn}<div class="bubble media">${mediaHtml(r)}<div class="xf-foot" aria-live="off">${footHtml(r)}</div></div><span class="stamp">${clock(at)}</span>`;
  }

  function upsertX(r) {
    const key = keyOf(r);
    let node = el.msgs.querySelector(`.msg.xf[data-x="${key}"]`);
    if (node) { paintX(node, r, false); return; }
    const nearEnd = el.msgs.scrollHeight - el.msgs.scrollTop - el.msgs.clientHeight < 160;
    const lastEl = el.msgs.lastElementChild;
    const prev = lastEl && !lastEl.classList.contains('sys') && !lastEl.classList.contains('day') ? { dir: lastEl.classList.contains('out') ? 'out' : 'in', at: (r.createdAt || r.at) - 1000 } : null;
    ensureDay(r.createdAt || r.at);
    el.msgs.append(xferNode(r, prev));
    if (nearEnd || r.dir === 'out') el.msgs.scrollTop = el.msgs.scrollHeight;
  }

  el.msgs.addEventListener('click', async e => {
    if (selecting) return;
    const b = e.target.closest('[data-act]'); if (!b) return;
    const node = b.closest('.msg'); if (!node) return;
    if (b.dataset.act === 'jump') { const tgt = el.msgs.querySelector(`.msg[data-id="${CSS.escape(b.dataset.id)}"]`); if (tgt) { tgt.scrollIntoView({ block: 'center', behavior: 'smooth' }); tgt.classList.add('flash'); setTimeout(() => tgt.classList.remove('flash'), 1400); } else toast('That message is no longer here', { ico: 'info' }); return; }
    if (b.dataset.act === 'menu') { const r = b.getBoundingClientRect(); messageMenu(node, r.right - 190, r.bottom + 4); return; }
    if (b.dataset.act === 'copy') {
      const m = (await chat.history(current)).find(x => x.id === node.dataset.id);
      if (m) copyText(m.text, 'Copied');
      return;
    }
    const x = node.dataset.x, rec = xfer.get(x); if (!rec) return;
    switch (b.dataset.act) {
      case 'accept': xfer.accept(x); break;
      case 'decline': xfer.decline(x); break;
      case 'cancel': xfer.cancel(x); break;
      case 'pause': xfer.pause(x); break;
      case 'resume': xfer.resume(x); break;
      case 'save': saveReceived(rec); paintX(node, rec, true); break;
      case 'zip': saveZip(rec).then(() => paintX(node, rec, true)); break;
      case 'view': {
        const f = rec.files.find(f => f.i === Number(b.dataset.i)), src = f && srcOf(rec, f); if (!src) break;
        dialog({ title: f.name, body: h('div.xf-view', { html: `<img src="${urlFor(src)}" alt="${esc(f.name)}">` }), footer: rec.dir === 'in' ? [h('button.btn', { onclick: () => { saveReceived({ ...rec, files: [f] }); f.saved = true; paintX(node, rec, true); }, html: `${icon('download', 's')}Save` })] : undefined });
        break;
      }
    }
  });

  // ── Message actions: menu, select, delete ──
  let menu = null;
  const closeMenu = () => { menu?.remove(); menu = null; };
  document.addEventListener('pointerdown', e => { if (menu && !menu.contains(e.target)) closeMenu(); }, true);
  addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); });
  addEventListener('hashchange', closeMenu);

  const keyOfNode = n => n.dataset.id || n.dataset.x;
  const nodeOf = k => el.msgs.querySelector(`.msg[data-id="${k}"], .msg[data-x="${k}"]`);

  function showMenu(items, x, y) {
    closeMenu();
    menu = h('div.ctx', { role: 'menu' }, ...items.map(([label, ico, fn, danger]) =>
      h('button' + (danger ? '.danger' : ''), { role: 'menuitem', type: 'button', onclick: () => { closeMenu(); fn(); }, html: `${icon(ico, 's')}<span>${label}</span>` })));
    menu.style.pointerEvents = 'none';                       // a finger lifting after a long press must not tap an item
    document.body.append(menu);
    const r = menu.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
    setTimeout(() => { if (menu) menu.style.pointerEvents = ''; }, 350);
    menu.querySelector('button')?.focus();
  }

  function messageMenu(node, x, y) {
    if (selecting) return;
    const key = keyOfNode(node), isX = !!node.dataset.x, out = node.classList.contains('out');
    const textual = !isX && !node.classList.contains('sys');
    const busy = isX && ['waiting', 'active', 'paused'].includes(xfer.get(key)?.status);
    const items = [];
    if (textual) items.push(['Reply', 'reply', async () => { const m = (await chat.history(current)).find(v => v.id === key); if (m) startReply(m); }]);
    if (textual) items.push(['Copy', 'copy', async () => { const m = (await chat.history(current)).find(v => v.id === key); if (m) copyText(m.text, 'Copied'); }]);
    items.push(['Select', 'circle-check', () => startSelect(key)]);
    if (!busy) {
      items.push(['Delete for me', 'trash-2', () => deleteKeys([key], false), true]);
      if (textual && out && isLive(current)) items.push(['Delete for everyone', 'trash-2', () => deleteKeys([key], true), true]);
    }
    showMenu(items, x, y);
  }

  async function deleteKeys(keys, everyone) {
    const nodes = keys.map(nodeOf).filter(Boolean);
    const ids = nodes.filter(n => n.dataset.id).map(n => n.dataset.id), xs = nodes.filter(n => n.dataset.x).map(n => n.dataset.x);
    endSelect();
    if (ids.length) await chat.deleteMessages(current, ids, { everyone });
    if (xs.length) await chat.deleteTransfers(current, xs, xfer);
    toast(keys.length === 1 ? 'Deleted' : `${keys.length} deleted`, { ico: 'trash-2' });
  }

  async function refresh() {
    if (!current) return;
    const top = el.msgs.scrollTop, id = current;
    await primeLast(); await open(id);
    el.msgs.scrollTop = top;
  }

  function startSelect(key) {
    selecting = true; selected.clear();
    el.thread.classList.add('selecting');
    if (key) { selected.add(key); nodeOf(key)?.classList.add('sel'); }
    paintHead();
  }
  function endSelect() {
    if (!selecting) return;
    selecting = false; selected.clear();
    el.thread.classList.remove('selecting');
    el.msgs.querySelectorAll('.msg.sel').forEach(n => n.classList.remove('sel'));
    paintHead();
  }
  el.msgs.addEventListener('click', e => {
    if (!selecting) return;
    const node = e.target.closest('.msg');
    if (!node || node.classList.contains('day')) return;
    e.preventDefault(); e.stopPropagation();
    const k = keyOfNode(node);
    if (selected.has(k)) selected.delete(k); else selected.add(k);
    node.classList.toggle('sel', selected.has(k));
    if (!selected.size) endSelect(); else paintHead();
  }, true);

  function confirmDelete() {
    const keys = [...selected]; if (!keys.length) return;
    const everyone = isLive(current) && keys.every(k => { const n = nodeOf(k); return n?.dataset.id && n.classList.contains('out') && !n.classList.contains('sys'); });
    const d = dialog({
      title: `Delete ${keys.length === 1 ? 'this message' : keys.length + ' messages'}?`,
      body: h('p.muted', null, 'They are removed from this device. Files you already saved to your downloads are not affected.'),
      footer: [
        h('button.btn.ghost', { onclick: () => d.close() }, 'Cancel'),
        everyone && h('button.btn.danger', { onclick: () => { d.close(); deleteKeys(keys, true); }, html: 'Delete for everyone' }),
        h('button.btn.danger', { onclick: () => { d.close(); deleteKeys(keys, false); }, html: 'Delete for me' }),
      ].filter(Boolean),
    });
  }

  function confirmClear() {
    const d = dialog({
      title: 'Clear this chat?',
      body: h('p.muted', null, 'Every message and transfer in this conversation is removed from this device. The other device keeps its own copy.'),
      footer: [
        h('button.btn.ghost', { onclick: () => d.close() }, 'Cancel'),
        h('button.btn.danger', { html: 'Clear chat', onclick: async () => {
          d.close();
          for (const [x, r] of [...xfer.items]) if (r.peer === current && !['waiting', 'active', 'paused'].includes(r.status)) xfer.items.delete(x);
          await chat.remove(current);
          toast('Chat cleared', { ico: 'trash-2' });
        } }),
      ],
    });
  }

  el.msgs.addEventListener('contextmenu', e => {
    const node = e.target.closest('.msg');
    if (!node || node.classList.contains('day') || e.target.closest('a, video, audio')) return;
    e.preventDefault(); messageMenu(node, e.clientX, e.clientY);
  });
  let lp = 0;
  el.msgs.addEventListener('touchstart', e => {
    const node = e.target.closest('.msg');
    if (!node || node.classList.contains('day') || selecting || e.target.closest('a, video, audio, button, input')) return;
    const t = e.touches[0];
    clearTimeout(lp);
    lp = setTimeout(() => { navigator.vibrate?.(15); messageMenu(node, t.clientX, t.clientY); }, 450);
  }, { passive: true });
  for (const ev of ['touchmove', 'touchend', 'touchcancel']) el.msgs.addEventListener(ev, () => clearTimeout(lp), { passive: true });

  // ── Replying to a message ──
  let replyTo = null;
  function startReply(m) {
    replyTo = { id: m.id, text: m.text, mine: m.dir === 'out' };
    el.replyBar.hidden = false;
    el.replyBar.replaceChildren(
      h('div.rb-t', null, h('b', null, replyTo.mine ? 'Replying to yourself' : `Replying to ${peerOf(current)?.name || 'them'}`), h('span', null, m.text.slice(0, 120))),
      h('button.iconbtn', { type: 'button', 'aria-label': 'Cancel reply', onclick: clearReply, html: icon('x', 's') }));
    el.input.focus();
  }
  function clearReply() { replyTo = null; el.replyBar.hidden = true; el.replyBar.replaceChildren(); }

  // ── Search inside this chat: hides every message that does not match ──
  function applySearch(q) {
    const needle = q.trim().toLowerCase();
    let hits = 0;
    for (const n of el.msgs.querySelectorAll('.msg')) {
      if (!needle) { n.hidden = false; continue; }
      if (n.classList.contains('day')) { n.hidden = true; continue; }
      const ok = (n.querySelector('.txt, .sys-pill b, .xf-file b')?.textContent || '').toLowerCase().includes(needle);
      n.hidden = !ok; if (ok) hits++;
    }
    const c = el.search.querySelector('.ts-count'); if (c) c.textContent = needle ? `${hits} found` : '';
  }
  function openSearch() {
    el.search.hidden = false;
    const input = h('input.field', { type: 'search', placeholder: 'Search this chat', 'aria-label': 'Search this chat', oninput: () => applySearch(input.value) });
    el.search.replaceChildren(input, h('span.ts-count', { 'aria-live': 'polite' }), h('button.iconbtn', { type: 'button', 'aria-label': 'Close search', onclick: closeSearch, html: icon('x', 's') }));
    input.focus();
  }
  function closeSearch() { if (el.search.hidden) return; el.search.hidden = true; el.search.replaceChildren(); applySearch(''); }

  async function timeline(id) {
    const items = [];
    for (const m of await chat.history(id)) items.push({ at: m.at, m });
    const live = new Map([...xfer.items.values()].filter(r => r.peer === id).map(r => [r.x, r]));
    for (const r of await store.all('history')) if (r.peer === id && !live.has(r.id)) items.push({ at: r.at, r });
    for (const r of live.values()) items.push({ at: r.createdAt, r });
    return items.sort((a, b) => a.at - b.at);
  }

  async function open(id) {
    if (id !== current) endSelect();
    current = id;
    const p = peerOf(id);
    el.thread.classList.toggle('open', !!id);
    root.classList.toggle('thread-open', !!id);
    el.empty.hidden = !!id;
    [el.head, el.msgs, el.form, el.stripCv].forEach(n => { n.hidden = !id; });
    if (!id || !p) { renderList(); return; }
    chat.open = id; chat.markRead(id);
    clearReply(); closeSearch();
    el.input.value = chat.draft(id); autosize();
    paintHead();
    el.msgs.innerHTML = '';
    let prev = null;
    const items = await timeline(id);
    if (current !== id) return;
    curDay = '';
    for (const it of items) {
      ensureDay(it.at);
      if (it.m) { el.msgs.append(bubble(it.m, prev)); prev = it.m; }
      else { const r = it.r; el.msgs.append(xferNode(r, prev)); prev = { dir: r.dir, at: it.at }; }
    }
    if (!items.length) el.msgs.append(h('div.thread-hint', { html: `${icon('message-square')}<span>Say hello, or drop a photo or file here. Everything you send shows up in this chat.</span>` }));
    el.msgs.scrollTop = el.msgs.scrollHeight;
    renderList(); updateState();
    if (matchMedia('(hover: hover)').matches) el.input.focus();
  }

  function paintHead() {
    const p = peerOf(current); if (!p) return;
    const live = isLive(current), typing = chat.typing.has(current);
    el.head.innerHTML = '';
    if (selecting) {
      el.head.append(
        h('button.iconbtn', { 'aria-label': 'Cancel selection', onclick: endSelect, html: icon('x') }),
        h('div.grow-t', { html: `<b>${selected.size} selected</b>` }),
        h('button.btn.sm.danger', { disabled: !selected.size, onclick: confirmDelete, html: `${icon('trash-2', 's')}Delete` }),
      );
      return;
    }
    el.head.append(
      h('button.iconbtn.back', { 'aria-label': 'Back to conversations', onclick: back, html: icon('chevron-left') }),
      h('div', { html: mark(current, p.kind, 42) }),
      h('div.grow-t', { html: `<b>${esc(p.name)}</b><small class="${typing ? 'typing' : ''}">${typing ? 'typing…' : live ? 'Connected' : 'Offline'}${chat.isMuted(current) && !typing ? ' · Muted' : ''}</small>` }),
      h('button.iconbtn', { 'aria-label': 'Voice call', disabled: !live, onclick: () => import('./call.js').then(m => m.startCall(current, false)), html: icon('phone') }),
      h('button.iconbtn', { 'aria-label': 'Video call', disabled: !live, onclick: () => import('./call.js').then(m => m.startCall(current, true)), html: icon('video') }),
      h('button.iconbtn', { 'aria-label': 'More options', 'aria-haspopup': 'menu', onclick: e => { const r = e.currentTarget.getBoundingClientRect(); showMenu([['Search in chat', 'search', openSearch], [chat.isMuted(current) ? 'Unmute notifications' : 'Mute notifications', chat.isMuted(current) ? 'bell' : 'bell-off', () => { chat.setMuted(current, !chat.isMuted(current)); toast(chat.isMuted(current) ? 'Muted. You will still see unread counts.' : 'Notifications on', { ico: chat.isMuted(current) ? 'bell-off' : 'bell' }); paintHead(); }], ['Select messages', 'circle-check', () => startSelect()], ['Clear chat', 'trash-2', confirmClear, true]], r.right - 190, r.bottom + 6); }, html: icon('ellipsis') }),
    );
  }

  function updateState() {
    if (!current) return;
    const live = isLive(current);
    el.input.disabled = false; el.send.disabled = false; el.attach.disabled = !live;          // you can always write; messages wait and go out when they are back
    el.notice.hidden = live;
    const name = peerOf(current)?.name || 'this device';
    el.notice.textContent = `${name} is offline. Messages you write now will send when they are back. Files need a live connection.`;
    ambient.setLive(live);
    strip.set(live ? [{ id: current, state: 'connected' }] : [], new Map());
    paintHead();
  }

  el.form.addEventListener('submit', e => {
    e.preventDefault();
    const text = el.input.value;
    if (!current || !text.trim()) return;
    chat.send(current, text, replyTo);
    clearReply(); chat.setDraft(current, '');
    el.input.value = ''; autosize();
  });
  el.input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); el.form.requestSubmit(); } });
  el.input.addEventListener('input', () => { autosize(); if (current) { chat.notifyTyping(current); chat.setDraft(current, el.input.value); } });
  const autosize = () => { el.input.style.height = 'auto'; el.input.style.height = Math.min(140, el.input.scrollHeight) + 'px'; };
  el.attach.addEventListener('click', () => {
    const pick = document.getElementById('filePick');
    pick.onchange = () => { if (pick.files.length && current) sendFiles(current, [...pick.files]); pick.value = ''; };
    pick.click();
  });

  chat.on('message', m => {
    last.set(m.peer, m);
    if (m.peer === current) {
      const lc = el.msgs.lastElementChild;
      const prev = lc && !lc.classList.contains('day') && { dir: lc.classList.contains('out') ? 'out' : 'in', at: last.get(m.peer).at - 1000 };
      el.msgs.querySelector('.thread-hint')?.remove();
      ensureDay(m.at);
      el.msgs.append(bubble(m, prev));
      el.msgs.scrollTop = el.msgs.scrollHeight;
      if (m.dir === 'in' && m.kind !== 'call') chat.markRead(m.peer);
    }
    renderList();
  });
  chat.on('updated', m => {
    if (m.peer !== current) return;
    const node = el.msgs.querySelector(`.msg[data-id="${m.id}"]`); if (!node) return;
    const near = el.msgs.scrollHeight - el.msgs.scrollTop - el.msgs.clientHeight < 200;
    const fresh = bubble(m, node.classList.contains('grouped') ? { dir: m.dir, at: m.at - 1000 } : null);
    node.replaceWith(fresh);
    if (near) el.msgs.scrollTop = el.msgs.scrollHeight;
  });
  let listT = 0;
  xfer.on('update', r => {
    last.set(r.peer, { at: r.createdAt, dir: r.dir, text: fileLabel(r.files), kind: 'file' });
    if (r.peer === current) { el.msgs.querySelector('.thread-hint')?.remove(); upsertX(r); if (r.dir === 'in' && r.status === 'waiting') chat.markRead(r.peer); }
    clearTimeout(listT); listT = setTimeout(renderList, 400);
  });

  // Drop files on the thread, or paste an image, to send it.
  el.thread.addEventListener('dragover', e => { if (current && isLive(current) && e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); el.thread.classList.add('drop'); } });
  el.thread.addEventListener('dragleave', e => { if (e.target === el.thread) el.thread.classList.remove('drop'); });
  el.thread.addEventListener('drop', e => {
    el.thread.classList.remove('drop');
    if (!current || !e.dataTransfer?.files?.length) return;
    e.preventDefault(); sendFiles(current, [...e.dataTransfer.files]);
  });
  el.input.addEventListener('paste', e => {
    const files = [...(e.clipboardData?.files || [])];
    if (!files.length || !current) return;
    e.preventDefault(); sendFiles(current, files);
  });
  chat.on('typing', id => { if (id === current) paintHead(); });
  chat.on('unread', renderList);
  chat.on('cleared', id => { last.delete(id); if (id === current) refresh(); else renderList(); });
  chat.on('deleted', id => { if (id === current) refresh(); else primeLast(); });
  for (const e of ['peer:add', 'peer:update', 'peer:remove', 'link:state']) hub.on(e, () => { renderList(); updateState(); });
  bus.on('known', renderList);
  primeLast();
  open(null);
  return { show: id => open(id || null) };
}
