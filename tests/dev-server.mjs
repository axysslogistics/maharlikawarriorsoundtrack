// Local test server: the real site + API with a throwaway database and a fake private
// file store. Usage: node tests/dev-server.mjs   (then open http://localhost:5177)
// Test login details are written to tests/.tmp/dev-credentials.txt (git-ignored).
import http from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setup } from './harness.mjs';

const PORT = Number(process.env.PORT || 5177);
const ORIGIN = `http://localhost:${PORT}`;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const H = await setup({ s3Base: `${ORIGIN}/_s3` });
await mkdir(new URL('./.tmp/', import.meta.url), { recursive: true });
await writeFile(new URL('./.tmp/dev-credentials.txt', import.meta.url), `admin username: owner\nadmin password: ${H.adminPassword}\n`);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.png': 'image/png', '.json': 'application/json', '.txt': 'text/plain' };
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, PUT, HEAD', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Expose-Headers': 'etag' };

const body = (req) => new Promise((res) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => res(Buffer.concat(c))); });

http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, ORIGIN);
    if (u.pathname.startsWith('/_s3/')) {
      if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
      const key = decodeURIComponent(u.pathname.slice(5));
      const m = u.searchParams.get('m'), exp = u.searchParams.get('exp'), sig = u.searchParams.get('sig');
      if (!sig || m !== req.method || !H.storage.verify(m, key, exp, sig)) { res.writeHead(403, CORS); return res.end('AccessDenied'); }
      if (req.method === 'PUT') { H.storage.store.set(key, await body(req)); res.writeHead(200, CORS); return res.end(); }
      const data = H.storage.store.get(key);
      if (!data) { res.writeHead(404, CORS); return res.end(); }
      const fn = u.searchParams.get('fn');
      res.writeHead(200, { ...CORS, 'Content-Type': key.endsWith('.zip') ? 'application/zip' : 'audio/mpeg', 'Content-Length': data.length, ...(fn ? { 'Content-Disposition': `attachment; filename="${fn.replace(/"/g, "'")}"` } : {}) });
      return res.end(data);
    }
    if (u.pathname.startsWith('/api/')) {
      const mod = H.mods[u.pathname];
      if (!mod || !mod[req.method]) { res.writeHead(405); return res.end(); }
      const headers = { ...req.headers, 'x-forwarded-for': req.socket.remoteAddress };
      const b = req.method === 'GET' || req.method === 'HEAD' ? undefined : await body(req);
      const r = await mod[req.method](new Request(ORIGIN + req.url, { method: req.method, headers, body: b }));
      const out = {};
      r.headers.forEach((v, k) => { out[k] = v; });
      res.writeHead(r.status, out);
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    let p = u.pathname === '/' ? '/index.html' : u.pathname;
    if (!path.extname(p)) p += '.html';
    const file = path.join(root, path.normalize(p));
    if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch (e) {
    if (e.code === 'ENOENT') { res.writeHead(404); return res.end('Not found'); }
    console.error(e);
    res.writeHead(500); res.end('error');
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Local test site: ${ORIGIN}`));
