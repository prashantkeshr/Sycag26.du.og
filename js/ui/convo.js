import { xfer } from '../app.js';
import { store } from '../store.js';

// One place that knows how to summarise a conversation: text, calls and file transfers.

const kindOf = f => {
  const t = (f.type || '').toLowerCase(), n = (f.name || '').toLowerCase();
  if (/^voice message/.test(n) && /\.(webm|ogg|m4a|mp4)$/.test(n)) return 'audio';          // voice notes recorded in chat
  if (t.startsWith('image/') || /\.(png|jpe?g|gif|webp|avif|bmp|heic)$/.test(n)) return 'image';
  if (t.startsWith('video/') || /\.(mp4|webm|mov|mkv|m4v)$/.test(n)) return 'video';
  if (t.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|aac|flac|opus)$/.test(n)) return 'audio';
  return 'file';
};
export { kindOf };

export function fileLabel(files = []) {
  if (!files.length) return 'File';
  if (files.length > 1) {
    const k = new Set(files.map(kindOf));
    return k.size === 1 && k.has('image') ? `${files.length} photos` : `${files.length} files`;
  }
  const k = kindOf(files[0]);
  return k === 'image' ? 'Photo' : k === 'video' ? 'Video' : k === 'audio' ? 'Audio' : files[0].name;
}

// Newest activity per device, across chat messages and transfers, for the list of chats and the dashboard.
export async function lastByPeer() {
  const out = new Map();
  const put = (peer, e) => { const c = out.get(peer); if (!c || e.at >= c.at) out.set(peer, e); };
  for (const m of await store.all('chat')) put(m.peer, { at: m.at, dir: m.dir, text: m.text, kind: m.kind || 'text' });
  for (const r of await store.all('history')) put(r.peer, { at: r.at, dir: r.dir, text: fileLabel(r.files), kind: 'file' });
  for (const r of xfer.items.values()) put(r.peer, { at: r.createdAt, dir: r.dir, text: fileLabel(r.files), kind: 'file' });
  return out;
}

export const rateText = bps => {
  if (!bps || bps < 1) return '';
  const u = ['B', 'KB', 'MB', 'GB']; let i = 0, v = bps;
  while (v >= 1000 && i < u.length - 1) { v /= 1000; i++; }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${u[i]}/s`;
};

export const etaText = s => {
  if (s == null || !isFinite(s)) return '';
  if (s < 60) return `${Math.max(1, Math.round(s))}s left`;
  if (s < 3600) return `${Math.round(s / 60)} min left`;
  return `${(s / 3600).toFixed(1)} h left`;
};
