import { Emitter, uid, toHex } from './util.js';
import { sha256 } from './crypto.js';
import { createSink } from './sinks.js';

export const CHUNK = 61440;               // payload bytes per frame; frame = 12 + CHUNK < 64 KiB
export const BLOCK_CHUNKS = 16;           // chunks per integrity block (~960 KB)
const BLOCK = CHUNK * BLOCK_CHUNKS;
const HEADER = 12;
const MAX_INLINE_TEXT = 60000;
const PROGRESS_MS = 120;
const ACK_MS = 250;
const PAUSE_LIMIT_MS = 120000;         // how long a dropped transfer waits for the link to return

const blocksIn = size => Math.max(1, Math.ceil(size / BLOCK));

// Implements the transfer protocol on top of the hub's control and bulk channels.
//
//   sender                         receiver
//   x-offer (manifest)      ->
//                           <-     x-accept | x-decline
//   x-blk (hash of block)   ->     (before each ~1 MB block)
//   binary frames x N       ->     (striped across bulk channels)
//   x-file-done             ->
//                           <-     x-file-ack (ok | integrity failure)
//                           <-     x-ack (bytes received, every 250 ms)
//   x-done                  ->
//
// Every block is SHA-256 verified on arrival, so a corrupt or truncated file is detected
// instead of silently saved.
export class TransferManager extends Emitter {
  constructor(hub) {
    super();
    this.hub = hub;
    this.items = new Map();              // x -> record
    this._out = new Map();               // x -> sender state
    this._in = new Map();                // x -> receiver state
    this._byNum = new Map();             // `${peer}:${n}` -> x (frame routing)
    this._n = (Math.random() * 0xffffff) | 0;
    hub.on('link:ctl', (id, m) => this._onCtl(id, m));
    hub.on('link:frame', (id, buf) => this._onFrame(id, buf));
    hub.on('link:state', (id, s) => {
      if (s === 'connected') this._onReconnect(id);
      else if (s !== 'unstable') this._peerGone(id, 'Connection lost');
    });
    hub.on('link:failed', id => this._peerGone(id, 'Connection lost'));
    hub.on('peer:remove', id => this._peerGone(id, 'Device left', true));
    addEventListener('beforeunload', e => { if (this.active().length) { e.preventDefault(); e.returnValue = ''; } });
  }

  active() { return [...this.items.values()].filter(r => ['active', 'waiting', 'paused'].includes(r.status)); }
  get(x) { return this.items.get(x); }

  // ───────────────────────── sending ─────────────────────────

  async sendFiles(peerId, fileList) {
    const files = [...fileList].filter(f => f && f.size >= 0);
    if (!files.length) return null;
    // The link reports "connected" a moment before its channels can carry data.
    for (let i = 0; i < 40 && this.hub.linkTo(peerId) && !this.hub.linkTo(peerId).open; i++) await new Promise(r => setTimeout(r, 125));
    const link = this.hub.linkTo(peerId);
    if (!link?.open) throw new Error('Not connected to this device yet');
    const x = uid(6), n = ++this._n;
    const manifest = files.map((f, i) => ({
      i, name: f.name, size: f.size, type: f.type || '',
      rel: f.webkitRelativePath || f._rel || '', mtime: f.lastModified || 0,
    }));
    const total = manifest.reduce((a, f) => a + f.size, 0);
    const rec = this._record(x, 'out', peerId, manifest, total);
    this._out.set(x, { files, n, cancelled: false, acked: new Set(), gen: 0 });
    this._byNum.set(`${peerId}:${n}`, x);
    this.hub.sendCtl(peerId, { t: 'x-offer', x, n, files: manifest, total });
    this.emit('update', rec);
    return rec;
  }

  // The original file behind an outgoing transfer, so the sender's chat can preview it.
  sourceFile(x, i) { return this._out.get(x)?.files?.[i] || null; }

