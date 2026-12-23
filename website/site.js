// Small touches only: the nav gains a border once you scroll, the year, and a drawn QR code.
const nav = document.getElementById('nav');
const onScroll = () => nav.classList.toggle('stuck', scrollY > 8);
addEventListener('scroll', onScroll, { passive: true }); onScroll();
document.getElementById('yr').textContent = new Date().getFullYear();

// A decorative QR (not a real code): three finder squares and a fixed pseudo-random fill, so it never changes between visits.
for (const svg of document.querySelectorAll('[data-qr]')) {
  const N = 29, cells = [];
  let s = 20240611;
  const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  const finder = (x, y) => { cells.push(`<path fill-rule="evenodd" d="M${x} ${y}h7v7h-7zM${x + 1} ${y + 1}v5h5v-5z"/><rect x="${x + 2}" y="${y + 2}" width="3" height="3"/>`); };
  const inFinder = (x, y) => (x < 8 && y < 8) || (x > N - 9 && y < 8) || (x < 8 && y > N - 9);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (!inFinder(x, y) && rnd() > .52) cells.push(`<rect x="${x}" y="${y}" width="1" height="1"/>`);
  finder(0, 0); finder(N - 7, 0); finder(0, N - 7);
  svg.innerHTML = `<g fill="currentColor">${cells.join('')}</g>`;
}

// ───────── The device lab: a looping demo you can steer ─────────
const lab = document.getElementById('lab');
if (lab) {
  const view = lab.querySelector('.lab-view'), tilt = lab.querySelector('.lab-tilt');
  const tabs = [...lab.querySelectorAll('.tab')], scenes = tabs.map(t => t.dataset.scene);
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let idx = 0, tmr = 0, visible = true;

  // Scale the fixed-size stage to the space available. On a phone-sized screen only the phone is shown.
  const fit = () => {
    const cw = lab.parentElement.clientWidth, phone = innerWidth < 720;
    lab.dataset.mode = phone ? 'phone' : 'wide';
    lab.style.setProperty('--s', Math.min(phone ? 1.12 : 1, cw / (phone ? 266 : 980)).toFixed(4));
  };
  new ResizeObserver(fit).observe(lab.parentElement); fit();

  // The call timer is the one thing CSS cannot count.
  const clocks = [...lab.querySelectorAll('.tm')];
  const startClock = () => {
    clearInterval(tmr); let n = 0; clocks.forEach(c => { c.textContent = '00:00'; });
    tmr = setInterval(() => { if (lab.classList.contains('paused')) return; n++; const t = `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`; clocks.forEach(c => { c.textContent = t; }); }, 1000);
  };

  const show = i => {
    idx = (i + scenes.length) % scenes.length;
    lab.dataset.scene = scenes[idx];
    tabs.forEach((t, k) => {
      const on = k === idx;
      t.classList.toggle('on', on); t.classList.toggle('done', k < idx && !still);
      t.setAttribute('aria-selected', String(on));
      if (on) { t.querySelector('.tb i').style.animation = 'none'; void t.offsetWidth; t.querySelector('.tb i').style.animation = ''; }
    });
    if (scenes[idx] === 'call') startClock(); else clearInterval(tmr);
  };
  tabs.forEach((t, k) => t.addEventListener('click', () => show(k)));
  // When one scene's progress bar finishes, the next scene starts.
  lab.querySelector('.lab-tabs').addEventListener('animationend', e => { if (e.animationName === 'tabfill' && !still) show(idx + 1); });
  lab.querySelector('.lab-tabs').addEventListener('keydown', e => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { show(idx + (e.key === 'ArrowRight' ? 1 : -1)); tabs[idx].focus(); e.preventDefault(); }
  });

  // Pause while you look at it, while it is off screen, and while the tab is hidden.
  const pause = on => lab.classList.toggle('paused', on);
  let hover = false;
  view.addEventListener('pointerenter', () => { hover = true; pause(true); });
  view.addEventListener('pointerleave', () => { hover = false; pause(!visible); tilt.style.setProperty('--rx', '0deg'); tilt.style.setProperty('--ry', '0deg'); });
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; pause(!visible || hover); }, { threshold: .25 }).observe(lab);
  document.addEventListener('visibilitychange', () => pause(document.hidden || hover || !visible));

  // A slight lean toward the pointer.
  if (!still && matchMedia('(hover: hover)').matches) {
    view.addEventListener('pointermove', e => {
      const r = view.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - .5, y = (e.clientY - r.top) / r.height - .5;
      tilt.style.setProperty('--ry', (x * 5).toFixed(2) + 'deg'); tilt.style.setProperty('--rx', (-y * 4).toFixed(2) + 'deg');
    });
  }
  show(0);
}

// ───────── Small interactions inside the feature tiles ─────────
const sw = document.querySelector('.tr-sw');
if (sw) {
  const knob = sw.querySelector('.sw'); sw.tabIndex = 0; sw.setAttribute('role', 'switch'); sw.setAttribute('aria-checked', 'true');
  const flip = () => { const on = knob.classList.toggle('on'); sw.setAttribute('aria-checked', String(on)); };
  sw.addEventListener('click', flip); sw.addEventListener('keydown', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flip(); } });
}
const cb = document.querySelector('.clip-btn');
if (cb) {
  const html = cb.innerHTML; cb.tabIndex = 0; cb.setAttribute('role', 'button');
  const go = () => { cb.classList.add('sent'); cb.innerHTML = '<svg class="i"><use href="#i-check"/></svg>Sent to Shiva phone'; setTimeout(() => { cb.classList.remove('sent'); cb.innerHTML = html; }, 1800); };
  cb.addEventListener('click', go); cb.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
}
const tile = document.querySelector('.mock-call .cw-meta span:nth-child(2)');
if (tile) { let n = 724; setInterval(() => { n++; tile.textContent = `${String(Math.floor(n / 60) % 60).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`; }, 1000); }
