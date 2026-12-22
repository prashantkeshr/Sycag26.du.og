import { icon } from './dom.js';

function hash(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return [h1 >>> 0, h2 >>> 0];
}

export function hueFor(id) { return hash(id)[0] % 360; }

const KIND_ICON = { phone: 'smartphone', tablet: 'tablet', desktop: 'laptop' };

// A device signature: a small constellation derived from its id, so each device has a
// stable, unique, non-cartoon identity mark. Points sit on a 4x4 lattice, joined by hairlines.
export function constellation(id, hue = hueFor(id)) {
  const [a, b] = hash(id);
  const pts = [];
  let seed = a;
  for (let i = 0; i < 5; i++) {
    seed = Math.imul(seed ^ (seed >>> 15), 2246822507) + b;
    const gx = (seed >>> 3) & 3, gy = (seed >>> 9) & 3;
    const p = [14 + gx * 12, 14 + gy * 12];
    if (!pts.some(q => q[0] === p[0] && q[1] === p[1])) pts.push(p);
  }
  const col = `hsl(${hue} 78% 66%)`;
  const lines = pts.slice(1).map((p, i) => `<line x1="${pts[i][0]}" y1="${pts[i][1]}" x2="${p[0]}" y2="${p[1]}"/>`).join('');
  const dots = pts.map((p, i) => `<circle cx="${p[0]}" cy="${p[1]}" r="${i === 0 ? 3.2 : 2.2}" fill="${col}" stroke="none"/>`).join('');
  return `<svg class="sig" viewBox="0 0 56 56" fill="none" stroke="${col}" stroke-width="1.1" stroke-opacity=".6"><circle cx="28" cy="28" r="26.5" stroke-opacity=".28"/>${lines}${dots}</svg>`;
}

export function mark(id, kind, size = 40) {
  const k = KIND_ICON[kind] || 'laptop';
  return `<span class="mark" style="--sz:${size}px">${constellation(id)}<span class="kind">${icon(k)}</span></span>`;
}
