// Pairing without the internet. Two devices on the same Wi-Fi (or one's hotspot) swap their
// connection details by showing and scanning two QR codes, so nothing has to reach a server.
// The first code is an "offer", the second is the "answer". Both carry the device's identity
// and its DTLS fingerprint, so a scanned code also proves who you are talking to.

const PREFIX = 'DHQ1.';

const toB64 = bytes => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromB64 = str => {
  const b = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(b, c => c.charCodeAt(0));
};

async function pipe(bytes, stream) {
  const out = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

export async function encodePayload(obj) {
  const raw = new TextEncoder().encode(JSON.stringify(obj));
  if (typeof CompressionStream === 'undefined') return PREFIX + 'r' + toB64(raw);
  return PREFIX + 'z' + toB64(await pipe(raw, new CompressionStream('deflate-raw')));
}

// Returns the payload, or null if the text is not one of ours.
export async function decodePayload(text) {
  text = String(text || '').trim();
  if (!text.startsWith(PREFIX)) return null;
  try {
    const mode = text[PREFIX.length], body = fromB64(text.slice(PREFIX.length + 1));
    const raw = mode === 'z' ? await pipe(body, new DecompressionStream('deflate-raw')) : body;
    const o = JSON.parse(new TextDecoder().decode(raw));
    if (!o || o.v !== 1 || !o.id || typeof o.s !== 'string' || !/^(offer|answer)$/.test(o.t)) return null;
    return o;
  } catch { return null; }
}

export const looksLikePayload = text => String(text || '').trim().startsWith(PREFIX);
