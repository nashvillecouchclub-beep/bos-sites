// Local preview of the Booked Out client app with FAKE fixture data (no network, nothing sent).
// Run: node workers/clientapp-devserver.mjs [port]  then open http://localhost:8788/app/7e57000000000000000000000000000000000001/
// Wraps workers/bookedout-clientapp.js with an in-memory KV and serves the Pages static folder for everything else.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import W, { tick } from './bookedout-clientapp.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const STATIC = path.join(here, '..', 'sites', 'getbookedoutsolutions.com');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json', '.webp': 'image/webp', '.jpg': 'image/jpeg' };

export class MemKV {
  constructor() { this.m = new Map(); }
  async get(k) { return this.m.has(k) ? this.m.get(k) : null; }
  async put(k, v) { this.m.set(k, String(v)); }
  async delete(k) { this.m.delete(k); }
  async list({ prefix = '' } = {}) { return { keys: [...this.m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }; }
}

// Loads the fixture records straight into KV with their fixed test tokens (only for tests and this preview).
export function seed(kv) {
  const fx = JSON.parse(fs.readFileSync(path.join(here, 'clientapp-fixtures.json'), 'utf8'));
  const ids = [];
  for (const r of fx.records) {
    kv.m.set('client:' + r.id, JSON.stringify(r));
    kv.m.set('tok:' + r.tokens.owner, JSON.stringify({ cid: r.id, role: 'owner' }));
    if (r.email) kv.m.set('email:' + r.email.toLowerCase(), r.id);
    ids.push(r.id);
  }
  kv.m.set('clients', JSON.stringify(ids));
  return fx.records;
}

export function startServer({ port = 8788, env = {} } = {}) {
  const kv = new MemKV();
  seed(kv);
  const E = { KV: kv, LIVE: 'off', STATUS_KEY: 'local-desk-key', ...env };
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://localhost:${port}`);
      if (url.pathname.startsWith('/app') || url.pathname.startsWith('/api/app')) {
        const chunks = []; for await (const c of req) chunks.push(c);
        const body = chunks.length ? Buffer.concat(chunks) : undefined;
        const r = await W.fetch(new Request(url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body }), E, { waitUntil() {} });
        const h = {}; r.headers.forEach((v, k) => { h[k] = v; });
        res.writeHead(r.status, h); res.end(Buffer.from(await r.arrayBuffer())); return;
      }
      let p = path.normalize(path.join(STATIC, decodeURIComponent(url.pathname)));
      if (!p.startsWith(STATIC)) { res.writeHead(403); res.end(); return; }
      if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, 'index.html');
      if (!fs.existsSync(p)) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' });
      fs.createReadStream(p).pipe(res);
    } catch (e) { res.writeHead(500); res.end(String(e)); }
  });
  const cron = setInterval(() => tick(E).catch(() => {}), 5000);
  server.on('close', () => clearInterval(cron));
  return new Promise((ok) => server.listen(port, () => ok({ server, env: E, kv, url: `http://localhost:${port}` })));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const port = Number(process.argv[2] || 8788);
  const { url } = await startServer({ port });
  console.log(`Booked Out app preview (fake data, LIVE off):\n  trade:   ${url}/app/7e57000000000000000000000000000000000001/\n  therapy: ${url}/app/7e57000000000000000000000000000000000002/\n  NCC:     ${url}/app/7e57000000000000000000000000000000000003/`);
}
