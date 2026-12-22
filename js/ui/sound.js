import { settings } from '../app.js';

// All sounds are synthesised here, so there are no audio files to download and everything works offline.
let ctx;
const ready = () => {
  if (!settings.get('sounds')) return false;
  try { ctx ||= new AudioContext(); if (ctx.state === 'suspended') ctx.resume(); return true; } catch { return false; }
};

// A soft bell: the note plus two quieter overtones that fade faster.
function bell(freq, at, dur = 0.7, vol = 0.1) {
  for (const [m, a] of [[1, 1], [2, 0.32], [3, 0.12]]) {
    const o = ctx.createOscillator(), g = ctx.createGain(), t = at;
    o.type = 'sine'; o.frequency.value = freq * m;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol * a, t + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + dur / Math.sqrt(m));
    o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + dur + 0.05);
  }
}
const notes = (list, dur, vol) => { if (!ready()) return; const t = ctx.currentTime + 0.02; list.forEach(([f, at]) => bell(f, t + at, dur, vol)); };
function beep(freq, at, len, vol = 0.07) {
  const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + at;
  o.type = 'sine'; o.frequency.value = freq;
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.03); g.gain.setValueAtTime(vol, t + len - 0.05); g.gain.linearRampToValueAtTime(0, t + len);
  o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + len + 0.02);
}

// The incoming-call melody: two rising phrases, then a pause, repeated until answered.
const RING = [[659, 0], [784, .16], [988, .32], [1319, .5], [659, 1.05], [784, 1.21], [988, 1.37], [1319, 1.55]];
let ringT = 0, backT = 0;
const stopLoop = () => { clearInterval(ringT); clearInterval(backT); ringT = backT = 0; };

export const sounds = {
  // calls
  ring(on) {
    stopLoop();
    if (!on) { navigator.vibrate?.(0); return; }
    const once = () => { notes(RING, 1.1, 0.13); navigator.vibrate?.([400, 200, 400]); };
    once(); ringT = setInterval(once, 3200);
  },
  ringback(on) {                                   // what the caller hears while it rings at the other end
    stopLoop();
    if (!on) return;
    const once = () => { if (!ready()) return; beep(440, 0, 0.4); beep(440, 0.55, 0.4); };
    once(); backT = setInterval(once, 3200);
  },
  connected: () => notes([[784, 0], [1175, 0.12]], 0.45, 0.09),
  hangup() { if (!ready()) return; beep(494, 0, 0.16, 0.06); beep(330, 0.18, 0.24, 0.06); },
  // notifications
  message: () => notes([[880, 0], [1319, 0.11]], 0.38, 0.08),
  incoming: () => notes([[659, 0], [880, 0.12], [1175, 0.24]], 0.5, 0.09),     // someone is sending you files
  done: () => notes([[523, 0], [659, 0.09], [784, 0.18], [1047, 0.27]], 0.55, 0.08),
  error() { if (!ready()) return; beep(330, 0, 0.18, 0.06); beep(247, 0.2, 0.26, 0.06); },
  stop() { stopLoop(); navigator.vibrate?.(0); },
};
