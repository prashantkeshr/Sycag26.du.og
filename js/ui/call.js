import { hub, calls, known } from '../app.js';
import { h, icon, toast } from './dom.js';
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

  function bindStream(videoEl, stream) { if (videoEl.srcObject !== stream) videoEl.srcObject = stream || null; }

  function render() {
    const c = calls.active;
    if (!c) { root?.remove(); root = null; setTone(''); wasActive = false; clearInterval(tick); document.body.classList.remove('in-call'); return; }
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
    const main = h('video.call-main', { autoplay: true, playsinline: true });
    const pip = h('video.call-pip', { autoplay: true, playsinline: true, muted: true });
    main.muted = false; pip.muted = true;
    bindStream(main, c.remoteScreen || c.remote);
    bindStream(pip, c.screen ? null : c.local);
    const voiceOnly = !c.video && !c.remoteScreen && !(c.remote?.getVideoTracks().length);
    const status = c.status === 'active' ? '' : c.status === 'calling' ? 'Calling…' : 'Connecting…';
    const timer = h('span.call-time', null, c.status === 'active' ? fmt(Date.now() - c.startedAt) : status);

    const hasCam = !!c.local?.getVideoTracks().length;
    const btn = (ico, label, on, fn, cls = '') => h('button.callbtn' + cls, { 'aria-label': label, title: label, 'aria-pressed': String(!!on), onclick: fn, html: icon(ico) });
    const controls = h('div.call-actions', null,
      btn(c.muted ? 'mic-off' : 'mic', c.muted ? 'Unmute' : 'Mute', c.muted, () => calls.setMuted(!c.muted)),
      hasCam ? btn(c.camOff ? 'video-off' : 'video', c.camOff ? 'Turn camera on' : 'Turn camera off', c.camOff, () => calls.setCamera(c.camOff))
        : c.status === 'active' && btn('video', c.video ? 'Turn camera on' : 'Switch to video call', false, () => calls.enableCamera()),
      c.status === 'active' && btn('monitor-up', c.screen ? 'Stop sharing' : 'Share screen', c.screen, () => calls.toggleScreen()),
      h('button.callbtn.end', { 'aria-label': 'End call', onclick: () => calls.end(), html: icon('phone-off') }),
    );
    root.innerHTML = '';
    root.append(
      h('div.call-stage', null,
        voiceOnly ? h('div.call-avatar.big', { html: mark(c.peer, kindOf(c.peer), 132) }) : main,
        hasCam && !c.camOff || c.screen ? pip : null,
      ),
      h('header.call-head', null, h('b', null, name), timer, c.screen ? h('span.badge', null, 'Sharing your screen') : null),
      controls,
    );
    if (showRemote) main.play?.().catch(() => {
      // Some browsers (notably Safari) refuse to start sound without a tap: offer one.
      if (!root || root.querySelector('.call-sound')) return;
      root.append(h('button.btn.primary.call-sound', { onclick: e => { main.muted = false; main.play?.().catch(() => {}); e.currentTarget.remove(); }, html: `${icon('volume-2', 's')}Tap to turn on sound` }));
    });
    clearInterval(tick);
    if (c.status === 'active') tick = setInterval(() => { const t = root?.querySelector('.call-time'); if (t && calls.active) t.textContent = fmt(Date.now() - calls.active.startedAt); }, 1000);
  }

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
