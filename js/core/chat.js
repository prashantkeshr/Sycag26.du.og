import { Emitter, uid, ls } from './util.js';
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
      else if (m.t === 'chat-ack') this._acked(id, m);
      else if (m.t === 'chat-react') this._remoteReact(id, m);
      else if (m.t === 'chat-edit') this._remoteEdit(id, m);
      else if (m.t === 'chat-read') this._onRead(id, m);
    });
    hub.on('link:state', (id, s) => { if (s === 'connected') { this.flush(id); setTimeout(() => this.flush(id), 1500); if (this.viewing(id)) this._sendRead(id); } });       // messages written while the device was away go out now
  }

  // Muted chats still count as unread but make no sound and show no notification.
  isMuted(id) { return !!(ls.get('mutedChats') || {})[id]; }
  setMuted(id, on) { const m = { ...(ls.get('mutedChats') || {}) }; if (on) m[id] = 1; else delete m[id]; ls.set('mutedChats', m); this.emit('muted', id); }

  // Pinned and archived conversations, and the disappearing-messages timer, are kept per device.
  _flag(key, id) { return !!(ls.get(key) || {})[id]; }
  _setFlag(key, id, on) { const m = { ...(ls.get(key) || {}) }; if (on) m[id] = 1; else delete m[id]; ls.set(key, m); this.emit('meta', id); }
  isPinned(id) { return this._flag('pinnedChats', id); } setPinned(id, on) { this._setFlag('pinnedChats', id, on); }
  isArchived(id) { return this._flag('archivedChats', id); } setArchived(id, on) { this._setFlag('archivedChats', id, on); }
  ttl(id) { return (ls.get('chatTtl') || {})[id] || 0; }
  setTtl(id, ms) { const m = { ...(ls.get('chatTtl') || {}) }; if (ms) m[id] = ms; else delete m[id]; ls.set('chatTtl', m); this.emit('meta', id); if (ms) this.sweep(id); }
  // Removes messages older than the chat's timer (starred ones stay).
  async sweep(id) {
    const ms = this.ttl(id); if (!ms) return;
    const gone = (await this.history(id)).filter(m => !m.starred && Date.now() - m.at > ms).map(m => m.id);
    if (!gone.length) return;
    for (const g of gone) await store.delete('chat', g);
    this.emit('deleted', id, gone);
  }

  // A half-written message is kept for each conversation until it is sent.
  draft(id) { return (ls.get('drafts') || {})[id] || ''; }
  setDraft(id, text) { const d = { ...(ls.get('drafts') || {}) }; if (text) d[id] = text.slice(0, 8000); else delete d[id]; ls.set('drafts', d); }

  // True only while that conversation is actually on screen.
  viewing(id) { return this.open === id && location.hash === `#/chat/${id}` && !document.hidden; }

  async history(peerId) { return store.all('chat', 'peer', peerId); }

  // `reply` is { id, text, mine }: the message being answered, and whether you wrote it.
  send(peerId, text, reply = null, opts = {}) {
    text = text.trim().slice(0, 8000);
    if (!text) return null;
    const msg = { id: uid(8), peer: peerId, dir: 'out', text, at: Date.now() };
    if (reply?.id) msg.reply = { id: String(reply.id), text: String(reply.text || '').slice(0, 140), who: reply.mine ? 'you' : 'them' };
    if (opts.forwarded) msg.fwd = 1;
    const ok = this.hub.sendCtl(peerId, this._wire(msg));
    if (!ok) msg.queued = true;                 // not connected right now: it goes out as soon as the device is back
    store.put('chat', msg);
    this.emit('message', msg);
    this._preview(msg);
    return msg;
  }

  _wire(msg) {
    const w = { t: 'chat', id: msg.id, text: msg.text, at: msg.at };
    if (msg.reply) w.re = { id: msg.reply.id, t: msg.reply.text, o: msg.reply.who === 'you' ? 1 : 0 };    // o: the quoted message was written by the sender
    if (msg.fwd) w.fw = 1;
    return w;
  }

  async flush(peerId) {
    for (const m of (await this.history(peerId)).filter(x => x.dir === 'out' && x.queued).sort((a, b) => a.at - b.at)) {
      if (!this.hub.sendCtl(peerId, this._wire(m))) return;
      delete m.queued;
      await store.put('chat', m);
      this.emit('updated', m);
    }
    await this._syncPending(peerId);
  }

  // Reactions, edits and "delete for everyone" made while the device was away are sent now, straight to it.
  async _syncPending(peerId) {
    for (const row of await this.history(peerId)) {
      if (row.queued) continue;
      if (row.rxDirty) { if (!this.hub.sendCtl(peerId, { t: 'chat-react', id: row.id, e: row.reactions?.me || '' })) return; delete row.rxDirty; await store.put('chat', row); }
      if (row.editDirty && row.dir === 'out') { if (!this.hub.sendCtl(peerId, { t: 'chat-edit', id: row.id, text: row.text })) return; delete row.editDirty; await store.put('chat', row); }
    }
    const all = ls.get('pendingDel') || {}, ids = all[peerId] || [];
    if (!ids.length) return;
    const left = ids.filter(id => !this.hub.sendCtl(peerId, { t: 'chat-del', id }));
    const next = { ...all }; if (left.length) next[peerId] = left; else delete next[peerId];
    ls.set('pendingDel', next);
  }

  async _acked(from, m) {
    const row = (await this.history(from)).find(x => x.id === String(m.id));
    if (!row || row.dir !== 'out' || row.delivered) return;
    row.delivered = true; delete row.queued;
    await store.put('chat', row);
    this.emit('updated', row);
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
    if (m.re && typeof m.re === 'object' && m.re.id) msg.reply = { id: String(m.re.id), text: String(m.re.t || '').slice(0, 140), who: m.re.o ? 'them' : 'you' };
    if (m.fw) msg.fwd = 1;
    this.hub.sendCtl(id, { t: 'chat-ack', id: msg.id });                  // tells the sender it arrived (the two ticks)
    clearTimeout(this.typing.get(id)); this.typing.delete(id);
    store.put('chat', msg);
    if (!this.viewing(id)) this.unread.set(id, (this.unread.get(id) || 0) + 1);
    this.emit('message', msg);
    this.emit('unread');
  }

  async _row(peerId, id) { return (await this.history(peerId)).find(x => x.id === String(id)); }

  // One reaction per person per message. Picking the same one again takes it back.
  async react(peerId, id, emoji) {
    const row = await this._row(peerId, id); if (!row) return;
    const r = { ...(row.reactions || {}) };
    if (r.me === emoji) { delete r.me; emoji = ''; } else r.me = emoji;
    row.reactions = r;
    if (this.hub.sendCtl(peerId, { t: 'chat-react', id: row.id, e: emoji })) delete row.rxDirty; else row.rxDirty = true;
    await store.put('chat', row);
    this.emit('updated', row);
  }
  async _remoteReact(from, m) {
    const row = await this._row(from, m.id); if (!row) return;
    const r = { ...(row.reactions || {}) }, e = String(m.e || '').slice(0, 8);
    if (e) r.them = e; else delete r.them;
    row.reactions = r; await store.put('chat', row);
    this.emit('updated', row);
    if (e && row.dir === 'out') this.emit('reaction', row, e);
  }

  async edit(peerId, id, text) {
    text = text.trim().slice(0, 8000);
    const row = await this._row(peerId, id); if (!row || row.dir !== 'out' || !text || text === row.text) return false;
    row.text = text; row.edited = true; delete row.lp;
    if (!row.queued && !this.hub.sendCtl(peerId, { t: 'chat-edit', id: row.id, text })) row.editDirty = true; else delete row.editDirty;
    await store.put('chat', row);
    this.emit('updated', row);
    return true;
  }
  async _remoteEdit(from, m) {
    const row = await this._row(from, m.id); if (!row || row.dir !== 'in') return;
    row.text = String(m.text || '').slice(0, 8000); row.edited = true; delete row.lp;
    await store.put('chat', row);
    this.emit('updated', row);
  }

  async toggleStar(peerId, id) {
    const row = await this._row(peerId, id); if (!row) return false;
    row.starred = !row.starred; if (!row.starred) delete row.starred;
    await store.put('chat', row);
    this.emit('updated', row);
    return !!row.starred;
  }
  async starred() { return (await store.all('chat')).filter(m => m.starred).sort((a, b) => b.at - a.at); }

  // Blue ticks: tell the other device which of its messages you have now seen.
  async _sendRead(id) {
    const rows = (await this.history(id)).filter(m => m.dir === 'in' && !m.seen && m.kind !== 'call');
    if (!rows.length) return;
    if (!this.hub.sendCtl(id, { t: 'chat-read', ids: rows.map(r => r.id).slice(-200) })) return;
    for (const r of rows) { r.seen = true; await store.put('chat', r); }
  }
  async _onRead(from, m) {
    const ids = new Set((Array.isArray(m.ids) ? m.ids : []).map(String));
    for (const row of await this.history(from)) {
      if (row.dir !== 'out' || !ids.has(row.id) || row.read) continue;
      row.read = true; row.delivered = true; delete row.queued;
      await store.put('chat', row); this.emit('updated', row);
    }
  }

  markRead(id) { if (this.unread.delete(id)) this.emit('unread'); this._sendRead(id); }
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
      if (everyone && mine.has(id) && !this.hub.sendCtl(peerId, { t: 'chat-del', id })) {
        const all = ls.get('pendingDel') || {}; ls.set('pendingDel', { ...all, [peerId]: [...new Set([...(all[peerId] || []), id])] });
      }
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
