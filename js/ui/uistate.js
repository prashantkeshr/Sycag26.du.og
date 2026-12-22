import { xfer } from '../app.js';

const infos = new Map();
export const info = id => { let i = infos.get(id); if (!i) { i = { path: '', unread: 0 }; infos.set(id, i); } return i; };

// peerId -> { rate, dir } for transfers currently moving bytes; drives packets on the link canvases.
export function activityMap() {
  const m = new Map();
  for (const r of xfer.items.values()) {
    if (r.status !== 'active') continue;
    const cur = m.get(r.peer);
    if (!cur || r.speed > cur.rate) m.set(r.peer, { rate: r.speed || 1, dir: r.dir === 'in' ? 'in' : 'out' });
  }
  return m;
}

export function totals() {
  let up = 0, down = 0, active = 0;
  for (const r of xfer.items.values()) {
    if (r.status !== 'active') continue;
    active++;
    if (r.dir === 'out') up += r.speed; else down += r.speed;
  }
  return { up, down, rate: up + down, active };
}
