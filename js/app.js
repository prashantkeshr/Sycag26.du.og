import { Emitter, ls } from './core/util.js';
import { Hub } from './core/hub.js';
import { TransferManager } from './core/transfer.js';
import { generateCode } from './core/crypto.js';
import { ChatManager } from './core/chat.js';
import { CallManager } from './core/calls.js';
import { ClipboardSync } from './core/clipboard.js';
import { refreshPalette } from './ui/fields.js';

export const hub = new Hub();
export const xfer = new TransferManager(hub);
export const chat = new ChatManager(hub);
export const calls = new CallManager(hub);
export const bus = new Emitter();

// Installing as an app: the browser offers the install prompt once, so keep it until the user asks for it.
export const pwa = { deferred: null, installed: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true };
addEventListener('beforeinstallprompt', e => { e.preventDefault(); pwa.deferred = e; bus.emit('pwa'); });
addEventListener('appinstalled', () => { pwa.installed = true; pwa.deferred = null; bus.emit('pwa'); });

// Everything that passes between two devices lands in their conversation: text sent as a
// transfer, clipboard sends, and calls.
xfer.on('text', t => chat.record(t.peer, 'in', t.text, { via: 'text' }));
xfer.on('text-sent', t => chat.record(t.peer, 'out', t.text, { via: 'text' }));
calls.on('ended', (c, reason) => {
  const kind = c.video ? 'Video call' : 'Voice call';
  const mins = ms => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  let text;
  if (c.startedAt) text = `${kind} · ${mins(Date.now() - c.startedAt)}`;
  else if (reason === 'missed') text = `Missed ${kind.toLowerCase()}`;
  else if (reason === 'noanswer') text = `${kind} · no answer`;
  else if (reason === 'declined-by-peer') text = `${kind} · declined`;
  else if (reason === 'declined') text = `Declined ${kind.toLowerCase()}`;
  else if (reason === 'busy') text = `${kind} · busy`;
  else return;
  chat.record(c.peer, c.dir === 'out' ? 'out' : 'in', text, { kind: 'call', video: !!c.video, missed: reason === 'missed' });
});

// Devices seen before, kept so chats and the device list survive a device going offline.
export const known = {
  map: ls.get('known') || {},
  touch(p) {
    this.map[p.id] = { id: p.id, name: p.name, kind: p.kind, os: p.os, seen: Date.now() };
    clearTimeout(this._t); this._t = setTimeout(() => { ls.set('known', this.map); bus.emit('known'); }, 400);
  },
  forget(id) { delete this.map[id]; ls.set('known', this.map); bus.emit('known'); },
};
hub.on('peer:add', p => known.touch(p));
hub.on('peer:update', p => known.touch(p));

// ── Settings ──
const DEFAULTS = {
  theme: 'midnight', accent: 'cyan', scale: 'default', motion: 'auto',
  sounds: true, notify: false, linkPreviews: false, autoAccept: 'ask', autoSave: false, autoPop: true, zipMulti: false, clipSync: false, relayOnly: false, turn: '',
};

class Settings extends Emitter {
  constructor() { super(); this.v = { ...DEFAULTS, ...(ls.get('settings') || {}) }; }
  get(k) { return this.v[k]; }
  set(k, val) { this.v[k] = val; ls.set('settings', this.v); if (k === 'relayOnly') ls.set('relayOnly', val); this.emit('change', k, val); apply(); }
}
export const settings = new Settings();
chat.previewsOn = () => settings.v.linkPreviews;
export const clip = new ClipboardSync(hub, () => settings.v.clipSync);

export function apply() {
  const r = document.documentElement, s = settings.v;
  const sysLight = matchMedia('(prefers-color-scheme: light)').matches;
  r.dataset.theme = s.theme === 'system' ? (sysLight ? 'daylight' : 'midnight') : s.theme;
  r.dataset.accent = s.accent;
  r.dataset.scale = s.scale;
  r.dataset.motion = s.motion === 'off' ? 'off' : 'auto';
  const meta = document.querySelector('meta[name=theme-color]');
  if (meta) meta.content = getComputedStyle(r).getPropertyValue('--bg').trim() || '#070b18';
  refreshPalette();
}

// ── Spaces: each space is a room code this device listens in ──
// A space with at least one connected device is kept ("paired") so the devices find each
// other again on every visit; an unused invite code is just remembered until it is used.
export const spaces = {
  list: ls.get('spaces') || [],
  save() { ls.set('spaces', this.list); bus.emit('spaces'); },
  find(code) { return this.list.find(s => s.code === code); },
  add(code, name = 'My devices') {
    if (!this.find(code)) { this.list.push({ code, name, paired: false, created: Date.now() }); this.save(); }
    return hub.join(code);
  },
  remove(code) { hub.leave(code); this.list = this.list.filter(s => s.code !== code); this.save(); },
  rename(code, name) { const s = this.find(code); if (s) { s.name = name.trim().slice(0, 40) || s.name; this.save(); } },
  markPaired(code) { const s = this.find(code); if (s && !s.paired) { s.paired = true; this.save(); } },
  get invite() { return this.list.find(s => !s.paired) || this.list[0]; },
  newInvite(name) { const code = generateCode(); this.add(code, name); return code; },
};

export async function bootSpaces() {
  if (!spaces.list.length) spaces.list.push({ code: generateCode(), name: 'My devices', paired: false, created: Date.now() });
  spaces.save();
  await Promise.all(spaces.list.map(s => hub.join(s.code)));
}
