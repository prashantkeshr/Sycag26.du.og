import { h, icon, toast } from './dom.js';

// Records a voice note from the microphone. It becomes an ordinary audio file in the chat, so it travels and plays like any other file.
const pickType = () => ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find(t => window.MediaRecorder?.isTypeSupported?.(t)) || '';
export const canRecord = () => !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);

// `host` is an element that is covered by the recording bar while it runs. `onDone(file)` receives the finished note.
export async function recordVoice(host, onDone) {
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
  catch (e) { toast(e?.name === 'NotAllowedError' ? 'The browser blocked the microphone. Allow it from the lock icon next to the address.' : 'No microphone was found.', { ico: 'mic-off', ms: 5000 }); return; }
  const type = pickType(), rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined), chunks = [], t0 = Date.now();
  rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  let ac, raf = 0, bars = [], send = false;
  const timer = h('b.vr-time', null, '0:00');
  const meter = h('div.vr-meter', { 'aria-hidden': 'true' }, ...Array.from({ length: 28 }, () => { const i = h('i'); bars.push(i); return i; }));
  const finish = () => {
    cancelAnimationFrame(raf); clearInterval(tick); stream.getTracks().forEach(t => t.stop()); ac?.close().catch(() => {});
    bar.remove(); host.classList.remove('recording');
  };
  const stop = want => { send = want; if (rec.state !== 'inactive') rec.stop(); else finish(); };
  rec.onstop = () => {
    const secs = (Date.now() - t0) / 1000;
    finish();
    if (!send) return;
    if (secs < 0.7) { toast('Hold on a little longer to record a voice note', { ico: 'mic' }); return; }
    const ext = /mp4/.test(rec.mimeType) ? 'm4a' : /ogg/.test(rec.mimeType) ? 'ogg' : 'webm';
    const d = new Date(), stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}.${String(d.getMinutes()).padStart(2, '0')}`;
    onDone(new File(chunks, `Voice message ${stamp}.${ext}`, { type: rec.mimeType || 'audio/webm' }));
  };
  const bar = h('div.voice-bar', { role: 'group', 'aria-label': 'Recording a voice message' },
    h('button.iconbtn', { type: 'button', 'aria-label': 'Discard the recording', onclick: () => stop(false), html: icon('trash-2') }),
    h('span.vr-dot'), timer, meter,
    h('button.btn.primary.icon', { type: 'button', 'aria-label': 'Send the voice message', onclick: () => stop(true), html: icon('arrow-up') }));
  host.classList.add('recording'); host.append(bar);
  const tick = setInterval(() => { const s = Math.floor((Date.now() - t0) / 1000); timer.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; if (s >= 600) stop(true); }, 250);
  try {                                   // a live level meter, so it is obvious the microphone is picking you up
    ac = new (window.AudioContext || window.webkitAudioContext)();
    const an = ac.createAnalyser(); an.fftSize = 64; ac.createMediaStreamSource(stream).connect(an);
    const data = new Uint8Array(an.frequencyBinCount);
    const draw = () => { an.getByteFrequencyData(data); bars.forEach((b, i) => { b.style.height = Math.max(12, (data[i % data.length] / 255) * 100) + '%'; }); raf = requestAnimationFrame(draw); };
    draw();
  } catch { /* the meter is optional */ }
  rec.start(250);
  const keys = e => { if (e.key === 'Escape') { stop(false); removeEventListener('keydown', keys); } };
  addEventListener('keydown', keys); rec.addEventListener('stop', () => removeEventListener('keydown', keys));
}
