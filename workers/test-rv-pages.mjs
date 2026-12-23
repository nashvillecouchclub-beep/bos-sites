// Review QR pages (/rv/<slug>) must be plain static pages: never routed to the _worker.js front door or a worker,
// never colliding with the free reports (/r/). Run: node workers/test-rv-pages.mjs
import fs from 'node:fs';
import assert from 'node:assert/strict';
import W from '../sites/getbookedoutsolutions.com/_worker.js';
const site = new URL('../sites/getbookedoutsolutions.com/', import.meta.url);
const routes = JSON.parse(fs.readFileSync(new URL('_routes.json', site), 'utf8'));
const glob = (g, p) => new RegExp('^' + g.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$').test(p);
for (const p of ['/rv/fake-shop-1', '/rv/fake-shop-1/', '/rv/fake-shop-1/index.html']) {
  assert.equal(routes.include.some((g) => glob(g, p)), false, p + ' must not run the worker');
}
assert.equal(routes.include.some((g) => glob(g, '/r/abc')), true, '/r/ stays the free reports');
let proxied = false;
globalThis.fetch = async () => { proxied = true; return new Response('x'); };
const env = { ASSETS: { fetch: async (req) => new Response('static ' + new URL(req.url).pathname, { status: 200 }) } };
const r = await W.fetch(new Request('https://getbookedoutsolutions.com/rv/fake-shop-1'), env);
assert.equal(proxied, false, '/rv/ is never proxied');
assert.equal(await r.text(), 'static /rv/fake-shop-1');
const h = fs.readFileSync(new URL('_headers', site), 'utf8');
assert.match(h, /\/rv\/\*\n  X-Robots-Tag: noindex, nofollow\n  Referrer-Policy: no-referrer/);
console.log('ok   /rv/ review pages: static, not proxied, noindex + no-referrer, separate from /r/');
