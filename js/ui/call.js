import { hub, calls, known } from '../app.js';
import { h, icon, toast, esc } from './dom.js';
import { mark } from './marks.js';
import { sounds } from './sound.js';
import { settings } from '../app.js';
import { notify, closeNotification, askForNotifications } from './notify.js';
import { ls } from '../core/util.js';

const nameOf = id => (hub.peers.get(id) || known.map[id])?.name || 'Device';
const kindOf = id => (hub.peers.get(id) || known.map[id])?.kind;
const fmt = ms => { const s = Math.floor(ms / 1000), m = Math.floor(s / 60); return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };

const REASONS = {
  declined: null, 'declined-by-peer': 'Call declined', busy: 'They are already on a call', noanswer: 'No answer',
  missed: 'Missed call', 'ended-by-peer': 'Call ended', lost: 'Connection lost', hangup: null,
};

const quality = rtt => rtt == null ? null : rtt < 120 ? ['good', 'is good'] : rtt < 300 ? ['fair', 'is fair'] : ['poor', 'is poor'];

export function startCall(peer, video) {
  if (calls.active) { toast('You are already on a call', { ico: 'phone' }); return; }
  if (hub.linkTo(peer)?.state !== 'connected') { toast('This device is not connected right now. Wait until it shows Connected, then try again.', { ico: 'circle-alert', ms: 5000 }); return; }
  askForNotifications();             // from a tap, so the browser will ask once; lets calls ring in the notification bar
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
  const MINI_SIZES = [['s', 150], ['m', 210], ['l', 300]];
  let miniCorner = ls.get('miniCorner') || 'br', miniSize = ls.get('miniSize') || 'm', dragged = false;
  // Your own picture floats over the call. It can be dragged to any corner and resized, and it remembers both.
  let dockCorner = ls.get('dockCorner') || 'br', dockW = Number(ls.get('dockW')) || 0, dockBusy = false, dockDirty = false, dockMoved = false, dockPlace = null;
  const DOCK_STEPS = [112, 168, 240, 330];
  let mini = false, refit = null, spot = '', hadScreen = false, fitMode = 'fit', menuOpen = '', idle = false, idleT = 0, pw = null, popRoot = null, devices = { inputs: [], outputs: [] };

  function bindAudio(c) {
    if (audioEl.srcObject !== (c.remote || null)) audioEl.srcObject = c.remote || null;
    if (calls.canPickOutput && calls.outputId && audioEl.sinkId !== calls.outputId) audioEl.setSinkId(calls.outputId).catch(() => { toast('Could not switch to that speaker.', { ico: 'circle-alert' }); calls.outputId = ''; });
    if (c.remote) audioEl.play().catch(() => {
      // Some browsers (notably Safari) refuse to start sound without a tap: offer one.
      if (!root || root.querySelector('.call-sound')) return;
      root.append(h('button.btn.primary.call-sound', { onclick: e => { audioEl.play().catch(() => {}); e.currentTarget.remove(); }, html: `${icon('volume-2', 's')}Tap to turn on sound` }));
    });
  }

  // The sound menu closes when you tap anywhere else, shortly after you pick something, or on its own after four idle seconds.
  let menuTimer = 0;
  const armMenu = () => { clearTimeout(menuTimer); menuTimer = setTimeout(closeMenu, 4000); };
  function closeMenu() { clearTimeout(menuTimer); if (!menuOpen) return; menuOpen = ''; render(); }
  const toggleFullscreen = () => { if (document.fullscreenElement) document.exitFullscreen?.(); else root?.requestFullscreen?.().catch(() => {}); };
  document.addEventListener('fullscreenchange', () => { if (calls.active) render(); });

  async function toggleMenu(kind) {
    if (menuOpen === kind) { closeMenu(); return; }
    menuOpen = kind; if (kind === 'sound') devices = await calls.audioDevices();
    armMenu(); render();
  }
  document.addEventListener('pointerdown', e => {
    if (!menuOpen) return;
    if (e.target.closest?.('.call-menu')) { armMenu(); return; }
    if (e.target.closest?.('[data-menu]')) return;                           // those buttons toggle their own menu
    closeMenu();
  }, true);
  navigator.mediaDevices?.addEventListener?.('devicechange', async () => { if (menuOpen === 'sound') { devices = await calls.audioDevices(); render(); } });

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

  // Picture-in-picture: the picture floats above other apps. The element is kept outside the redrawn call screen so it survives updates.
  const pipEl = h('video', { playsinline: true, autoplay: true }); pipEl.muted = true;
  pipEl.style.cssText = 'position:fixed;width:2px;height:2px;opacity:0;pointer-events:none;left:0;top:0';
  document.body.append(pipEl);
  const canPip = !!document.pictureInPictureEnabled;
  const popOut = async () => {
    try { if (document.pictureInPictureElement) await document.exitPictureInPicture(); else { if (!pipEl.srcObject) return; await pipEl.play().catch(() => {}); await pipEl.requestPictureInPicture(); } }
    catch { toast('Picture-in-picture is not available here.', { ico: 'info' }); }
  };

  // System notifications for a call that needs attention while the app is in the background.
  let noteKey = '';
  const callNote = c => {
    const key = c ? `${c.id}:${c.status}:${document.hidden}` : '';
    if (key === noteKey) return;                          // redraws must not re-post (and re-alert) the same notification
    noteKey = key;
    if (!c) { closeNotification('call'); closeNotification('call-active'); return; }
    const who = nameOf(c.peer), data = { hash: `#/chat/${c.peer}` };
    if (c.status === 'ringing' && document.hidden) notify(`${who} is calling`, { body: c.video ? 'Incoming video call' : 'Incoming voice call', tag: 'call', sticky: true, vibrate: [400, 200, 400, 200, 400], data, actions: [{ action: 'answer', title: 'Answer' }, { action: 'decline', title: 'Decline' }] });
    else closeNotification('call');
    if (c.status === 'active' && document.hidden) notify('On a call', { body: `With ${who} · tap to return`, tag: 'call-active', sticky: true, silent: true, data, actions: [{ action: 'end', title: 'End call' }] });
    else closeNotification('call-active');
  };
  document.addEventListener('visibilitychange', () => callNote(calls.active));

  // ── Chrome pop-out window (Document Picture-in-Picture): a small always-on-top window with the picture and the call controls, like WhatsApp Web.
  const hasDocPip = () => 'documentPictureInPicture' in window;
  async function popOutWindow() {
    if (pw) { pw.close(); return; }
    try { pw = await documentPictureInPicture.requestWindow({ width: 380, height: 300 }); }
    catch { toast('Your browser could not open a pop-out window. Chrome or Edge on a computer can.', { ico: 'info', ms: 5000 }); return; }
    const d = pw.document;
    for (const n of document.querySelectorAll('link[rel="stylesheet"], style')) d.head.append(n.cloneNode(true));
    for (const a of document.documentElement.attributes) d.documentElement.setAttribute(a.name, a.value);
    d.body.append(document.getElementById('sprite').cloneNode(true));
    pw.addEventListener('pagehide', () => { pw = popRoot = null; if (calls.active) render(); });
    render();
  }
  // While a call is live the page tells the browser it is a call (title, controls), which lets Chrome float it by itself when you switch away,
  // like Meet. Where the browser needs a click first, the pop-out is tried anyway and the system notification stays as the fallback.
  let wl = null;
  const live = () => calls.active?.status === 'active';
  function callSession(on) {
    try {
      const ms = navigator.mediaSession; if (!ms) return;
      if (on) {
        ms.metadata = new MediaMetadata({ title: `Call with ${nameOf(calls.active.peer)}`, artist: 'Dhurta Sync' });
        ms.playbackState = 'playing';
        ms.setActionHandler('hangup', () => calls.end());
        ms.setActionHandler('togglemicrophone', () => calls.setMuted(!calls.active?.muted));
        ms.setActionHandler('togglecamera', () => { const c = calls.active; if (c?.local?.getVideoTracks().length) calls.setCamera(c.camOff); });
      } else { ms.metadata = null; ms.playbackState = 'none'; for (const a of ['hangup', 'togglemicrophone', 'togglecamera']) ms.setActionHandler(a, null); }
    } catch { /* an action this browser does not know */ }
    if (on && !wl && navigator.wakeLock) navigator.wakeLock.request('screen').then(l => { wl = l; l.addEventListener('release', () => { wl = null; }); }).catch(() => {});
    if (!on) { wl?.release().catch(() => {}); wl = null; }
  }
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) { if (live() && settings.get('autoPop') && hasDocPip() && !pw) { try { await popOutWindow(); } catch { /* needs a click first */ } } }
    else if (live() && wl === null) callSession(true);                                     // the screen lock is released when the tab hides; take it again
  });
  addEventListener('keydown', e => {
    const c = calls.active; if (!c || c.status !== 'active' || e.ctrlKey || e.metaKey || e.altKey || /input|textarea|select/i.test(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === 'm') { calls.setMuted(!c.muted); e.preventDefault(); }
    else if (k === 'v' && c.local?.getVideoTracks().length) { calls.setCamera(c.camOff); e.preventDefault(); }
    else if (k === 'c' && c.camCount > 1 && c.local?.getVideoTracks().length) { calls.switchCamera(); e.preventDefault(); }
    else if (k === 'f' && !mini && root?.requestFullscreen) { toggleFullscreen(); e.preventDefault(); }
    else if (k === 'escape' && !document.fullscreenElement && !mini) { mini = true; render(); }
  });
  try { navigator.mediaSession?.setActionHandler('enterpictureinpicture', () => { if (calls.active?.status === 'active') (hasDocPip() ? popOutWindow() : popOut()); }); } catch { /* not supported */ }

  function renderPop(c, big, voiceOnly) {
    const d = pw.document;
    if (!popRoot) { popRoot = d.createElement('section'); popRoot.className = 'pop'; d.body.append(popRoot); }
    const v = h('video.pop-video' + (big?.mirror ? '.mirror' : ''), { autoplay: true, playsinline: true }); v.muted = true; v.srcObject = big?.stream || null;
    const bd = h('video.pop-backdrop', { autoplay: true, playsinline: true }); bd.muted = true; bd.srcObject = big?.stream || null;
    const b = (ico, label, fn, cls = '', on = false) => h('button.callbtn' + cls, { 'aria-label': label, title: label, 'aria-pressed': String(on), onclick: fn, html: icon(ico) });
    const hasCam = !!c.local?.getVideoTracks().length;
    popRoot.replaceChildren(
      h('div.pop-stage', null, voiceOnly ? h('div.call-avatar', { html: mark(c.peer, kindOf(c.peer), 88) }) : [bd, v]),
      h('div.pop-bar', null,
        h('div.pop-info', null, h('b', null, nameOf(c.peer)), h('span.call-time', null, c.status === 'active' ? fmt(Date.now() - c.startedAt) : 'Connecting…')),
        h('div.pop-actions', null,
          b(c.muted ? 'mic-off' : 'mic', c.muted ? 'Unmute' : 'Mute', () => calls.setMuted(!c.muted), '', c.muted),
          hasCam && b(c.camOff ? 'video-off' : 'video', c.camOff ? 'Turn camera on' : 'Turn camera off', () => calls.setCamera(c.camOff), '', c.camOff),
          hasCam && !c.camOff && c.camCount > 1 && b('switch-camera', 'Switch camera', () => calls.switchCamera()),
          b('external-link', 'Bring the call back to the page', () => pw.close()),
          b('phone-off', 'End call', () => calls.end(), '.end'))));
    v.play?.().catch(() => {}); bd.play?.().catch(() => {});
  }

  // Video calls fade the buttons out after a few still seconds, like WhatsApp; any touch or movement brings them back.
  const wake = () => {
    clearTimeout(idleT);
    if (idle) { idle = false; root?.classList.remove('idle'); }
    idleT = setTimeout(() => { if (root && root.classList.contains('video-on') && !menuOpen) { idle = true; root.classList.add('idle'); } }, 4500);
  };

  function bindStream(videoEl, stream) { if (videoEl.srcObject !== stream) videoEl.srcObject = stream || null; }

  // The small call window can be dragged anywhere; on release it snaps to the nearest corner and remembers it.
  function bindMiniDrag(el) {
    let sx = 0, sy = 0, ox = 0, oy = 0, on = false, id = null;
    el.addEventListener('pointerdown', e => {
      if (!el.classList.contains('mini') || e.target.closest('button') || e.button > 0) return;
      const r = el.getBoundingClientRect(); sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top; on = true; id = e.pointerId; dragged = false;
    });
    addEventListener('pointermove', e => {
      if (!on || e.pointerId !== id) return;
      if (!dragged && Math.hypot(e.clientX - sx, e.clientY - sy) < 6) return;
      if (!dragged) { dragged = true; el.setPointerCapture?.(id); el.classList.add('dragging'); }
      el.style.inset = 'auto'; el.style.right = 'auto'; el.style.bottom = 'auto';
      el.style.left = Math.max(4, Math.min(innerWidth - el.offsetWidth - 4, ox + e.clientX - sx)) + 'px';
      el.style.top = Math.max(4, Math.min(innerHeight - el.offsetHeight - 4, oy + e.clientY - sy)) + 'px';
    });
    const end = e => {
      if (!on || e.pointerId !== id) return;
      on = false; el.classList.remove('dragging');
      if (!dragged) return;
      const r = el.getBoundingClientRect();
      miniCorner = (r.top + r.height / 2 < innerHeight / 2 ? 't' : 'b') + (r.left + r.width / 2 < innerWidth / 2 ? 'l' : 'r');
      ls.set('miniCorner', miniCorner);
      el.style.cssText = '';
      render();
      setTimeout(() => { dragged = false; }, 50);            // swallow the click that follows a drag
    };
    addEventListener('pointerup', end); addEventListener('pointercancel', end);
  }

  // ── The floating picture: drag to a corner, resize with the grip or by pinching ──
  function setupDock(dock) {
    const stage = dock.parentElement;
    const margins = () => innerWidth < 640 ? { t: 64, b: 104, s: 12 } : { t: 76, b: 116, s: 18 };
    const place = (animate = false) => {
      if (!dock.isConnected) return;
      const s = stage.getBoundingClientRect(), d = dock.getBoundingClientRect(), m = margins();
      const x = dockCorner.endsWith('l') ? m.s : s.width - d.width - m.s, y = dockCorner.startsWith('t') ? m.t : s.height - d.height - m.b;
      dock.classList.toggle('glide', animate);
      dock.style.transform = `translate(${Math.max(0, x)}px, ${Math.max(0, y)}px)`;
    };
    dockPlace = place; place();
    new ResizeObserver(() => { if (!dockBusy) place(); }).observe(dock);
    for (const v of dock.querySelectorAll('video')) v.addEventListener('loadedmetadata', () => place());
    const widthMax = () => Math.min(440, stage.getBoundingClientRect().width * .6);
    const setW = w => { dockW = Math.round(Math.max(88, Math.min(widthMax(), w))); dock.style.width = dockW + 'px'; };

    const ptrs = new Map(); let mode = '', sx = 0, sy = 0, ox = 0, oy = 0, w0 = 0, d0 = 0;
    const end = () => {
      if (!mode) return;
      const was = mode; mode = ''; dockBusy = false;
      if (was === 'move') {
        const s = stage.getBoundingClientRect(), d = dock.getBoundingClientRect();
        dockCorner = (d.top + d.height / 2 < s.top + s.height / 2 ? 't' : 'b') + (d.left + d.width / 2 < s.left + s.width / 2 ? 'l' : 'r');
        ls.set('dockCorner', dockCorner);
        dock.className = dock.className.replace(/dk-\w\w/, 'dk-' + dockCorner); dock.classList.remove('dragging');
        place(true);
      } else if (was === 'size' || was === 'pinch') { ls.set('dockW', dockW); dock.classList.remove('sizing'); place(); }
      if (dockDirty) { dockDirty = false; setTimeout(render, 0); }
    };
    dock.addEventListener('pointerdown', e => {
      if (e.target.closest('.dock-grip')) return;
      if (!mode) ptrs.clear();                                   // a release that never arrived must not turn the next drag into a pinch
      ptrs.set(e.pointerId, [e.clientX, e.clientY]);
      addEventListener('pointerup', up, { once: true }); addEventListener('pointercancel', up, { once: true });
      if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; d0 = Math.hypot(a[0] - b[0], a[1] - b[1]); w0 = dock.getBoundingClientRect().width; mode = 'pinch'; dockBusy = true; dock.classList.add('sizing'); dock.classList.remove('glide'); return; }
      const r = dock.getBoundingClientRect(); sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top; mode = 'pre';
    });
    dock.addEventListener('pointermove', e => {
      if (!ptrs.has(e.pointerId)) return;
      ptrs.set(e.pointerId, [e.clientX, e.clientY]);
      if (mode === 'pinch' && ptrs.size >= 2) { const [a, b] = [...ptrs.values()]; setW(w0 * Math.hypot(a[0] - b[0], a[1] - b[1]) / Math.max(1, d0)); place(); return; }
      if (mode === 'pre' && Math.hypot(e.clientX - sx, e.clientY - sy) > 7) { mode = 'move'; dockBusy = true; dockMoved = true; try { dock.setPointerCapture?.(e.pointerId); } catch { /* not an active pointer */ } dock.classList.add('dragging'); dock.classList.remove('glide'); }
      if (mode === 'move') {
        const s = stage.getBoundingClientRect(), d = dock.getBoundingClientRect();
        const x = Math.max(0, Math.min(s.width - d.width, ox - s.left + e.clientX - sx)), y = Math.max(0, Math.min(s.height - d.height, oy - s.top + e.clientY - sy));
        dock.style.transform = `translate(${x}px, ${y}px)`;
      }
    });
    const up = e => { ptrs.delete(e.pointerId); if (mode === 'pinch') { if (ptrs.size < 2) { dockMoved = true; end(); } return; } if (mode === 'pre') { mode = ''; return; } if (!ptrs.size) end(); };
    dock.addEventListener('pointerup', up); dock.addEventListener('pointercancel', up);

    const grip = dock.querySelector('.dock-grip');
    grip.addEventListener('pointerdown', e => {
      e.stopPropagation(); e.preventDefault(); try { grip.setPointerCapture(e.pointerId); } catch { /* not an active pointer */ }
      sx = e.clientX; sy = e.clientY; w0 = dock.getBoundingClientRect().width; mode = 'size-pre'; dockBusy = true;
    });
    grip.addEventListener('pointermove', e => {
      if (mode !== 'size-pre' && mode !== 'size') return;
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (mode === 'size-pre' && Math.hypot(dx, dy) < 4) return;
      mode = 'size'; dock.classList.add('sizing'); dock.classList.remove('glide');
      const sign = (dockCorner.endsWith('r') ? -1 : 1) * dx + (dockCorner.startsWith('b') ? -1 : 1) * dy;      // dragging away from the anchored corner makes it bigger
      setW(w0 + sign * .9); place();
    });
    grip.addEventListener('pointerup', () => {
      if (mode === 'size-pre') { const i = DOCK_STEPS.findIndex(s => s > dock.getBoundingClientRect().width + 4); setW(DOCK_STEPS[i < 0 ? 0 : i]); ls.set('dockW', dockW); mode = ''; dockBusy = false; place(true); if (dockDirty) { dockDirty = false; setTimeout(render, 0); } return; }
      end();
    });
    grip.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const i = DOCK_STEPS.findIndex(s => s > dock.getBoundingClientRect().width + 4); setW(DOCK_STEPS[i < 0 ? 0 : i]); ls.set('dockW', dockW); place(true); } });
  }
  addEventListener('resize', () => dockPlace?.());

  function render() {
    if (dockBusy) { dockDirty = true; return; }               // a drag is in progress; repaint when it ends
    const c = calls.active;
    if (!c) { callSession(false); root?.remove(); root = null; setTone(''); wasActive = false; menuOpen = ''; idle = false; clearTimeout(idleT); idleT = 0; clearTimeout(menuTimer); pw?.close(); pw = popRoot = null; fitMode = 'fit'; spot = ''; hadScreen = false; mini = false; if (document.pictureInPictureElement) document.exitPictureInPicture?.().catch(() => {}); audioEl.srcObject = null; clearInterval(tick); document.body.classList.remove('in-call'); return; }
    document.body.classList.add('in-call');
    if (!root) { root = h('section.call', { role: 'dialog', 'aria-label': 'Call' }); layer.append(root); for (const ev of ['pointermove', 'pointerdown', 'keydown']) root.addEventListener(ev, wake); bindMiniDrag(root); }
    const name = nameOf(c.peer);
    setTone(c.status === 'ringing' ? 'ring' : c.status === 'calling' ? 'back' : '');
    if (c.status === 'active' && !wasActive) { wasActive = true; sounds.connected(); callSession(true); }
    if (c.status === 'ringing') mini = false;
    root.className = 'call ' + c.status + (c.video ? ' video' : ' voice') + (mini ? ` mini c-${miniCorner} sz-${miniSize}` : '') + (idle ? ' idle' : '');

    if (c.status === 'ringing') {
      root.innerHTML = '';
      root.append(h('div.call-ring', null,
        h('div.call-avatar', { html: mark(c.peer, kindOf(c.peer), 96) }),
        h('h2', null, name),
        h('p.muted', null, c.video ? 'Incoming video call' : 'Incoming voice call'),
        h('div.call-actions', null,
          h('button.callbtn.end', { 'aria-label': 'Decline', onclick: () => calls.decline(), html: icon('phone-off') }),
          h('button.callbtn.accept', { 'aria-label': 'Accept', onclick: () => { askForNotifications(); calls.accept(); }, html: icon(c.video ? 'video' : 'phone') }),
        )));
      return;
    }

    // What can be on screen: their shared screen, their camera, your camera. One is shown large, the rest as small tiles you can tap to swap.
    const hasCam = !!c.local?.getVideoTracks().length;
    const remoteCam = c.remote?.getVideoTracks().length ? c.remote : null;
    const tiles = [];
    if (c.remoteScreen) tiles.push({ key: 'screen', stream: c.remoteScreen, label: `${name}’s screen` });
    if (remoteCam) tiles.push({ key: 'cam', stream: remoteCam, label: name });
    const hasRemoteVideo = tiles.length > 0;
    if (hasCam) tiles.push({ key: 'me', stream: c.local, label: 'You', mirror: c.facing !== 'environment', off: !!c.camOff });
    if (c.remoteScreen && !hadScreen) spot = 'screen';           // a screen that has just started sharing takes the big view
    hadScreen = !!c.remoteScreen;
    const voiceOnly = !hasRemoteVideo;
    const big = hasRemoteVideo ? (tiles.find(x => x.key === spot && !x.off) || tiles[0]) : null;
    const small = tiles.filter(x => x !== big);

    const main = h('video.call-main' + (big?.mirror ? '.mirror' : ''), { autoplay: true, playsinline: true });
    const backdrop = h('video.call-backdrop', { autoplay: true, playsinline: true, 'aria-hidden': 'true' });
    main.muted = backdrop.muted = true;                    // sound comes from the one audio element, so it never restarts when the screen redraws
    bindStream(main, big?.stream); bindStream(backdrop, big?.stream); bindStream(pipEl, big?.stream);
    callNote(c);
    bindAudio(c);
    main.addEventListener('dblclick', toggleFullscreen);

    // Always show the whole picture: a portrait phone camera on a landscape laptop (or the reverse) fits inside the window,
    // clear of the buttons, over a blurred copy of itself. "Fill" is an optional crop, and a shared screen is never cropped.
    const applyFit = () => {
      const stage = main.parentElement; if (!stage) return;
      const fill = fitMode === 'fill' && big && big.key !== 'screen';
      main.classList.toggle('fill', !!fill); stage.classList.toggle('fit', !fill); backdrop.hidden = !!fill;
    };
    main.addEventListener('loadedmetadata', applyFit); main.addEventListener('resize', applyFit);
    refit = applyFit;

    root.classList.toggle('video-on', c.status === 'active' && !voiceOnly && !mini);
    if (c.status === 'active' && !voiceOnly && !mini) { if (!idleT) wake(); } else { idle = false; root.classList.remove('idle'); }
    if (pw && c.status !== 'ringing') {                                   // the call lives in the pop-out window; the page just shows a note
      root.className = 'call popped'; root.innerHTML = '';
      renderPop(c, big, voiceOnly);
      clearInterval(tick);
      if (c.status === 'active') tick = setInterval(() => { for (const r of [root, popRoot]) { const x = r?.querySelector('.call-time'); if (x && calls.active) x.textContent = fmt(Date.now() - calls.active.startedAt); } }, 1000);
      return;
    }
    if (mini) {
      const body = h('div.mini-body', { role: 'button', tabindex: '0', 'aria-label': 'Return to the call', onclick: () => { if (dragged) { dragged = false; return; } mini = false; render(); }, onkeydown: e => { if (e.key === 'Enter') { mini = false; render(); } } },
        big ? main : h('div.call-avatar', { html: mark(c.peer, kindOf(c.peer), 56) }),
        h('div.mini-info', null, h('b', null, name), h('span.call-time', null, c.status === 'active' ? fmt(Date.now() - c.startedAt) : c.status === 'calling' ? 'Calling…' : 'Connecting…')));
      root.innerHTML = '';
      root.append(body, h('div.mini-actions', null,
        h('button.callbtn', { 'aria-label': 'Change window size', title: 'Change window size', onclick: () => { const i = MINI_SIZES.findIndex(s => s[0] === miniSize); miniSize = MINI_SIZES[(i + 1) % MINI_SIZES.length][0]; ls.set('miniSize', miniSize); render(); }, html: icon('maximize-2') }),
        hasDocPip() && h('button.callbtn', { 'aria-label': 'Pop out above other apps', title: 'Pop out above other apps', onclick: popOutWindow, html: icon('external-link') }),
        h('button.callbtn', { 'aria-label': c.muted ? 'Unmute' : 'Mute', title: c.muted ? 'Unmute' : 'Mute', 'aria-pressed': String(!!c.muted), onclick: () => calls.setMuted(!c.muted), html: icon(c.muted ? 'mic-off' : 'mic') }),
        h('button.callbtn.end', { 'aria-label': 'End call', title: 'End call', onclick: () => calls.end(), html: icon('phone-off') })));
      clearInterval(tick);
      if (c.status === 'active') tick = setInterval(() => { const x = root?.querySelector('.call-time'); if (x && calls.active) x.textContent = fmt(Date.now() - calls.active.startedAt); }, 1000);
      if (big) main.play?.().catch(() => {});
      return;
    }

    const thumbs = small.map(x => {
      const v = h('video', { autoplay: true, playsinline: true }); v.muted = true; v.srcObject = x.stream;
      return h('div.call-thumb' + (x.mirror ? '.mirror' : '') + (x.off ? '.off' : '') + (x.key === 'me' ? '.me' : ''), { role: 'button', tabindex: x.off ? '-1' : '0', 'aria-label': x.off ? 'Your camera is off' : `Show ${x.label} large`, title: x.off ? 'Your camera is off' : `Tap to show ${x.label} large. Drag to move.`,
        onclick: () => { if (dockMoved) { dockMoved = false; return; } if (!x.off) { spot = x.key; render(); } },
        onkeydown: e => { if ((e.key === 'Enter' || e.key === ' ') && !x.off) { e.preventDefault(); spot = x.key; render(); } } },
        v, x.off ? h('div.thumb-off', { html: `${icon('video-off')}<small>Camera off</small>` }) : null, h('span', null, x.label));
    });

    const lk = hub.linkTo(c.peer), weak = c.status === 'active' && lk?.state === 'unstable';
    const q = c.status === 'active' && !weak ? quality(lk?.rtt) : null;
    const status = c.status === 'active' ? '' : c.status === 'calling' ? 'Calling…' : 'Connecting…';
    const timer = h('span.call-time', null, weak ? 'Reconnecting…' : c.status === 'active' ? fmt(Date.now() - c.startedAt) : status);
    const qual = weak ? h('span.badge.warn', null, 'Connection lost, trying to restore it') : q ? h('span.cq.' + q[0], { title: `Connection ${q[1]}${lk?.rtt != null ? ` (${lk.rtt} ms)` : ''}`, 'aria-label': `Connection ${q[1]}` }, h('i'), h('i'), h('i')) : null;

    const btn = (ico, label, on, fn, cls = '') => h('button.callbtn' + cls, { 'aria-label': label, title: label, 'aria-pressed': String(!!on), onclick: fn, html: icon(ico) });
    const canFit = !!big && big.key !== 'screen';
    const menuBtn = (b, kind) => { b.dataset.menu = kind; return b; };
    const controls = h('div.call-actions', null,
      btn(c.muted ? 'mic-off' : 'mic', c.muted ? 'Unmute' : 'Mute', c.muted, () => calls.setMuted(!c.muted)),
      hasCam ? btn(c.camOff ? 'video-off' : 'video', c.camOff ? 'Turn camera on' : 'Turn camera off', c.camOff, () => calls.setCamera(c.camOff))
        : c.status === 'active' && btn('video', c.video ? 'Turn camera on' : 'Switch to video call', false, () => calls.enableCamera()),
      hasCam && !c.camOff && c.camCount > 1 && btn('switch-camera', 'Switch camera', false, () => calls.switchCamera()),
      c.status === 'active' && menuBtn(btn('volume-2', 'Sound and microphone', menuOpen === 'sound', () => toggleMenu('sound')), 'sound'),
      c.status === 'active' && calls.canShareScreen && btn('monitor-up', c.screen ? 'Stop sharing' : 'Share screen', c.screen, () => calls.toggleScreen()),
      c.status === 'active' && menuBtn(btn('ellipsis', 'More options', menuOpen === 'more', () => toggleMenu('more')), 'more'),
      h('button.callbtn.end', { 'aria-label': 'End call', title: 'End call', onclick: () => calls.end(), html: icon('phone-off') }),
    );
    const act = (ico, label, fn, on = false) => h('button.call-opt', { role: 'menuitem', onclick: () => { menuOpen = ''; clearTimeout(menuTimer); fn(); render(); }, html: `<span class="opt-l">${icon(ico, 's')}${esc(label)}</span>${on ? icon('check', 's') : ''}` });
    const moreMenu = () => h('div.call-menu', { role: 'menu' },
      hasDocPip() && act('external-link', pw ? 'Bring the call back here' : 'Open in a pop-out window', popOutWindow, !!pw),
      canPip && !voiceOnly && act('layers', document.pictureInPictureElement ? 'Close the floating picture' : 'Float the picture above other apps', popOut),
      !voiceOnly && root.requestFullscreen && act('maximize-2', document.fullscreenElement ? 'Leave full screen' : 'Full screen', toggleFullscreen, !!document.fullscreenElement),
      canFit && act(fitMode === 'fill' ? 'minimize-2' : 'scan', fitMode === 'fill' ? 'Show the whole picture' : 'Fill the screen (crops the edges)', () => { fitMode = fitMode === 'fill' ? 'fit' : 'fill'; }),
      act('chevron-down', 'Minimise the call', () => { mini = true; }));
    root.innerHTML = '';
    root.append(...[
      h('div.call-stage', null,
        voiceOnly ? h('div.call-avatar.big', { html: mark(c.peer, kindOf(c.peer), 132) }) : [backdrop, main],
        thumbs.length ? h('div.call-thumbs.dk.dk-' + dockCorner, { style: dockW ? `width:${dockW}px` : '' }, ...thumbs, h('button.dock-grip', { type: 'button', 'aria-label': 'Resize your picture. Drag, or press Enter to step through sizes.', title: 'Drag to resize' })) : null,
      ),
      h('header.call-head', null, h('button.iconbtn.call-min', { 'aria-label': 'Minimise the call', title: 'Minimise the call (keeps going while you use the app)', onclick: () => { mini = true; menuOpen = ''; render(); }, html: icon('chevron-down') }), h('b', null, name), timer, qual, big && tiles.length > 1 ? h('span.badge', null, big.label) : null, c.screen ? h('span.badge', null, 'Sharing your screen') : null),
      menuOpen === 'sound' ? audioMenu() : menuOpen === 'more' ? moreMenu() : null,
      controls,
    ].filter(Boolean));
    applyFit();
    const dock = root.querySelector('.call-thumbs'); if (dock) setupDock(dock); else dockPlace = null;
    if (big) main.play?.().catch(() => {});
    clearInterval(tick);
    if (c.status === 'active') tick = setInterval(() => { const t = root?.querySelector('.call-time'); if (t && calls.active) t.textContent = fmt(Date.now() - calls.active.startedAt); }, 1000);
  }

  addEventListener('resize', () => refit?.());
  calls.on('update', render);
  hub.on('link:state', id => { if (calls.active?.peer === id) render(); });
  setInterval(() => {                                                                          // keeps the quality bars fresh without rebuilding the call screen
    const c = calls.active; if (c?.status !== 'active') return;
    const el = root?.querySelector('.cq'), q = quality(hub.linkTo(c.peer)?.rtt);
    if (el && q) { el.className = 'cq ' + q[0]; el.setAttribute('aria-label', `Connection ${q[1]}`); }
    else if (!el && q) render();
  }, 4000);
  calls.on('ended', (c, reason) => {
    render(); if (reason !== 'declined' && reason !== 'missed') sounds.hangup();
    const msg = REASONS[reason];
    if (msg) toast(`${msg}${reason === 'missed' || reason === 'ended-by-peer' ? ` · ${nameOf(c.peer)}` : ''}`, { ico: reason === 'missed' ? 'phone-off' : 'info' });
    if (reason === 'ended-by-peer' && c.startedAt) toast(`Call lasted ${fmt(Date.now() - c.startedAt)}`, { ico: 'phone' });
    callNote(null);
    if (reason === 'missed' && document.hidden) notify('Missed call', { body: `${nameOf(c.peer)} called you`, tag: 'missed', data: { hash: `#/chat/${c.peer}` }, vibrate: [200, 100, 200] });
  });
  calls.on('incoming', () => callNote(calls.active));
  calls.on('error', msg => toast(msg, { ico: 'circle-alert', ms: 5000 }));
}
