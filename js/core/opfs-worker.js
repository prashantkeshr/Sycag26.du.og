// Runs in a dedicated worker: OPFS synchronous access handles are only available here.
// Received file chunks are written straight to disk so large transfers never sit in RAM.
const handles = new Map();

async function dirFor(parts) {
  let dir = await navigator.storage.getDirectory();
  for (const p of parts) dir = await dir.getDirectoryHandle(p, { create: true });
  return dir;
}

self.onmessage = async ({ data }) => {
  const { op, id } = data;
  try {
    if (op === 'open') {
      const dir = await dirFor(['dhurta-incoming']);
      const fh = await dir.getFileHandle(data.name, { create: true });
      const h = await fh.createSyncAccessHandle();
      h.truncate(0);
      handles.set(id, h);
      self.postMessage({ id, ok: true });
    } else if (op === 'write') {
      const h = handles.get(id);
      h.write(new Uint8Array(data.buf), { at: data.at });
      self.postMessage({ id, ok: true, n: data.buf.byteLength, w: true });
    } else if (op === 'close') {
      const h = handles.get(id);
      if (h) { h.flush(); h.close(); handles.delete(id); }
      self.postMessage({ id, ok: true });
    } else if (op === 'remove') {
      const dir = await dirFor(['dhurta-incoming']);
      await dir.removeEntry(data.name).catch(() => {});
      self.postMessage({ id, ok: true });
    } else if (op === 'sweep') {
      const dir = await dirFor(['dhurta-incoming']);
      for await (const [name] of dir.entries()) await dir.removeEntry(name).catch(() => {});
      self.postMessage({ id, ok: true });
    }
  } catch (e) {
    self.postMessage({ id, ok: false, error: String(e && e.message || e) });
  }
};
