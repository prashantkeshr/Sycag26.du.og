import { ICONS } from './icons-data.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function installSprite() {
  const defs = document.getElementById('sprite');
  defs.innerHTML = Object.entries(ICONS)
    .map(([n, body]) => `<symbol id="i-${n}" viewBox="0 0 24 24">${body}</symbol>`).join('');
}

export const icon = (name, cls = '') => `<svg class="ico ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// Tiny hyperscript: h('div.card', {onclick}, child, 'text')
export function h(tag, props, ...kids) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'class') el.className += ' ' + v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}

export function toast(message, { ico = 'circle-check', ms = 3200, action } = {}) {
  const box = document.getElementById('toasts');
  const el = h('div.toast', { html: `${icon(ico, 's')}<span>${esc(message)}</span>` });
  if (action) { const b = h('button.toast-act', { onclick: () => { action.fn(); dismissToast(el); } }, action.label); el.append(b); }
  box.append(el);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => dismissToast(el), ms);
  return el;
}

export function dismissToast(el) {
  if (!el || el.classList.contains('out')) return;
  el.classList.add('out'); setTimeout(() => el.remove(), 260);
}

let dialogCount = 0;
// Opens a modal dialog (a bottom sheet on phones). Resolves via close(); returns { el, body, close }.
export function dialog({ title, body, footer, wide = false, onClose } = {}) {
  const layer = document.getElementById('layer');
  const prevFocus = document.activeElement;
  const scrim = h('div.scrim');
  const box = h('div.dialog' + (wide ? '.wide' : ''), { role: 'dialog', 'aria-modal': 'true', 'aria-label': title || 'Dialog' });
  const close = () => {
    scrim.remove(); box.remove(); dialogCount--;
    removeEventListener('keydown', onKey);
    prevFocus?.focus?.(); onClose?.();
  };
  const onKey = e => {
    if (e.key === 'Escape') { if (box === [...layer.querySelectorAll('.dialog')].pop()) close(); return; }
    if (e.key !== 'Tab' || box !== [...layer.querySelectorAll('.dialog')].pop()) return;
    const f = [...box.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),textarea,select,summary,[tabindex]:not([tabindex="-1"])')].filter(n => n.offsetParent !== null);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (!box.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  const head = h('header', null, h('h3', null, title || ''),
    h('button.iconbtn', { 'aria-label': 'Close', onclick: close, html: icon('x') }));
  const content = h('div.body');
  if (body) content.append(...[].concat(body));
  box.append(head, content);
  if (footer) box.append(h('footer', null, ...[].concat(footer)));
  scrim.addEventListener('click', close);
  addEventListener('keydown', onKey);
  layer.append(scrim, box); dialogCount++;
  box.querySelector('input,textarea,button.primary')?.focus?.();
  return { el: box, body: content, close };
}

export const hasOpenDialog = () => dialogCount > 0;

export async function copyText(text, msg = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(msg, { ico: 'copy' }); return true; }
  catch { toast('Copy failed. Select the text and copy it manually.', { ico: 'circle-alert' }); return false; }
}

export function fileIcon(f) {
  const t = (f.type || '').toLowerCase(), n = (f.name || '').toLowerCase();
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('video/')) return 'film';
  if (t.startsWith('audio/')) return 'music';
  if (/\.(zip|rar|7z|tar|gz)$/.test(n)) return 'archive';
  if (t.startsWith('text/') || /\.(pdf|docx?|txt|md|csv)$/.test(n)) return 'file-text';
  return 'file';
}

export function ringSvg(pct, r = 17) {
  const c = 2 * Math.PI * r;
  return `<svg class="pr" viewBox="0 0 40 40"><circle class="t" cx="20" cy="20" r="${r}"/><circle class="v" cx="20" cy="20" r="${r}" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${(c * (1 - Math.min(1, Math.max(0, pct)))).toFixed(2)}"/></svg>`;
}

export function timeAgo(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 45) return 'now';
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
