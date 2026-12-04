// Shared local server: serves /public and passes /api/* to the Netlify function.
// Used by scripts/dev-server.mjs (npm run local) and by the Windows desktop app (desktop/main.mjs).
// Set BOOKMAX_LOCAL_DIR and APP_SECRET before calling startServer().
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

/** Start the server. Resolves with the http.Server once it is listening; rejects on listen errors (e.g. EADDRINUSE). */
export async function startServer({ root, port = 8888, host } = {}) {
  const { default: handler } = await import('../netlify/functions/api.mjs');
  const pub = path.join(root, 'public');

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      if (url.pathname.startsWith('/api/')) {
        const chunks = []; for await (const c of req) chunks.push(c);
        const request = new Request(url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
        const out = await handler(request, { ip: req.socket.remoteAddress });
        const headers = {}; out.headers.forEach((v, k) => { headers[k] = v; });
        res.writeHead(out.status, headers);
        return res.end(Buffer.from(await out.arrayBuffer()));
      }
      let file = path.join(pub, decodeURIComponent(url.pathname));
      if (!file.startsWith(pub)) { res.writeHead(403); return res.end(); }
      try { if ((await fs.stat(file)).isDirectory()) file = path.join(file, 'index.html'); }
      catch (_) { file = path.join(pub, 'index.html'); }
      const data = await fs.readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Server error');
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => { server.off('error', reject); resolve(); });
  });
  return server;
}
