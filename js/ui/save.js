import { toast, dismissToast } from './dom.js';
import { hub } from '../app.js';
import { buildZip } from '../core/zip.js';

export function saveFile(file, name = file.name) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url; a.download = name.replace(/[\\/:*?"<>|]+/g, '_');
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function saveReceived(rec) {
  const files = rec.files.filter(f => f.result?.file && !f.saved);
  if (!files.length) return;
  files.forEach((f, i) => setTimeout(() => { saveFile(f.result.file, f.name); f.saved = true; }, i * 250));
  toast(files.length === 1 ? 'Saved to your downloads' : `Saving ${files.length} files`, { ico: 'download' });
}

export const zippable = rec => rec.files.filter(f => f.result?.file).length >= 2;

// Bundles every received file of a transfer into one ZIP and downloads it.
export async function saveZip(rec) {
  const files = rec.files.filter(f => f.result?.file);
  if (files.length < 2 || rec._zipping) return;
  rec._zipping = true;
  const t = toast('Preparing ZIP…', { ico: 'archive', ms: 60000 });
  try {
    const blob = await buildZip(files.map(f => ({ file: f.result.file, name: f.name, rel: f.rel, mtime: f.mtime })));
    const who = (hub.peers.get(rec.peer)?.name || 'device').replace(/[^\w\- ]+/g, '');
    saveFile(blob, `Dhurta files from ${who}.zip`);
    files.forEach(f => { f.saved = true; });
    toast('ZIP saved to your downloads', { ico: 'download' });
  } catch (e) {
    toast('Could not create the ZIP: ' + (e.message || e), { ico: 'circle-alert', ms: 5000 });
  } finally { rec._zipping = false; dismissToast(t); }
}
