// Minimal ZIP writer (store only, no compression, with ZIP64 when needed).
// Received files are already on disk (OPFS) or in memory as File objects. The archive is
// assembled as a Blob whose parts reference those files, so the browser never has to hold a
// second copy of the data in JS memory, and the CRC is computed in bounded 4 MiB reads.

const SLICE = 4 * 1024 * 1024;
const U32 = 0xffffffff;
const enc = new TextEncoder();

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();

export function crc32Update(crc, bytes) {
  let c = crc;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return c;
}

export async function crc32OfFile(file, onBytes) {
  let crc = U32;
  for (let o = 0; o < file.size; o += SLICE) {
    crc = crc32Update(crc, new Uint8Array(await file.slice(o, o + SLICE).arrayBuffer()));
    onBytes?.(Math.min(SLICE, file.size - o));
  }
  return (crc ^ U32) >>> 0;
}

function dosDateTime(ms) {
  const d = new Date(ms && ms > 315532800000 ? ms : Date.now());
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

// Folder-safe, unique entry names. Never allows ".." or absolute paths.
export function entryNames(items) {
  const seen = new Map(), out = [];
  for (const it of items) {
    const raw = (it.rel || it.name || 'file').replace(/\\/g, '/');
    const parts = raw.split('/').filter(p => p && p !== '.' && p !== '..').map(p => p.replace(/[\x00-\x1f<>:"|?*]+/g, '_'));
    let name = parts.join('/') || 'file';
    const key = name.toLowerCase();
    const n = seen.get(key) || 0;
    seen.set(key, n + 1);
    if (n) { const dot = name.lastIndexOf('.'), slash = name.lastIndexOf('/'); name = dot > slash + 1 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`; }
    out.push(name);
  }
  return out;
}

function header(size) { const b = new ArrayBuffer(size); return { b, v: new DataView(b), u: new Uint8Array(b) }; }

// items: [{ file: File, name, rel?, mtime? }]. forceZip64 exists so tests can exercise that path.
export async function buildZip(items, { onProgress, forceZip64 = false } = {}) {
  const names = entryNames(items);
  const total = items.reduce((a, i) => a + i.file.size, 0) || 1;
  let done = 0;
  const parts = [], central = [];
  let offset = 0, anyZip64 = forceZip64;

  for (let k = 0; k < items.length; k++) {
    const { file, mtime } = items[k];
    const nameBytes = enc.encode(names[k]);
    const crc = await crc32OfFile(file, n => { done += n; onProgress?.(done / total); });
    const { time, date } = dosDateTime(mtime);
    const big = forceZip64 || file.size >= U32;
    const extra = big ? 20 : 0;
    const lh = header(30 + nameBytes.length + extra);
    lh.v.setUint32(0, 0x04034b50, true); lh.v.setUint16(4, big ? 45 : 20, true); lh.v.setUint16(6, 0x0800, true);
    lh.v.setUint16(8, 0, true); lh.v.setUint16(10, time, true); lh.v.setUint16(12, date, true);
    lh.v.setUint32(14, crc, true);
    lh.v.setUint32(18, big ? U32 : file.size, true); lh.v.setUint32(22, big ? U32 : file.size, true);
    lh.v.setUint16(26, nameBytes.length, true); lh.v.setUint16(28, extra, true);
    lh.u.set(nameBytes, 30);
    if (big) { const o = 30 + nameBytes.length; lh.v.setUint16(o, 1, true); lh.v.setUint16(o + 2, 16, true); lh.v.setBigUint64(o + 4, BigInt(file.size), true); lh.v.setBigUint64(o + 12, BigInt(file.size), true); }
    parts.push(lh.b, file);
    central.push({ nameBytes, crc, size: file.size, offset, time, date, big });
    offset += lh.b.byteLength + file.size;
    if (offset >= U32) anyZip64 = true;
  }

  const cdStart = offset;
  let cdSize = 0;
  for (const e of central) {
    const bigOff = e.offset >= U32;
    const extraFields = (e.big ? 16 : 0) + (bigOff ? 8 : 0);
    const extra = extraFields ? 4 + extraFields : 0;
    const ch = header(46 + e.nameBytes.length + extra);
    ch.v.setUint32(0, 0x02014b50, true); ch.v.setUint16(4, 45, true); ch.v.setUint16(6, e.big || bigOff ? 45 : 20, true);
    ch.v.setUint16(8, 0x0800, true); ch.v.setUint16(10, 0, true); ch.v.setUint16(12, e.time, true); ch.v.setUint16(14, e.date, true);
    ch.v.setUint32(16, e.crc, true);
    ch.v.setUint32(20, e.big ? U32 : e.size, true); ch.v.setUint32(24, e.big ? U32 : e.size, true);
    ch.v.setUint16(28, e.nameBytes.length, true); ch.v.setUint16(30, extra, true);
    ch.v.setUint32(42, bigOff ? U32 : e.offset, true);
    ch.u.set(e.nameBytes, 46);
    if (extra) {
      let o = 46 + e.nameBytes.length;
      ch.v.setUint16(o, 1, true); ch.v.setUint16(o + 2, extraFields, true); o += 4;
      if (e.big) { ch.v.setBigUint64(o, BigInt(e.size), true); ch.v.setBigUint64(o + 8, BigInt(e.size), true); o += 16; }
      if (bigOff) ch.v.setBigUint64(o, BigInt(e.offset), true);
    }
    parts.push(ch.b); cdSize += ch.b.byteLength;
  }

  const count = central.length;
  const needZip64 = anyZip64 || count >= 0xffff || cdStart >= U32 || cdSize >= U32;
  if (needZip64) {
    const z = header(56);
    z.v.setUint32(0, 0x06064b50, true); z.v.setBigUint64(4, 44n, true); z.v.setUint16(12, 45, true); z.v.setUint16(14, 45, true);
    z.v.setBigUint64(24, BigInt(count), true); z.v.setBigUint64(32, BigInt(count), true);
    z.v.setBigUint64(40, BigInt(cdSize), true); z.v.setBigUint64(48, BigInt(cdStart), true);
    const loc = header(20);
    loc.v.setUint32(0, 0x07064b50, true); loc.v.setBigUint64(8, BigInt(cdStart + cdSize), true); loc.v.setUint32(16, 1, true);
    parts.push(z.b, loc.b);
  }
  const eo = header(22);
  eo.v.setUint32(0, 0x06054b50, true);
  eo.v.setUint16(8, needZip64 ? 0xffff : count, true); eo.v.setUint16(10, needZip64 ? 0xffff : count, true);
  eo.v.setUint32(12, needZip64 ? U32 : cdSize, true); eo.v.setUint32(16, needZip64 ? U32 : cdStart, true);
  parts.push(eo.b);
  return new Blob(parts, { type: 'application/zip' });
}
