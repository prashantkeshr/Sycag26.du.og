import { Emitter, uid } from './util.js';
import { store } from '../store.js';

const TYPING_TTL = 3500;

// 1:1 chat over each device's control channel. Messages are stored locally in IndexedDB;
// nothing is ever sent through a server.
export class ChatManager extends Emitter {
  constructor(hub) {
    super();
    this.hub = hub;
    this.unread = new Map();
    this.typing = new Map();
    this.open = null;                 // peer id whose thread is on screen
    this._lastTypingSent = 0;
    hub.on('link:ctl', (id, m) => {
      if (m.t === 'chat') this._receive(id, m);
      else if (m.t === 'typing') this._typing(id);
    });
  }

  // True only while that conversation is actually on screen.
  viewing(id) { return this.open === id && location.hash === `#/chat/${id}` && !document.hidden; }

  async history(peerId) { return store.all('chat', 'peer', peerId); }

  send(peerId, text) {
    text = text.trim().slice(0, 8000);
    if (!text) return null;
    const msg = { id: uid(8), peer: peerId, dir: 'out', text, at: Date.now() };
    const ok = this.hub.sendCtl(peerId, { t: 'chat', id: msg.id, text, at: msg.at });
    msg.failed = !ok;
    store.put('chat', msg);
    this.emit('message', msg);
    return msg;
  }

  // Adds a line to the conversation without sending anything: text that arrived as a transfer,
  // clipboard sends, and call logs all show up in the thread this way.
  record(peerId, dir, text, extra = {}) {
    text = String(text || '').slice(0, 8000);
    if (!text) return null;
    const msg = { id: uid(8), peer: peerId, dir, text, at: Date.now(), ...extra };
    store.put('chat', msg);
    if (dir === 'in' && extra.kind !== 'call' && !this.viewing(peerId)) this.unread.set(peerId, (this.unread.get(peerId) || 0) + 1);
    this.emit('message', msg);
    if (dir === 'in') this.emit('unread');
    return msg;
  }

  notifyTyping(peerId) {
    const now = Date.now();
    if (now - this._lastTypingSent < 2000) return;
    this._lastTypingSent = now;
    this.hub.sendCtl(peerId, { t: 'typing' });
  }

  _typing(id) {
    clearTimeout(this.typing.get(id));
    this.typing.set(id, setTimeout(() => { this.typing.delete(id); this.emit('typing', id); }, TYPING_TTL));
    this.emit('typing', id);
  }

  _receive(id, m) {
    const msg = { id: String(m.id), peer: id, dir: 'in', text: String(m.text || '').slice(0, 8000), at: Date.now() };
    clearTimeout(this.typing.get(id)); this.typing.delete(id);
    store.put('chat', msg);
    if (!this.viewing(id)) this.unread.set(id, (this.unread.get(id) || 0) + 1);
    this.emit('message', msg);
    this.emit('unread');
  }

  markRead(id) { if (this.unread.delete(id)) this.emit('unread'); }
  get totalUnread() { let n = 0; for (const v of this.unread.values()) n += v; return n; }
  async remove(peerId) { await store.removeWhere('chat', 'peer', peerId); this.emit('cleared', peerId); }
}
