import { Emitter, uid } from './util.js';
import { verificationCode, fingerprintOf } from './crypto.js';

export const BULK_CHANNELS = 3;
const LOW_WATER = 1 << 20;        // resume sending below 1 MiB buffered
const HIGH_WATER = 4 << 20;       // stop queueing above 4 MiB buffered per channel
const PING_EVERY = 4000;
const DEAD_AFTER = 16000;
const DISCONNECT_GRACE = 6000;

// One WebRTC connection to one remote device. Uses the "perfect negotiation" pattern so
// that either side may renegotiate at any time (calls add tracks later) and simultaneous
// offers are resolved by the polite peer rolling back instead of stalling.
//
// Channels are pre-negotiated by id, so no signalling is needed to open them:
//   id 0          control (JSON: chat, transfer offers, pings)
//   id 1..N       bulk (binary file frames, striped for throughput)
export class PeerLink extends Emitter {
  constructor({ selfId, remoteId, polite, signal, iceServers, iceTransportPolicy = 'all', certificate = null }) {
    super();
    this.selfId = selfId;
    this.remoteId = remoteId;
    this.polite = polite;
    // Time-prefixed so the hub can tell a restarted remote link from a stale late message.
    this.session = Date.now().toString(36).padStart(10, '0') + uid(2);
    this.remoteSession = null;
    this.state = 'connecting';
    this.rtt = null;
    this.verify = null;
    this.remoteFp = null;          // the other device's DTLS fingerprint, for trust pinning
    this.localFp = null;
    this._signal = signal;
    this._makingOffer = false;
    this._ignoreOffer = false;
    this._pendingIce = [];
    this._bulk = [];
    this._lastPong = Date.now();
    this._closed = false;
    this._channelsReady = false;
    this.born = Date.now();
    this.iceErrors = [];            // STUN/TURN servers that could not be reached, for the connection check

    this.pc = new RTCPeerConnection({ iceServers, iceTransportPolicy, iceCandidatePoolSize: 4, bundlePolicy: 'max-bundle', ...(certificate ? { certificates: [certificate] } : {}) });
    this.pc.onicecandidate = ({ candidate }) => {
      if (candidate) this._signal({ t: 'ice', c: candidate.toJSON() });
    };
    this.pc.onicecandidateerror = e => { if (this.iceErrors.length < 6) this.iceErrors.push({ code: e.errorCode, url: e.url, text: e.errorText }); };
    this.pc.onnegotiationneeded = () => this._negotiate();
    this.pc.ontrack = e => this.emit('track', e);
    this.pc.onconnectionstatechange = () => this._onConnState();
    this.pc.oniceconnectionstatechange = () => {
      if (this.pc.iceConnectionState === 'failed' && !this.polite) this.pc.restartIce();
    };

    if (!polite) this._createChannels();
    this._pingTimer = setInterval(() => this._tick(), PING_EVERY);
  }

  get maxFrame() {
    const m = this.pc.sctp?.maxMessageSize || 65536;
    return Math.min(m, 262144);
  }

  get open() { return this.ctl?.readyState === 'open'; }

  _createChannels() {
    if (this._channelsReady || this._closed) return;
    this._channelsReady = true;
    this.ctl = this.pc.createDataChannel('ctl', { negotiated: true, id: 0, ordered: true });
    this.ctl.onopen = () => {
      this._lastPong = Date.now();
      this.updateVerification();
      this._setState('connected');
    };
    this.ctl.onclose = () => { if (!this._closed) this._fail('channel closed'); };
    this.ctl.onmessage = e => this._onCtl(e.data);

    for (let i = 1; i <= BULK_CHANNELS; i++) {
      const ch = this.pc.createDataChannel(`bulk${i}`, { negotiated: true, id: i, ordered: true });
      ch.binaryType = 'arraybuffer';
      ch.bufferedAmountLowThreshold = LOW_WATER;
      ch.onmessage = e => this.emit('frame', e.data, i);
      this._bulk.push(ch);
    }
  }

  async _negotiate() {
    try {
      this._makingOffer = true;
      await this.pc.setLocalDescription();
      this._signal({ t: 'sdp', d: this.pc.localDescription.toJSON() });
    } catch (e) {
      console.warn('[peer] negotiate failed', e);
    } finally {
      this._makingOffer = false;
    }
  }

  async handleSignal(msg) {
    if (this._closed) return;
    try {
      if (msg.t === 'sdp') {
        const d = msg.d;
        const collision = d.type === 'offer' && (this._makingOffer || this.pc.signalingState !== 'stable');
        this._ignoreOffer = !this.polite && collision;
        if (this._ignoreOffer) return;
        await this.pc.setRemoteDescription(d);
        if (this.polite) this._createChannels();
        for (const c of this._pendingIce.splice(0)) await this._addIce(c);
        if (d.type === 'offer') {
          await this.pc.setLocalDescription();
          this._signal({ t: 'sdp', d: this.pc.localDescription.toJSON() });
        }
        this.updateVerification();
      } else if (msg.t === 'ice') {
        if (!this.pc.remoteDescription) this._pendingIce.push(msg.c);
        else await this._addIce(msg.c);
      }
    } catch (e) {
      console.warn('[peer] signal error', e);
    }
  }

  async _addIce(c) {
    try { await this.pc.addIceCandidate(c); } catch (e) { if (!this._ignoreOffer) console.warn('[peer] ice', e); }
  }

