import { Emitter } from './util.js';

const MAX_CLIP = 100000;       // characters
const MIN_GAP = 1500;          // ms between automatic sends

// Optional clipboard sync between your own devices. Browsers only allow reading the clipboard
// while the page has focus, so a copy made elsewhere is picked up when you return to this tab
// and sent to connected devices that have also turned this on. Both sides must opt in, and the
// receiving device always says when its clipboard was changed.
export class ClipboardSync extends Emitter {
  constructor(hub, enabled) {
    super();
    this.hub = hub; this.enabled = enabled; this.last = null; this._t = 0;
    const check = () => { if (this.enabled() && !document.hidden) setTimeout(() => this.scan(), 150); };
    addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    document.addEventListener('copy', () => { if (this.enabled()) setTimeout(() => this.scan(), 80); });
    hub.on('link:ctl', (id, m) => { if (m.t === 'clip') this._receive(id, m); });
    hub.on('link:state', (id, s) => { if (s === 'connected' && this.enabled()) setTimeout(() => this.scan(true), 600); });
  }

  async read() {
    try { return (await navigator.clipboard.readText()) || ''; } catch { return null; }
  }

  async scan(force = false) {
    if (!this.enabled() || !document.hasFocus()) return;
    const text = await this.read();
    if (text === null) { this.emit('blocked'); return; }
    if (!text || text.length > MAX_CLIP || text === this.last && !force) return;
    if (Date.now() - this._t < MIN_GAP && !force) return;
    this.last = text; this._t = Date.now();
    for (const [id, l] of this.hub.links) if (l.state === 'connected') this.hub.sendCtl(id, { t: 'clip', text });
  }

  async _receive(id, m) {
    if (!this.enabled()) return;                       // not opted in: ignore silently
    const text = String(m.text || '').slice(0, MAX_CLIP);
    if (!text || text === this.last) return;
    this.last = text;
    let applied = false;
    try { await navigator.clipboard.writeText(text); applied = true; } catch { /* needs a tap */ }
    this.emit('received', { peer: id, text, applied });
  }
}
