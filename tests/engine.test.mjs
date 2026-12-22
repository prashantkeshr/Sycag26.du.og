// Engine tests. Run with:  node --test tests/
// These cover the pure parts of the engine (codes, sealing, ZIP, QR payloads, formatting).
// Transfers, calls and WebRTC need real browsers and are tested by hand with two tabs.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = { search: '', hash: '', origin: 'https://sync.dhurta.com', pathname: '/' };
const util = await import('../js/core/util.js');
const crypto = await import('../js/core/crypto.js');
const zip = await import('../js/core/zip.js');
const qr = await import('../js/core/qrpair.js');

test('room codes are valid, normalised and use the safe alphabet', () => {
  for (let i = 0; i < 50; i++) {
    const c = crypto.generateCode();
    assert.equal(c.length, 8);
    assert.ok(crypto.isValidCode(c));
    assert.ok(!/[01OILU]/.test(c));
  }
  assert.equal(crypto.normalizeCode('ab-cd 23 45'), 'ABCD2345');
  assert.ok(!crypto.isValidCode('SHORT'));
});

test('sealed messages round-trip and reject a wrong key', async () => {
  const k1 = await crypto.deriveRoom('ABCD2345'), k2 = await crypto.deriveRoom('ABCD2346');
  const sealed = await crypto.seal(k1.key ?? k1, { hello: 'world', n: 7 });
  assert.deepEqual(await crypto.open(k1.key ?? k1, sealed), { hello: 'world', n: 7 });
  assert.equal(await crypto.open(k2.key ?? k2, sealed).catch(() => null), null);
});

test('QR payloads round-trip, compress, and are recognised', async () => {
  const o = { v: 1, t: 'offer', id: 'abc', n: 'Phone', s: 'v=0\r\n' + 'a=candidate:1 1 udp 1 10.0.0.2 5000 typ host\r\n'.repeat(40) };
  const text = await qr.encodePayload(o);
  assert.ok(qr.looksLikePayload(text));
  assert.ok(text.length < JSON.stringify(o).length);
  assert.deepEqual(await qr.decodePayload(text), o);
  assert.ok(!qr.looksLikePayload('https://sync.dhurta.com/#ABCD2345'));
  assert.equal(await qr.decodePayload('DHQ1.@@@not-valid'), null);
  assert.equal(await qr.decodePayload('hello'), null);
  assert.equal(await qr.decodePayload(await qr.encodePayload({ v: 2, t: 'offer', id: 'x', s: '' })), null);
});

test('ZIP entry names are unique and cannot escape the archive', () => {
  const names = zip.entryNames([{ name: 'a.txt' }, { name: 'a.txt' }, { rel: '../../etc/passwd' }, { rel: 'dir\\sub/b.txt' }, { name: 'x:y?.txt' }]);
  assert.equal(names[0], 'a.txt');
  assert.equal(names[1], 'a (1).txt');
  assert.ok(!names[2].includes('..') && !names[2].startsWith('/'));
  assert.equal(names[3], 'dir/sub/b.txt');
  assert.ok(!/[:?]/.test(names[4]));
});

test('ZIP archives are built with correct CRCs, including the ZIP64 path', async () => {
  const data = new Uint8Array(100000).map((_, i) => (i * 7) % 256);
  for (const forceZip64 of [false, true]) {
    const blob = await zip.buildZip([{ file: new Blob([data]), name: 'data.bin' }], { forceZip64 });
    const buf = new Uint8Array(await blob.arrayBuffer());
    assert.equal(String.fromCharCode(...buf.subarray(0, 2)), 'PK');
    const view = new DataView(buf.buffer);
    const crc = zip.crc32Update(0xffffffff, data) ^ 0xffffffff;
    let found = false;
    for (let i = 0; i < buf.length - 4; i++) if (view.getUint32(i, true) === (crc >>> 0)) { found = true; break; }
    assert.ok(found, 'CRC-32 of the file appears in the archive');
    assert.ok(blob.size > data.length);
  }
});

test('formatting helpers', () => {
  assert.equal(util.formatBytes(0), '0 B');
  assert.equal(util.formatBytes(1500), '1.5 KB');
  assert.equal(util.formatBytes(-1), '—');
  assert.equal(util.formatRate(2_000_000), '2.0 MB/s');
  assert.equal(util.formatEta(0.2), '<1s');
  assert.equal(util.formatEta(75), '1m 15s');
  assert.equal(util.formatEta(Infinity), '—');
});

test('base64 helpers round-trip arbitrary bytes', () => {
  const b = Uint8Array.from({ length: 300 }, (_, i) => i % 256);
  assert.deepEqual(new Uint8Array(util.unb64(util.b64(b))), b);
});
