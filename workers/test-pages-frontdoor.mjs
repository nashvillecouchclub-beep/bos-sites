// Tests for sites/getbookedoutsolutions.com/_worker.js (the Cloudflare Pages front door). Run: node workers/test-pages-frontdoor.mjs
import W from '../sites/getbookedoutsolutions.com/_worker.js';
import assert from 'node:assert/strict';
let pass = 0, fail = 0;
const test = async (n, fn) => { try { await fn(); pass++; console.log('ok   ' + n); } catch (e) { fail++; console.log('FAIL ' + n + '\n     ' + e.message); } };
const calls = [];
globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init });
  if (String(url).includes('/r/')) return new Response(null, { status: 301, headers: { location: 'https://bookedout-freereport.rickey-38a.workers.dev/r/x/' } });
  return new Response('{"saved":true}', { status: 200, headers: { 'content-type': 'application/json' } }); };
const env = { ASSETS: { fetch: async (req) => { const p = new URL(req.url).pathname; return new Response('page ' + p, { status: p === '/404' ? 200 : 200, headers: { 'content-type': 'text/html' } }); } } };
const S = 'https://bookedout.pages.dev';
await test('free report POST goes to the freereport worker with its body', async () => {
  const r = await W.fetch(new Request(S + '/api/free-report', { method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json' } }), env);
  assert.equal(r.status, 200); const c = calls.at(-1);
  assert.equal(c.url, 'https://bookedout-freereport.rickey-38a.workers.dev/api/free-report');
  assert.equal(new TextDecoder().decode(c.init.body), '{"a":1}');
  assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
});
await test('report redirect stays on our domain, noindex and no-referrer', async () => {
  const r = await W.fetch(new Request(S + '/r/x'), env);
  assert.equal(r.headers.get('location'), S + '/r/x/');
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
});
await test('client pages, client answers and connect go to their workers', async () => {
  await W.fetch(new Request(S + '/c/abc?x=1'), env); assert.equal(calls.at(-1).url, 'https://bookedout-answers.rickey-38a.workers.dev/c/abc?x=1');
  await W.fetch(new Request(S + '/api/client-answer', { method: 'POST', body: 'x' }), env); assert.equal(calls.at(-1).url, 'https://bookedout-answers.rickey-38a.workers.dev/api/client-answer');
  await W.fetch(new Request(S + '/connect/start'), env); assert.equal(calls.at(-1).url, 'https://bookedout-connect.rickey-38a.workers.dev/connect/start');
  await W.fetch(new Request(S + '/connect'), env); assert.equal(calls.at(-1).url, 'https://bookedout-connect.rickey-38a.workers.dev/connect');
});
await test('normal pages are static, price pages noindex, home page indexable', async () => {
  const n = calls.length;
  const h = await W.fetch(new Request(S + '/'), env); assert.equal(h.headers.get('x-robots-tag'), null);
  const p = await W.fetch(new Request(S + '/price-hvac'), env); assert.equal(p.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(calls.length, n, 'no outside calls'); assert.equal(h.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await (await W.fetch(new Request(S + '/connections'), env)).text(), 'page /connections', '/connections is not /connect');
});
await test('files.json and _worker.js are hidden', async () => {
  for (const p of ['/files.json', '/_worker.js']) assert.equal((await W.fetch(new Request(S + p), env)).status, 404);
});
await test('client app pages, manifest, service worker, API and desk go to the clientapp worker, noindex and no-referrer', async () => {
  const O = 'https://bookedout-clientapp.rickey-38a.workers.dev';
  const t = '7e57000000000000000000000000000000000001';
  for (const p of [`/app/${t}/`, `/app/${t}/manifest.webmanifest`, `/app/${t}/data.json`, `/app/${t}/install`, '/app/sw.js', '/app/lost/', '/app', '/api/app/ping', '/api/app/status?k=x', '/api/app/desk/actions?k=x']) {
    const r = await W.fetch(new Request(S + p), env);
    assert.equal(calls.at(-1).url, O + p, p);
    assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow', p);
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer', p);
  }
  const r = await W.fetch(new Request(S + '/api/app/action', { method: 'POST', body: '{"token":"t","kind":"message"}', headers: { 'content-type': 'application/json' } }), env);
  assert.equal(r.status, 200); assert.equal(calls.at(-1).url, O + '/api/app/action');
  assert.equal(new TextDecoder().decode(calls.at(-1).init.body), '{"token":"t","kind":"message"}');
});
await test('look-alike paths are not the app: /apple, /application, /api/apple stay static', async () => {
  const n = calls.length;
  for (const p of ['/apple', '/application.html', '/api/apple']) {
    const r = await W.fetch(new Request(S + p), env);
    if (p !== '/api/apple') assert.equal(await r.text(), 'page ' + p);
  }
  assert.equal(calls.length, n, 'no proxy calls');
  const a = await W.fetch(new Request(S + '/assets/clientapp/app.js'), env);
  assert.equal(await a.text(), 'page /assets/clientapp/app.js', 'app files are static on Pages');
});
await test('_routes.json sends /app and /app/* (and /api/* already) to the front door', async () => {
  const fs = await import('node:fs');
  const R = JSON.parse(fs.readFileSync(new URL('../sites/getbookedoutsolutions.com/_routes.json', import.meta.url), 'utf8'));
  for (const p of ['/app', '/app/*', '/api/*']) assert.ok(R.include.includes(p), p);
});
await test('the visitor IP is forwarded as x-bo-client-ip and a faked copy is dropped', async () => {
  await W.fetch(new Request(S + '/api/app/lost-link', { method: 'POST', body: '{}', headers: { 'cf-connecting-ip': '198.51.100.7', 'x-bo-client-ip': '1.2.3.4' } }), env);
  assert.equal(calls.at(-1).init.headers.get('x-bo-client-ip'), '198.51.100.7');
  await W.fetch(new Request(S + '/api/app/lost-link', { method: 'POST', body: '{}', headers: { 'x-bo-client-ip': '1.2.3.4' } }), env);
  assert.equal(calls.at(-1).init.headers.get('x-bo-client-ip'), null);
});
await test('sign-up: intake links, the Square webhook and the engine endpoints go to the signup worker, body bytes kept', async () => {
  const O = 'https://bookedout-signup.rickey-38a.workers.dev';
  for (const p of ['/intake/AbCdEfGhIjKlMnOpQrStUvWx', '/intake', '/api/signup/ping', '/api/signup/square-export?k=x']) {
    const r = await W.fetch(new Request(S + p), env);
    assert.equal(calls.at(-1).url, O + p, p);
    assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow', p);
  }
  assert.equal((await W.fetch(new Request(S + '/intake/x'), env)).headers.get('referrer-policy'), 'no-referrer');
  const body = '{"event_id":"e1","type":"subscription.created","data":{"x":"é"}}';
  await W.fetch(new Request(S + '/api/square/webhook', { method: 'POST', body, headers: { 'x-square-hmacsha256-signature': 'sig' } }), env);
  assert.equal(calls.at(-1).url, O + '/api/square/webhook');
  assert.equal(new TextDecoder().decode(calls.at(-1).init.body), body, 'exact bytes for the signature');
  assert.equal(calls.at(-1).init.headers.get('x-square-hmacsha256-signature'), 'sig');
  const n = calls.length;
  for (const p of ['/intakes.html', '/api/square/other']) await W.fetch(new Request(S + p), env);
  assert.equal(calls.length, n, 'look-alikes are not proxied');
  const fs = await import('node:fs');
  const R = JSON.parse(fs.readFileSync(new URL('../sites/getbookedoutsolutions.com/_routes.json', import.meta.url), 'utf8'));
  for (const p of ['/intake', '/intake/*', '/api/*']) assert.ok(R.include.includes(p), p);
});
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
