import { toast } from './dom.js';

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