  async sendText(peerId, text) {
    if (!text) return;
    if (new TextEncoder().encode(text).length <= MAX_INLINE_TEXT) {
      this.hub.sendCtl(peerId, { t: 'x-text', x: uid(6), text });
      this.emit('text-sent', { peer: peerId, text });
      return null;
    }
    const f = new File([text], `text-${Date.now()}.txt`, { type: 'text/plain' });
    return this.sendFiles(peerId, [f]);
  }

  // Streams every accepted file. `have` maps file index -> Set of blocks the receiver already
  // holds and verified (used when resuming after a dropped connection).
  async _pump(x, have = {}) {
    const s = this._out.get(x), rec = this.items.get(x);
    if (!s || !rec) return;
    const gen = ++s.gen, n = s.n;
    const stale = () => s.cancelled || s.gen !== gen;
    const link = this.hub.linkTo(rec.peer);
    try {
      if (!link?.open) throw new Error('closed');
      for (const { file, i } of s.files.map((file, i) => ({ file, i })).filter(({ i }) => s.accepted.has(i) && !s.acked.has(i))) {
        const skip = have[i] || new Set();
        const todo = [];
        for (let b = 0; b < blocksIn(file.size); b++) if (!skip.has(b)) todo.push(b);
        let next = todo.length ? this._readBlock(file, todo[0]) : null;
        for (let k = 0; k < todo.length; k++) {
          if (stale()) return;
          const b = todo[k];
          const { data, hash } = await next;
          if (k + 1 < todo.length) next = this._readBlock(file, todo[k + 1]);
          if (stale()) return;
          this.hub.sendCtl(rec.peer, { t: 'x-blk', x, i, b, h: hash });
          for (let c = 0, off = 0; off < data.byteLength; c++, off += CHUNK) {
            if (stale()) return;
            const len = Math.min(CHUNK, data.byteLength - off);
            const frame = new Uint8Array(HEADER + len);
            const dv = new DataView(frame.buffer);
            dv.setUint32(0, n); dv.setUint32(4, i); dv.setUint32(8, b * BLOCK_CHUNKS + c);
            frame.set(new Uint8Array(data, off, len), HEADER);
            await link.sendFrame(frame.buffer);
          }
        }
        if (stale()) return;
        this.hub.sendCtl(rec.peer, { t: 'x-file-done', x, i });
      }
    } catch (e) {
      // A dead link pauses the transfer (see _peerGone); anything else is a real failure.
      if (!stale() && rec.status === 'active' && this.hub.linkTo(rec.peer)?.open) this._fail(x, e.message || 'Transfer interrupted');
      else if (!stale() && rec.status === 'active') this._pause(rec);
    }
  }

  async _readBlock(file, b) {
    const data = await file.slice(b * BLOCK, (b + 1) * BLOCK).arrayBuffer();
    const hash = toHex(await sha256(data));
    return { data, hash };
  }

  // ───────────────────────── receiving ─────────────────────────

  async accept(x, opts = {}) {
    const st = this._in.get(x), rec = this.items.get(x);
    if (!st || !rec || rec.status !== 'waiting') return;
    const want = opts.files || rec.files.map(f => f.i);
    try {
      for (const f of rec.files) {
        if (!want.includes(f.i)) continue;
        const fs = st.files[f.i] = {
          meta: f, sink: await createSink(f, { handle: opts.handles?.[f.i] }),
          got: new Set(), bytes: 0, blocks: new Map(), hashes: new Map(), verified: 0, ok: new Set(), epoch: 0, nBlocks: blocksIn(f.size),
          nChunks: Math.max(1, Math.ceil(f.size / CHUNK)), done: false,
        };
        if (f.size === 0) { fs.nChunks = 0; }
      }
    } catch (e) { return this._fail(x, 'Could not prepare storage: ' + (e.message || e)); }
    rec.files = rec.files.filter(f => want.includes(f.i));
    rec.total = rec.files.reduce((a, f) => a + f.size, 0);
    rec.status = 'active'; rec.startedAt = Date.now();
    this.hub.sendCtl(rec.peer, { t: 'x-accept', x, files: want });
    this._tickIn(x);
    this.emit('update', rec);
    for (const f of rec.files) if (f.size === 0) this._finishFile(x, f.i);
  }

