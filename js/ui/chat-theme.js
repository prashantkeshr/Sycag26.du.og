import { ls } from '../core/util.js';
import { h, icon, dialog, toast } from './dom.js';

// How conversations look. One set of choices for every chat, and a wallpaper that can be overridden for a single chat.
const DOODLE = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='120' viewBox='0 0 120 120' fill='none' stroke='%237d93b8' stroke-opacity='.16' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='18' cy='20' r='6'/%3E%3Cpath d='M64 14l6 10M70 14l-6 10'/%3E%3Cpath d='M98 18c4-6 10-6 14 0'/%3E%3Crect x='20' y='66' width='14' height='10' rx='3'/%3E%3Cpath d='M64 70h16M72 62v16'/%3E%3Cpath d='M96 72l8-8 8 8-8 8z'/%3E%3Cpath d='M16 104c6-6 12 6 18 0'/%3E%3Ccircle cx='70' cy='104' r='3'/%3E%3Cpath d='M100 100l12 6'/%3E%3C/svg%3E\")";

export const WALLPAPERS = [
  { id: 'none', name: 'Aurora', css: '' },                                         // the animated field the app always had
  { id: 'doodle', name: 'Doodle', css: `${DOODLE} 0 0 / 120px 120px, var(--bg)` },
  { id: 'dots', name: 'Dots', css: 'radial-gradient(circle at 1px 1px, color-mix(in srgb, var(--text) 14%, transparent) 1.3px, transparent 1.6px) 0 0 / 22px 22px, var(--bg)' },
  { id: 'grid', name: 'Grid', css: 'linear-gradient(color-mix(in srgb, var(--text) 7%, transparent) 1px, transparent 1px) 0 0 / 32px 32px, linear-gradient(90deg, color-mix(in srgb, var(--text) 7%, transparent) 1px, transparent 1px) 0 0 / 32px 32px, var(--bg)' },
  { id: 'dusk', name: 'Dusk', css: 'linear-gradient(160deg, rgba(120, 70, 200, .38), rgba(30, 120, 190, .26)), var(--bg)' },
  { id: 'ocean', name: 'Ocean', css: 'radial-gradient(90% 60% at 20% 0%, rgba(30, 160, 220, .34), transparent 70%), radial-gradient(80% 60% at 90% 100%, rgba(20, 90, 200, .3), transparent 70%), var(--bg)' },
  { id: 'forest', name: 'Forest', css: 'radial-gradient(90% 60% at 10% 10%, rgba(40, 170, 110, .3), transparent 70%), radial-gradient(80% 60% at 95% 95%, rgba(20, 110, 90, .3), transparent 70%), var(--bg)' },
  { id: 'sunset', name: 'Sunset', css: 'linear-gradient(170deg, rgba(255, 120, 80, .3), rgba(220, 70, 140, .26) 55%, rgba(110, 70, 200, .24)), var(--bg)' },
  { id: 'paper', name: 'Paper', css: 'var(--s1)' },
];
export const BUBBLES = [
  ['accent', 'Theme', null], ['teal', 'Teal', '#17c3b2'], ['blue', 'Blue', '#4c8dff'], ['violet', 'Violet', '#8b6cff'],
  ['green', 'Green', '#34c759'], ['rose', 'Rose', '#ff5c8a'], ['amber', 'Amber', '#ffb020'], ['graphite', 'Graphite', '#7b8aa8'],
];
const DEFAULTS = { wp: 'none', dim: 0, bubble: 'accent', shape: 'round', size: 'default', density: 'cozy', enter: !matchMedia("(pointer: coarse)").matches };
const SIZES = { small: '14px', default: '', large: '17.5px' };

export const chatTheme = {
  get: () => ({ ...DEFAULTS, ...(ls.get('chatTheme') || {}) }),
  set(patch) { ls.set('chatTheme', { ...this.get(), ...patch }); },
  wpFor(peerId) { return (peerId && (ls.get('chatWp') || {})[peerId]) || this.get().wp; },
  setWpFor(peerId, wp) { const m = { ...(ls.get('chatWp') || {}) }; if (wp) m[peerId] = wp; else delete m[peerId]; ls.set('chatWp', m); },
  custom: () => ls.get('chatWpCustom') || '',
};

function wallpaperCss(id) {
  if (id === 'custom') { const u = chatTheme.custom(); return u ? `url("${u}") center / cover no-repeat, var(--bg)` : ''; }
  return WALLPAPERS.find(w => w.id === id)?.css || '';
}

// Writes the choices onto an element as CSS variables; the stylesheet does the rest.
export function applyChatTheme(root, peerId) {
  const t = chatTheme.get(), wp = chatTheme.wpFor(peerId), css = wallpaperCss(wp);
  const b = BUBBLES.find(x => x[0] === t.bubble);
  root.style.setProperty('--chat-wp', css || 'none');
  root.style.setProperty('--wp-dim', String((t.dim || 0) / 100));
  if (SIZES[t.size]) root.style.setProperty('--chat-fs', SIZES[t.size]); else root.style.removeProperty('--chat-fs');
  if (b && b[2]) { root.style.setProperty('--bubble-out', `color-mix(in srgb, ${b[2]} 30%, var(--s2))`); root.style.setProperty('--bubble-line', `color-mix(in srgb, ${b[2]} 55%, transparent)`); root.style.setProperty('--bubble-tick', b[2]); }
  else for (const k of ['--bubble-out', '--bubble-line', '--bubble-tick']) root.style.removeProperty(k);
  root.dataset.wp = css ? 'on' : 'off';
  root.dataset.shape = t.shape; root.dataset.density = t.density;
}

