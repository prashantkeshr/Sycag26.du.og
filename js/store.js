// Small IndexedDB wrapper for transfer history and chat. Settings live in localStorage.
import { NS } from './core/util.js';

let dbp = null;
function db() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const req = indexedDB.open(`${NS}store`, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      d.createObjectStore('history', { keyPath: 'id' }).createIndex('at', 'at');
      const chat = d.createObjectStore('chat', { keyPath: 'id' });
      chat.createIndex('peer', 'peer');
      chat.createIndex('at', 'at');
    };
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
  return dbp;
}

const wrap = req => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

export const store = {
  async put(name, obj) { try { const d = await db(); await wrap(d.transaction(name, 'readwrite').objectStore(name).put(obj)); } catch { /* storage unavailable */ } },
  async all(name, index, key) {
    try {
      const d = await db(), os = d.transaction(name).objectStore(name);
      const rows = await wrap(index ? os.index(index).getAll(key) : os.getAll());
      return rows.sort((a, b) => a.at - b.at);
    } catch { return []; }
  },
  async delete(name, key) { try { const d = await db(); await wrap(d.transaction(name, 'readwrite').objectStore(name).delete(key)); } catch { /* storage unavailable */ } },
  async clear(name) { try { const d = await db(); await wrap(d.transaction(name, 'readwrite').objectStore(name).clear()); } catch { /* storage unavailable */ } },
  async removeWhere(name, index, key) {
    try {
      const d = await db(), os = d.transaction(name, 'readwrite').objectStore(name);
      const keys = await wrap(os.index(index).getAllKeys(key));
      for (const k of keys) os.delete(k);
    } catch { /* storage unavailable */ }
  },
};
