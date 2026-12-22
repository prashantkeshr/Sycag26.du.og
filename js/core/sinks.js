import { uid } from './util.js';

// Where an incoming file is written. All sinks accept chunks at arbitrary positions,
// because chunks are striped over several channels and can arrive out of order.

export class MemorySink {
  kind = 'memory';
  constructor(meta) { this.meta = meta; this.parts = []; }
  async open() {}
  write(at, buf, chunkIndex) { this.parts[chunkIndex] = buf; }
  async close() {}
  async finish() { return new File(this.parts, this.meta.name, { type: this.meta.type || 'application/octet-stream' }); }
  async discard() { this.parts = []; }
}

let worker = null;
let workerOk = null;
const waiting = new Map();

function getWorker() {
  if (workerOk === false) return null;
  if (!worker) {
    try {
      worker = new Worker(new URL('./opfs-worker.js', import.meta.url));
      worker.onmessage = ({ data }) => {
        const w = waiting.get(data.id);
        if (!w) return;
        if (data.w) { w.pending--; if (w.drain && w.pending === 0) w.drain(); return; }
        waiting.delete(data.id);
        data.ok ? w.res(data) : w.rej(new Error(data.error));
      };
      worker.onerror = () => { workerOk = false; };
    } catch { workerOk = false; return null; }
  }
  return worker;
}

export function opfsAvailable() {
  return typeof navigator.storage?.getDirectory === 'function' && typeof Worker !== 'undefined' && workerOk !== false;
}

function call(msg, transfer = []) {
  return new Promise((res, rej) => {
    const id = msg.id;
    waiting.set(id, { res, rej, pending: 0 });
    getWorker().postMessage(msg, transfer);
  });
}

export class OpfsSink {
  kind = 'disk';
  constructor(meta) { this.meta = meta; this.id = uid(6); this.file = `${this.id}-${meta.name.replace(/[^\w.\- ]+/g, '_').slice(-80)}`; }
  async open() {
    await call({ op: 'open', id: this.id, name: this.file });
    waiting.set(this.id, { res() {}, rej() {}, pending: 0 });   // keep an entry for write accounting
  }
  write(at, buf) {
    const w = waiting.get(this.id);
    if (w) w.pending++;
    getWorker().postMessage({ op: 'write', id: this.id, at, buf }, [buf]);
  }
  async close() {
    const w = waiting.get(this.id);
    if (w && w.pending > 0) await new Promise(r => { w.drain = r; });
    waiting.delete(this.id);
    await call({ op: 'close', id: this.id });
  }
  async finish() {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('dhurta-incoming');
    const fh = await dir.getFileHandle(this.file);
    const f = await fh.getFile();
    return new File([f], this.meta.name, { type: this.meta.type || f.type });
  }
  async discard() {
    waiting.delete(this.id);
    try { await call({ op: 'close', id: this.id }); } catch { /* already closed */ }
    await call({ op: 'remove', id: uid(4), name: this.file }).catch(() => {});
  }
}

export class FsaSink {
  kind = 'folder';
  constructor(meta, handle) { this.meta = meta; this.handle = handle; }
  async open() { this.w = await this.handle.createWritable({ keepExistingData: false }); }
  write(at, buf) { this.chain = (this.chain || Promise.resolve()).then(() => this.w.write({ type: 'write', position: at, data: buf })); }
  async close() { await this.chain; await this.w.close(); }
  async finish() { return null; }
  async discard() { try { await this.w.abort(); } catch { /* already closed */ } }
}

export async function sweepStaleDownloads() {
  if (!opfsAvailable()) return;
  try { await call({ op: 'sweep', id: uid(4) }); } catch { /* nothing to sweep */ }
}

export async function createSink(meta, pref = {}) {
  if (pref.handle) { const s = new FsaSink(meta, pref.handle); await s.open(); return s; }
  if (opfsAvailable()) {
    try { const s = new OpfsSink(meta); await s.open(); return s; } catch { workerOk = false; }
  }
  const m = new MemorySink(meta); await m.open(); return m;
}