// Shrinks a picked photo so it fits in local storage.
function toDataUrl(file) {
  return new Promise((resolve, reject) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, 1280 / Math.max(img.width, img.height)), c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url); resolve(c.toDataURL('image/jpeg', .72));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file is not a picture.')); };
    img.src = url;
  });
}

// The dialog behind Settings → Chat appearance and the chat menu. `peerId` adds the option to change only that chat's wallpaper.
export function openChatAppearance({ peerId = null, name = '', onChange = () => {} } = {}) {
  let only = false;
  const preview = h('div.cap-prev', null,
    h('div.pv-b.in', null, 'Is this readable?'),
    h('div.pv-b.out', null, 'Yes, and the colour is mine.'),
    h('div.pv-b.in', null, 'Pick a wallpaper below.'));
  const apply = () => { applyChatTheme(preview, only ? peerId : null); if (only) preview.style.setProperty('--chat-wp', wallpaperCss(chatTheme.wpFor(peerId)) || 'none'); onChange(); };
  const chips = (label, key, opts) => h('div.cap-row', null, h('b', null, label), h('div.chips', { role: 'group', 'aria-label': label }, ...opts.map(([v, l]) =>
    h('button.chip', { type: 'button', 'aria-pressed': String(chatTheme.get()[key] === v), onclick: e => { chatTheme.set({ [key]: v }); for (const x of e.currentTarget.parentNode.children) x.setAttribute('aria-pressed', String(x === e.currentTarget)); apply(); } }, l))));

  const wpGrid = h('div.wp-grid', { role: 'listbox', 'aria-label': 'Wallpaper' });
  const paintWp = () => {
    const cur = only ? chatTheme.wpFor(peerId) : chatTheme.get().wp;
    wpGrid.replaceChildren(...[...WALLPAPERS, ...(chatTheme.custom() ? [{ id: 'custom', name: 'Your photo' }] : [])].map(w =>
      h('button.wp', { type: 'button', role: 'option', 'aria-selected': String(cur === w.id), title: w.name, onclick: () => { if (only) chatTheme.setWpFor(peerId, w.id); else chatTheme.set({ wp: w.id }); paintWp(); apply(); } },
        h('span.wp-sw', { style: `background:${wallpaperCss(w.id) || 'linear-gradient(135deg, rgba(59,212,242,.35), rgba(139,108,255,.3)), var(--bg)'}` }), h('small', null, w.name))));
  };
  const file = h('input', { type: 'file', accept: 'image/*', hidden: '', onchange: async () => {
    const f = file.files[0]; file.value = ''; if (!f) return;
    try { ls.set('chatWpCustom', await toDataUrl(f)); if (only) chatTheme.setWpFor(peerId, 'custom'); else chatTheme.set({ wp: 'custom' }); paintWp(); apply(); }
    catch (e) { toast(e.message || 'Could not use that picture.', { ico: 'circle-alert' }); }
  } });
  const dim = h('input', { type: 'range', min: '0', max: '70', step: '5', value: String(chatTheme.get().dim), 'aria-label': 'Dim the wallpaper', oninput: () => { chatTheme.set({ dim: Number(dim.value) }); apply(); } });
  const sw = h('div.sw-row', { role: 'group', 'aria-label': 'Bubble colour' }, ...BUBBLES.map(([id, label, hex]) =>
    h('button.bsw', { type: 'button', title: label, 'aria-label': label, 'aria-pressed': String(chatTheme.get().bubble === id), style: hex ? `--c:${hex}` : '', onclick: e => { chatTheme.set({ bubble: id }); for (const x of sw.children) x.setAttribute('aria-pressed', String(x === e.currentTarget)); apply(); } })));
  const enter = h('label.cap-tog', null, h('input', { type: 'checkbox', checked: chatTheme.get().enter, onchange: e => chatTheme.set({ enter: e.target.checked }) }), h('span', null, 'Enter sends the message. Shift+Enter starts a new line.'));
  const scope = peerId && h('label.cap-tog', null, h('input', { type: 'checkbox', onchange: e => { only = e.target.checked; paintWp(); apply(); } }), h('span', null, `Change the wallpaper for ${name || 'this chat'} only`));

  const body = h('div.cap', null,
    preview,
    h('div.cap-sec', null, h('b', null, 'Wallpaper'), scope, wpGrid,
      h('div.cap-row', null, h('button.btn.sm.ghost', { type: 'button', onclick: () => file.click(), html: `${icon('image', 's')}Use a photo` }),
        h('label.dim', null, h('span', null, 'Dim'), dim),
        peerId && h('button.btn.sm.ghost', { type: 'button', onclick: () => { chatTheme.setWpFor(peerId, null); paintWp(); apply(); toast('This chat uses the shared wallpaper again', { ico: 'image' }); } }, 'Use shared')), file),
    h('div.cap-sec', null, h('b', null, 'Messages'), h('div.cap-row', null, h('span.muted', null, 'Your bubble colour'), sw),
      chips('Shape', 'shape', [['round', 'Round'], ['soft', 'Soft'], ['tail', 'Pointed']]),
      chips('Text size', 'size', [['small', 'Small'], ['default', 'Default'], ['large', 'Large']]),
      chips('Spacing', 'density', [['cozy', 'Comfortable'], ['compact', 'Compact']])),
    h('div.cap-sec', null, enter),
    h('div.actions', null, h('button.btn.sm.ghost', { type: 'button', onclick: () => { ls.set('chatTheme', null); if (peerId) chatTheme.setWpFor(peerId, null); dim.value = '0'; d.close(); onChange(); toast('Chat appearance reset', { ico: 'refresh-cw' }); } }, 'Reset everything')));
  paintWp(); applyChatTheme(preview);
  const d = dialog({ title: 'Chat appearance', body, onClose: onChange });
  return d;
}
