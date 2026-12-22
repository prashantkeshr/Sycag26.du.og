import { Emitter, ls } from './util.js';

// Trusted devices. Trusting a device pins its DTLS fingerprint after you compared the
// verification code on both screens. From then on the device is recognised by that fingerprint,
// not by its name or id, so another device pretending to be it is caught.
//
//   none     never trusted
//   ok       trusted, and the connected device presents the pinned fingerprint
//   changed  trusted before, but the connected device presents a different fingerprint
//   offline  trusted, not connected right now
class Trust extends Emitter {
  constructor() { super(); this.map = ls.get('trust') || {}; }

  save() { ls.set('trust', this.map); this.emit('change'); }
  entry(id) { return this.map[id] || null; }
  list() { return Object.values(this.map).sort((a, b) => b.since - a.since); }

  check(id, link) {
    const e = this.map[id];
    if (!e) return 'none';
    const fp = link?.state === 'connected' ? link.remoteFp : null;
    if (!fp) return 'offline';
    return fp === e.fp ? 'ok' : 'changed';
  }

  isTrusted(id, link) { return this.check(id, link) === 'ok'; }

  add(id, name, fp) { this.map[id] = { id, name, fp, since: Date.now() }; this.save(); }
  rename(id, name) { if (this.map[id]) { this.map[id].name = name; this.save(); } }
  remove(id) { if (delete this.map[id]) this.save(); }
}

export const trust = new Trust();
