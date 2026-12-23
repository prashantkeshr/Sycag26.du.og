import { hub, spaces, known, bus, xfer, chat } from '../app.js';
import { store } from '../store.js';
import { trust } from '../core/trust.js';
import { formatCode, shareLink } from '../core/crypto.js';
import { h, icon, esc, dialog, toast, copyText } from './dom.js';
import { routeLabel } from './route.js';
import { mark } from './marks.js';

// A conversation exists once there is any message or transfer with that device.
async function hasConversation(id) {
  if ([...xfer.items.values()].some(r => r.peer === id)) return true;
  if ((await chat.history(id)).length) return true;
  return (await store.all('history')).some(r => r.peer === id);
}
// Tapping a device goes straight to its chat when there is one; otherwise it opens the device sheet.
async function openDevice(id, sheet) {
  if (await hasConversation(id)) location.hash = `#/chat/${id}`;
  else sheet();
}
import { qrSvg, openPairDialog, pathLabel, openPeerSheet } from './dialogs.js';

export function mount(root) {
  root.innerHTML = '';
  const page = h('div.page');
  root.append(page);

  function members(code) {
    return hub.peerList.filter(p => p.rooms?.has?.(code));
  }

  function spaceCard(s) {
    const online = members(s.code);
    const status = hub.rooms.get(s.code)?.sig?.connected;
    const card = h('article.card.space');
    const head = h('header.space-head', null,
      h('div', null,
        h('h3', null, s.name),
        h('div.code-line', null, h('span.code-sm', null, formatCode(s.code)), h('span.muted', null, s.paired ? 'Paired space' : 'Waiting for a device')),
      ),
      h('div.space-actions', null,
        h('button.btn.sm', { onclick: () => copyText(shareLink(s.code), 'Link copied'), html: `${icon('link', 's')}Copy link` }),
        h('button.btn.sm', { onclick: () => showQr(s), html: `${icon('qr-code', 's')}QR` }),
        h('button.btn.sm.ghost.icon', { 'aria-label': 'Rename space', onclick: () => rename(s), html: icon('pencil', 's') }),
        h('button.btn.sm.ghost.icon.danger', { 'aria-label': 'Leave space', onclick: () => leave(s), html: icon('log-out', 's') }),
      ),
    );
    card.append(head);
    const list = h('div.member-list');
    if (online.length) for (const p of online) {
      const l = hub.linkTo(p.id);
      list.append(h('button.member', { onclick: () => openDevice(p.id, () => openPeerSheet(p.id, {})), html:
        `${mark(p.id, p.kind, 40)}<span class="grow-t"><b>${esc(p.name)}</b>${trust.check(p.id, l) === 'ok' ? `<span class="tbadge" title="Trusted device">${icon('shield-check', 's')}</span>` : trust.check(p.id, l) === 'changed' ? `<span class="tbadge warn" title="Identity changed">${icon('circle-alert', 's')}</span>` : ''}<small>${esc(l?.state === 'connected' ? 'Connected · ' + (routeLabel(p.id) || 'Secure') : 'Connecting…')}</small></span><span class="dot ${l?.state === 'connected' ? 'on' : ''}"></span>` }));
    }
    else list.append(h('div.muted.pad', null, status ? 'No other devices are here right now.' : 'Reaching the network…'));
    card.append(list);
    return card;
  }

  function showQr(s) {
    dialog({ title: s.name, body: h('div.qr-big', null, h('div.qr', { html: qrSvg(shareLink(s.code)) }), h('div.code', null, formatCode(s.code)), h('p.muted', null, 'Scan with another device to join this space.')) });
  }
  function rename(s) {
    const input = h('input.field', { value: s.name, maxlength: '40', 'aria-label': 'Space name' });
    const d = dialog({ title: 'Rename space', body: input, footer: [h('button.btn.primary', { onclick: () => { spaces.rename(s.code, input.value); d.close(); }, html: 'Save' })] });
    setTimeout(() => input.select(), 50);
  }
  function leave(s) {
    const d = dialog({ title: 'Leave this space?', body: h('p.muted', null, `Devices in “${s.name}” will no longer find this one with the code ${formatCode(s.code)}. You can rejoin any time with the code.`),
      footer: [h('button.btn.ghost', { onclick: () => d.close() }, 'Cancel'), h('button.btn.danger', { onclick: () => { spaces.remove(s.code); d.close(); toast('Left the space', { ico: 'log-out' }); }, html: 'Leave' })] });
  }

  function render() {
    page.innerHTML = '';
    page.append(h('header.page-head', null,
      h('div', null, h('h1', null, 'Devices'), h('p.muted', null, 'Spaces are private rooms. Anyone with a space’s code can connect to it, so share codes only with your own devices.')),
      h('div.page-actions', null,
        h('button.btn', { onclick: () => { spaces.newInvite('New space'); toast('New space created', { ico: 'plus' }); }, html: `${icon('plus', 's')}New space` }),
        h('button.btn.primary', { onclick: openPairDialog, html: `${icon('link', 's')}Connect a device` }),
      ),
    ));
    const grid = h('div.card-grid');
    for (const s of spaces.list) grid.append(spaceCard(s));
    page.append(grid);

    const liveIds = new Set(hub.peerList.map(p => p.id));
    const past = Object.values(known.map).filter(k => !liveIds.has(k.id)).sort((a, b) => b.seen - a.seen);
    if (past.length) {
      page.append(h('h2.section-title', null, 'Seen before'));
      const list = h('div.card.member-list');
      for (const k of past) list.append(h('div.member', { style: 'cursor:pointer', onclick: async () => { if (await hasConversation(k.id)) location.hash = `#/chat/${k.id}`; }, html:
        `${mark(k.id, k.kind, 40)}<span class="grow-t"><b>${esc(k.name)}</b><small>Offline · last seen ${new Date(k.seen).toLocaleDateString()}</small></span>` },
        h('button.btn.sm.ghost.icon', { 'aria-label': 'Forget device', onclick: e => { e.stopPropagation(); known.forget(k.id); }, html: icon('x', 's') })));
      page.append(list);
    }
  }
  const redraw = () => { if (!root.hidden) render(); };
  for (const e of ['peer:add', 'peer:update', 'peer:remove', 'link:state', 'room:status']) hub.on(e, redraw);
  bus.on('spaces', redraw); bus.on('known', redraw);
  render();
  return { show: render };
}
