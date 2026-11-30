// Local preview of the Booked Out client app with FAKE fixture data (no network, nothing sent).
// Run: node workers/clientapp-devserver.mjs [port]  then open http://localhost:8788/app/7e57000000000000000000000000000000000001/
// Wraps workers/bookedout-clientapp.js with an in-memory KV and an in-memory Durable Object namespace (one object per
// client, single-threaded JS, storage + alarms), and serves the Pages static folder for everything else.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import W, { ClientRoom } from './bookedout-clientapp.js';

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

// Durable Object storage like Cloudflare's: values are copied (structured clone), put/get take one key or many.
class MemStorage {
  constructor() { this.m = new Map(); this.alarm = null; this.puts = 0; }
  async get(k) { if (Array.isArray(k)) return new Map(k.filter((x) => this.m.has(x)).map((x) => [x, structuredClone(this.m.get(x))])); return this.m.has(k) ? structuredClone(this.m.get(k)) : undefined; }
  async put(k, v) { this.puts++; if (typeof k === 'object') { for (const [a, b] of Object.entries(k)) this.m.set(a, structuredClone(b)); } else this.m.set(k, structuredClone(v)); }
  async delete(k) { return this.m.delete(k); }
  async list({ prefix = '' } = {}) { return new Map([...this.m.keys()].filter((k) => k.startsWith(prefix)).sort().map((k) => [k, structuredClone(this.m.get(k))])); }
  async getAlarm() { return this.alarm; }
  async setAlarm(t) { this.alarm = Number(t); }
  async deleteAlarm() { this.alarm = null; }
}
export class FakeDONamespace {
  constructor(Cls) { this.Cls = Cls; this.objs = new Map(); this.env = null; }
  idFromName(name) { return { name, toString() { return name; } }; }
  obj(name) {
    let o = this.objs.get(name);
    if (!o) {
      const storage = new MemStorage();
      const state = { storage, blockConcurrencyWhile: (fn) => fn() };
      o = { storage, state, inst: null };
      this.objs.set(name, o);
    }
    if (!o.inst) o.inst = new this.Cls(o.state, this.env);
    return o;
  }
  get(id) { const o = this.obj(id.name); return { fetch: (req, init) => o.inst.fetch(req instanceof Request ? req : new Request(req, init)) }; }
  // Write straight to an object's storage before it starts (fixtures only).
  seed(name, entries) { const o = this.objs.get(name) || { storage: new MemStorage(), inst: null }; o.state = o.state || { storage: o.storage, blockConcurrencyWhile: (fn) => fn() }; for (const [k, v] of Object.entries(entries)) o.storage.m.set(k, structuredClone(v)); this.objs.set(name, o); }
  // Fire every alarm that is due (the runtime clears an alarm just before it runs).
  async runAlarms(now = Date.now()) { for (const [, o] of this.objs) if (o.inst && o.storage.alarm != null && o.storage.alarm <= now) { o.storage.alarm = null; await o.inst.alarm(); } }
  restart(name) { const o = this.objs.get(name); if (o) o.inst = null; } // like an eviction: memory is rebuilt from storage
}

// A full test env: KV + Durable Objects + the fixtures (fixed test tokens, written straight to storage).
export function makeEnv(extra = {}) {
  const KV = new MemKV();
  const CLIENT_DO = new FakeDONamespace(ClientRoom);
  const env = { KV, CLIENT_DO, LIVE: 'off', STATUS_KEY: 'local-desk-key', ...extra };
  CLIENT_DO.env = env;
  seed(env);
  return env;
}
export function seed(env) {
  const fx = JSON.parse(fs.readFileSync(path.join(here, 'clientapp-fixtures.json'), 'utf8'));
  const ids = [];
  for (const r of fx.records) {
    const { tokens, ...rec } = r;
    env.CLIENT_DO.seed(r.id, { rec, tokens });
    env.KV.m.set('tok:' + tokens.owner, JSON.stringify({ cid: r.id, role: 'owner' }));
    if (r.email) env.KV.m.set('email:' + r.email.toLowerCase(), r.id);
    ids.push(r.id);
  }
  env.KV.m.set('clients', JSON.stringify(ids));
  return fx.records;
}

export function startServer({ port = 8788, env: extra = {} } = {}) {
  const E = makeEnv(extra);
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
  const alarms = setInterval(() => E.CLIENT_DO.runAlarms().catch(() => {}), 1000);
  server.on('close', () => clearInterval(alarms));
  return new Promise((ok) => server.listen(port, () => ok({ server, env: E, kv: E.KV, url: `http://localhost:${port}` })));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const port = Number(process.argv[2] || 8788);
  const { url } = await startServer({ port });
  console.log(`Booked Out app preview (fake data, LIVE off):\n  trade:   ${url}/app/7e57000000000000000000000000000000000001/\n  therapy: ${url}/app/7e57000000000000000000000000000000000002/\n  NCC:     ${url}/app/7e57000000000000000000000000000000000003/`);
}
