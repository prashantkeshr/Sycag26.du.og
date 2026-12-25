import { toHex, b64, unb64 } from './util.js';

// 30 symbols, no 0/O/1/I/L/U so codes survive being read aloud or typed on a phone.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LEN = 8;
const enc = new TextEncoder();
const dec = new TextDecoder();

export function generateCode() {
  let s = '';
  while (s.length < CODE_LEN) {
    for (const b of crypto.getRandomValues(new Uint8Array(CODE_LEN * 2))) {
      if (b < 240 && s.length < CODE_LEN) s += ALPHABET[b % 30]; // 240 = 30 * 8, no modulo bias
    }
  }
  return s;
}

export function normalizeCode(input) {
  return String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LEN);
}

export function isValidCode(code) {
  const c = String(code || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
  return c.length === CODE_LEN && [...c].every(ch => ALPHABET.includes(ch));
}

export function formatCode(code) {
  const c = String(code || '');
  return c.length === CODE_LEN ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
}

export function parseCode(input) {
  const c = String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return isValidCode(c) ? c : null;
}

const roomCache = new Map();

// One PBKDF2 pass yields both the broker topic and the AES key, so the broker never
// sees the code and an attacker cannot cheaply enumerate topics offline.
export async function deriveRoom(code) {
  if (roomCache.has(code)) return roomCache.get(code);
  const base = await crypto.subtle.importKey('raw', enc.encode(`dhurta-sync/v2/${code}`), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('dhurta.com/sync/room'), iterations: 120000 },
    base, 512,
  );
  const topic = toHex(bits.slice(0, 16));
  const key = await crypto.subtle.importKey('raw', bits.slice(32, 64), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const room = { code, topic, key };
  roomCache.set(code, room);
  return room;
}

export async function seal(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
  const out = new Uint8Array(12 + ct.byteLength);
  out.set(iv); out.set(new Uint8Array(ct), 12);
  return b64(out);
}

export async function open(key, text) {
  try {
    const u = unb64(text);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.subarray(0, 12) }, key, u.subarray(12));
    return JSON.parse(dec.decode(pt));
  } catch { return null; }
}

export async function sha256(data) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
}

export const fingerprintOf = sdp => (/a=fingerprint:\S+ ([0-9A-F:]+)/i.exec(sdp || '') || [])[1] || '';

// A short code both ends can compare aloud. Derived from the DTLS fingerprints in the
// two SDPs, so a man-in-the-middle on signalling would produce different codes.
export async function verificationCode(localSdp, remoteSdp) {
  const fp = sdp => (/a=fingerprint:\S+ ([0-9A-F:]+)/i.exec(sdp || '') || [])[1] || '';
  const parts = [fp(localSdp), fp(remoteSdp)].sort().join('|');
  const h = await sha256(enc.encode(parts));
  const n = ((h[0] << 24) | (h[1] << 16) | (h[2] << 8) | h[3]) >>> 0;
  const s = String(n % 1000000).padStart(6, '0');
  return `${s.slice(0, 3)} ${s.slice(3)}`;
}

export function shareLink(code, chatId = '') {
  return `${location.origin}${location.pathname}#/join/${code}${chatId ? `/chat/${chatId}` : ''}`;
}

// A link made from a chat also says which chat to open once the devices find each other.
export function chatFromText(text) {
  const m = /#\/join\/[A-Za-z0-9-]+\/chat\/([A-Za-z0-9_-]{4,64})/.exec(text || '');
  return m ? m[1] : null;
}

export function codeFromLocation() {
  const m = /#\/join\/([A-Za-z0-9-]+)/.exec(location.hash);
  return m ? parseCode(m[1]) : null;
}
