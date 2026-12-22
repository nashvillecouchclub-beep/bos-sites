// Dec 13: tests for repo-backed client pages (src:<token>). Run: node workers/test-answers-src.mjs
import assert from 'node:assert/strict';
const mod = await import('./bookedout-answers.js');
const W = mod.default;
const T = 'a'.repeat(40), T2 = 'b'.repeat(40);
function kv(init) { const m = new Map(Object.entries(init)); return { get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => m.set(k, v), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) }), m }; }
const HTML = '<!doctype html><html><body>' + 'x'.repeat(2000) + 'REPO PAGE</body></html>';
let ghUp = true;
globalThis.fetch = async (url) => {
  url = String(url);
  if (!ghUp) throw new Error('down');
  if (url.endsWith('/clients/pages/t-2026.html')) return new Response(HTML, { status: 200 });
  if (url.endsWith('/clients/pages/t-2026.register.json')) return new Response(JSON.stringify({ client: 't', items: { newone: { title: 'New', choices: ['approved'] }, old: { title: 'Old repo title' } } }), { status: 200 });
  return new Response('nf', { status: 404 });
};
const ctx = { waitUntil() {} };
const env = { KV: kv({ ['page:' + T]: JSON.stringify({ client: 't', client_name: 'T', items: { old: { title: 'Old' }, kvonly: { title: 'K' } } }), ['html:' + T]: '<html>KV PAGE</html>', ['src:' + T]: 'clients/pages/t-2026.html', ['agg:' + T]: '{"old":{"answer":"approved"}}', ['page:' + T2]: JSON.stringify({ client: 'u', items: { a: { title: 'A' } } }), ['html:' + T2]: '<html>KV2</html>' }) };
const get = (p) => W.fetch(new Request('https://x' + p), env, ctx);
const post = (b) => W.fetch(new Request('https://x/api/client-answer', { method: 'POST', body: JSON.stringify(b) }), env, ctx);
// 1 repo html served when src set
assert.match(await (await get(`/c/${T}/`)).text(), /REPO PAGE/);
// 2 no src: KV html as before
assert.match(await (await get(`/c/${T2}/`)).text(), /KV2/);
// 3 new repo item accepted, KV-only item still accepted
assert.equal((await (await post({ token: T, answers: [{ item: 'newone', answer: 'approved' }] })).json()).saved, true);
assert.equal((await (await post({ token: T, answers: [{ item: 'kvonly', answer: 'approved' }] })).json()).saved, true);
// 4 unknown item refused
assert.equal((await post({ token: T, answers: [{ item: 'nope', answer: 'approved' }] })).status, 400);
// 5 old answers kept in agg
const agg = JSON.parse(env.KV.m.get('agg:' + T));
assert.equal(agg.old.answer, 'approved'); assert.equal(agg.newone.answer, 'approved');
// 6 GitHub down: falls back to KV html and KV register
ghUp = false;
assert.match(await (await get(`/c/${T}/`)).text(), /KV PAGE/);
assert.equal((await post({ token: T, answers: [{ item: 'newone', answer: 'approved' }] })).status, 400);
assert.equal((await (await post({ token: T, answers: [{ item: 'kvonly', answer: 'approved' }] })).json()).saved, true);
ghUp = true;
// 7 bad src path ignored
env.KV.m.set('src:' + T, '../../etc/passwd');
assert.match(await (await get(`/c/${T}/`)).text(), /KV PAGE/);
// 8 state works
env.KV.m.set('src:' + T, 'clients/pages/t-2026.html');
assert.equal((await get(`/api/client-answer/state?t=${T}`)).status, 200);
console.log('all 8 src tests passed');
// 9 (check 2 MUST) html cached new, register cached old/429: fresh re-read saves the tap
{
  const T3 = 'c'.repeat(40); let regCalls = 0;
  env.KV.m.set('src:' + T3, 'clients/pages/t3.html'); env.KV.m.set('page:' + T3, JSON.stringify({ client: 'v', items: {} }));
  const prev = globalThis.fetch;
  globalThis.fetch = async (url) => { url = String(url);
    if (url.includes('/t3.register.json')) { regCalls++; return url.includes('?v=') ? new Response(JSON.stringify({ client: 'v', items: { fresh: { title: 'F' } } })) : new Response('slow down', { status: 429 }); }
    if (url.includes('/t3.html')) return new Response(HTML); return new Response('nf', { status: 404 }); };
  // html is NOT served from the repo when the register fails (falls back to KV; none here -> 404 page)
  assert.equal((await get(`/c/${T3}/`)).status, 404);
  assert.equal((await (await post({ token: T3, answers: [{ item: 'fresh', answer: 'approved' }] })).json()).saved, true);
  assert.ok(regCalls >= 2);
  globalThis.fetch = prev;
}
// 10 src set, no page: in KV: state 200, answer saves with client name from the repo register
{
  const T4 = 'd'.repeat(40); env.KV.m.set('src:' + T4, 'clients/pages/t-2026.html');
  assert.equal((await get(`/api/client-answer/state?t=${T4}`)).status, 200);
  assert.equal((await (await post({ token: T4, answers: [{ item: 'newone', answer: 'approved' }] })).json()).saved, true);
  assert.equal(JSON.parse(env.KV.m.get(`ans:${T4}:newone`)).client, 't');
}
// 11 register with array items or another client is ignored
{
  const T5 = 'e'.repeat(40); env.KV.m.set('src:' + T5, 'clients/pages/t-2026.html'); env.KV.m.set('page:' + T5, JSON.stringify({ client: 'other', items: { k: { title: 'K' } } }));
  assert.equal((await post({ token: T5, answers: [{ item: 'newone', answer: 'approved' }] })).status, 400);
}
console.log('extra tests 9-11 passed');
// 12 (Dec 22) private repo: with GITHUB_TOKEN the page and register come from the GitHub API; the token goes nowhere else
{
  const T5 = 'e'.repeat(40), calls = []; let apiUp = true, pub = false; const prev = globalThis.fetch;
  const kv5 = () => kv({ ['src:' + T5]: 'clients/pages/t5.html', ['page:' + T5]: JSON.stringify({ client: 'z', items: {} }), ['html:' + T5]: '<html>KV5</html>' });
  globalThis.fetch = async (url, o = {}) => { url = String(url); const auth = (o.headers || {}).Authorization || ''; calls.push([url, auth]);
    const api = url.startsWith('https://api.github.com/repos/nashvillecouchclub-beep/bos-sites/contents/clients/pages/t5.');
    if (api ? !(apiUp && auth === 'Bearer tok') : !pub) return new Response('nf', { status: 404 });
    return url.includes('.register.json') ? new Response(JSON.stringify({ client: 'z', items: { p: { title: 'P' } } })) : new Response(HTML); };
  const go = async (e, p, o) => W.fetch(new Request('https://x' + p, o), e, ctx);
  const e1 = { KV: kv5(), GITHUB_TOKEN: 'tok' };
  assert.match(await (await go(e1, `/c/${T5}/`)).text(), /REPO PAGE/);
  assert.equal((await (await go(e1, '/api/client-answer', { method: 'POST', body: JSON.stringify({ token: T5, answers: [{ item: 'p', answer: 'approved' }] }) })).json()).saved, true);
  assert.ok(calls.length && calls.every(([u]) => u.startsWith('https://api.github.com/')));
  apiUp = false; pub = true; calls.length = 0; // bad or expired token while the repo is public: page still loads
  assert.match(await (await go({ KV: kv5(), GITHUB_TOKEN: 'old' }, `/c/${T5}/`)).text(), /REPO PAGE/);
  assert.ok(calls.filter(([u]) => u.includes('raw.githubusercontent')).every(([, a]) => a === ''));
  pub = false; // private and the token is bad: the saved copy is served, never an error
  assert.match(await (await go({ KV: kv5(), GITHUB_TOKEN: 'old' }, `/c/${T5}/`)).text(), /KV5/);
  const f0 = globalThis.fetch; pub = true; // 200 with an empty body: the public copy is used
  globalThis.fetch = async (u, o) => (String(u).startsWith('https://api.') ? new Response('') : f0(u, o));
  assert.match(await (await go({ KV: kv5(), GITHUB_TOKEN: 'tok' }, `/c/${T5}/`)).text(), /REPO PAGE/); globalThis.fetch = f0; pub = false;
  apiUp = true; calls.length = 0; // no token: the API is never called
  await go({ KV: kv5() }, `/c/${T5}/`); assert.ok(calls.every(([u]) => !u.includes('api.github.com')));
  globalThis.fetch = prev;
}
console.log('private repo tests passed');
