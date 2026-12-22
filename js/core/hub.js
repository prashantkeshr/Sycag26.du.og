import { Emitter, uid, ls, detectPlatform } from './util.js';
import { loadCertificate } from './cert.js';
import { deriveRoom, generateCode } from './crypto.js';
import { Signaling } from './signaling.js';
import { PeerLink } from './peer.js';

const HELLO_EVERY = 9000;
const STALE_AFTER = 32000;

export const DEFAULT_ICE = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

function loadIdentity() {
  let id = ls.get('id');
  if (!id) { id = uid(6); ls.set('id', id); }
  const plat = detectPlatform();
  const name = ls.get('name') || `${plat.os} ${plat.browser}`;
  return { id, name, ...plat };
}

// Owns the device identity, the rooms this device is listening in, who is present in
// them, and one PeerLink per remote device. UI and transfer layers only talk to the hub.
const CONNECT_TIMEOUT = 20000;

export class Hub extends Emitter {
  constructor() {
    super();
    this.me = loadIdentity();
    this.cert = null;              // persistent certificate, set by initIdentity()
    this.boot = 'T' + Date.now().toString(36).padStart(9, '0') + uid(2);            // changes on every page load, so peers can tell we restarted
    this.rooms = new Map();       // code -> { code, sig, members:Set<id> }
    this.peers = new Map();       // id -> { id, name, kind, os, browser, rooms:Set, lastSeen, state }
    this.links = new Map();       // id -> PeerLink
    this._retry = new Map();      // id -> { n, timer }
    this.iceServers = ls.get('ice') || DEFAULT_ICE;
    this._housekeeping = setInterval(() => this._housekeep(), 5000);
    addEventListener('pagehide', () => this.shutdown());
  }

  async initIdentity() { this.cert = await loadCertificate(); return !!this.cert; }

  setName(name) {
    this.me.name = name.trim().slice(0, 32) || this.me.name;
    ls.set('name', this.me.name);
    for (const r of this.rooms.values()) this._hello(r, null, false);
    this.emit('me', this.me);
  }

  setIceServers(list) {
    this.iceServers = list?.length ? list : DEFAULT_ICE;
    ls.set('ice', this.iceServers);
  }

  newCode() { return generateCode(); }

  async join(code) {
    if (this.rooms.has(code)) return this.rooms.get(code);
    const room = await deriveRoom(code);
    const sig = new Signaling(room, this.me.id);
    const entry = { code, sig, members: new Set() };
    this.rooms.set(code, entry);
    sig.on('message', m => this._onSignal(entry, m));
    sig.on('status', s => this.emit('room:status', code, s));
    sig.start();
    this.emit('room:join', code);
    // First broker connection may take a moment; announce repeatedly until acknowledged.
    const kick = setInterval(() => {
      if (!this.rooms.has(code)) return clearInterval(kick);
      if (sig.connected) { this._hello(entry, null, false); clearInterval(kick); }
    }, 400);
    return entry;
  }

  leave(code) {
    const entry = this.rooms.get(code);
    if (!entry) return;
    entry.sig.send({ t: 'bye', f: this.me.id });
    setTimeout(() => entry.sig.close(), 250);
    this.rooms.delete(code);
    for (const id of [...entry.members]) this._dropMembership(id, code);
    this.emit('room:leave', code);
  }

  shutdown() {
    for (const r of this.rooms.values()) r.sig.send({ t: 'bye', f: this.me.id });
  }

  _hello(entry, to, isReply) {
    const m = this.me;
    entry.sig.send({ t: 'hello', f: m.id, to, b: this.boot, st: this.cert ? 1 : 0, r: isReply ? 1 : 0, name: m.name, kind: m.kind, os: m.os, browser: m.browser });
  }

  _onSignal(entry, m) {
    if (m.f === this.me.id) return;
    if (m.to && m.to !== this.me.id) return;
    switch (m.t) {
      case 'hello': return this._onHello(entry, m);
      case 'bye': return this._dropMembership(m.f, entry.code);
      case 'rtc': return this._onRtc(entry, m);
      case 'reset': return this._onReset(entry, m);
    }
  }

  _onHello(entry, m) {
    let p = this.peers.get(m.f);
    const isNew = !p;
    if (isNew) {
      p = { id: m.f, rooms: new Set(), state: 'idle' };
      this.peers.set(m.f, p);
    }
    const changed = isNew || p.name !== m.name;
    // The other device reloaded or reopened: whatever link we hold belongs to a page that is gone.
    // Launch ids from this version start with "T" and sort by time. Anything else comes from an
    // older build, which we cannot order, so it never triggers a restart.
    const ordered = m.b && m.b[0] === 'T';
    if (ordered && p.boot?.[0] === 'T' && m.b < p.boot) return;   // a late message from an earlier launch of that device
    if (!isNew && ordered && p.boot && p.boot !== m.b) {
      const old = this.links.get(m.f);
      if (old) { old.close(); this.links.delete(m.f); }
      clearTimeout(this._retry.get(m.f)?.timer); this._retry.delete(m.f);
    }
    if (ordered) p.boot = m.b;
    Object.assign(p, { name: m.name, kind: m.kind, os: m.os, browser: m.browser, stable: !!m.st, lastSeen: Date.now() });
    p.rooms.add(entry.code);
    entry.members.add(m.f);
    if (!m.r) this._hello(entry, m.f, true);
    this._ensureLink(m.f, entry);
    if (isNew) this.emit('peer:add', p); else if (changed) this.emit('peer:update', p);
  }