  async updateVerification() {
    const l = this.pc.localDescription?.sdp, r = this.pc.remoteDescription?.sdp;
    this.localFp = fingerprintOf(l) || this.localFp;       // set synchronously so trust checks see it at "connected"
    this.remoteFp = fingerprintOf(r) || this.remoteFp;
    if (l && r) { this.verify = await verificationCode(l, r); this.emit('verified'); }
  }

  _onConnState() {
    const s = this.pc.connectionState;
    clearTimeout(this._graceTimer);
    if (s === 'connected') this._setState('connected');
    else if (s === 'disconnected') {
      this._setState('unstable');
      this._graceTimer = setTimeout(() => { if (this.pc.connectionState !== 'connected') this._restartOrFail(); }, DISCONNECT_GRACE);
    } else if (s === 'failed') this._restartOrFail();
    else if (s === 'closed') this._setState('closed');
  }

  _restartOrFail() {
    if (this._closed) return;
    if (!this._restarted) {
      this._restarted = true;
      if (!this.polite) this.pc.restartIce();
      this._graceTimer = setTimeout(() => { if (this.pc.connectionState !== 'connected') this._fail('connection lost'); }, 10000);
    } else this._fail('connection lost');
  }

  _setState(s) {
    if (this.state === s) return;
    this.state = s;
    if (s === 'connected') this._restarted = false;
    this.emit('state', s);
  }

  _fail(reason) {
    if (this._closed) return;
    this.emit('failed', reason);
  }

  _tick() {
    if (this._closed || !this.open) return;
    if (Date.now() - this._lastPong > DEAD_AFTER) { this._fail('peer unresponsive'); return; }
    this.send({ t: 'ping', ts: performance.now() });
  }

  _onCtl(raw) {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'ping') { this.send({ t: 'pong', ts: m.ts }); this._lastPong = Date.now(); return; }
    if (m.t === 'x-rtc') { this.handleSignal(m.m); return; }     // renegotiation carried over the link itself (QR-paired devices)
    if (m.t === 'pong') { this.rtt = Math.round(performance.now() - m.ts); this._lastPong = Date.now(); this.emit('rtt', this.rtt); return; }
    this._lastPong = Date.now();
    this.emit('ctl', m);
  }

  send(obj) {
    if (this.ctl?.readyState !== 'open') return false;
    this.ctl.send(JSON.stringify(obj));
    return true;
  }

  get bulkOpen() { return this._bulk.length > 0 && this._bulk.every(c => c.readyState === 'open'); }

  // Sends one binary frame on the least-loaded bulk channel, waiting when all are saturated.
  async sendFrame(buf) {
    for (;;) {
      if (this._closed) throw new Error('closed');
      let best = null;
      for (const ch of this._bulk) {
        if (ch.readyState !== 'open') continue;
        if (!best || ch.bufferedAmount < best.bufferedAmount) best = ch;
      }
      if (!best) throw new Error('no open bulk channel');
      if (best.bufferedAmount < HIGH_WATER) { best.send(buf); return; }
      await new Promise(res => {
        const done = () => { best.removeEventListener('bufferedamountlow', done); clearTimeout(t); res(); };
        const t = setTimeout(done, 250);
        best.addEventListener('bufferedamountlow', done);
      });
    }
  }

  // What this link knows about the connection attempt: which kinds of address each side offered and where it is stuck.
  async diagnose() {
    const count = sdp => {
      const seen = new Set(), o = { host: 0, hostMdns: 0, srflx: 0, relay: 0, prflx: 0 }, pub = [], loc = [];
      for (const m of (sdp || '').matchAll(/^a=candidate:\S+ \d+ \w+ \d+ (\S+) (\d+) typ (\w+)/gm)) {
        const key = m[1] + ':' + m[2]; if (seen.has(key)) continue; seen.add(key);
        if (m[3] === 'host') { o[m[1].endsWith('.local') ? 'hostMdns' : 'host']++; if (!m[1].endsWith('.local')) loc.push(m[1]); }
        else if (m[3] in o) { o[m[3]]++; if (m[3] === 'srflx') pub.push(m[1]); }
      }
      return { ...o, pub, loc };
    };
    const pc = this.pc;
    return {
      state: this.state, ice: pc.iceConnectionState, conn: pc.connectionState, gathering: pc.iceGatheringState, signaling: pc.signalingState,
      hasRemote: !!pc.remoteDescription, ageMs: Date.now() - this.born, errors: [...this.iceErrors],
      local: count(pc.localDescription?.sdp), remote: count(pc.remoteDescription?.sdp),
      path: this.state === 'connected' ? await this.connectionKind() : null,
    };
  }

  async connectionKind() {
    try {
      const stats = await this.pc.getStats();
      let pair = null;
      stats.forEach(r => { if (r.type === 'transport' && r.selectedCandidatePairId) pair = stats.get(r.selectedCandidatePairId); });
      if (!pair) stats.forEach(r => { if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') pair = r; });
      if (!pair) return 'unknown';
      const l = stats.get(pair.localCandidateId), r = stats.get(pair.remoteCandidateId);
      if (l?.candidateType === 'relay' || r?.candidateType === 'relay') return 'relay';
      if (l?.candidateType === 'host' && r?.candidateType === 'host') return 'lan';
      return 'direct';
    } catch { return 'unknown'; }
  }

  close() {
    if (this._closed) return;
    this._closed = true;
    clearInterval(this._pingTimer);
    clearTimeout(this._graceTimer);
    try { this.ctl?.close(); this._bulk.forEach(c => c.close()); } catch { /* already closed */ }
    try { this.pc.close(); } catch { /* already closed */ }
    this._setState('closed');
  }
}
