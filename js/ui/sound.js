import { settings } from '../app.js';

let ctx;
function tone(freqs, dur = 0.14, gap = 0.11, vol = 0.05) {
  if (!settings.get('sounds')) return;
  try {
    ctx ||= new AudioContext();
    if (ctx.state === 'suspended') ctx.resume();
    freqs.forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + i * gap;
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + dur + 0.02);
    });
  } catch { /* audio unavailable */ }
}

export const sounds = {
  incoming: () => tone([659, 880]),
  done: () => tone([523, 659, 784], 0.16, 0.09),
  message: () => tone([740], 0.1, 0, 0.035),
  error: () => tone([330, 247], 0.18, 0.12),
};
