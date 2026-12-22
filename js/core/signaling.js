import { Emitter, uid } from './util.js';
import { seal, open } from './crypto.js';

export const BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://mqtt.eclipseprojects.io:443/mqtt',
  'wss://test.mosquitto.org:8081',
];

// Publishes every message to all reachable brokers and de-duplicates on receive, so one
// dead or throttled broker never breaks pairing. Payloads are AES-GCM sealed with a key
// derived from the room code; brokers only ever see ciphertext on an opaque topic.
export class Signaling extends Emitter {
  #room; #clients = new Map(); #seen = new Map(); #closed = false; #selfId;

  constructor(room, selfId) {
    super();
    this.#room = room;
    this.#selfId = selfId;
  }

  get topic() { return `dhurta/v2/${this.#room.topic}`; }
  get connected() { return [...this.#clients.values()].filter(c => c.connected).length; }
  get total() { return BROKERS.length; }

  start() {
    if (typeof mqtt === 'undefined') throw new Error('MQTT client failed to load');
    for (const url of BROKERS) this.#connect(url);
  }

  #connect(url) {
    const client = mqtt.connect(url, {
      clientId: `dh2-${this.#selfId}-${uid(3)}`,
      clean: true,
      keepalive: 30,
      connectTimeout: 8000,
      reconnectPeriod: 4000,
      protocolVersion: 4,
    });
    this.#clients.set(url, client);
    client.on('connect', () => {
      client.subscribe(this.topic, { qos: 0 }, err => { if (!err) this.#status(); });
      this.#status();
    });
    client.on('close', () => this.#status());
    client.on('error', () => { /* broker-level errors are expected; redundancy covers them */ });
    client.on('message', async (_t, payload) => {
      const msg = await open(this.#room.key, payload.toString());
      if (!msg || !msg.i || this.#seen.has(msg.i)) return;
      this.#seen.set(msg.i, Date.now());
      if (this.#seen.size > 600) {
        const cutoff = Date.now() - 60000;
        for (const [k, t] of this.#seen) if (t < cutoff) this.#seen.delete(k);
      }
      this.emit('message', msg);
    });
  }

  #status() {
    if (!this.#closed) this.emit('status', { connected: this.connected, total: this.total });
  }

  async send(obj) {
    if (this.#closed) return;
    const msg = { ...obj, i: uid(6) };
    this.#seen.set(msg.i, Date.now());
    const payload = await seal(this.#room.key, msg);
    for (const c of this.#clients.values()) {
      if (c.connected) c.publish(this.topic, payload, { qos: 0 });
    }
  }

  close() {
    this.#closed = true;
    for (const c of this.#clients.values()) { try { c.end(true); } catch { /* already closed */ } }
    this.#clients.clear();
  }
}
