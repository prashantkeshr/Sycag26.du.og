import { hub, calls, known } from '../app.js';
import { h, icon, toast, esc } from './dom.js';
import { mark } from './marks.js';
import { sounds } from './sound.js';
import { settings } from '../app.js';

const nameOf = id => (hub.peers.get(id) || known.map[id])?.name || 'Device';
const kindOf = id => (hub.peers.get(id) || known.map[id])?.kind;
const fmt = ms => { const s = Math.floor(ms / 1000), m = Math.floor(s / 60); return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };

const REASONS = {
  declined: null, 'declined-by-peer': 'Call declined', busy: 'They are already on a call', noanswer: 'No answer',
  missed: 'Missed call', 'ended-by-peer': 'Call ended', lost: 'Connection lost', hangup: null,
};

export function startCall(peer, video) {
  if (calls.active) { toast('You are already on a call', { ico: 'phone' }); return; }
  if (hub.linkTo(peer)?.state !== 'connected') { toast('This device is not connected right now. Wait until it shows Connected, then try again.', { ico: 'circle-alert', ms: 5000 }); return; }
  calls.start(peer, video);          // permission and device problems are reported by the call manager itself
}

export function initCalls() {
  let root = null, tick = 0, wasActive = false;
  const layer = document.getElementById('layer');

  let tone = '';                       // which looping sound is playing: ring (incoming), back (outgoing) or ''
  const setTone = t => { if (t === tone) return; tone = t; if (t === 'ring') sounds.ring(true); else if (t === 'back') sounds.ringback(true); else sounds.stop(); };

  // The single element that plays the other person's voice. Keeping it outside the redrawn call screen means the sound never cuts out,
  // and it lets us send it to a chosen speaker, headset or Bluetooth device.
  const audioEl = h('audio', { autoplay: true }); audioEl.style.display = 'none'; document.body.append(audioEl);
  let refit = null, fitMode = 'auto', menuOpen = false, devices = { inputs: [], outputs: [] };

  function bindAudio(c) {
    if (audioEl.srcObject !== (c.remote || null)) audioEl.srcObject = c.remote || null;
    if (calls.canPickOutput && calls.outputId && audioEl.sinkId !== calls.outputId) audioEl.setSinkId(calls.outputId).catch(() => { toast('Could not switch to that speaker.', { ico: 'circle-alert' }); calls.outputId = ''; });
    if (c.remote) audioEl.play().catch(() => {
      // Some browsers (notably Safari) refuse to start sound without a tap: offer one.
      if (!root || root.querySelector('.call-sound')) return;
      root.append(h('button.btn.primary.call-sound', { onclick: e => { audioEl.play().catch(() => {}); e.currentTarget.remove(); }, html: `${icon('volume-2', 's')}Tap to turn on sound` }));
    });
  }

  // The sound menu closes when you tap anywhere else, shortly after you pick something, or on its own after a few idle seconds.
  let menuTimer = 0;
  const armMenu = () => { clearTimeout(menuTimer); menuTimer = setTimeout(closeMenu, 5000); };
  function closeMenu() { clearTimeout(menuTimer); if (!menuOpen) return; menuOpen = false; render(); }
  async function toggleMenu() {
    if (menuOpen) { closeMenu(); return; }
    menuOpen = true; devices = await calls.audioDevices();
    armMenu(); render();
  }
  document.addEventListener('pointerdown', e => {
    if (!menuOpen) return;
    if (e.target.closest?.('.call-menu')) { armMenu(); return; }
    if (e.target.closest?.('[aria-label="Sound and microphone"]')) return;   // that button toggles it itself
    closeMenu();
  }, true);
  navigator.mediaDevices?.addEventListener?.('devicechange', async () => { if (menuOpen) { devices = await calls.audioDevices(); render(); } });

  function audioMenu() {
    const c = calls.active;
    const row = (d, on, fn) => h('button.call-opt', { role: 'menuitemradio', 'aria-checked': String(on), onclick: () => { fn(); clearTimeout(menuTimer); menuTimer = setTimeout(closeMenu, 700); }, html: `<span>${esc(d.label || 'Default device')}</span>${on ? icon('check', 's') : ''}` });
    const outId = calls.outputId || audioEl.sinkId || 'default';
    const outs = devices.outputs.length ? devices.outputs.map(d => row(d, d.deviceId === outId || (outId === 'default' && d.deviceId === 'default'), () => { calls.setOutput(d.deviceId); })) : [];
    const insId = c?.inputId || c?.local?.getAudioTracks()[0]?.getSettings?.().deviceId;
    const ins = devices.inputs.map(d => row(d, d.deviceId === insId, () => calls.setInput(d.deviceId)));
    return h('div.call-menu', { role: 'menu' },
      h('b', null, 'Sound output'),
      calls.canPickOutput
        ? (outs.length ? outs : [h('p.muted', null, 'Only one speaker was found.')])
        : [h('p.muted', null, 'This browser uses your phone’s own sound settings. Switch between speaker, earpiece and Bluetooth from the system volume panel.')],
      ins.length > 1 ? h('b', null, 'Microphone') : null,
      ins.length > 1 ? ins : null);
  }

  function bindStream(videoEl, stream) { if (videoEl.srcObject !== stream) videoEl.srcObject = stream || null; }

  function render() {
    const c = calls.active;
    if (!c) { root?.remove(); root = null; setTone(''); wasActive = false; menuOpen = false; clearTimeout(menuTimer); fitMode = 'auto'; audioEl.srcObject = null; clearInterval(tick); document.body.classList.remove('in-call'); return; }
    document.body.classList.add('in-call');
    if (!root) { root = h('section.call', { role: 'dialog', 'aria-label': 'Call' }); layer.append(root); }
    const name = nameOf(c.peer);
    setTone(c.status === 'ringing' ? 'ring' : c.status === 'calling' ? 'back' : '');
    if (c.status === 'active' && !wasActive) { wasActive = true; sounds.connected(); }
    root.className = 'call ' + c.status + (c.video ? ' video' : ' voice');

    if (c.status === 'ringing') {
      root.innerHTML = '';
      root.append(h('div.call-ring', null,
        h('div.call-avatar', { html: mark(c.peer, kindOf(c.peer), 96) }),
        h('h2', null, name),
        h('p.muted', null, c.video ? 'Incoming video call' : 'Incoming voice call'),
        h('div.call-actions', null,
          h('button.callbtn.end', { 'aria-label': 'Decline', onclick: () => calls.decline(), html: icon('phone-off') }),
          h('button.callbtn.accept', { 'aria-label': 'Accept', onclick: () => calls.accept(), html: icon(c.video ? 'video' : 'phone') }),
        )));
      return;
    }

    const showRemote = c.remoteScreen || c.remote;
    const stream = c.remoteScreen || c.remote;
    const main = h('video.call-main', { autoplay: true, playsinline: true });
    const backdrop = h('video.call-backdrop', { autoplay: true, playsinline: true, 'aria-hidden': 'true' });
    const pip = h('video.call-pip', { autoplay: true, playsinline: true });
    main.muted = backdrop.muted = pip.muted = true;      // sound comes from the one audio element below, so it never restarts when the screen redraws
    bindStream(main, stream); bindStream(backdrop, stream);
    bindStream(pip, c.screen ? null : c.local);
    bindAudio(c);

    // Fit the picture to the screen: fill it when the video and the screen are the same shape, otherwise show all of it over a blurred copy.
    const applyFit = () => {
      const vw = main.videoWidth, vh = main.videoHeight; if (!vw) return;
      const stage = main.parentElement; if (!stage) return;
      const same = (vw >= vh) === (stage.clientWidth >= stage.clientHeight);
      const sharing = !!c.remoteScreen;                  // never crop a shared screen
      const mode = sharing ? 'fit' : fitMode === 'auto' ? (same ? 'fill' : 'fit') : fitMode;
      main.classList.toggle('fill', mode === 'fill'); backdrop.hidden = mode === 'fill';
    };
    main.addEventListener('loadedmetadata', applyFit); main.addEventListener('resize', applyFit);
    refit = applyFit;

    const voiceOnly = !c.video && !c.remoteScreen && !(c.remote?.getVideoTracks().length);
    const status = c.status === 'active' ? '' : c.status === 'calling' ? 'Calling…' : 'Connecting…';
    const timer = h('span.call-time', null, c.status === 'active' ? fmt(Date.now() - c.startedAt) : status);

    const btn = (ico, label, on, fn, cls = '') => h('button.callbtn' + cls, { 'aria-label': label, title: label, 'aria-pressed': String(!!on), onclick: fn, html: icon(ico) });
    const hasCam = !!c.local?.getVideoTracks().length;
    const canFit = !voiceOnly && !c.remoteScreen;
    const controls = h('div.call-actions', null,
      btn(c.muted ? 'mic-off' : 'mic', c.muted ? 'Unmute' : 'Mute', c.muted, () => calls.setMuted(!c.muted)),
      hasCam ? btn(c.camOff ? 'video-off' : 'video', c.camOff ? 'Turn camera on' : 'Turn camera off', c.camOff, () => calls.setCamera(c.camOff))
        : c.status === 'active' && btn('video', c.video ? 'Turn camera on' : 'Switch to video call', false, () => calls.enableCamera()),
      c.status === 'active' && btn('volume-2', 'Sound and microphone', menuOpen, toggleMenu),
      canFit && btn(main.classList.contains('fill') ? 'minimize-2' : 'maximize-2', 'Fit or fill the screen', false, () => { fitMode = main.classList.contains('fill') ? 'fit' : 'fill'; render(); }),
      c.status === 'active' && calls.canShareScreen && btn('monitor-up', c.screen ? 'Stop sharing' : 'Share screen', c.screen, () => calls.toggleScreen()),
      h('button.callbtn.end', { 'aria-label': 'End call', title: 'End call', onclick: () => calls.end(), html: icon('phone-off') }),
    );
    root.innerHTML = '';
    root.append(
      h('div.call-stage', null,
        voiceOnly ? h('div.call-avatar.big', { html: mark(c.peer, kindOf(c.peer), 132) }) : [backdrop, main],
        hasCam && !c.camOff && !c.screen ? pip : null,
      ),
      h('header.call-head', null, h('b', null, name), timer, c.screen ? h('span.badge', null, 'Sharing your screen') : null),
      menuOpen ? audioMenu() : null,
      controls,
    );
    if (fitMode === 'fill' && !canFit) fitMode = 'auto';
    applyFit();
    if (showRemote) main.play?.().catch(() => {});
    clearInterval(tick);
    if (c.status === 'active') tick = setInterval(() => { const t = root?.querySelector('.call-time'); if (t && calls.active) t.textContent = fmt(Date.now() - calls.active.startedAt); }, 1000);
  }

  addEventListener('resize', () => refit?.());
  calls.on('update', render);
  calls.on('ended', (c, reason) => {
    render(); if (reason !== 'declined' && reason !== 'missed') sounds.hangup();
    const msg = REASONS[reason];
    if (msg) toast(`${msg}${reason === 'missed' || reason === 'ended-by-peer' ? ` · ${nameOf(c.peer)}` : ''}`, { ico: reason === 'missed' ? 'phone-off' : 'info' });
    if (reason === 'ended-by-peer' && c.startedAt) toast(`Call lasted ${fmt(Date.now() - c.startedAt)}`, { ico: 'phone' });
    if (settings.get('notify') && reason === 'missed' && document.hidden && 'Notification' in window && Notification.permission === 'granted') new Notification('Missed call', { body: nameOf(c.peer) });
  });
  calls.on('incoming', c => {
    if (settings.get('notify') && document.hidden && 'Notification' in window && Notification.permission === 'granted') new Notification(`${nameOf(c.peer)} is calling`, { body: c.video ? 'Video call' : 'Voice call', tag: 'call' });
  });
  calls.on('error', msg => toast(msg, { ico: 'circle-alert', ms: 5000 }));
}
