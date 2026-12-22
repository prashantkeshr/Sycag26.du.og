// Hand-off between the service worker (which receives an OS share as a POST) and the page.
// The worker parks the shared files in a cache; the page collects them once and clears it.
// The worker keeps its own copy of the stash code in sw.js, so keep the two in step.
export const SHARE_CACHE = 'dhurta-share';
const META = '/__share/meta';
const fileKey = i => `/__share/file/${i}`;

export async function stashShare(form) {
  const cache = await caches.open(SHARE_CACHE);
  await clearShare();
  const files = form.getAll('files').filter(f => f && f.name !== undefined && f.size >= 0);
  const meta = { title: String(form.get('title') || ''), text: String(form.get('text') || ''), url: String(form.get('url') || ''), files: [] };
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    meta.files.push({ name: f.name, type: f.type, mtime: f.lastModified || 0 });
    await cache.put(fileKey(i), new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream' } }));
  }
  await cache.put(META, new Response(JSON.stringify(meta), { headers: { 'content-type': 'application/json' } }));
}

export async function takeShare() {
  if (typeof caches === 'undefined') return null;
  try {
    const cache = await caches.open(SHARE_CACHE);
    const m = await cache.match(META);
    if (!m) return null;
    const meta = await m.json();
    const files = [];
    for (let i = 0; i < meta.files.length; i++) {
      const r = await cache.match(fileKey(i)); if (!r) continue;
      const { name, type, mtime } = meta.files[i];
      files.push(new File([await r.blob()], name, { type, lastModified: mtime }));
    }
    await clearShare();
    const text = [meta.title && !meta.text.includes(meta.title) && !meta.url ? meta.title : '', meta.text, meta.url && !meta.text.includes(meta.url) ? meta.url : ''].filter(Boolean).join('\n').trim();
    return files.length || text ? { files, text } : null;
  } catch { return null; }
}

export async function clearShare() { try { await caches.delete(SHARE_CACHE); } catch { /* nothing stored */ } }