  decline(x, reason = 'Declined') {
    const rec = this.items.get(x);
    if (!rec) return;
    this.hub.sendCtl(rec.peer, { t: 'x-decline', x, reason });
    this._end(x, 'declined', reason);
  }

  cancel(x) {
    const rec = this.items.get(x);
    if (!rec || !['waiting', 'active', 'paused'].includes(rec.status)) return;
    this.hub.sendCtl(rec.peer, { t: 'x-cancel', x });
    this._end(x, 'cancelled');
  }

  _onFrame(peerId, buf) {
    if (buf.byteLength < HEADER) return;
    const dv = new DataView(buf);
    const x = this._byNum.get(`${peerId}:${dv.getUint32(0)}`);
    const st = x && this._in.get(x);
    if (!st) return;
    const i = dv.getUint32(4), idx = dv.getUint32(8);
    const fs = st.files[i], rec = this.items.get(x);
    if (!fs || fs.done || fs.got.has(idx) || rec.status !== 'active') return;
    const payload = buf.slice(HEADER);
    fs.got.add(idx);
    fs.bytes += payload.byteLength; st.bytes += payload.byteLength;
    fs.sink.write(idx * CHUNK, payload.slice(0), idx);
    const b = Math.floor(idx / BLOCK_CHUNKS);
    let blk = fs.blocks.get(b);
    if (!blk) { blk = { parts: [], count: 0 }; fs.blocks.set(b, blk); }
    blk.parts[idx % BLOCK_CHUNKS] = payload; blk.count++;
    this._checkBlock(x, i, b);
  }

  async _checkBlock(x, i, b) {
    const st = this._in.get(x), fs = st?.files[i], blk = fs?.blocks.get(b);
    if (!blk || blk.checking) return;
    const expected = Math.min(BLOCK_CHUNKS, fs.nChunks - b * BLOCK_CHUNKS);
    const want = fs.hashes.get(b);
    if (blk.count < expected || !want) return;
    blk.checking = true;
    const epoch = fs.epoch;
    const joined = new Uint8Array(blk.parts.reduce((a, p) => a + p.byteLength, 0));
    let o = 0; for (const p of blk.parts) { joined.set(new Uint8Array(p), o); o += p.byteLength; }
    const got = toHex(await sha256(joined));
    if (fs.epoch !== epoch) return;          // the transfer was paused and rebuilt meanwhile
    fs.blocks.delete(b);
    if (got !== want) return this._failIntegrity(x, i);
    fs.ok.add(b);
    fs.verified++;
    this._maybeFinish(x, i);
  }

  _maybeFinish(x, i) {
    const fs = this._in.get(x)?.files[i];
    if (!fs || fs.done || !fs.sawDone) return;
    if (fs.verified >= fs.nBlocks && fs.got.size >= fs.nChunks) this._finishFile(x, i);
  }

  async _finishFile(x, i) {
    const st = this._in.get(x), rec = this.items.get(x), fs = st?.files[i];
    if (!fs || fs.done || !rec) return;
    fs.done = true;
    try {
      await fs.sink.close();
      const file = await fs.sink.finish();
      rec.files.find(f => f.i === i).result = { file, sink: fs.sink.kind };
      rec.files.find(f => f.i === i).done = true;
      this.hub.sendCtl(rec.peer, { t: 'x-file-ack', x, i, ok: true });
    } catch (e) {
      return this._fail(x, 'Could not save file: ' + (e.message || e));
    }
    if (rec.files.every(f => f.done)) this._complete(x);
    else this.emit('update', rec);
  }

  _failIntegrity(x, i) {
    const rec = this.items.get(x);
    if (rec) this.hub.sendCtl(rec.peer, { t: 'x-file-ack', x, i, ok: false });
    this._fail(x, 'A file failed its integrity check');
  }

  // ───────────────────────── control messages ─────────────────────────

