// Storage: Netlify Blobs in production; plain files when BOOKMAX_LOCAL_DIR is set (local dev/tests).
import { getStore } from '@netlify/blobs';
import fs from 'node:fs/promises';
import path from 'node:path';

const LOCAL = process.env.BOOKMAX_LOCAL_DIR;

function fileStore(dir) {
  const file = key => path.join(dir, encodeURIComponent(key));
  return {
    async get(key, opts = {}) {
      try {
        const txt = await fs.readFile(file(key), 'utf8');
        return opts.type === 'json' ? JSON.parse(txt) : txt;
      } catch (_) { return null; }
    },
    async setJSON(key, value) {
      await fs.mkdir(dir, { recursive: true });
      const tmp = file(key) + '.' + Math.random().toString(36).slice(2) + '.tmp';
      await fs.writeFile(tmp, JSON.stringify(value));
      await fs.rename(tmp, file(key));
    },
    async delete(key) { try { await fs.unlink(file(key)); } catch (_) {} },
    async list({ prefix = '' } = {}) {
      let names = [];
      try { names = await fs.readdir(dir); } catch (_) {}
      return { blobs: names.filter(n => !n.endsWith('.tmp')).map(n => ({ key: decodeURIComponent(n) })).filter(b => b.key.startsWith(prefix)) };
    },
  };
}

const cache = new Map();
export function store(name) {
  if (cache.has(name)) return cache.get(name);
  const s = LOCAL ? fileStore(path.join(LOCAL, name)) : getStore({ name: `bookmax-${name}`, consistency: 'strong' });
  cache.set(name, s);
  return s;
}

/** run async fn over items with limited parallelism */
export async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}
