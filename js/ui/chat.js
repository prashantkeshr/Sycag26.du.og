import { hub, chat, known, bus } from '../app.js';
import { store } from '../store.js';
import { h, icon, esc, toast } from './dom.js';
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
  el.msgs = h('div.messages');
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
    for (const m of await store.all('chat')) last.set(m.peer, m);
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

  function bubble(m, prev) {
    const group = prev && prev.dir === m.dir && m.at - prev.at < 180000;
    const t = new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return h('div.msg.' + m.dir + (group ? '.grouped' : ''), { dataset: { id: m.id }, html: `<div class="bubble">${linkify(m.text)}</div><span class="stamp">${t}${m.failed ? ' · not delivered' : ''}</span>` });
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
    for (const m of await chat.history(id)) { el.msgs.append(bubble(m, prev)); prev = m; }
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
      el.msgs.append(bubble(m, prev));
      el.msgs.scrollTop = el.msgs.scrollHeight;
      if (m.dir === 'in') chat.markRead(m.peer);
    } else if (m.dir === 'in') { sounds.message(); toast(`${(hub.peers.get(m.peer) || known.map[m.peer])?.name || 'Device'}: ${m.text.slice(0, 60)}`, { ico: 'message-square' }); }
    renderList();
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