  _onCtl(peerId, m) {
    if (!m.t?.startsWith('x-')) return;
    switch (m.t) {
      case 'x-text': return this.emit('text', { peer: peerId, text: String(m.text || ''), at: Date.now() });
      case 'x-offer': return this._onOffer(peerId, m);
    }
    const rec = this.items.get(m.x);
    if (m.t === 'x-resume' && (!rec || !['active', 'paused'].includes(rec.status))) {
      this.hub.sendCtl(peerId, { t: 'x-cancel', x: m.x });          // we cancelled while the link was down
      return;
    }
    if (!rec || rec.peer !== peerId) return;
    switch (m.t) {
      case 'x-accept': return this._onAccept(rec, m);
      case 'x-decline': return this._end(m.x, 'declined', m.reason || 'Declined');
      case 'x-cancel': return this._end(m.x, 'cancelled', 'Cancelled by the other device');
      case 'x-blk': {
        const fs = this._in.get(m.x)?.files[m.i];
        if (fs) { fs.hashes.set(m.b, m.h); this._checkBlock(m.x, m.i, m.b); }
        return;
      }
      case 'x-file-done': {
        const fs = this._in.get(m.x)?.files[m.i];
        if (fs) { fs.sawDone = true; this._maybeFinish(m.x, m.i); }
        return;
      }
      case 'x-file-ack': {
        const s = this._out.get(m.x);
        if (!s) return;
        if (!m.ok) return this._fail(m.x, 'The other device reported a corrupted file');
        s.acked.add(m.i);
        const f = rec.files.find(f => f.i === m.i); if (f) f.done = true;
        if ([...s.accepted].every(i => s.acked.has(i))) { this.hub.sendCtl(rec.peer, { t: 'x-done', x: m.x }); this._complete(m.x); }
        return;
      }
      case 'x-ack': {
        const s = this._out.get(m.x);
        if (s) { rec.bytes = Math.min(m.bytes, rec.total); this._progress(rec); }
        return;
      }
      case 'x-done': return;
      case 'x-resume': return this._onResume(rec, m);
      case 'x-pause': return this._remotePause(rec);
      case 'x-resume-req': return this._onResumeRequest(rec);
    }
  }

  _onOffer(peerId, m) {
    if (this.items.has(m.x)) return;
    const rec = this._record(m.x, 'in', peerId, m.files, m.total);
    this._in.set(m.x, { files: {}, bytes: 0, n: m.n });
    this._byNum.set(`${peerId}:${m.n}`, m.x);
    this.emit('update', rec);
    this.emit('incoming', rec);
  }

  _onAccept(rec, m) {
    const s = this._out.get(rec.x);
    if (!s || rec.status !== 'waiting') return;
    s.accepted = new Set(m.files);
    rec.files = rec.files.filter(f => s.accepted.has(f.i));
    rec.total = rec.files.reduce((a, f) => a + f.size, 0);
    rec.status = 'active'; rec.startedAt = Date.now();
    this.emit('update', rec);
    if (!s.accepted.size) return this._end(rec.x, 'declined', 'Nothing selected');
    this._pump(rec.x);
  }

  // ───────────────────────── bookkeeping ─────────────────────────

  _record(x, dir, peer, files, total) {
    const rec = {
      x, dir, peer, total, bytes: 0, speed: 0, eta: null, status: 'waiting', error: null,
      files: files.map(f => ({ ...f, done: false })), createdAt: Date.now(), startedAt: null, endedAt: null,
      _t: 0, _lastBytes: 0, _lastT: performance.now(),
    };
    this.items.set(x, rec);
    return rec;
  }

  _progress(rec, force = false) {
    const now = performance.now();
    if (!force && now - rec._t < PROGRESS_MS) return;
    const dt = (now - rec._lastT) / 1000;
    if (dt > 0.05) {
      const inst = (rec.bytes - rec._lastBytes) / dt;
      rec.speed = rec.speed ? rec.speed * 0.7 + inst * 0.3 : inst;
      if (rec.speed > (rec.peak || 0)) rec.peak = rec.speed;
      rec._lastBytes = rec.bytes; rec._lastT = now;
    }
    rec.eta = rec.speed > 1 ? (rec.total - rec.bytes) / rec.speed : null;
    rec._t = now;
    this.emit('update', rec);
  }

