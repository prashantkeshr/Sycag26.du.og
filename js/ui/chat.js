import { hub, chat, xfer, known, bus, spaces } from '../app.js';
import { shareLink, formatCode } from '../core/crypto.js';
import { store } from '../store.js';
import { h, icon, esc, toast, dialog, fileIcon, copyText } from './dom.js';
import { formatBytes } from '../core/util.js';
import { saveReceived, saveZip, zippable } from './save.js';
import { lastByPeer, kindOf, fileLabel, rateText, etaText } from './convo.js';
import { mark } from './marks.js';
import { AmbientField, LinkStrip } from './fields.js';
import { sendFiles, qrSvg, openScan, joinWithCode } from './dialogs.js';
import { timeAgo } from './dom.js';
import { sounds } from './sound.js';
import { chatTheme, applyChatTheme, openChatAppearance } from './chat-theme.js';
import { openEmoji, QUICK } from './emoji.js';
import { recordVoice, canRecord } from './voice.js';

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
  let curDay = '', selecting = false, filter = 'all', query = '', editing = null, pendingJump = null, away = 0;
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
  el.emoji = h('button.iconbtn', { type: 'button', 'aria-label': 'Emoji', title: 'Emoji', html: icon('smile') });
  el.mic = h('button.btn.primary.icon.mic', { type: 'button', 'aria-label': 'Record a voice message', title: 'Record a voice message', html: icon('mic'), hidden: !canRecord() });
  el.fab = h('button.fab', { type: 'button', hidden: '', 'aria-label': 'Jump to the latest message', html: icon('chevron-down') });
  el.form = h('form.composer', null, el.attach, el.emoji, el.input, el.send, el.mic);
  el.empty = h('div.thread-empty', { html: `${icon('message-square', 'l')}<b>Pick a device to message</b><span>Chats are stored on this device only.</span>` });
  el.thread = h('section.chat-thread', null, el.bg, el.head, el.search, el.stripCv, el.msgs, el.fab, el.notice, el.replyBar, el.form, el.empty);
  const back = () => { location.hash = '#/chat'; };
  el.q = h('input.field', { type: 'search', placeholder: 'Search or start a chat', 'aria-label': 'Search chats', oninput: () => { query = el.q.value.trim().toLowerCase(); renderList(); } });
  el.filters = h('div.chips.cl-filters', { role: 'group', 'aria-label': 'Filter chats' });
  el.listHead = h('div.chat-list-head', null,
    h('div.clh-top', null, h('h2', null, 'Messages'), h('div.clh-btns', null,
      h('button.iconbtn', { type: 'button', 'aria-label': 'Starred messages', title: 'Starred messages', onclick: () => openStarred(), html: icon('star') }),
      h('button.iconbtn', { type: 'button', 'aria-label': 'Chat appearance', title: 'Chat appearance: wallpaper, colours, text size', onclick: () => openChatAppearance({ onChange: themeNow }), html: icon('palette') }))),
    el.q, el.filters);
  const themeNow = () => applyChatTheme(el.thread, current);
  root.append(
    h('aside.chat-list', null, el.listHead, el.list),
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
    for (const k of Object.values(known.map)) if (k?.id) map.set(k.id, { ...k, live: isLive(k.id) });
    for (const p of hub.peerList) if (p?.id) map.set(p.id, { ...p, live: isLive(p.id) });
    for (const id of last.keys()) if (id && !map.has(id)) map.set(id, { ...peerOf(id), live: false });     // chats with a device that was forgotten
    return [...map.values()].sort((a, b) => (chat.isPinned(b.id) - chat.isPinned(a.id)) || ((last.get(b.id)?.at || 0) - (last.get(a.id)?.at || 0)) || (b.live - a.live));
  }

  function chatMenu(id, x, y) {
    const p = peerOf(id); if (!p) return;
    showMenu([
      [chat.isPinned(id) ? 'Unpin chat' : 'Pin chat to the top', 'pin', () => chat.setPinned(id, !chat.isPinned(id))],
      [chat.isMuted(id) ? 'Unmute notifications' : 'Mute notifications', chat.isMuted(id) ? 'bell' : 'bell-off', () => { chat.setMuted(id, !chat.isMuted(id)); renderList(); paintHead(); }],
      [chat.isArchived(id) ? 'Move out of archive' : 'Archive chat', 'archive', () => { chat.setArchived(id, !chat.isArchived(id)); toast(chat.isArchived(id) ? 'Chat archived. It comes back when they write.' : 'Chat restored', { ico: 'archive' }); }],
    ], x, y);
  }

  function renderList() {
    const all = rows(), archived = all.filter(p => chat.isArchived(p.id)), live = all.filter(p => !chat.isArchived(p.id));
    const counts = { all: live.length, unread: live.filter(p => chat.unread.get(p.id)).length, archived: archived.length };
    if (filter === 'archived' && !archived.length) filter = 'all';
    el.filters.replaceChildren(...[['all', 'All'], ['unread', counts.unread ? `Unread ${counts.unread}` : 'Unread'], ...(archived.length ? [['archived', `Archived ${archived.length}`]] : [])].map(([k, l]) =>
      h('button.chip', { type: 'button', 'aria-pressed': String(filter === k), onclick: () => { filter = k; renderList(); } }, l)));
    let r = filter === 'archived' ? archived : filter === 'unread' ? live.filter(p => chat.unread.get(p.id)) : live;
    if (query) r = (filter === 'all' ? all : r).filter(p => (p.name || '').toLowerCase().includes(query) || (last.get(p.id)?.text || '').toLowerCase().includes(query));
    el.list.innerHTML = r.length ? '' : `<div class="empty">${icon(all.length ? 'search' : 'users')}<span><b>${all.length ? 'Nothing here' : 'No devices yet'}</b><br>${all.length ? (query ? 'No chat matches that search.' : filter === 'unread' ? 'You have read everything.' : '') : 'Connect a device to start a conversation.'}</span></div>`;
    for (const p of r) {
      const lm = last.get(p.id), un = chat.unread.get(p.id) || 0, typing = chat.typing.has(p.id);
      const sub = typing ? '<span class="typing">typing…</span>' : esc(lm ? (lm.dir === 'out' ? 'You: ' : '') + (lm.kind === 'file' ? '' : '') + lm.text : p.live ? 'Connected' : 'Offline');
      const node = h('button.conv' + (p.id === current ? '.active' : ''), { onclick: () => { location.hash = `#/chat/${p.id}`; }, html:
        `${mark(p.id, p.kind, 44)}<span class="grow-t"><b>${esc(p.name)}</b><small>${sub}</small></span><span class="conv-meta">${lm ? `<small class="when${un ? ' new' : ''}">${listTime(lm.at)}</small>` : ''}<span class="cm-row">${chat.isMuted(p.id) ? icon('bell-off', 's') : ''}${chat.isPinned(p.id) ? icon('pin', 's') : ''}${un ? `<span class="count">${un}</span>` : ''}<span class="dot ${p.live ? 'on' : ''}"></span></span></span>` });
      node.addEventListener('contextmenu', e => { e.preventDefault(); chatMenu(p.id, e.clientX, e.clientY); });
      let lpt = 0;
      node.addEventListener('touchstart', e => { const tt = e.touches[0]; clearTimeout(lpt); lpt = setTimeout(() => { navigator.vibrate?.(15); node.dataset.held = '1'; chatMenu(p.id, tt.clientX, tt.clientY); }, 500); }, { passive: true });
      for (const ev of ['touchmove', 'touchend', 'touchcancel']) node.addEventListener(ev, () => clearTimeout(lpt), { passive: true });
      node.addEventListener('click', e => { if (node.dataset.held) { e.preventDefault(); e.stopImmediatePropagation(); delete node.dataset.held; } }, true);
      el.list.append(node);
    }
  }

  const previewHtml = lp => lp ? `<a class="lp" href="${esc(lp.url)}" target="_blank" rel="noopener noreferrer">${lp.img ? `<img src="${lp.img}" alt="" loading="lazy">` : ''}<span class="lp-b"><b>${esc(lp.title || lp.host)}</b>${lp.desc ? `<small>${esc(lp.desc)}</small>` : ''}<em>${esc(lp.site || lp.host)}</em></span></a>` : '';
  const reactBtn = `<button class="msg-react" type="button" data-act="react" aria-label="React" title="React">${icon('smile', 's')}</button>`;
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
    const tick = m.dir === 'out' ? (m.failed ? '<i class="bad" title="Not delivered">!</i>' : m.queued ? `<i class="wait" title="Will send when they are back online">${icon('clock', 's')}</i>` : m.read ? `<i class="dlv rd" title="Read">${icon('check-check', 's')}</i>` : m.delivered ? `<i class="dlv" title="Delivered">${icon('check-check', 's')}</i>` : icon('check', 's')) : '';
    const quote = m.reply ? `<button type="button" class="quote" data-act="jump" data-id="${esc(m.reply.id)}"><b>${m.reply.who === 'you' ? 'You' : esc(peerOf(m.peer)?.name || 'Them')}</b><span>${esc(m.reply.text)}</span></button>` : '';
    const fwd = m.fwd ? `<span class="fwd">${icon('forward', 's')}Forwarded</span>` : '';
    const rx = m.reactions ? [...new Set([m.reactions.them, m.reactions.me].filter(Boolean))] : [];
    const rxHtml = rx.length ? `<div class="rxs">${rx.map(e => { const n = (m.reactions.them === e) + (m.reactions.me === e); return `<button type="button" class="rx${m.reactions.me === e ? ' me' : ''}" data-act="rx" data-e="${e}" aria-label="Reaction ${e}${n > 1 ? ', both of you' : ''}">${e}${n > 1 ? `<small>${n}</small>` : ''}</button>`; }).join('')}</div>` : '';
    const meta = `${m.starred ? `<i class="st" title="Starred">${icon('star', 's')}</i>` : ''}${m.edited ? '<em class="ed">Edited</em>' : ''}`;
    return h('div.msg.' + m.dir + (group ? '.grouped' : '') + (rx.length ? '.has-rx' : ''), { dataset: { id: m.id }, html: `${reactBtn}${moreBtn}<div class="bubble">${fwd}${quote}${previewHtml(m.lp)}<span class="txt">${linkify(m.text)}</span><span class="tm">${m.failed ? 'Not delivered ' : m.queued ? 'Will send when online ' : ''}${meta}${clock(m.at)}${tick}</span></div>${rxHtml}${copy}` });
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
    if (b.dataset.act === 'react') { const r = b.getBoundingClientRect(); reactionBar(node.dataset.id, r); return; }
    if (b.dataset.act === 'rx') { react(node.dataset.id, b.dataset.e); return; }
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

  function showMenu(items, x, y, head) {
    closeMenu();
    menu = h('div.ctx', { role: 'menu' }, head, ...items.map(([label, ico, fn, danger]) =>
      h('button' + (danger ? '.danger' : ''), { role: 'menuitem', type: 'button', onclick: () => { closeMenu(); fn(); }, html: `${icon(ico, 's')}<span>${label}</span>` })));
    menu.style.pointerEvents = 'none';                       // a finger lifting after a long press must not tap an item
    document.body.append(menu);
    const r = menu.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
    setTimeout(() => { if (menu) menu.style.pointerEvents = ''; }, 350);
    menu.querySelector('button')?.focus();
  }

  const EDIT_MS = 15 * 60 * 1000;
  async function messageMenu(node, x, y) {
    if (selecting) return;
    const key = keyOfNode(node), isX = !!node.dataset.x, out = node.classList.contains('out');
    const textual = !isX && !node.classList.contains('sys');
    const busy = isX && ['waiting', 'active', 'paused'].includes(xfer.get(key)?.status);
    const m = textual ? (await chat.history(current)).find(v => v.id === key) : null;
    if (textual && !m) return;
    const items = [];
    if (m) {
      items.push(['Reply', 'reply', () => startReply(m)]);
      items.push(['Copy', 'copy', () => copyText(m.text, 'Copied')]);
      items.push(['Forward', 'forward', () => forwardTexts([m])]);
      items.push([m.starred ? 'Remove star' : 'Star', 'star', async () => { const on = await chat.toggleStar(current, key); toast(on ? 'Starred. Find it from the star at the top of your chats.' : 'Star removed', { ico: 'star' }); }]);
      if (out && Date.now() - m.at < EDIT_MS && true) items.push(['Edit', 'pencil', () => startEdit(m)]);
    }
    items.push(['Select', 'circle-check', () => startSelect(key)]);
    if (!busy) {
      items.push(['Delete for me', 'trash-2', () => deleteKeys([key], false), true]);
      if (textual && out) items.push(['Delete for everyone', 'trash-2', () => deleteKeys([key], true), true]);
    }
    showMenu(items, x, y, m ? quickBar(m) : null);
  }

  // The row of quick reactions above the menu, as in WhatsApp.
  function quickBar(m, onDone) {
    const mine = m.reactions?.me;
    return h('div.rbar', { role: 'group', 'aria-label': 'React' },
      ...QUICK.map(e => h('button.rb' + (mine === e ? '.on' : ''), { type: 'button', 'aria-label': e, 'aria-pressed': String(mine === e), onclick: () => { closeMenu(); react(m.id, e); onDone?.(); } }, e)),
      h('button.rb.more', { type: 'button', 'aria-label': 'More emoji', onclick: ev => { const a = ev.currentTarget.getBoundingClientRect(); closeMenu(); const anchor = { getBoundingClientRect: () => a, contains: () => false }; openEmoji(anchor, e => react(m.id, e), { once: true }); }, html: icon('plus', 's') }));
  }
  async function reactionBar(id, rect) {
    const m = (await chat.history(current)).find(v => v.id === id); if (!m) return;
    showMenu([], rect.left - 20, rect.top - 52, quickBar(m));
    menu?.classList.add('bar-only');
  }
  async function react(id, emoji) {
    await chat.react(current, id, emoji);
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

  const textSelected = full => {
    const ids = [...selected].filter(k => { const n = nodeOf(k); return n?.dataset.id && !n.classList.contains('sys'); });
    if (!full) return ids;
    return chat.history(current).then(all => all.filter(m => ids.includes(m.id)).sort((a, b) => a.at - b.at));
  };
  async function bulkStar() {
    const ms = await textSelected(true), on = ms.some(m => !m.starred);
    for (const m of ms) if (!!m.starred !== on) await chat.toggleStar(current, m.id);
    endSelect(); toast(on ? 'Starred' : 'Stars removed', { ico: 'star' });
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
    const everyone = keys.every(k => { const n = nodeOf(k); return n?.dataset.id && n.classList.contains('out') && !n.classList.contains('sys'); });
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
  // Swipe a message to the right to reply, like WhatsApp.
  let sw = null;
  el.msgs.addEventListener('touchstart', e => {
    const node = e.target.closest('.msg.in, .msg.out');
    if (!node || selecting || node.dataset.x || node.classList.contains('sys') || e.target.closest('a, video, audio, input')) { sw = null; return; }
    const t = e.touches[0]; sw = { node, x: t.clientX, y: t.clientY, on: false, hit: false };
  }, { passive: true });
  el.msgs.addEventListener('touchmove', e => {
    if (!sw) return;
    const t = e.touches[0], dx = t.clientX - sw.x, dy = Math.abs(t.clientY - sw.y);
    if (!sw.on) { if (dy > 14 || dx < -10) { sw = null; return; } if (dx > 14) { sw.on = true; sw.node.style.transition = 'none'; } else return; }
    const d = Math.min(72, dx * .55);
    sw.node.style.transform = `translateX(${d}px)`;
    const hit = d >= 38;
    if (hit && !sw.hit) navigator.vibrate?.(8);
    sw.hit = hit; sw.node.classList.toggle('swipe-hit', hit);
  }, { passive: true });
  const endSwipe = () => {
    if (!sw) return;
    const { node, hit, on } = sw; sw = null;
    if (!on) return;
    node.style.transition = ''; node.style.transform = ''; node.classList.remove('swipe-hit');
    if (hit) chat.history(current).then(all => { const m = all.find(v => v.id === node.dataset.id); if (m) startReply(m); });
  };
  el.msgs.addEventListener('touchend', endSwipe, { passive: true });
  el.msgs.addEventListener('touchcancel', endSwipe, { passive: true });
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
  function clearReply() {
    replyTo = null; el.replyBar.hidden = true; el.replyBar.replaceChildren();
    if (editing) { editing = null; el.input.value = chat.draft(current) || ''; autosize(); syncSend(); }
  }
  function startEdit(m) {
    clearReply(); editing = { id: m.id };
    el.replyBar.hidden = false;
    el.replyBar.replaceChildren(
      h('div.rb-t', null, h('b', null, 'Editing message'), h('span', null, m.text.slice(0, 120))),
      h('button.iconbtn', { type: 'button', 'aria-label': 'Cancel edit', onclick: clearReply, html: icon('x', 's') }));
    el.input.value = m.text; autosize(); syncSend(); el.input.focus();
  }
  // The send button turns into a microphone while there is nothing written.
  function syncSend() { const has = !!el.input.value.trim() || !!editing; el.send.hidden = !has; el.mic.hidden = has || !canRecord(); }

  // ── Forwarding, stars, disappearing messages ──
  function forwardTexts(ms) {
    if (!ms.length) return;
    const picked = new Set();
    const list = rows().filter(p => peerOf(p.id)).map(p => h('button.dev-row.pick', { type: 'button', 'aria-pressed': 'false', onclick: e => { const b = e.currentTarget; if (picked.has(p.id)) picked.delete(p.id); else picked.add(p.id); b.setAttribute('aria-pressed', String(picked.has(p.id))); go.disabled = !picked.size; go.textContent = picked.size ? `Send to ${picked.size}` : 'Send'; }, html: `${mark(p.id, p.kind, 40)}<span class="grow-t"><b>${esc(p.name)}</b><small>${p.live ? 'Connected' : 'Offline. It sends when they are back.'}</small></span><span class="tick">${icon('check', 's')}</span>` }));
    const go = h('button.btn.primary', { disabled: true, onclick: () => {
      for (const id of picked) for (const m of ms) chat.send(id, m.text, null, { forwarded: true });
      d.close(); toast(picked.size === 1 ? 'Forwarded' : `Forwarded to ${picked.size} chats`, { ico: 'forward' });
    } }, 'Send');
    const d = dialog({ title: ms.length === 1 ? 'Forward message' : `Forward ${ms.length} messages`, body: h('div.dev-list', null, ...(list.length ? list : [h('p.muted', null, 'Connect a device first.')])), footer: [h('button.btn.ghost', { onclick: () => d.close() }, 'Cancel'), go] });
  }

  async function openStarred() {
    const all = await chat.starred();
    const body = all.length ? h('div.star-list', null, ...all.map(m => h('button.star-row', { type: 'button', onclick: () => { d.close(); jumpTo(m.peer, m.id); }, html: `<span class="sr-h"><b>${m.dir === 'out' ? 'You' : esc(peerOf(m.peer)?.name || 'Them')}</b>${m.dir === 'out' ? `<small>to ${esc(peerOf(m.peer)?.name || 'a device')}</small>` : ''}<small>${new Date(m.at).toLocaleDateString([], { day: 'numeric', month: 'short' })} ${clock(m.at)}</small></span><span class="sr-t">${esc(m.text.slice(0, 220))}</span>` })))
      : h('div.empty', { html: `${icon('star')}<span><b>No starred messages</b><br>Open a message menu and choose Star to keep it here.</span>` });
    const d = dialog({ title: 'Starred messages', body });
  }
  function jumpTo(peer, id) {
    if (peer === current) { flashMsg(id); return; }
    pendingJump = id; location.hash = `#/chat/${peer}`;
  }
  function flashMsg(id) { const tgt = el.msgs.querySelector(`.msg[data-id="${CSS.escape(id)}"]`); if (tgt) { tgt.scrollIntoView({ block: 'center', behavior: 'smooth' }); tgt.classList.add('flash'); setTimeout(() => tgt.classList.remove('flash'), 1400); } }

  // ── More: bring another device into this chat with a QR code or a link ──
  function inviteLink() {
    const space = spaces.invite;
    return space ? { link: shareLink(space.code, hub.me.id), code: space.code } : null;
  }
  function openInvite() {
    const inv = inviteLink(); if (!inv) { toast('Pairing is not ready yet. Try again in a moment.', { ico: 'info' }); return; }
    const canShare = typeof navigator.share === 'function';
    dialog({ title: 'Connect another device', body: h('div.qr-big', null,
      h('div.qr', { html: qrSvg(inv.link) }),
      h('div.code', null, formatCode(inv.code)),
      h('p.muted', null, `Scan this with another device, or send it the link. It joins your devices and opens a chat with ${hub.me.name}.`),
      h('div.actions', { style: 'justify-content:center;flex-wrap:wrap' },
        h('button.btn.sm', { onclick: () => copyText(inv.link, 'Link copied'), html: `${icon('link', 's')}Copy link` }),
        canShare && h('button.btn.sm', { onclick: () => navigator.share({ title: 'Dhurta Sync', text: `Chat with me on Dhurta Sync`, url: inv.link }).catch(() => {}), html: `${icon('share-2', 's')}Share` }))) });
  }
  function openMore() {
    const row = (ico, title, sub, fn) => h('button.dev-row', { type: 'button', onclick: () => { d.close(); fn(); }, html: `<span class="mark" style="--sz:40px;border-radius:12px">${icon(ico)}</span><span class="grow-t"><b>${title}</b><small>${sub}</small></span>` });
    const d = dialog({ title: 'More', body: h('div.dev-list', null,
      row('qr-code', 'Connect another device', 'Show a QR code that opens this chat on the device that scans it', openInvite),
      row('link', 'Copy the chat link', 'Anyone you send it to joins your devices and lands in this chat', () => { const i = inviteLink(); if (i) copyText(i.link, 'Link copied'); else toast('Pairing is not ready yet.', { ico: 'info' }); }),
      typeof navigator.share === 'function' && row('share-2', 'Share the chat link', 'Send it through another app', () => { const i = inviteLink(); if (i) navigator.share({ title: 'Dhurta Sync', text: 'Chat with me on Dhurta Sync', url: i.link }).catch(() => {}); }),
      row('scan-line', 'Scan a code', 'Join another device by scanning its QR code', () => openScan(joinWithCode))) });
  }

  function openTtl() {
    const opts = [[0, 'Off'], [864e5, '24 hours'], [6048e5, '7 days'], [7776e6, '90 days']];
    const cur = chat.ttl(current);
    const d = dialog({ title: 'Disappearing messages', body: h('div.ttl', null,
      h('p.muted', null, 'Messages in this chat are removed from this device after the time you choose. Starred messages stay. It applies to this device only; the other device keeps its own setting.'),
      h('div.chips', { role: 'radiogroup' }, ...opts.map(([ms, l]) => h('button.chip', { type: 'button', role: 'radio', 'aria-checked': String(cur === ms), 'aria-pressed': String(cur === ms), onclick: () => { chat.setTtl(current, ms); d.close(); toast(ms ? `Messages disappear after ${l}` : 'Disappearing messages are off', { ico: 'timer' }); paintHead(); } }, l)))) });
  }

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
    const unseen = chat.unread.get(id) || 0;
    chat.open = id; chat.markRead(id);
    clearReply(); closeSearch(); applyChatTheme(el.thread, id); away = 0; updateFab();
    await chat.sweep(id);
    el.input.value = chat.draft(id); autosize();
    paintHead();
    el.msgs.innerHTML = '';
    let prev = null;
    const items = await timeline(id);
    if (current !== id) return;
    curDay = '';
    let firstNew = -1;
    for (let i = items.length - 1, c = 0; i >= 0 && c < unseen; i--) if ((items[i].m || items[i].r).dir === 'in' && !(items[i].m?.kind === 'call')) { c++; firstNew = i; }
    let divider = null;
    for (const [i, it] of items.entries()) {
      ensureDay(it.at);
      if (i === firstNew) { divider = h('div.msg.day.udiv', { html: `<span>${unseen === 1 ? '1 unread message' : `${unseen} unread messages`}</span>` }); el.msgs.append(divider); }
      if (it.m) { el.msgs.append(bubble(it.m, prev)); prev = it.m; }
      else { const r = it.r; el.msgs.append(xferNode(r, prev)); prev = { dir: r.dir, at: it.at }; }
    }
    if (!items.length) el.msgs.append(h('div.thread-hint', { html: `${icon('message-square')}<span>Say hello, or drop a photo or file here. Everything you send shows up in this chat.</span>` }));
    if (divider) el.msgs.scrollTop = Math.max(0, divider.offsetTop - 60); else el.msgs.scrollTop = el.msgs.scrollHeight;
    if (pendingJump) { const j = pendingJump; pendingJump = null; setTimeout(() => flashMsg(j), 80); }
    renderList(); updateState(); syncSend();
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
        h('button.iconbtn', { 'aria-label': 'Star selected messages', title: 'Star', disabled: !textSelected().length, onclick: bulkStar, html: icon('star') }),
        h('button.iconbtn', { 'aria-label': 'Forward selected messages', title: 'Forward', disabled: !textSelected().length, onclick: async () => { const ms = await textSelected(true); endSelect(); forwardTexts(ms); }, html: icon('forward') }),
        h('button.btn.sm.danger', { disabled: !selected.size, onclick: confirmDelete, html: `${icon('trash-2', 's')}Delete` }),
      );
      return;
    }
    el.head.append(
      h('button.iconbtn.back', { 'aria-label': 'Back to conversations', onclick: back, html: icon('chevron-left') }),
      h('div', { html: mark(current, p.kind, 42) }),
      h('div.grow-t', { html: `<b>${esc(p.name)}</b><small class="${typing ? 'typing' : ''}">${typing ? 'typing…' : live ? 'Connected' : 'Offline'}${!typing && chat.ttl(current) ? ' · Disappearing' : ''}${chat.isMuted(current) && !typing ? ' · Muted' : ''}</small>` }),
      h('button.iconbtn', { 'aria-label': 'Voice call', disabled: !live, onclick: () => import('./call.js').then(m => m.startCall(current, false)), html: icon('phone') }),
      h('button.iconbtn', { 'aria-label': 'Video call', disabled: !live, onclick: () => import('./call.js').then(m => m.startCall(current, true)), html: icon('video') }),
      h('button.iconbtn', { 'aria-label': 'More options', 'aria-haspopup': 'menu', onclick: e => { const r = e.currentTarget.getBoundingClientRect(); showMenu([
        ['Search in chat', 'search', openSearch],
        ['Select messages', 'circle-check', () => startSelect()],
        [chat.isMuted(current) ? 'Unmute notifications' : 'Mute notifications', chat.isMuted(current) ? 'bell' : 'bell-off', () => { chat.setMuted(current, !chat.isMuted(current)); toast(chat.isMuted(current) ? 'Muted. You will still see unread counts.' : 'Notifications on', { ico: chat.isMuted(current) ? 'bell-off' : 'bell' }); paintHead(); }],
        [chat.isPinned(current) ? 'Unpin chat' : 'Pin chat to the top', 'pin', () => { chat.setPinned(current, !chat.isPinned(current)); }],
        [chat.isArchived(current) ? 'Move out of archive' : 'Archive chat', 'archive', () => { const on = !chat.isArchived(current); chat.setArchived(current, on); toast(on ? 'Chat archived. It comes back when they write.' : 'Chat restored', { ico: 'archive' }); if (on) back(); }],
        [chat.ttl(current) ? 'Disappearing messages: on' : 'Disappearing messages', 'timer', openTtl],
        ['More', 'qr-code', openMore],
        ['Wallpaper and appearance', 'palette', () => openChatAppearance({ peerId: current, name: peerOf(current)?.name, onChange: themeNow })],
        ['Clear chat', 'trash-2', confirmClear, true]], r.right - 230, r.bottom + 6); }, html: icon('ellipsis') }),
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
    if (editing) {
      const id = editing.id; editing = null;
      chat.edit(current, id, text).then(ok => { if (ok === false) toast('Nothing changed', { ico: 'info' }); });
      replyTo = null; el.replyBar.hidden = true; el.replyBar.replaceChildren();
      el.input.value = chat.draft(current) || ''; autosize(); syncSend();
      return;
    }
    chat.send(current, text, replyTo);
    clearReply(); chat.setDraft(current, '');
    el.input.value = ''; autosize(); syncSend();
    el.msgs.scrollTop = el.msgs.scrollHeight;
  });
  el.input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.isComposing && ((chatTheme.get().enter && !e.shiftKey) || e.ctrlKey || e.metaKey)) { e.preventDefault(); el.form.requestSubmit(); }
    else if (e.key === 'Escape' && (replyTo || editing)) { e.preventDefault(); clearReply(); }
    else if (e.key === 'ArrowUp' && !el.input.value && current) {         // like WhatsApp Web: Up edits your last message
      chat.history(current).then(all => { const m = [...all].reverse().find(x => x.dir === 'out' && !x.kind); if (m && Date.now() - m.at < EDIT_MS) startEdit(m); });
    }
  });
  el.input.addEventListener('input', () => { autosize(); syncSend(); if (current) { chat.notifyTyping(current); if (!editing) chat.setDraft(current, el.input.value); } });
  const autosize = () => { el.input.style.height = 'auto'; el.input.style.height = Math.min(140, el.input.scrollHeight) + 'px'; };
  const picker = (accept, extra = {}) => { const i = h('input', { type: 'file', hidden: '', multiple: !extra.capture, accept, ...extra }); i.onchange = () => { if (i.files.length && current) sendFiles(current, [...i.files]); i.value = ''; }; root.append(i); return i; };
  const pickMedia = picker('image/*,video/*'), pickDoc = picker('*/*'), pickCam = picker('image/*', { capture: 'environment' });
  el.attach.addEventListener('click', () => {
    const r = el.attach.getBoundingClientRect(), touch = matchMedia('(pointer: coarse)').matches;
    showMenu([['Photos and videos', 'image', () => pickMedia.click()], ['Document or any file', 'file-text', () => pickDoc.click()], ...(touch ? [['Take a photo', 'camera', () => pickCam.click()]] : [])], r.left, r.top - 150);
  });
  el.emoji.addEventListener('click', () => {
    openEmoji(el.emoji, e => { const a = el.input.selectionStart ?? el.input.value.length, b = el.input.selectionEnd ?? a; el.input.setRangeText(e, a, b, 'end'); el.input.dispatchEvent(new Event('input')); });
  });
  el.mic.addEventListener('click', () => {
    if (!current) return;
    if (!isLive(current)) { toast('Voice messages need a live connection. Connect the device first.', { ico: 'unplug' }); return; }
    const id = current;
    recordVoice(el.form, f => { if (isLive(id)) sendFiles(id, [f]); else toast('The device went offline, so the voice message was not sent.', { ico: 'unplug' }); });
  });
  const updateFab = () => {
    const gap = el.msgs.scrollHeight - el.msgs.scrollTop - el.msgs.clientHeight;
    if (gap < 120) away = 0;
    el.fab.hidden = gap < 240;
    el.fab.dataset.n = away ? String(away) : '';
  };
  el.msgs.addEventListener('scroll', updateFab, { passive: true });
  el.fab.addEventListener('click', () => { el.msgs.scrollTo({ top: el.msgs.scrollHeight, behavior: 'smooth' }); away = 0; updateFab(); });

  chat.on('message', m => {
    last.set(m.peer, m);
    if (m.peer === current) {
      const lc = el.msgs.lastElementChild;
      const prev = lc && !lc.classList.contains('day') && { dir: lc.classList.contains('out') ? 'out' : 'in', at: last.get(m.peer).at - 1000 };
      el.msgs.querySelector('.thread-hint')?.remove();
      ensureDay(m.at);
      const wasNear = el.msgs.scrollHeight - el.msgs.scrollTop - el.msgs.clientHeight < 200;
      el.msgs.append(bubble(m, prev));
      if (wasNear || m.dir === 'out') el.msgs.scrollTop = el.msgs.scrollHeight; else if (m.dir === 'in') away++;
      updateFab();
      if (m.dir === 'in' && m.kind !== 'call') chat.markRead(m.peer);
    }
    if (m.dir === 'in' && chat.isArchived(m.peer)) chat.setArchived(m.peer, false);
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
  chat.on('typing', id => { if (id === current) paintHead(); renderList(); });
  chat.on('meta', id => { renderList(); if (id === current) paintHead(); });
  setInterval(() => { if (current) chat.sweep(current); }, 60000);
  chat.on('unread', renderList);
  chat.on('cleared', id => { last.delete(id); if (id === current) refresh(); else renderList(); });
  chat.on('deleted', id => { if (id === current) refresh(); else primeLast(); });
  for (const e of ['peer:add', 'peer:update', 'peer:remove', 'link:state']) hub.on(e, () => { renderList(); updateState(); });
  bus.on('known', renderList);
  primeLast();
  open(null);
  return { show: id => open(id || null) };
}
