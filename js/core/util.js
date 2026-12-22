export class Emitter {
  #h = new Map();
  on(type, fn) {
    if (!this.#h.has(type)) this.#h.set(type, new Set());
    this.#h.get(type).add(fn);
    return () => this.off(type, fn);
  }
  off(type, fn) { this.#h.get(type)?.delete(fn); }
  emit(type, ...args) {
    for (const fn of this.#h.get(type) ?? []) {
      try { fn(...args); } catch (e) { console.error(`[emit:${type}]`, e); }
    }
  }
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));

export function uid(bytes = 8) {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function toHex(buf) {
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
}

export function b64(buf) {
  const u = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

export function unb64(str) {
  const s = atob(str);
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}

export function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1000 && i < units.length - 1) { n /= 1000; i++; }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

export function formatRate(bps) {
  return `${formatBytes(bps)}/s`;
}

export function formatEta(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '—';
  if (sec < 1) return '<1s';
  if (sec < 60) return `${Math.round(sec)}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
  return `${Math.floor(sec / 3600)}h ${Math.round((sec % 3600) / 60)}m`;
}

// Namespaced storage so two tabs can act as two devices during testing (?p=2).
const ns = new URLSearchParams(location.search).get('p');
export const NS = ns ? `dhurta2:${ns}:` : 'dhurta2:';
export const ls = {
  get(key, fallback = null) {
    try {
      const v = localStorage.getItem(NS + key);
      return v === null ? fallback : JSON.parse(v);
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(NS + key, JSON.stringify(value)); } catch { /* storage unavailable */ }
  },
  del(key) {
    try { localStorage.removeItem(NS + key); } catch { /* storage unavailable */ }
  },
};

export function withTimeout(promise, ms, label = 'timeout') {
  let t;
  const timer = new Promise((_, rej) => { t = setTimeout(() => rej(new Error(label)), ms); });
  return Promise.race([promise, timer]).finally(() => clearTimeout(t));
}

export function detectPlatform() {
  const ua = navigator.userAgent;
  const touch = navigator.maxTouchPoints > 1;
  let os = 'Device', kind = 'desktop';
  if (/Android/i.test(ua)) { os = 'Android'; kind = /Mobile/i.test(ua) ? 'phone' : 'tablet'; }
  else if (/iPhone|iPod/i.test(ua)) { os = 'iOS'; kind = 'phone'; }
  else if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && touch)) { os = 'iPadOS'; kind = 'tablet'; }
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Mac OS X/i.test(ua)) os = 'macOS';
  else if (/CrOS/i.test(ua)) os = 'ChromeOS';
  else if (/Linux/i.test(ua)) os = 'Linux';
  let browser = 'Browser';
  if (/Edg\//.test(ua)) browser = 'Edge';
  else if (/OPR\//.test(ua)) browser = 'Opera';
  else if (/Firefox\//.test(ua)) browser = 'Firefox';
  else if (/Chrome\//.test(ua)) browser = 'Chrome';
  else if (/Safari\//.test(ua)) browser = 'Safari';
  return { os, kind, browser };
}