  _tickIn(x) {
    const rec = this.items.get(x), st = this._in.get(x);
    if (!rec || !st) return;
    const timer = setInterval(() => {
      if (rec.status !== 'active') return clearInterval(timer);
      rec.bytes = st.bytes;
      this.hub.sendCtl(rec.peer, { t: 'x-ack', x, bytes: st.bytes });
      this._progress(rec, true);
    }, ACK_MS);
    st.timer = timer;
  }

  _complete(x) {
    const rec = this.items.get(x);
    if (!rec || rec.status === 'done') return;
    rec.bytes = rec.total; rec.status = 'done'; rec.endedAt = Date.now(); rec.speed = 0; rec.eta = 0;
    this._cleanup(x);
    this.emit('update', rec);
    this.emit('done', rec);
  }

  _fail(x, error) { this._end(x, 'failed', error); }

  _end(x, status, error = null) {
    const rec = this.items.get(x);
    if (!rec || ['done', 'failed', 'cancelled', 'declined'].includes(rec.status)) return;
    rec.status = status; rec.error = error; rec.endedAt = Date.now(); rec.speed = 0; rec.eta = null;
    clearTimeout(rec._pauseTimer);
    const s = this._out.get(x); if (s) s.cancelled = true;
    const st = this._in.get(x);
    if (st) for (const fs of Object.values(st.files)) if (!fs.done) fs.sink.discard();
    this._cleanup(x);
    this.emit('update', rec);
  }

  _cleanup(x) {
    const st = this._in.get(x);
    if (st) { clearInterval(st.timer); }
  }

  // A dropped link pauses running transfers instead of failing them. The hub reconnects on
  // its own; when the link is back the receiver reports what it already holds and the sender
  // continues from there. If the link does not return in time, the transfer fails.
  _peerGone(peerId, why, hard = false) {
    for (const rec of this.items.values()) {
      if (rec.peer !== peerId) continue;
      if (hard || rec.status === 'waiting') { if (['waiting', 'active', 'paused'].includes(rec.status)) this._end(rec.x, 'failed', why); }
      else if (rec.status === 'active') this._pause(rec);
    }
  }

  _pause(rec, manual = false, by = null) {
    if (rec.status !== 'active') return;
    rec.status = 'paused'; rec.speed = 0; rec.eta = null;
    rec.manualPause = manual; rec.pausedBy = manual ? by : null;
    const s = this._out.get(rec.x); if (s) s.gen++;                  // stops the sender's pump
    const st = this._in.get(rec.x); if (st) clearInterval(st.timer);
    clearTimeout(rec._pauseTimer);
    if (!manual) rec._pauseTimer = setTimeout(() => this._end(rec.x, 'failed', 'Connection lost'), PAUSE_LIMIT_MS);
    this.emit('update', rec);
  }

  // Pause and resume by hand, from either end. Pausing keeps everything already received;
  // resuming reuses the reconnect logic, so only the blocks still missing are sent again.
  pause(x) {
    const rec = this.items.get(x);
    if (!rec || rec.status !== 'active') return;
    this.hub.sendCtl(rec.peer, { t: 'x-pause', x });
    this._pause(rec, true, 'me');
  }

  resume(x) {
    const rec = this.items.get(x);
    if (!rec || rec.status !== 'paused' || !rec.manualPause) return;
    if (!this.hub.linkTo(rec.peer)?.open) return;
    rec.manualPause = false; rec.pausedBy = null;
    if (rec.dir === 'in') this._resumeIn(x);
    else { rec.status = 'active'; this.hub.sendCtl(rec.peer, { t: 'x-resume-req', x }); this.emit('update', rec); }
  }

  _remotePause(rec) { this._pause(rec, true, 'them'); }

  // The sender asked to continue: the receiver reports what it has and the sender carries on.
  _onResumeRequest(rec) {
    if (rec.dir !== 'in' || rec.status !== 'paused') return;
    rec.manualPause = false; rec.pausedBy = null;
    this._resumeIn(rec.x);
  }

