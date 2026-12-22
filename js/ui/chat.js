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

export function mount(root) {
  let current = null;
  const last = new Map();             // peerId -> last message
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
  el.form = h('form.composer', null, el.attach, el.input, el.send);
  el.empty = h('div.thread-empty', { html: `${icon('message-square', 'l')}<b>Pick a device to message</b><span>Chats are stored on this device only.</span>` });
  el.thread = h('section.chat-thread', null, el.bg, el.head, el.stripCv, el.msgs, el.notice, el.form, el.empty);
  const back = () => { location.hash = '#/chat'; };
  root.append(
    h('aside.chat-list', null, h('div.chat-list-head', null, h('h2', null, 'Messages')), el.list),
    el.thread,
  );
  const ambient = new AmbientField(el.bg);
  const strip = new LinkStrip(el.stripCv);

  async function primeLast() {
    for (const [peer, e] of await lastByPeer()) last.set(peer, e);
    renderList();
  }

  function rows() {
    const map = new Map();
    for (const k of Object.values(known.map)) map.set(k.id, { ...k, live: isLive(k.id) });
    for (const p of hub.peerList) map.set(p.id, { ...p, live: isLive(p.id) });
    return [...map.values()].sort((a, b) => (b.live - a.live) || ((last.get(b.id)?.at || 0) - (last.get(a.id)?.at || 0)));
  }

  function renderList() {
    const r = rows();
    el.list.innerHTML = r.length ? '' : `<div class="empty">${icon('users')}<span><b>No devices yet</b><br>Connect a device to start a conversation.</span></div>`;
    for (const p of r) {
      const lm = last.get(p.id), un = chat.unread.get(p.id) || 0;
      el.list.append(h('button.conv' + (p.id === current ? '.active' : ''), { onclick: () => { location.hash = `#/chat/${p.id}`; }, html:
        `${mark(p.id, p.kind, 44)}<span class="grow-t"><b>${esc(p.name)}</b><small>${esc(lm ? (lm.dir === 'out' ? 'You: ' : '') + lm.text : p.live ? 'Connected' : 'Offline')}</small></span><span class="conv-meta">${lm ? `<small>${timeAgo(lm.at)}</small>` : ''}${un ? `<span class="count">${un}</span>` : ''}<span class="dot ${p.live ? 'on' : ''}"></span></span>` }));
    }
  }

  const clock = at => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  function bubble(m, prev) {
    if (m.kind === 'call') {
      return h('div.msg.sys' + (m.missed ? '.missed' : ''), { dataset: { id: m.id }, html: `<span class="sys-pill">${icon(m.missed ? 'phone-off' : m.video ? 'video' : 'phone', 's')}<b>${esc(m.text)}</b><small>${clock(m.at)}</small></span>` });
    }
    const group = prev && prev.dir === m.dir && m.at - prev.at < 180000;
    const copy = m.via === 'text' ? `<button class="bubble-copy" data-act="copy" data-id="${m.id}" aria-label="Copy text">${icon('copy', 's')}Copy</button>` : '';
    return h('div.msg.' + m.dir + (group ? '.grouped' : ''), { dataset: { id: m.id }, html: `<div class="bubble">${linkify(m.text)}</div><span class="stamp">${clock(m.at)}${m.failed ? ' · not delivered' : ''}</span>${copy}` });
  }

  // ── File and media bubbles ──
  const urls = new WeakMap();
  const urlFor = file => { let u = urls.get(file); if (!u) { u = URL.createObjectURL(file); urls.set(file, u); } return u; };
  const keyOf = r => r.x || r.id;
  const srcOf = (r, f) => (r.x ? (r.dir === 'in' ? f.result?.file : xfer.sourceFile(r.x, f.i)) : null) || null;

  function sigOf(r) {
    return [r.status, (r.files || []).map(f => (srcOf(r, f) ? 1 : 0) + (f.saved ? 's' : '')).join('')].join('|');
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
        return `<div class="xf-bar" role="progressbar" aria-label="Transfer progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div><div class="xf-row"><span class="xf-st">${pct}% · ${formatBytes(r.bytes)} of ${formatBytes(r.total)}${r.speed > 1 ? ' · ' + rateText(r.speed) : ''}${r.eta != null ? ' · ' + etaText(r.eta) : ''}</span>${cancel}</div>`;
      case 'paused':
        return `<div class="xf-bar paused" role="progressbar" aria-label="Transfer paused" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div><div class="xf-row"><span class="xf-st">Paused at ${pct}% · waiting for the connection</span>${cancel}</div>`;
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
    node.innerHTML = `<div class="bubble media">${mediaHtml(r)}<div class="xf-foot" aria-live="off">${footHtml(r)}</div></div><span class="stamp">${clock(at)}</span>`;
  }

  function upsertX(r) {
    const key = keyOf(r);
    let node = el.msgs.querySelector(`.msg.xf[data-x="${key}"]`);
    if (node) { paintX(node, r, false); return; }
    const nearEnd = el.msgs.scrollHeight - el.msgs.scrollTop - el.msgs.clientHeight < 160;
    const lastEl = el.msgs.lastElementChild;
    const prev = lastEl && !lastEl.classList.contains('sys') ? { dir: lastEl.classList.contains('out') ? 'out' : 'in', at: (r.createdAt || r.at) - 1000 } : null;
    el.msgs.append(xferNode(r, prev));
    if (nearEnd || r.dir === 'out') el.msgs.scrollTop = el.msgs.scrollHeight;
  }

  el.msgs.addEventListener('click', async e => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const node = b.closest('.msg'); if (!node) return;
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
      case 'save': saveReceived(rec); paintX(node, rec, true); break;
      case 'zip': saveZip(rec).then(() => paintX(node, rec, true)); break;
      case 'view': {
        const f = rec.files.find(f => f.i === Number(b.dataset.i)), src = f && srcOf(rec, f); if (!src) break;
        dialog({ title: f.name, body: h('div.xf-view', { html: `<img src="${urlFor(src)}" alt="${esc(f.name)}">` }), footer: rec.dir === 'in' ? [h('button.btn', { onclick: () => { saveReceived({ ...rec, files: [f] }); f.saved = true; paintX(node, rec, true); }, html: `${icon('download', 's')}Save` })] : undefined });
        break;
      }
    }
  });

  async function timeline(id) {
    const items = [];
    for (const m of await chat.history(id)) items.push({ at: m.at, m });
    const live = new Map([...xfer.items.values()].filter(r => r.peer === id).map(r => [r.x, r]));
    for (const r of await store.all('history')) if (r.peer === id && !live.has(r.id)) items.push({ at: r.at, r });
    for (const r of live.values()) items.push({ at: r.createdAt, r });
    return items.sort((a, b) => a.at - b.at);
  }

  async function open(id) {
    current = id;
    const p = hub.peers.get(id) || known.map[id];
    el.thread.classList.toggle('open', !!id);
    root.classList.toggle('thread-open', !!id);
    el.empty.hidden = !!id;
    [el.head, el.msgs, el.form, el.stripCv].forEach(n => { n.hidden = !id; });
    if (!id || !p) { renderList(); return; }
    chat.open = id; chat.markRead(id);
    paintHead();
    el.msgs.innerHTML = '';
    let prev = null;
    const items = await timeline(id);
    if (current !== id) return;
    for (const it of items) {
      if (it.m) { el.msgs.append(bubble(it.m, prev)); prev = it.m; }
      else { const r = it.r; el.msgs.append(xferNode(r, prev)); prev = { dir: r.dir, at: it.at }; }
    }
    if (!items.length) el.msgs.append(h('div.thread-hint', { html: `${icon('message-square')}<span>Say hello, or drop a photo or file here. Everything you send shows up in this chat.</span>` }));
    el.msgs.scrollTop = el.msgs.scrollHeight;
    renderList(); updateState();
    if (matchMedia('(hover: hover)').matches) el.input.focus();
  }

  function paintHead() {
    const p = hub.peers.get(current) || known.map[current]; if (!p) return;
    const live = isLive(current), typing = chat.typing.has(current);
    el.head.innerHTML = '';
    el.head.append(
      h('button.iconbtn.back', { 'aria-label': 'Back to conversations', onclick: back, html: icon('chevron-left') }),
      h('div', { html: mark(current, p.kind, 42) }),
      h('div.grow-t', { html: `<b>${esc(p.name)}</b><small class="${typing ? 'typing' : ''}">${typing ? 'typing…' : live ? 'Connected' : 'Offline'}</small>` }),
      h('button.iconbtn', { 'aria-label': 'Voice call', disabled: !live, onclick: () => import('./call.js').then(m => m.startCall(current, false)), html: icon('phone') }),
      h('button.iconbtn', { 'aria-label': 'Video call', disabled: !live, onclick: () => import('./call.js').then(m => m.startCall(current, true)), html: icon('video') }),
    );
  }

  function updateState() {
    if (!current) return;
    const live = isLive(current);
    el.input.disabled = !live; el.send.disabled = !live; el.attach.disabled = !live;
    el.notice.hidden = live;
    const name = (hub.peers.get(current) || known.map[current])?.name || 'this device';
    el.notice.textContent = `${name} is offline. You can read the conversation, but sending needs a live connection.`;
    ambient.setLive(live);
    strip.set(live ? [{ id: current, state: 'connected' }] : [], new Map());
    paintHead();
  }

  el.form.addEventListener('submit', e => {
    e.preventDefault();
    const text = el.input.value;
    if (!current || !text.trim()) return;
    chat.send(current, text);
    el.input.value = ''; autosize();
  });
  el.input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); el.form.requestSubmit(); } });
  el.input.addEventListener('input', () => { autosize(); if (current) chat.notifyTyping(current); });
  const autosize = () => { el.input.style.height = 'auto'; el.input.style.height = Math.min(140, el.input.scrollHeight) + 'px'; };
  el.attach.addEventListener('click', () => {
    const pick = document.getElementById('filePick');
    pick.onchange = () => { if (pick.files.length && current) sendFiles(current, [...pick.files]); pick.value = ''; };
    pick.click();
  });

  chat.on('message', m => {
    last.set(m.peer, m);
    if (m.peer === current) {
      const prev = el.msgs.lastElementChild && { dir: el.msgs.lastElementChild.classList.contains('out') ? 'out' : 'in', at: last.get(m.peer).at - 1000 };
      el.msgs.querySelector('.thread-hint')?.remove();
      el.msgs.append(bubble(m, prev));
      el.msgs.scrollTop = el.msgs.scrollHeight;
      if (m.dir === 'in' && m.kind !== 'call') chat.markRead(m.peer);
    }
    renderList();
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
  chat.on('cleared', id => { last.delete(id); if (id === current) el.msgs.innerHTML = ''; renderList(); });
  for (const e of ['peer:add', 'peer:update', 'peer:remove', 'link:state']) hub.on(e, () => { renderList(); updateState(); });
  bus.on('known', renderList);
  primeLast();
  open(null);
  return { show: id => open(id || null) };
}
