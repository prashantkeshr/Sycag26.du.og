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