  _onReconnect(peerId) {
    for (const rec of this.items.values()) {
      if (rec.peer === peerId && rec.dir === 'in' && rec.status === 'paused' && !rec.manualPause) this._resumeIn(rec.x);
    }
  }

  // Receiver: keep only what has been verified, then tell the sender exactly what is missing.
  _resumeIn(x) {
    const rec = this.items.get(x), st = this._in.get(x);
    if (!rec || !st) return;
    const have = {}, done = [];
    st.bytes = 0;
    for (const f of rec.files) {
      const fs = st.files[f.i]; if (!fs) continue;
      if (fs.done) { st.bytes += f.size; done.push(f.i); continue; }
      fs.epoch++; fs.blocks.clear(); fs.sawDone = false;
      fs.got = new Set(); fs.bytes = 0;
      for (const b of fs.ok) {
        const first = b * BLOCK_CHUNKS, last = Math.min(fs.nChunks, first + BLOCK_CHUNKS);
        for (let c = first; c < last; c++) fs.got.add(c);
        fs.bytes += Math.min(BLOCK, f.size - b * BLOCK);
      }
      st.bytes += fs.bytes;
      have[f.i] = toRanges(fs.ok);
    }
    clearTimeout(rec._pauseTimer);
    rec.status = 'active'; rec.bytes = st.bytes; rec._lastBytes = st.bytes; rec._lastT = performance.now();
    this._tickIn(x);
    this._sendWhenOpen(rec, { t: 'x-resume', x, have, done });
    this.emit('update', rec);
  }

  // The link can report "connected" a moment before its control channel accepts messages.
  _sendWhenOpen(rec, msg, tries = 40) {
    if (this.hub.sendCtl(rec.peer, msg) || tries <= 0 || rec.status !== 'active') return;
    setTimeout(() => this._sendWhenOpen(rec, msg, tries - 1), 250);
  }

  // Sender: continue with only the blocks the receiver does not have.
  _onResume(rec, m) {
    const s = this._out.get(rec.x);
    if (!s || !['active', 'paused'].includes(rec.status)) return;
    for (const i of m.done || []) {
      if (!s.accepted.has(i)) continue;
      s.acked.add(i);
      const f = rec.files.find(f => f.i === i); if (f) f.done = true;
    }
    if ([...s.accepted].every(i => s.acked.has(i))) { this.hub.sendCtl(rec.peer, { t: 'x-done', x: rec.x }); return this._complete(rec.x); }
    const have = {};
    let bytes = 0;
    for (const f of rec.files) {
      if (s.acked.has(f.i)) { bytes += f.size; continue; }
      const set = fromRanges(m.have?.[f.i], Math.ceil(f.size / BLOCK));
      have[f.i] = set;
      for (const b of set) bytes += Math.min(BLOCK, f.size - b * BLOCK);
    }
    clearTimeout(rec._pauseTimer);
    rec.manualPause = false; rec.pausedBy = null;
    rec.status = 'active'; rec.bytes = bytes; rec._lastBytes = bytes; rec._lastT = performance.now();
    this.emit('update', rec);
    this._pump(rec.x, have);
  }

  clearFinished() {
    for (const [x, r] of this.items) if (!['waiting', 'active'].includes(r.status)) { this.items.delete(x); this._in.delete(x); this._out.delete(x); }
    this.emit('cleared');
  }
}

// Sets of block numbers travel as [start, length] runs so even huge files stay tiny on the wire.
function toRanges(set) {
  const sorted = [...set].sort((a, b) => a - b), out = [];
  for (const b of sorted) {
    const last = out[out.length - 1];
    if (last && last[0] + last[1] === b) last[1]++; else out.push([b, 1]);
  }
  return out;
}

function fromRanges(ranges, limit) {
  const set = new Set();
  if (!Array.isArray(ranges)) return set;
  for (const r of ranges) {
    const start = r?.[0] | 0, len = r?.[1] | 0;
    for (let b = Math.max(0, start); b < Math.min(limit, start + len); b++) set.add(b);
  }
  return set;
}
