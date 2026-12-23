// Canvas scenes built around the dotted-node link motif of the Dhurta mark:
//   LinkStage    perspective floor with devices as nodes joined by dotted links; packets flow on transfers
//   LinkStrip    one-line version for the top bar
//   AmbientField slow drifting mesh used behind chat

const TAU = Math.PI * 2;
let palette = null;

export function refreshPalette() {
  const cs = getComputedStyle(document.documentElement);
  const v = n => cs.getPropertyValue(n).trim();
  palette = { accent: v('--accent'), recv: v('--recv'), line: v('--grid'), text: v('--text-3'), bg: v('--bg') };
  return palette;
}
const pal = () => palette || refreshPalette();

function reducedMotion() {
  return matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'off';
}

function fit(canvas) {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

class Loop {
  constructor(draw) { this.draw = draw; this.raf = 0; this.t0 = performance.now(); this.visible = true; this.fps = 60; this.last = 0; this.boostUntil = 0; }
  start() {
    cancelAnimationFrame(this.raf);
    const tick = now => {
      if (this.visible && !document.hidden && now - this.last >= 1000 / (now < this.boostUntil ? 60 : this.fps) - 4) { this.last = now; this.draw((now - this.t0) / 1000); }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
  once() { this.draw((performance.now() - this.t0) / 1000); }
  stop() { cancelAnimationFrame(this.raf); }
}

function observe(el, loop, resize) {
  new IntersectionObserver(([e]) => { loop.visible = e.isIntersecting; }).observe(el);
  new ResizeObserver(() => { resize(); if (reducedMotion()) loop.once(); }).observe(el);
}

// ───────────────────────── Stage ─────────────────────────

export class LinkStage {
  constructor(canvas, nodesEl) {
    this.canvas = canvas; this.nodesEl = nodesEl;
    this.peers = [];            // { id, state, busy }
    this.activity = new Map();  // id -> { rate, dir }
    this.packets = [];
    this.yaw = 0; this.pitch = 0; this.tYaw = 0; this.tPitch = 0; this.cy = 0.5;
    this.nodeEls = new Map();
    this.meEl = null;
    this.zoom = 1; this.tZoom = 1; this.panX = 0; this.panY = 0; this.tPanX = 0; this.tPanY = 0;
    this.manual = false;          // true once the person zooms or pans themselves; until then the scene fits itself to the devices
    this.loop = new Loop(t => this.frame(t));
    observe(canvas, this.loop, () => {});
    const wrap = canvas.parentElement;
    wrap.addEventListener('pointermove', e => {
      const r = wrap.getBoundingClientRect();
      this.tYaw = ((e.clientX - r.left) / r.width - .5) * .42;
      this.tPitch = ((e.clientY - r.top) / r.height - .5) * -.12;
    });
    wrap.addEventListener('pointerleave', () => { this.tYaw = 0; this.tPitch = 0; });
    this._zoomUi(wrap);
    if (reducedMotion()) this.loop.once(); else this.loop.start();
  }

  setMeNode(el) { this.meEl = el; }
  bindNode(id, el) { this.nodeEls.set(id, el); }
  unbindNode(id) { this.nodeEls.delete(id); }
  setPeers(list) {
    this.peers = list;
    this.loop.fps = this.activity.size ? 60 : list.length ? 40 : 30;
    if (this.ctl) this.ctl.hidden = list.length === 0;
    if (reducedMotion()) this.loop.once();
  }

  // ── Zoom and pan: buttons, Ctrl+wheel or trackpad pinch, two-finger pinch, and dragging the background ──
  zoomBy(f, cx, cy) {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight, r = this.canvas.getBoundingClientRect();
    const z = Math.min(2.4, Math.max(0.3, this.tZoom * f)), k = z / this.tZoom;
    if (cx != null) {                    // keep the point under the fingers or cursor where it is
      const dx = cx - r.left - w / 2 - this.tPanX, dy = cy - r.top - h * this.cy - this.tPanY;
      this.tPanX += dx * (1 - k); this.tPanY += dy * (1 - k);
    } else { this.tPanX *= k; this.tPanY *= k; }
    this.tZoom = z; this.manual = true; this.loop.boostUntil = performance.now() + 1500; this.redraw();
  }
  panBy(dx, dy) {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    this.tPanX = Math.max(-w, Math.min(w, this.tPanX + dx)); this.tPanY = Math.max(-h, Math.min(h, this.tPanY + dy));
    this.manual = true; this.loop.boostUntil = performance.now() + 1500; this.redraw();
  }
  fitAll() { this.manual = false; this.tPanX = 0; this.tPanY = 0; this.loop.boostUntil = performance.now() + 1500; this.redraw(); }

  _zoomUi(wrap) {
    const btn = (label, text, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'zbtn'; b.setAttribute('aria-label', label); b.title = label; b.textContent = text; b.addEventListener('click', fn); return b; };
    this.ctl = document.createElement('div'); this.ctl.className = 'zoomctl'; this.ctl.hidden = true;
    this.ctl.append(btn('Zoom in', '+', () => this.zoomBy(1.25)), btn('Zoom out', '−', () => this.zoomBy(0.8)), btn('Fit all devices', 'Fit', () => this.fitAll()));
    wrap.append(this.ctl);
    addEventListener('keydown', e => {                       // keyboard zoom for the dashboard: + / - to zoom, 0 to fit
      if (!this.peers.length || e.ctrlKey || e.metaKey || e.altKey || /input|textarea|select/i.test(e.target.tagName) || e.target.isContentEditable) return;
      if (document.querySelector('dialog[open], .dialog, .call')) return;
      if (e.key === '+' || e.key === '=') this.zoomBy(1.25); else if (e.key === '-' || e.key === '_') this.zoomBy(0.8); else if (e.key === '0') this.fitAll();
    });
    wrap.addEventListener('wheel', e => {
      if (!this.peers.length) return;
      e.preventDefault();                                                       // a trackpad pinch arrives as Ctrl+wheel
      this.zoomBy(Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0016)), e.clientX, e.clientY);
    }, { passive: false });
    const ptrs = new Map(); let last = null, moved = 0;
    const onBg = e => !e.target.closest('.node, button, a, input, textarea, .pair, .zoomctl, .dropveil');
    wrap.addEventListener('pointerdown', e => {
      if (!onBg(e) || (e.pointerType === 'mouse' && e.button !== 0)) return;
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved = 0;
      last = ptrs.size === 2 ? this._pinch(ptrs) : null;
    });
    wrap.addEventListener('pointermove', e => {
      const p = ptrs.get(e.pointerId); if (!p || !this.peers.length) return;
      if (ptrs.size === 2) {
        ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const now = this._pinch(ptrs);
        if (last && last.d > 0) { this.zoomBy(now.d / last.d, now.x, now.y); this.panBy(now.x - last.x, now.y - last.y); }
        last = now; return;
      }
      const dx = e.clientX - p.x, dy = e.clientY - p.y; moved += Math.abs(dx) + Math.abs(dy);
      p.x = e.clientX; p.y = e.clientY;
      if (moved > 6) this.panBy(dx, dy);
    });
    const end = e => { ptrs.delete(e.pointerId); last = null; };
    wrap.addEventListener('pointerup', end); wrap.addEventListener('pointercancel', end);
  }
  _pinch(ptrs) {
    const [a, b] = [...ptrs.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
  }

  // The zoom that keeps every device on screen, never more than 1 (no automatic zoom in).
  autoZoom(w, h, pos) {
    const cx = w / 2, cy = h * this.cy, narrow = w < 700;
    const padX = narrow ? 56 : 80, padTop = 70, padBottom = narrow ? 70 : 90;
    let k = 1;
    for (const p of this.peers) {
      const q = pos.get(p.id); if (!q) continue;
      const pt = this.project(q.x, 36, q.z, w, h, 1, false);
      const dx = Math.abs(pt.x - cx), dy = pt.y - cy;
      if (dx > 1) k = Math.min(k, (w / 2 - padX) / dx);
      if (dy < -1) k = Math.min(k, (cy - padTop) / -dy); else if (dy > 1) k = Math.min(k, (h - cy - padBottom) / dy);
    }
    return Math.max(0.42, Math.min(1, k));
  }
  setActivity(map) { this.activity = map; this.loop.fps = map.size ? 60 : this.peers.length ? 40 : 30; }      // a calm scene does not need 60 frames a second; saves battery
  redraw() { if (reducedMotion()) this.loop.once(); }

  // Horizontal stretch of an orbit, limited so outer orbits still fit the stage width.
  stretch(R, w) { return Math.min(1.3, (w * 0.4) / (R * 0.7 * 0.98)); }

  layout(w) {
    const n = this.peers.length, out = new Map();
    out.set('me', { x: 0, z: 0, ring: 0 });
    const perRing = 6;
    this.peers.forEach((p, i) => {
      const ring = Math.floor(i / perRing), idx = i % perRing;
      const inRing = Math.min(perRing, n - ring * perRing);
      const ang = -Math.PI / 2 - (ring % 2 ? Math.PI / perRing : 0) + (idx / inRing) * TAU;      // outer rings sit half a step off the inner ring, so nothing lines up behind another device
      const R = (330 + ring * 270) * (w < 700 ? 1.6 : 1);
      out.set(p.id, { x: Math.cos(ang) * R * this.stretch(R, w), z: Math.sin(ang) * R, ring });
    });
    return out;
  }

  project(x, y, z, w, h, zm = this.zoom, pan = true) {
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    const x1 = x * cy - z * sy, z1 = x * sy + z * cy;
    const pit = 0.98 + this.pitch, cp = Math.cos(pit), sp = Math.sin(pit);
    const y2 = y * cp - z1 * sp, z2 = y * sp + z1 * cp;
    const f = Math.min(w, h * 1.5) * 1.15, camD = 900;
    const s = f / (camD - z2 * 0.55 + 0.001);
    return { x: w / 2 + (pan ? this.panX : 0) + x1 * s * 0.7 * zm, y: h * this.cy + (pan ? this.panY : 0) - y2 * s * 0.7 * zm, s: s / (f / camD) };
  }

  frame(t) {
    const { ctx, w, h } = fit(this.canvas);
    const P = pal();
    this.yaw += (this.tYaw + Math.sin(t / 9) * 0.035 - this.yaw) * 0.06;
    this.pitch += (this.tPitch - this.pitch) * 0.06;
    // while the pairing card is showing (no connected device) it covers the lower stage, so lift the scene above it
    this.cy += ((this.lift ?? (this.cover === false ? 0.5 : (w < 700 ? 0.23 : 0.3))) - this.cy) * 0.08;
    ctx.clearRect(0, 0, w, h);
    const pos = this.layout(w);
    if (!this.manual) this.tZoom = this.autoZoom(w, h, pos);
    this.zoom += (this.tZoom - this.zoom) * 0.16; this.panX += (this.tPanX - this.panX) * 0.2; this.panY += (this.tPanY - this.panY) * 0.2;
    const proj = (x, y, z) => this.project(x, y, z, w, h);

    // floor grid, fading radially so the scene reads as a lit platform
    ctx.lineWidth = 1;
    const span = 900, step = 100;
    for (let i = -span; i <= span; i += step) {
      for (const dir of [0, 1]) {
        const a = dir ? proj(-span, 0, i) : proj(i, 0, -span), b = dir ? proj(span, 0, i) : proj(i, 0, span);
        const fade = 1 - Math.abs(i) / span;
        ctx.globalAlpha = 0.55 * fade * fade;
        ctx.strokeStyle = P.line;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;

    // concentric dotted rings echo the logo's dotted links
    ctx.setLineDash([2, 9]); ctx.lineCap = 'round'; ctx.lineWidth = 1.6;
    const rings = [330, 600, 870].map(r => r * (w < 700 ? 1.6 : 1)).slice(0, Math.max(1, Math.ceil(this.peers.length / 6) + 1));
    rings.forEach((R, k) => {
      ctx.strokeStyle = P.accent; ctx.globalAlpha = 0.2 - k * 0.04;
      ctx.lineDashOffset = -t * (6 + k * 2) * (k % 2 ? -1 : 1);
      ctx.beginPath();
      for (let a = 0; a <= 64; a++) {
        const ang = (a / 64) * TAU, p = proj(Math.cos(ang) * R * this.stretch(R, w), 0, Math.sin(ang) * R);
        a ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y);
      }
      ctx.stroke();
    });
    ctx.globalAlpha = 1; ctx.setLineDash([]);

    // glow beneath "me"
    const me = proj(0, 0, 0);
    if (![me.x, me.y, me.s].every(Number.isFinite)) return;      // zero-size canvas (hidden or resizing)
    const gr = 300 * me.s * this.zoom;
    const g = ctx.createRadialGradient(me.x, me.y, 0, me.x, me.y, gr);
    g.addColorStop(0, P.accent + '33'); g.addColorStop(1, P.accent + '00');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(me.x, me.y, gr, 0, TAU); ctx.fill();

    // links
    const paths = new Map();
    for (const p of this.peers) {
      const q = pos.get(p.id); if (!q) continue;
      const live = p.state === 'connected';
      const lift = 70;
      const pts = [];
      for (let i = 0; i <= 28; i++) {
        const u = i / 28, x = q.x * u, z = q.z * u, y = Math.sin(u * Math.PI) * lift + 36 * (1 - u) + 18 * u;
        pts.push(proj(x, y, z));
      }
      paths.set(p.id, pts);
      const act = this.activity.get(p.id);
      ctx.setLineDash(live ? [2, 7] : [1, 11]);
      ctx.lineDashOffset = -t * (live ? 16 : 4);
      ctx.lineWidth = live ? 2 : 1.4;
      ctx.strokeStyle = act ? (act.dir === 'in' ? P.recv : P.accent) : P.accent;
      ctx.globalAlpha = live ? (act ? 0.95 : 0.55) : 0.25 + 0.2 * Math.sin(t * 3 + q.x);
      ctx.beginPath();
      pts.forEach((pt, i) => i ? ctx.lineTo(pt.x, pt.y) : ctx.moveTo(pt.x, pt.y));
      ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = 1;
      // idle heartbeat pulse on live links
      if (live && !act) this.drawPulse(ctx, pts, ((t * 0.18 + q.x * 0.001) % 1 + 1) % 1, P.accent, 0.8, 2.2);
    }

    // packets flow while data moves
    for (const [id, act] of this.activity) {
      const pts = paths.get(id); if (!pts) continue;
      const rate = Math.max(act.rate || 0, 1);
      const wantPerSec = Math.min(26, 4 + Math.log10(rate) * 3);
      this._spawn = (this._spawn || 0) + wantPerSec / 60;
      while (this._spawn >= 1) { this._spawn--; this.packets.push({ id, dir: act.dir, u: act.dir === 'in' ? 1 : 0, v: 0.55 + Math.random() * 0.5 }); }
    }
    this.packets = this.packets.filter(k => {
      const pts = paths.get(k.id), act = this.activity.get(k.id);
      if (!pts || !act) return false;
      k.u += (k.dir === 'in' ? -1 : 1) * 0.012 * k.v;
      if (k.u < 0 || k.u > 1) return false;
      this.drawPulse(ctx, pts, k.u, k.dir === 'in' ? P.recv : P.accent, 1, 3);
      return true;
    });

    // position DOM nodes from the same projection
    const place = (el, pt, base) => {
      if (!el) return;
      const sc = Math.min(1.12, Math.max(0.26, pt.s * base * Math.pow(this.zoom, 0.85)));   // cards shrink as the scene zooms out, so crowded scenes do not overlap
      el.style.transform = `translate3d(${pt.x.toFixed(1)}px,${pt.y.toFixed(1)}px,0) scale(${sc.toFixed(3)})`;
      el.style.zIndex = String(Math.round(pt.y));
    };
    place(this.meEl, me, 1);
    for (const p of this.peers) {
      const q = pos.get(p.id); if (!q) continue;
      place(this.nodeEls.get(p.id), proj(q.x, 36, q.z), 1);
    }
  }

  drawPulse(ctx, pts, u, color, alpha, r) {
    const f = u * (pts.length - 1), i = Math.min(pts.length - 2, Math.floor(f)), k = f - i;
    const x = pts[i].x + (pts[i + 1].x - pts[i].x) * k, y = pts[i].y + (pts[i + 1].y - pts[i].y) * k;
    const s = (pts[i].s + (pts[i + 1].s - pts[i].s) * k);
    const rr = r * Math.min(1.4, Math.max(.7, s));
    const g = ctx.createRadialGradient(x, y, 0, x, y, rr * 4);
    g.addColorStop(0, color); g.addColorStop(1, color + '00');
    ctx.globalAlpha = alpha * 0.55; ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, rr * 4, 0, TAU); ctx.fill();
    ctx.globalAlpha = alpha; ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(x, y, rr, 0, TAU); ctx.fill();
    ctx.globalAlpha = 1;
  }
}

// ───────────────────────── Nav strip ─────────────────────────

export class LinkStrip {
  constructor(canvas) {
    this.canvas = canvas; this.peers = []; this.activity = new Map();
    this.loop = new Loop(t => this.frame(t));
    observe(canvas, this.loop, () => {});
    if (reducedMotion()) this.loop.once(); else this.loop.start();
  }
  set(peers, activity) { this.peers = peers; this.activity = activity; if (reducedMotion()) this.loop.once(); }

  frame(t) {
    const { ctx, w, h } = fit(this.canvas);
    if (w < 40) return;
    const P = pal(), y = h / 2, n = this.peers.length;
    ctx.clearRect(0, 0, w, h);
    const x0 = 14, x1 = w - 14;
    const node = (x, color, r, ring) => {
      ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
      if (ring) { ctx.strokeStyle = color; ctx.globalAlpha = .35; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(x, y, r + 4, 0, TAU); ctx.stroke(); ctx.globalAlpha = 1; }
    };
    const count = Math.max(1, Math.min(n, 7));
    const xs = Array.from({ length: count }, (_, i) => x0 + (x1 - x0) * ((i + 1) / (count + (n ? 0.4 : 0.001))));
    ctx.lineCap = 'round';
    // base dotted line
    ctx.setLineDash([1.5, 7]); ctx.lineWidth = 1.6; ctx.lineDashOffset = -t * 10;
    ctx.strokeStyle = P.accent; ctx.globalAlpha = n ? .5 : .22;
    ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(n ? xs[count - 1] : x0 + (x1 - x0) * .35, y); ctx.stroke();
    ctx.setLineDash([]); ctx.globalAlpha = 1;
    node(x0, P.accent, 4.5, true);
    if (!n) {
      const u = (t * .25) % 1, px = x0 + (x1 - x0) * .35 * u;
      ctx.globalAlpha = 1 - u; ctx.fillStyle = P.accent; ctx.beginPath(); ctx.arc(px, y, 2.4, 0, TAU); ctx.fill(); ctx.globalAlpha = 1;
      return;
    }
    this.peers.slice(0, count).forEach((p, i) => {
      const live = p.state === 'connected', act = this.activity.get(p.id);
      const col = act ? (act.dir === 'in' ? P.recv : P.accent) : P.accent;
      ctx.globalAlpha = live ? 1 : .4;
      node(xs[i], live ? col : P.text, 3.6, live && !!act);
      ctx.globalAlpha = 1;
      const sp = act ? .7 : .22, u = ((t * sp + i * .31) % 1);
      const px = x0 + (xs[i] - x0) * (act?.dir === 'in' ? 1 - u : u);
      if (live) { ctx.fillStyle = col; ctx.globalAlpha = .9; ctx.beginPath(); ctx.arc(px, y, 2, 0, TAU); ctx.fill(); ctx.globalAlpha = 1; }
    });
  }
}

// ───────────────────────── Ambient (chat background) ─────────────────────────

export class AmbientField {
  constructor(canvas) {
    this.canvas = canvas; this.live = false; this.px = 0; this.py = 0;
    this.pts = Array.from({ length: 34 }, () => ({ x: Math.random(), y: Math.random(), z: Math.random(), vx: (Math.random() - .5) * .012, vy: (Math.random() - .5) * .012 }));
    this.pulses = [];
    this.loop = new Loop(t => this.frame(t));
    observe(canvas, this.loop, () => {});
    canvas.parentElement.addEventListener('pointermove', e => {
      const r = canvas.getBoundingClientRect();
      this.px = (e.clientX - r.left) / r.width - .5; this.py = (e.clientY - r.top) / r.height - .5;
    });
    if (reducedMotion()) this.loop.once(); else this.loop.start();
  }
  setLive(v) { this.live = v; }

  frame(t) {
    const { ctx, w, h } = fit(this.canvas);
    const P = pal();
    ctx.clearRect(0, 0, w, h);
    const pts = this.pts, dt = 1 / 60;
    for (const p of pts) {
      p.x += p.vx * dt; p.y += p.vy * dt;
      if (p.x < -.05 || p.x > 1.05) p.vx *= -1;
      if (p.y < -.05 || p.y > 1.05) p.vy *= -1;
    }
    const pos = pts.map(p => ({ x: (p.x + this.px * .06 * p.z) * w, y: (p.y + this.py * .06 * p.z) * h, z: p.z }));
    ctx.lineWidth = 1; ctx.setLineDash([1.5, 6]); ctx.lineDashOffset = -t * 6;
    const maxD = Math.min(w, h) * .3;
    for (let i = 0; i < pos.length; i++) for (let j = i + 1; j < pos.length; j++) {
      const d = Math.hypot(pos[i].x - pos[j].x, pos[i].y - pos[j].y);
      if (d < maxD) { ctx.strokeStyle = P.accent; ctx.globalAlpha = (1 - d / maxD) * .28; ctx.beginPath(); ctx.moveTo(pos[i].x, pos[i].y); ctx.lineTo(pos[j].x, pos[j].y); ctx.stroke(); }
    }
    ctx.setLineDash([]);
    for (const p of pos) { ctx.globalAlpha = .25 + p.z * .4; ctx.fillStyle = P.accent; ctx.beginPath(); ctx.arc(p.x, p.y, 1.2 + p.z * 1.6, 0, TAU); ctx.fill(); }
    // occasional data pulse along a random edge, more often when the peer is live
    if (Math.random() < (this.live ? .04 : .008)) {
      const a = (Math.random() * pos.length) | 0, b = (Math.random() * pos.length) | 0;
      if (a !== b && Math.hypot(pos[a].x - pos[b].x, pos[a].y - pos[b].y) < maxD) this.pulses.push({ a, b, u: 0 });
    }
    this.pulses = this.pulses.filter(k => {
      k.u += .02; if (k.u >= 1) return false;
      const A = pos[k.a], B = pos[k.b], x = A.x + (B.x - A.x) * k.u, y = A.y + (B.y - A.y) * k.u;
      ctx.globalAlpha = .9 * Math.sin(k.u * Math.PI); ctx.fillStyle = Math.random() < .5 ? P.accent : P.recv;
      ctx.beginPath(); ctx.arc(x, y, 2.2, 0, TAU); ctx.fill(); return true;
    });
    ctx.globalAlpha = 1;
  }
}
