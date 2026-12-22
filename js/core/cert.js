import { NS } from './util.js';

// A device keeps one DTLS certificate across sessions, so its fingerprint is a stable identity
// that another device can pin when you trust it. Without this, every connection would use a
// brand-new certificate and there would be nothing to recognise the device by.
const YEAR = 365 * 864e5;
const RENEW_BEFORE = 30 * 864e5;

const open = () => new Promise((res, rej) => {
  const r = indexedDB.open(`${NS}identity`, 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
const wrap = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const get = async k => { const d = await open(); return wrap(d.transaction('kv').objectStore('kv').get(k)); };
const put = async (k, v) => { const d = await open(); return wrap(d.transaction('kv', 'readwrite').objectStore('kv').put(v, k)); };

// Returns an RTCCertificate that survives reloads, or null if this browser cannot keep one
// (in which case the device has no stable identity and cannot be pinned by others).
export async function loadCertificate() {
  try {
    if (typeof RTCPeerConnection === 'undefined' || !RTCPeerConnection.generateCertificate) return null;
    let cert = await get('cert');
    if (!cert || !(cert.expires > Date.now() + RENEW_BEFORE)) {
      cert = await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256', expires: YEAR });
      await put('cert', cert);
      if (!(await get('cert'))) return null;          // storage could not hold it
    }
    return cert;
  } catch { return null; }
}
