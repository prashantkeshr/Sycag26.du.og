// Link previews. When you send a link and the option is on, YOUR device looks the page up once
// and sends the card (title, site, a small thumbnail) along with the message. The other device
// never contacts the site, it only shows what it was given. Off by default, because the lookup
// goes through a public preview service (microlink.io) that sees the address.

const API = 'https://api.microlink.io/?url=';
const URL_RE = /\bhttps?:\/\/[^\s<>"']+/i;
const IMG_RE = /\.(png|jpe?g|gif|webp|avif|bmp|svg)(\?|#|$)/i;
const THUMB = 480, MAX_IMG = 70000;

export const extractUrl = text => {
  const m = URL_RE.exec(text || '');
  if (!m) return null;
  const u = m[0].replace(/[).,;!?]+$/, '');
  try { return /^https?:$/.test(new URL(u).protocol) ? u : null; } catch { return null; }
};

const timeout = (p, ms) => Promise.race([p, new Promise((_, r) => setTimeout(() => r(new Error('timeout')), ms))]);

async function thumbnail(blob) {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, THUMB / Math.max(bmp.width, bmp.height));
  const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
  for (const q of [0.72, 0.55, 0.4]) {
    const out = await c.convertToBlob({ type: 'image/jpeg', quality: q });
    if (out.size <= MAX_IMG) {
      const buf = new Uint8Array(await out.arrayBuffer()); let s = '';
      for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return 'data:image/jpeg;base64,' + btoa(s);
    }
  }
  return null;
}

async function imageFrom(url) {
  try { const r = await timeout(fetch(url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' }), 6000); if (!r.ok) return null; return await thumbnail(await r.blob()); }
  catch { return null; }
}

export async function fetchPreview(url) {
  const host = new URL(url).hostname.replace(/^www\./, '');
  if (IMG_RE.test(new URL(url).pathname + new URL(url).search)) {              // a direct picture: show the picture
    const img = await imageFrom(url);
    return img ? { url, host, title: decodeURIComponent(new URL(url).pathname.split('/').pop() || host).slice(0, 120), img } : null;
  }
  try {
    const r = await timeout(fetch(API + encodeURIComponent(url), { credentials: 'omit', referrerPolicy: 'no-referrer' }), 8000);
    const j = await r.json();
    if (j.status !== 'success' || !j.data) return null;
    const d = j.data, imgUrl = d.image?.url || d.logo?.url;
    const lp = { url, host, title: String(d.title || host).slice(0, 160), desc: String(d.description || '').slice(0, 280), site: String(d.publisher || host).slice(0, 60) };
    if (imgUrl) lp.img = await imageFrom(imgUrl);
    return lp.title || lp.img ? lp : null;
  } catch { return null; }
}

// Anything that arrives from the other device is untrusted: keep only plain text, an http(s) link
// and a small embedded JPEG/PNG/WebP picture.
export function cleanPreview(lp) {
  if (!lp || typeof lp !== 'object') return null;
  let url; try { const u = new URL(String(lp.url)); if (!/^https?:$/.test(u.protocol)) return null; url = u.href; } catch { return null; }
  const out = { url, host: new URL(url).hostname.replace(/^www\./, ''), title: String(lp.title || '').slice(0, 160), desc: String(lp.desc || '').slice(0, 280), site: String(lp.site || '').slice(0, 60) };
  if (typeof lp.img === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(lp.img) && lp.img.length < MAX_IMG * 1.4) out.img = lp.img;
  return out;
}