  _dropMembership(id, code) {
    const p = this.peers.get(id);
    this.rooms.get(code)?.members.delete(id);
    if (!p) return;
    p.rooms.delete(code);
    if (p.rooms.size === 0) this._removePeer(id);
  }

  _removePeer(id) {
    const link = this.links.get(id);
    if (link) { link.close(); this.links.delete(id); }
    clearTimeout(this._retry.get(id)?.timer);
    this._retry.delete(id);
    if (this.peers.delete(id)) this.emit('peer:remove', id);
  }

  _routeVia(id) {
    const p = this.peers.get(id);
    if (!p) return null;
    for (const code of p.rooms) { const r = this.rooms.get(code); if (r?.sig.connected) return r; }
    return null;
  }

  _ensureLink(id) {
    let link = this.links.get(id);
    if (link && link.state !== 'closed') return link;
    const polite = this.me.id > id;
    link = new PeerLink({
      selfId: this.me.id, remoteId: id, polite, iceServers: this.iceServers,
      iceTransportPolicy: ls.get('relayOnly') ? 'relay' : 'all', certificate: this.cert,
      signal: msg => {
        const via = this._routeVia(id);
        via?.sig.send({ t: 'rtc', f: this.me.id, to: id, s: link.session, m: msg });
      },
    });
    this.links.set(id, link);
    // Safety net: a handshake that never completes (lost offer, dead path) is retried, not left hanging.
    const born = Date.now();
    const watch = () => {
      if (this.links.get(id) !== link || link.state !== 'connecting') return;
      const negotiating = !!link.pc.remoteDescription;            // offer and answer were exchanged; ICE may just be slow
      if (!negotiating || Date.now() - born > CONNECT_TIMEOUT * 3) this._onLinkFailed(id, link, 'timeout');
      else setTimeout(watch, 5000);
    };
    setTimeout(watch, CONNECT_TIMEOUT);
    link.on('state', s => {
      const p = this.peers.get(id);
      if (p) { p.state = s; this.emit('peer:update', p); }
      if (s === 'connected') this._retry.delete(id);
      this.emit('link:state', id, s);
    });
    link.on('verified', () => this.emit('link:verified', id));
    link.on('ctl', m => this.emit('link:ctl', id, m));
    link.on('frame', (buf, ch) => this.emit('link:frame', id, buf, ch));
    link.on('rtt', ms => this.emit('link:rtt', id, ms));
    link.on('track', e => this.emit('link:track', id, e));
    link.on('failed', reason => this._onLinkFailed(id, link, reason));
    this.emit('link:new', id, link);
    return link;
  }

  _onRtc(entry, m) {
    if (!this.peers.has(m.f)) return;
    let link = this._ensureLink(m.f);
    if (link.remoteSession && link.remoteSession !== m.s) {
      if (m.s < link.remoteSession) return;                 // late message from an older session
      link.close(); this.links.delete(m.f);                 // remote restarted: start clean
      link = this._ensureLink(m.f);
    }
    link.remoteSession = m.s;
    link.handleSignal(m.m);
  }

  _onReset(entry, m) {
    const link = this.links.get(m.f);
    if (link) { link.close(); this.links.delete(m.f); }
    if (this.peers.has(m.f)) this._ensureLink(m.f);
  }

  _onLinkFailed(id, link, reason) {
    if (this.links.get(id) !== link) return;
    link.close();
    this.links.delete(id);
    const p = this.peers.get(id);
    if (!p) return;
    p.state = 'reconnecting';
    this.emit('peer:update', p);
    this.emit('link:failed', id, reason);
    this._routeVia(id)?.sig.send({ t: 'reset', f: this.me.id, to: id });
    const r = this._retry.get(id) || { n: 0 };
    r.n++;
    clearTimeout(r.timer);
    r.timer = setTimeout(() => { if (this.peers.has(id)) this._ensureLink(id); }, Math.min(1500 * 2 ** (r.n - 1), 20000));
    this._retry.set(id, r);
  }

  _housekeep() {
    const now = Date.now();
    for (const r of this.rooms.values()) {
      const anyDisconnected = [...r.members].some(id => this.links.get(id)?.state !== 'connected');
      if (r.sig.connected && (anyDisconnected || r.members.size === 0)) this._hello(r, null, false);
    }
    for (const p of [...this.peers.values()]) {
      if (this.links.get(p.id)?.state === 'connected') { p.lastSeen = now; continue; }
      if (now - p.lastSeen > STALE_AFTER) this._removePeer(p.id);
    }
  }

  linkTo(id) { return this.links.get(id) ?? null; }
  sendCtl(id, obj) { return this.links.get(id)?.send(obj) ?? false; }
  get peerList() { return [...this.peers.values()]; }
}
