import { Emitter, uid } from './util.js';

const RING_TIMEOUT = 40000;

// Voice, video and screen-share calls. Signalling for the call itself (invite, accept, end)
// travels over the control channel; the media rides the same WebRTC connection that carries
// files, so no extra server or negotiation path is involved. One call at a time.
export class CallManager extends Emitter {
  constructor(hub) {
    super();
    this.hub = hub;
    this.call = null;
    this.outputId = '';                  // chosen speaker / headset (applied by the call screen)
    hub.on('link:ctl', (id, m) => this._onCtl(id, m));
    hub.on('link:track', (id, e) => this._onTrack(id, e));
    hub.on('link:state', (id, state) => { if (this.call?.peer === id && state === 'closed') this.end('lost'); });
    hub.on('peer:remove', id => { if (this.call?.peer === id) this.end('lost'); });
  }

  get active() { return this.call; }
  get canShareScreen() { return !!navigator.mediaDevices?.getDisplayMedia; }
  get canPickOutput() { return typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype; }

  // Microphones and speakers, for the audio menu. Names only appear once the browser has allowed the microphone, which a call already did.
  async audioDevices() {
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      return { inputs: list.filter(d => d.kind === 'audioinput'), outputs: list.filter(d => d.kind === 'audiooutput') };
    } catch { return { inputs: [], outputs: [] }; }
  }
  setOutput(id) { this.outputId = id; if (this.call) this.emit('update', this.call); }
  async setInput(deviceId) {
    const c = this.call; if (!c?.local) return;
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: deviceId }, echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      if (this.call !== c) { s.getTracks().forEach(t => t.stop()); return; }
      const next = s.getAudioTracks()[0], old = c.local.getAudioTracks()[0];
      next.enabled = !c.muted;
      const sender = this.hub.linkTo(c.peer)?.pc.getSenders().find(x => x.track && x.track === old);
      if (sender) await sender.replaceTrack(next);
      if (old) { c.local.removeTrack(old); old.stop(); }
      c.local.addTrack(next); c.inputId = deviceId;
      this.emit('update', c);
    } catch { this.emit('error', 'Could not switch to that microphone.'); }
  }

  async start(peer, video) {
    if (this.call) return false;
    const link = this.hub.linkTo(peer);
    if (link?.state !== 'connected') return false;
    const c = this.call = this._make(peer, 'out', video);
    try { await this._getMedia(c); } catch (e) { this._drop(); this.emit('error', mediaError(e)); return false; }
    this.hub.sendCtl(peer, { t: 'call-invite', id: c.id, video });
    c.timer = setTimeout(() => this.end('noanswer'), RING_TIMEOUT);
    this.emit('update', c);
    return true;
  }

  async accept() {
    const c = this.call;
    if (!c || c.dir !== 'in' || c.status !== 'ringing') return; clearTimeout(c.timer);          // answering stops the ring timeout; it must never end a call that was picked up
    try { await this._getMedia(c); } catch (e) { this.hub.sendCtl(c.peer, { t: 'call-decline', id: c.id, why: 'media' }); this._drop(); this.emit('error', mediaError(e)); return; }
    c.status = 'connecting';
    this.hub.sendCtl(c.peer, { t: 'call-accept', id: c.id });
    this._attach(c);
    this.emit('update', c);
  }

  decline() {
    const c = this.call; if (!c) return;
    this.hub.sendCtl(c.peer, { t: 'call-decline', id: c.id });
    this._drop(); this.emit('ended', c, 'declined');
  }

  end(reason = 'hangup') {
    const c = this.call; if (!c) return;
    if (reason !== 'lost') this.hub.sendCtl(c.peer, { t: 'call-end', id: c.id });          // always tell the other end, so neither side is left on a dead call
    this._drop(); this.emit('ended', c, reason);
  }

  setMuted(v) { const c = this.call; if (!c) return; c.muted = v; c.local.getAudioTracks().forEach(t => { t.enabled = !v; }); this.emit('update', c); }
  setCamera(v) { const c = this.call; if (!c || !c.video) return; c.camOff = !v; c.local.getVideoTracks().forEach(t => { t.enabled = v; }); this.emit('update', c); }

  // Phones usually have a front and a back camera; a laptop may have one or several. The call screen shows a flip button only when there is something to flip to.
  async _probeCams(c) {
    try {
      const track = c.local?.getVideoTracks()[0]; if (!track) { c.camCount = 0; return; }
      const cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
      const fm = track.getSettings().facingMode;
      c.facing = fm || 'user';
      c.camCount = cams.length > 1 ? cams.length : (fm && /android|iphone|ipad/i.test(navigator.userAgent) ? 2 : cams.length);
      this.emit('update', c);
    } catch { /* names are hidden until permission is granted; keep the button off */ }
  }

  // Flips between the front and back camera, or steps through the cameras on a computer, without interrupting the call.
  async switchCamera() {
    const c = this.call; if (!c || !c.video || c.switching) return;
    const old = c.local?.getVideoTracks()[0]; if (!old) return;
    const pc = this.hub.linkTo(c.peer)?.pc; if (!pc) return;
    const cur = old.getSettings();
    let pick;
    if (cur.facingMode) pick = { facingMode: { exact: cur.facingMode === 'environment' ? 'user' : 'environment' } };
    else {
      const cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
      if (cams.length < 2) { this.emit('error', 'This device has only one camera.'); return; }
      const i = cams.findIndex(d => d.deviceId === cur.deviceId);
      pick = { deviceId: { exact: cams[(i + 1) % cams.length].deviceId } };
    }
    c.switching = true;
    const sender = pc.getSenders().find(s => s.track === old);
    old.stop();                                  // many phones cannot open two cameras at once
    const size = { width: { ideal: 1280 }, height: { ideal: 720 } };
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { ...size, ...pick } }); }
    catch {
      try { stream = await navigator.mediaDevices.getUserMedia({ video: { ...size, deviceId: cur.deviceId ? { exact: cur.deviceId } : undefined } }); }       // put the old one back
      catch { c.switching = false; this.emit('error', 'The camera stopped working. Turn the camera off and on to restart it.'); return; }
      this.emit('error', 'Could not switch to the other camera.');
    }
    if (this.call !== c) { stream.getTracks().forEach(t => t.stop()); return; }
    const next = stream.getVideoTracks()[0];
    next.enabled = !c.camOff;
    if (sender) await sender.replaceTrack(next).catch(() => {});
    c.local.removeTrack(old); c.local.addTrack(next);
    c.facing = next.getSettings().facingMode || 'user';
    c.switching = false;
    this.emit('update', c);
  }

  // Turns a voice call into a video call (or adds your camera to a call where only they sent video).
  async enableCamera() {
    const c = this.call;
    if (!c || c.status !== 'active' || c.local?.getVideoTracks().length) return;
    const pc = this.hub.linkTo(c.peer)?.pc; if (!pc) return;
    let cam;
    try { cam = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' } }); }
    catch (e) { this.emit('error', e?.name === 'NotFoundError' ? 'No camera was found on this device.' : e?.name === 'NotAllowedError' ? 'The browser blocked the camera. Click the lock icon next to the address, allow it for this site, then try again.' : e?.name === 'NotReadableError' ? 'The camera is in use by another app.' : 'Could not turn on the camera.'); return; }
    if (this.call !== c) { cam.getTracks().forEach(t => t.stop()); return; }          // the call ended while the permission prompt was open
    const track = cam.getVideoTracks()[0];
    c.local.addTrack(track); pc.addTrack(track, c.local);
    c.video = true; c.camOff = false;
    this._probeCams(c);
    this.hub.sendCtl(c.peer, { t: 'call-video', id: c.id });
    this.emit('update', c);
  }

  async toggleScreen() {
    const c = this.call; if (!c || c.status !== 'active') return;
    if (c.screen) { this._stopScreen(); return; }
    if (!navigator.mediaDevices?.getDisplayMedia) { this.emit('error', 'Screen sharing is not supported in this browser.'); return; }
    try {
      const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: false });
      const track = s.getVideoTracks()[0];
      track.contentHint = 'detail';          // keep text sharp rather than smooth motion
      c.screen = s;
      c.screenSender = this.hub.linkTo(c.peer).pc.addTrack(track, s);
      this.hub.sendCtl(c.peer, { t: 'call-screen', id: c.id, stream: s.id });
      track.addEventListener('ended', () => this._stopScreen());
      this.emit('update', c);
    } catch (e) { if (e.name !== 'NotAllowedError') this.emit('error', 'Could not start screen sharing.'); }
  }

  _stopScreen() {
    const c = this.call; if (!c?.screen) return;
    try { this.hub.linkTo(c.peer)?.pc.removeTrack(c.screenSender); } catch { /* connection already gone */ }
    c.screen.getTracks().forEach(t => t.stop());
    c.screen = null; c.screenSender = null;
    this.hub.sendCtl(c.peer, { t: 'call-screen', id: c.id, stream: null });
    this.emit('update', c);
  }

  _make(peer, dir, video) {
    return { id: uid(8), peer, dir, video, status: dir === 'in' ? 'ringing' : 'calling', startedAt: 0, muted: false, camOff: false,
      local: null, remote: null, remoteScreen: null, screen: null, screenStreamId: null, timer: 0 };
  }

  async _getMedia(c) {
    if (!navigator.mediaDevices?.getUserMedia) { const e = new Error('unsupported'); e.name = 'NotSupportedError'; throw e; }
    const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    try {
      c.local = await navigator.mediaDevices.getUserMedia({ audio, video: c.video ? { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' } : false });
    } catch (e) {
      // No usable camera: carry on as a voice call instead of giving up.
      if (c.video && ['NotFoundError', 'OverconstrainedError', 'NotReadableError'].includes(e?.name)) {
        c.local = await navigator.mediaDevices.getUserMedia({ audio, video: false });
        c.video = false;
        this.emit('error', e.name === 'NotReadableError' ? 'The camera is in use by another app, so this is a voice call.' : 'No camera was found, so this is a voice call.');
      } else throw e;
    }
    this._probeCams(c);
  }

  _attach(c) {
    const pc = this.hub.linkTo(c.peer)?.pc; if (!pc) return;
    for (const t of c.local.getTracks()) pc.addTrack(t, c.local);
  }

  _onCtl(id, m) {
    const c = this.call;
    switch (m.t) {
      case 'call-invite': {
        if (c) { this.hub.sendCtl(id, { t: 'call-decline', id: m.id, why: 'busy' }); return; }
        this.call = this._make(id, 'in', !!m.video); this.call.id = String(m.id);
        this.call.timer = setTimeout(() => this.end('missed'), RING_TIMEOUT);
        this.emit('incoming', this.call); this.emit('update', this.call);
        break;
      }
      case 'call-accept':
        if (c && c.id === m.id && c.dir === 'out') { clearTimeout(c.timer); c.status = 'connecting'; this._attach(c); this.emit('update', c); }
        break;
      case 'call-decline':
        if (c && c.id === m.id) { this._drop(); this.emit('ended', c, m.why === 'busy' ? 'busy' : 'declined-by-peer'); }
        break;
      case 'call-end':
        if (c && c.id === m.id) { this._drop(); this.emit('ended', c, c.status === 'ringing' ? 'missed' : 'ended-by-peer'); }
        break;
      case 'call-video':
        if (c && c.id === m.id) { c.video = true; this.emit('update', c); }
        break;
      case 'call-screen':
        if (c && c.id === m.id) {
          c.screenStreamId = m.stream;
          if (!m.stream) c.remoteScreen = null;
          else {                                          // the screen's video may have arrived before this message: sort the streams out now
            const sc = c.streams?.get(m.stream);
            if (sc) { c.remoteScreen = sc; if (c.remote === sc) c.remote = [...c.streams.values()].find(x => x !== sc) || null; }
          }
          this.emit('update', c);
        }
        break;
    }
  }

  _onTrack(id, e) {
    const c = this.call; if (!c || c.peer !== id) return;
    const stream = e.streams[0] || new MediaStream([e.track]);
    (c.streams ||= new Map()).set(stream.id, stream);
    if (c.screenStreamId && stream.id === c.screenStreamId) c.remoteScreen = stream;
    else if (!c.remote || c.remote.id === stream.id) c.remote = stream;
    else c.remoteScreen = stream;                         // a second, different stream is the shared screen, even if its announcement is still on the way
    if (c.status !== 'active') { c.status = 'active'; c.startedAt = Date.now(); }
    e.track.addEventListener('ended', () => this.emit('update', c));
    stream.addEventListener?.('removetrack', () => this.emit('update', c));
    this.emit('update', c);
  }

  _drop() {
    const c = this.call; if (!c) return;
    clearTimeout(c.timer);
    this._stopScreen();
    c.local?.getTracks().forEach(t => t.stop());
    const pc = this.hub.linkTo(c.peer)?.pc;
    if (pc) for (const s of pc.getSenders()) { if (s.track && c.local?.getTracks().includes(s.track)) { try { pc.removeTrack(s); } catch { /* ok */ } } }
    this.call = null;
  }
}

function mediaError(e) {
  if (e?.name === 'NotAllowedError') return 'The browser blocked the microphone or camera. Click the lock icon next to the address, allow them for this site, then try again.';
  if (e?.name === 'NotFoundError') return 'No microphone was found on this device.';
  if (e?.name === 'NotReadableError') return 'The microphone is in use by another app. Close it and try again.';
  if (e?.name === 'NotSupportedError') return 'Calls need a secure page (https) and a browser that supports them.';
  return 'Could not start the call.';
}
