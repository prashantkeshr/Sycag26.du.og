import { Emitter, uid } from './util.js';
import { store } from '../store.js';
import { extractUrl, fetchPreview, cleanPreview } from './linkpreview.js';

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
    this.previewsOn = () => false;     // set by the app: whether to look up link previews
    this._lastTypingSent = 0;
    hub.on('link:ctl', (id, m) => {
      if (m.t === 'chat') this._receive(id, m);
      else if (m.t === 'typing') this._typing(id);
      else if (m.t === 'chat-del') this._remoteDelete(id, m);
      else if (m.t === 'chat-lp') this._remotePreview(id, m);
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
    this._preview(msg);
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

  // Looks the first link up on this device and sends the card to the other one as an update.
  async _preview(msg) {
    const url = extractUrl(msg.text);
    if (!url || !this.previewsOn()) return;
    const lp = await fetchPreview(url);
    if (!lp) return;
    msg.lp = lp;
    await store.put('chat', msg);
    this.emit('updated', msg);
    this.hub.sendCtl(msg.peer, { t: 'chat-lp', id: msg.id, lp });
  }

  async _remotePreview(from, m) {
    const row = (await this.history(from)).find(x => x.id === String(m.id));
    const lp = cleanPreview(m.lp);
    if (!row || row.dir !== 'in' || !lp) return;
    row.lp = lp;
    await store.put('chat', row);
    this.emit('updated', row);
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
  async remove(peerId) {
    await store.removeWhere('chat', 'peer', peerId);
    for (const r of await store.all('history')) if (r.peer === peerId) await store.delete('history', r.id);
    this.emit('cleared', peerId);
  }

  // Removes messages from this device. With `everyone`, also asks the other device to remove the
  // ones you sent (it can only ever remove messages that came from you).
  async deleteMessages(peerId, ids, { everyone = false } = {}) {
    const mine = new Set((await this.history(peerId)).filter(m => m.dir === 'out').map(m => m.id));
    for (const id of ids) {
      await store.delete('chat', id);
      if (everyone && mine.has(id)) this.hub.sendCtl(peerId, { t: 'chat-del', id });
    }
    this.emit('deleted', peerId, ids);
  }

  // Transfers in the thread: remove the record from History (and from memory if it has finished).
  async deleteTransfers(peerId, keys, xfer) {
    for (const k of keys) {
      await store.delete('history', k);
      const r = xfer?.items.get(k);
      if (r && !['waiting', 'active', 'paused'].includes(r.status)) xfer.items.delete(k);
    }
    this.emit('deleted', peerId, keys);
  }

  async _remoteDelete(from, m) {
    const row = (await this.history(from)).find(x => x.id === String(m.id));
    if (!row || row.dir !== 'in') return;
    await store.delete('chat', row.id);
    this.emit('deleted', from, [row.id]);
  }
}
